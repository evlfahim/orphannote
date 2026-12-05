/**
 * Markdown parser for OrphanNote.
 *
 * Pure string-in/string-out parsing of a single note: frontmatter, headings,
 * wikilinks (with aliases), markdown links, inline #tags, `- [ ]` tasks, and
 * fenced code blocks (including code references). No Node/Obsidian/DOM deps.
 */

import type {
  CodeRef,
  Frontmatter,
  FrontmatterValue,
  Heading,
  Link,
  Note,
  Task,
} from "./types.js";

/* ------------------------------------------------------------------ */
/* Frontmatter                                                         */
/* ------------------------------------------------------------------ */

/** Result of splitting frontmatter off a document. */
export interface FrontmatterSplit {
  frontmatter: Frontmatter;
  /** Everything after the closing `---` (line-accurate, frontmatter removed). */
  body: string;
  /** Number of lines the frontmatter block occupied (0 when absent). */
  frontmatterLines: number;
}

const FM_OPEN_RE = /^---\s*$/;
const FM_CLOSE_RE = /^---\r?\n?$/;

/**
 * Parse a YAML-ish frontmatter block. Supports the subset Obsidian uses:
 * `key: value` scalars, inline `[a, b]` lists, block `- item` lists, and one
 * level of nested `key:` maps. Values become strings, numbers, booleans,
 * null, arrays, or plain objects.
 */
export function parseFrontmatter(raw: string): FrontmatterSplit {
  const lines = raw.split("\n");
  if (!FM_OPEN_RE.test(lines[0] ?? "")) {
    return { frontmatter: {}, body: raw, frontmatterLines: 0 };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (FM_CLOSE_RE.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    // Unclosed frontmatter: treat the whole file as body.
    return { frontmatter: {}, body: raw, frontmatterLines: 0 };
  }

  const fmLines = lines.slice(1, end);
  const body = lines.slice(end + 1).join("\n");
  return { frontmatter: parseFmLines(fmLines), body, frontmatterLines: end + 1 };
}

function parseFmLines(lines: string[]): Frontmatter {
  const fm: Frontmatter = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const m = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1] as string;
    const inline = (m[2] ?? "").trim();
    if (inline !== "") {
      fm[key] = parseScalar(inline);
      i++;
      continue;
    }
    // Empty value: look ahead for a block list or nested map.
    const block: string[] = [];
    let j = i + 1;
    while (j < lines.length && /^\s+\S/.test(lines[j] ?? "")) {
      block.push((lines[j] ?? "").replace(/^\s+/, ""));
      j++;
    }
    if (block.length > 0 && block.every((b) => b.startsWith("- "))) {
      fm[key] = block.map((b) => parseScalar(b.slice(2).trim()));
    } else if (block.length > 0) {
      const nested: Frontmatter = {};
      for (const b of block) {
        const nm = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(b);
        if (nm) nested[nm[1] as string] = parseScalar((nm[2] ?? "").trim());
      }
      fm[key] = nested;
    } else {
      fm[key] = null;
    }
    i = j;
  }
  return fm;
}

function parseScalar(text: string): FrontmatterValue {
  if (text === "") return null;
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    if (inner === "") return [];
    return inner.split(",").map((item) => parseScalar(item.trim()));
  }
  if (/^"(.*)"$/.test(text) || /^'(.*)'$/.test(text)) {
    return text.slice(1, -1);
  }
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null" || text === "~") return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

/* ------------------------------------------------------------------ */
/* Fenced code blocks                                                  */
/* ------------------------------------------------------------------ */

interface FenceInfo {
  /** For each line: the language of the enclosing fence, or null if outside. */
  langPerLine: (string | null)[];
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/;

/** Walk lines and mark which are inside fenced code blocks, with language. */
function scanFences(lines: string[]): FenceInfo {
  const langPerLine: (string | null)[] = new Array(lines.length).fill(null);
  let openChar: string | null = null;
  let openLen = 0;
  let lang = "";
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_RE.exec(lines[i] ?? "");
    if (openChar === null) {
      if (m) {
        openChar = m[1]![0] ?? null;
        openLen = m[1]!.length;
        lang = m[2] ?? "";
      }
    } else {
      // Closing fence: same char, at least the opening length, no info string.
      if (m && m[1]![0] === openChar && m[1]!.length >= openLen && m[2] === "") {
        openChar = null;
        openLen = 0;
        lang = "";
      } else {
        langPerLine[i] = lang || null;
      }
    }
  }
  return { langPerLine };
}

