/**
 * Pure link appliers for OrphanNote.
 *
 * Turns a {@link Candidate} (or an explicit source/target pair) into file
 * patches using one of three strategies:
 *
 *  - "inline"      — insert `[[Note]]` at an anchor line, cursor offset, or
 *                    end of the body
 *  - "section"     — append the link under a `## Linked from` heading
 *  - "frontmatter" — add the link to a frontmatter list field
 *
 * Every applier returns `{patched, diff}` and can record an {@link UndoEntry}
 * so `undo` can restore the previous contents. All functions are pure: they
 * never touch the filesystem; writing is the caller's job (see {@link
 * applyCandidates}).
 */

import type {
  ApplyResult,
  ApplyStrategy,
  FilePatch,
  UndoEntry,
  VaultAdapter,
} from "./types.js";

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

export interface ApplyOptions {
  /** Application strategy. Default "inline". */
  strategy?: ApplyStrategy;
  /** Vault path of the patched file, used in diff headers. */
  path?: string;
  /**
   * Inline strategy: 0-based line index to insert at. When omitted, the link
   * goes at the end of the body (or at `offset` within the last line).
   */
  line?: number;
  /**
   * Inline strategy: character offset within `line` (or within the last line
   * when `line` is omitted). Default: end of line.
   */
  offset?: number;
  /** Frontmatter strategy: field name. Default "links". */
  frontmatterField?: string;
  /** Section strategy: heading text. Default "Linked from". */
  sectionHeading?: string;
  /** Display text of the inserted link (alias). Default: target basename. */
  display?: string;
  /** Timestamp for the undo entry. Default: Date.now(). */
  timestamp?: number;
}

/** A link application request: a candidate or an explicit pair. */
export interface ApplyRequest {
  /** Note that receives the link. */
  source: string;
  /** Note (or code file) being linked to. */
  target: string;
  /** Strategy override; falls back to the candidate's strategy. */
  strategy?: ApplyStrategy;
}

/* ------------------------------------------------------------------ */
/* Diff generation                                                     */
/* ------------------------------------------------------------------ */

/**
 * Minimal unified-diff-style preview lines for dry-run display:
 * `---`/`+++` headers, then `@@` hunks with `-`/`+`/` ` context lines.
 */
export function makeDiff(path: string, before: string, after: string): string[] {
  if (before === after) return [];
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");

  // Longest common subsequence over line indices.
  const m = beforeLines.length;
  const n = afterLines.length;
  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      lcs[i]![j] =
        beforeLines[i] === afterLines[j]
          ? (lcs[i + 1]![j + 1] ?? 0) + 1
          : Math.max(lcs[i + 1]![j] ?? 0, lcs[i]![j + 1] ?? 0);
    }
  }

  // Walk the LCS to produce an edit script.
  type Op = { kind: "-" | "+" | " "; before?: number; after?: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({ kind: " ", before: i, after: j });
      i++;
      j++;
    } else if ((lcs[i + 1]![j] ?? 0) >= (lcs[i]![j + 1] ?? 0)) {
      ops.push({ kind: "-", before: i });
      i++;
    } else {
      ops.push({ kind: "+", after: j });
      j++;
    }
  }
  while (i < m) ops.push({ kind: "-", before: i++ });
  while (j < n) ops.push({ kind: "+", after: j++ });

  // Group into hunks: each change plus up to CONTEXT lines of surrounding
  // context; adjacent changes merge into one hunk.
  const CONTEXT = 2;
  const hunks: Op[][] = [];
  let leading: Op[] = []; // context lines before the first change in `current`
  let current: Op[] = [];
  let trailing: Op[] = []; // context lines after the last change in `current`
  const flush = (): void => {
    if (current.some((op) => op.kind !== " ")) {
      hunks.push([...leading, ...current, ...trailing]);
    }
    leading = [];
    current = [];
    trailing = [];
  };
  for (const op of ops) {
    if (op.kind === " ") {
      if (current.length === 0) {
        // No change yet: buffer as potential leading context (keep last CONTEXT).
        leading.push(op);
        if (leading.length > CONTEXT) leading = leading.slice(-CONTEXT);
      } else if (trailing.length < CONTEXT) {
        trailing.push(op);
      } else {
        flush();
      }
    } else {
      if (trailing.length > 0) {
        // Previous change ended: start a new hunk with the pending context.
        flush();
        current = [...trailing];
        trailing = [];
      }
      current.push(op);
    }
  }
  flush();

  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of hunks) {
    const beforeIdx = hunk.map((op) => op.before).filter((v): v is number => v !== undefined);
    const afterIdx = hunk.map((op) => op.after).filter((v): v is number => v !== undefined);
    const startBefore = beforeIdx.length > 0 ? (beforeIdx[0] ?? 0) + 1 : 1;
    const startAfter = afterIdx.length > 0 ? (afterIdx[0] ?? 0) + 1 : 1;
    const countBefore = beforeIdx.length;
    const countAfter = afterIdx.length;
    lines.push(`@@ -${startBefore},${countBefore} +${startAfter},${countAfter} @@`);
    for (const op of hunk) {
      if (op.kind === " ") lines.push(` ${beforeLines[op.before!]}`);
      else if (op.kind === "-") lines.push(`-${beforeLines[op.before!]}`);
      else lines.push(`+${afterLines[op.after!]}`);
    }
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function basenameNoExt(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? base : base.slice(0, dot);
}

function wikilink(target: string, display?: string): string {
  const name = display ?? basenameNoExt(target);
  return name === basenameNoExt(target) ? `[[${name}]]` : `[[${target}|${name}]]`;
}

function makePatch(path: string, before: string, after: string): FilePatch {
  return { path, before, after, diff: makeDiff(path, before, after) };
}

function makeUndo(patches: FilePatch[], timestamp: number): UndoEntry {
  return { timestamp, patches };
}

/* ------------------------------------------------------------------ */
/* Strategy: inline                                                    */
/* ------------------------------------------------------------------ */

/**
 * Insert `[[target]]` into the source note. Placement order:
 *  1. `options.line` (+ optional `offset`) — insert at that line/character.
 *  2. Otherwise append at the end of the body, after the last non-empty line.
 */
export function applyInline(
  sourceContent: string,
  target: string,
  options: ApplyOptions = {},
): { patched: string; diff: string[] } {
  const link = wikilink(target, options.display);
  const lines = sourceContent.split("\n");

  if (options.line !== undefined) {
    const idx = Math.max(0, Math.min(options.line, lines.length - 1));
    const text = lines[idx] ?? "";
    const offset = Math.max(0, Math.min(options.offset ?? text.length, text.length));
    lines[idx] = text.slice(0, offset) + link + text.slice(offset);
    const after = lines.join("\n");
    return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
  }

  // Append at the end of the body: after the last non-empty line.
  let last = lines.length - 1;
  while (last >= 0 && lines[last]!.trim() === "") last--;
  if (last === -1) {
    // Empty file: just write the link.
    const after = `${link}\n`;
    return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
  }
  lines.splice(last + 1, 0, link);
  const after = lines.join("\n");
  return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
}

/* ------------------------------------------------------------------ */
/* Strategy: section                                                   */
/* ------------------------------------------------------------------ */

const SECTION_HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

/**
 * Append the link under a `## Linked from` heading. When the heading exists,
 * the link is added as a bullet at the end of that section (before the next
 * heading or end of file). When it does not exist, a new section is appended
 * at the end of the file.
 */
export function applySection(
  sourceContent: string,
  target: string,
  options: ApplyOptions = {},
): { patched: string; diff: string[] } {
  const headingText = options.sectionHeading ?? "Linked from";
  const link = wikilink(target, options.display);
  const bullet = `- ${link}`;
  const lines = sourceContent.split("\n");

  // Find an existing section heading at any level.
  let headingLine = -1;
  let headingLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = SECTION_HEADING_RE.exec(lines[i] ?? "");
    if (m && (m[2] ?? "").trim().toLowerCase() === headingText.toLowerCase()) {
      headingLine = i;
      headingLevel = m[1]!.length;
      break;
    }
  }

  if (headingLine === -1) {
    // Append a new section at the end of the file.
    const out = [...lines];
    while (out.length > 0 && (out[out.length - 1] ?? "").trim() === "") out.pop();
    if (out.length > 0) out.push("");
    out.push(`## ${headingText}`, "", bullet, "");
    const after = out.join("\n");
    return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
  }

  // Find the end of the section: next heading of level <= headingLevel, or EOF.
  let sectionEnd = lines.length;
  for (let i = headingLine + 1; i < lines.length; i++) {
    const m = SECTION_HEADING_RE.exec(lines[i] ?? "");
    if (m && m[1]!.length <= headingLevel) {
      sectionEnd = i;
      break;
    }
  }

  // Insert the bullet before the first trailing blank line of the section.
  let insertAt = sectionEnd;
  while (insertAt > headingLine + 1 && (lines[insertAt - 1] ?? "").trim() === "") insertAt--;
  lines.splice(insertAt, 0, bullet);
  const after = lines.join("\n");
  return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
}