/* ------------------------------------------------------------------ */
/* Code references                                                     */
/* ------------------------------------------------------------------ */

const KNOWN_EXTS = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "rs",
  "java", "c", "cpp", "cc", "h", "hpp", "rb", "sh", "bash", "md", "json",
  "yml", "yaml", "toml", "css", "scss", "html", "sql", "txt", "vue", "svelte",
]);

/** A path-like token with a known code extension, e.g. "src/chunk.ts". */
const REPO_PATH_RE =
  /\b((?:[\w.@-]+\/)*[\w.@-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|cc|h|hpp|rb|sh|bash|md|json|yml|yaml|toml|css|scss|html|sql|txt|vue|svelte))\b/g;

const FUNC_DECL_RE =
  /(?:^|\s)(?:export\s+|public\s+|private\s+|async\s+|def\s+|func\s+|fn\s+)*(?:function|def|func|fn)\s+([A-Za-z_]\w*)/;
const CLASS_DECL_RE = /(?:^|\s)(?:export\s+)?class\s+([A-Za-z_]\w*)/;
const BACKTICK_RE = /`([^`\n]+)`/g;

function isRepoPath(token: string): boolean {
  const dot = token.lastIndexOf(".");
  if (dot === -1) return false;
  return KNOWN_EXTS.has(token.slice(dot + 1).toLowerCase());
}

/** Extract code refs from a fenced block line (declarations + path comments). */
function codeRefsInFenceLine(
  file: string,
  lineIndex: number,
  text: string,
  lang: string,
  refs: CodeRef[],
  seen: Set<string>,
): void {
  const add = (kind: CodeRef["kind"], name: string) => {
    const key = `${kind}:${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ kind, name, lang: lang || undefined, file, line: lineIndex });
    }
  };
  const fn = FUNC_DECL_RE.exec(text);
  if (fn) add("function", fn[1] as string);
  const cls = CLASS_DECL_RE.exec(text);
  if (cls) add("class", cls[1] as string);
  for (const m of text.matchAll(REPO_PATH_RE)) {
    if (isRepoPath(m[1] as string)) add("file", m[1] as string);
  }
}

/* ------------------------------------------------------------------ */
/* Tasks                                                               */
/* ------------------------------------------------------------------ */

const TASK_RE = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/;
const DUE_RE = /(?:📅|due:)\s*(\d{4}-\d{2}-\d{2})/;
const PRIORITY_EMOJI: Record<string, string> = {
  "⏫": "highest",
  "🔼": "highest",
  "⏬": "lowest",
  "🔽": "lowest",
};
const PRIORITY_LETTER_RE = /\(([ABC])\)/;
const TASK_ID_RE = /#task\/([\w.-]+)|#(\d{4}-\d{2}(?:-\d{2})?)/;

/** Parse a task line's text into due/priority/id metadata. */
export function parseTaskMeta(text: string): Pick<Task, "due" | "priority" | "id"> {
  const meta: Pick<Task, "due" | "priority" | "id"> = {};
  const due = DUE_RE.exec(text);
  if (due) meta.due = due[1] as string;
  for (const [emoji, level] of Object.entries(PRIORITY_EMOJI)) {
    if (text.includes(emoji)) {
      meta.priority = level;
      break;
    }
  }
  if (!meta.priority) {
    const letter = PRIORITY_LETTER_RE.exec(text);
    if (letter) meta.priority = letter[1] as string;
  }
  const id = TASK_ID_RE.exec(text);
  if (id) meta.id = id[1] ?? id[2];
  return meta;
}

/* ------------------------------------------------------------------ */
/* Main entry point                                                    */
/* ------------------------------------------------------------------ */

const WIKILINK_RE = /(!?)\[\[([^[\]]+?)\]\]/g;
const MDLINK_RE = /(?<!!)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const TAG_RE = /(^|\s)#([\p{L}\d][\p{L}\d_/-]*)/gu;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