/* ------------------------------------------------------------------ */
/* Strategy: frontmatter                                               */
/* ------------------------------------------------------------------ */

const FM_OPEN_RE = /^---\s*$/;
const FM_CLOSE_RE = /^---\s*$/;
const FM_KEY_RE = /^([A-Za-z0-9_.-]+):\s*(.*)$/;

/**
 * Add the link to a frontmatter list field (default `links`). Handles all
 * existing shapes: inline `[a, b]` lists, block `- item` lists, a single
 * scalar value, an absent field, and absent frontmatter (a new block is
 * created).
 */
export function applyFrontmatter(
  sourceContent: string,
  target: string,
  options: ApplyOptions = {},
): { patched: string; diff: string[] } {
  const field = options.frontmatterField ?? "links";
  const name = basenameNoExt(target);
  const lines = sourceContent.split("\n");

  // Locate the frontmatter block.
  let fmEnd = -1;
  if (lines.length > 0 && FM_OPEN_RE.test(lines[0] ?? "")) {
    for (let i = 1; i < lines.length; i++) {
      if (FM_CLOSE_RE.test(lines[i] ?? "")) {
        fmEnd = i;
        break;
      }
    }
  }

  if (fmEnd === -1) {
    // No frontmatter: create a block with the field.
    const after = [`---`, `${field}:`, `  - ${name}`, `---`, "", ...lines].join("\n");
    return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
  }

  const fmLines = lines.slice(1, fmEnd);
  const out: string[] = [];
  let fieldHandled = false;

  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i] ?? "";
    const m = FM_KEY_RE.exec(line);
    if (!m || (m[1] ?? "") !== field) {
      out.push(line);
      continue;
    }
    fieldHandled = true;
    const inline = (m[2] ?? "").trim();
    if (inline.startsWith("[") && inline.endsWith("]")) {
      // Inline list: append inside the brackets.
      const inner = inline.slice(1, -1).trim();
      const items = inner === "" ? [] : inner.split(",").map((s) => s.trim());
      items.push(name);
      out.push(`${field}: [${items.join(", ")}]`);
    } else {
      // Block list, scalar, or empty value: collect indented items.
      const items: string[] = [];
      let j = i + 1;
      while (j < fmLines.length && /^\s+\S/.test(fmLines[j] ?? "")) {
        const item = (fmLines[j] ?? "").trim();
        if (item.startsWith("- ")) items.push(item.slice(2).trim());
        j++;
      }
      if (items.length === 0 && inline !== "") items.push(inline);
      items.push(name);
      out.push(`${field}:`);
      for (const item of items) out.push(`  - ${item}`);
      i = j - 1; // skip consumed lines
    }
  }

  if (!fieldHandled) {
    // Field absent: append it before the closing fence.
    out.push(`${field}:`, `  - ${name}`);
  }

  const after = ["---", ...out, "---", ...lines.slice(fmEnd + 1)].join("\n");
  return { patched: after, diff: makeDiff(options.path ?? "", sourceContent, after) };
}

/* ------------------------------------------------------------------ */
/* Unified entry points                                                */
/* ------------------------------------------------------------------ */

/** Dispatch to the strategy applier. */
export function applyStrategy(
  strategy: ApplyStrategy,
  sourceContent: string,
  target: string,
  options: ApplyOptions = {},
): { patched: string; diff: string[] } {
  switch (strategy) {
    case "inline":
      return applyInline(sourceContent, target, options);
    case "section":
      return applySection(sourceContent, target, options);
    case "frontmatter":
      return applyFrontmatter(sourceContent, target, options);
  }
}

/**
 * Apply one link to a source note's contents. Returns the patched contents,
 * a diff preview, and an undo entry that can restore `sourceContent`.
 */
export function applyLink(
  sourcePath: string,
  sourceContent: string,
  target: string,
  options: ApplyOptions = {},
): { patched: string; diff: string[]; undo: UndoEntry } {
  const strategy = options.strategy ?? "inline";
  const { patched } = applyStrategy(strategy, sourceContent, target, {
    ...options,
    path: options.path ?? sourcePath,
  });
  const patch = makePatch(sourcePath, sourceContent, patched);
  return {
    patched,
    diff: patch.diff,
    undo: makeUndo([patch], options.timestamp ?? Date.now()),
  };
}

/**
 * Apply a batch of candidates against a vault adapter. Each candidate is
 * applied in order (later candidates see earlier patches), producing one
 * {@link ApplyResult} with all patches and a single undo entry.
 *
 * When `dryRun` is true, nothing is written and the result is marked
 * `dryRun: true` (patches still carry before/after for preview).
 */
export async function applyCandidates(
  adapter: VaultAdapter,
  candidates: readonly ApplyRequest[],
  options: ApplyOptions & { dryRun?: boolean } = {},
): Promise<ApplyResult> {
  const dryRun = options.dryRun ?? false;
  const timestamp = options.timestamp ?? Date.now();
  const patches: FilePatch[] = [];
  const contents = new Map<string, string>();

  for (const candidate of candidates) {
    const before = contents.get(candidate.source) ?? (await adapter.readFile(candidate.source));
    contents.set(candidate.source, before);
    const strategy = candidate.strategy ?? options.strategy ?? "inline";
    const { patched } = applyStrategy(strategy, before, candidate.target, {
      ...options,
      strategy,
      path: candidate.source,
    });
    contents.set(candidate.source, patched);
    patches.push(makePatch(candidate.source, before, patched));
  }

  if (!dryRun) {
    for (const patch of patches) {
      await adapter.writeFile(patch.path, patch.after);
    }
  }

  return {
    patches,
    undo: makeUndo(patches, timestamp),
    dryRun,
  };
}

/* ------------------------------------------------------------------ */
/* Undo journal                                                        */
/* ------------------------------------------------------------------ */

/**
 * An in-memory undo journal. Each {@link UndoEntry} records the patches of
 * one application; `undo()` restores the `before` contents of the last N
 * entries (default 1) through the adapter, newest first.
 */
export class UndoJournal {
  private entries: UndoEntry[] = [];

  /** Record an application. */
  record(entry: UndoEntry): void {
    this.entries.push(entry);
  }

  /** Number of recorded entries. */
  get size(): number {
    return this.entries.length;
  }

  /** All recorded entries, oldest first. */
  list(): readonly UndoEntry[] {
    return this.entries;
  }

  /**
   * Restore the `before` contents of the last `count` entries (default 1)
   * through the adapter. Returns the paths that were restored.
   */
  async undo(adapter: VaultAdapter, count = 1): Promise<string[]> {
    const restored: string[] = [];
    for (let n = 0; n < count && this.entries.length > 0; n++) {
      const entry = this.entries.pop()!;
      // Restore in reverse application order within the entry.
      for (const patch of [...entry.patches].reverse()) {
        await adapter.writeFile(patch.path, patch.before);
        restored.push(patch.path);
      }
    }
    return restored;
  }

  /** Drop all recorded entries. */
  clear(): void {
    this.entries = [];
  }
}