function basenameNoExt(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? base : base.slice(0, dot);
}

function asStringList(value: FrontmatterValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string");
  }
  return [];
}

/**
 * Parse one vault file into a {@link Note}. `path` is the vault-relative
 * path; `content` is the full file text; `mtimeMs` is optional.
 */
export function parseNote(path: string, content: string, mtimeMs?: number): Note {
  const normalized = content.replace(/\r\n/g, "\n");
  const fmSplit = parseFrontmatter(normalized);
  const lines = normalized.split("\n");
  const { langPerLine } = scanFences(lines);

  const headings: Heading[] = [];
  const links: Link[] = [];
  const tasks: Task[] = [];
  const codeRefs: CodeRef[] = [];
  const seenRefs = new Set<string>();
  const tagSet = new Set<string>();
  const bodyLines: string[] = [];

  for (let i = 0; i < fmSplit.frontmatterLines; i++) bodyLines.push("");
  for (let i = fmSplit.frontmatterLines; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fenceLang = langPerLine[i] ?? null;

    if (fenceLang !== null) {
      // Inside a fenced block: extract code refs, keep out of the body.
      codeRefsInFenceLine(path, i, line, fenceLang, codeRefs, seenRefs);
      bodyLines.push("");
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      headings.push({ level: heading[1]!.length, text: heading[2] as string, line: i });
      bodyLines.push(line);
      continue;
    }

    const task = TASK_RE.exec(line);
    if (task) {
      const text = (task[2] ?? "").trim();
      tasks.push({
        note: path,
        text,
        checked: (task[1] ?? " ").toLowerCase() === "x",
        line: i,
        ...parseTaskMeta(text),
      });
      bodyLines.push(line);
      continue;
    }

    // Wikilinks (including embeds ![[...]]).
    for (const m of line.matchAll(WIKILINK_RE)) {
      const inner = m[2] ?? "";
      const pipe = inner.indexOf("|");
      const target = pipe === -1 ? inner : inner.slice(0, pipe);
      const alias = pipe === -1 ? undefined : inner.slice(pipe + 1);
      if (target === "") continue;
      links.push({ source: path, target, alias, kind: "wikilink", line: i });
    }

    // Markdown links [text](target).
    for (const m of line.matchAll(MDLINK_RE)) {
      links.push({
        source: path,
        target: m[2] as string,
        alias: m[1] || undefined,
        kind: "markdown",
        line: i,
      });
    }

    // Inline #tags (headings and fenced blocks already excluded).
    for (const m of line.matchAll(TAG_RE)) {
      tagSet.add(m[2] as string);
    }

    // Backticked tokens in prose: repo paths become file refs, identifiers
    // become symbol refs. Dedupe is per (kind, name, line) so the same path
    // mentioned in a fence and in prose still yields both refs.
    for (const m of line.matchAll(BACKTICK_RE)) {
      const token = m[1] ?? "";
      if (isRepoPath(token)) {
        const key = `file:${token}:${i}`;
        if (!seenRefs.has(key)) {
          seenRefs.add(key);
          codeRefs.push({ kind: "file", name: token, file: path, line: i });
        }
      } else if (/^[A-Za-z_][\w.]*$/.test(token)) {
        const key = `symbol:${token}:${i}`;
        if (!seenRefs.has(key)) {
          seenRefs.add(key);
          codeRefs.push({ kind: "symbol", name: token, file: path, line: i });
        }
      }
    }

    bodyLines.push(line);
  }

  const body = bodyLines.join("\n").trim();
  const frontmatter = fmSplit.frontmatter;
  const fmAliases = asStringList(frontmatter.aliases);
  const fmTitle = typeof frontmatter.title === "string" ? frontmatter.title : undefined;
  const title = fmTitle ?? fmAliases[0] ?? basenameNoExt(path);

  return {
    path,
    title,
    aliases: fmAliases,
    frontmatter,
    headings,
    tags: [...tagSet],
    links,
    tasks,
    codeRefs,
    body,
    raw: content,
    sizeBytes: new TextEncoder().encode(content).length,
    wordCount: body === "" ? 0 : body.split(/\s+/).length,
    mtimeMs,
  };
}