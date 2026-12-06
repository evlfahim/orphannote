/**
 * @orphanote/core — shared type definitions.
 *
 * Everything in this file is pure data: no Obsidian, DOM, or Node imports.
 * The CLI, web UI, and Obsidian plugin all speak these types.
 */

/* ------------------------------------------------------------------ */
/* Vault layer                                                         */
/* ------------------------------------------------------------------ */

/** A single file as seen through a vault (markdown note or code file). */
export interface VaultFile {
  /** Vault-relative path, always forward slashes, e.g. "notes/alpha.md". */
  path: string;
  /** Full file contents. */
  content: string;
  /** Modification time in ms since epoch, when the adapter can provide it. */
  mtimeMs?: number;
  /** Size in bytes (UTF-8), when the adapter can provide it. */
  sizeBytes?: number;
}

/**
 * The minimal filesystem abstraction the core needs. Implementations:
 * - packages/cli: node:fs/promises over a directory
 * - packages/web: a local bridge or in-memory copy
 * - packages/obsidian: Obsidian's Vault/TFile API
 */
export interface VaultAdapter {
  /** List all candidate file paths (notes + code), relative to the vault root. */
  listFiles(): Promise<string[]>;
  /** Read a file's full contents. */
  readFile(path: string): Promise<string>;
  /** Write (create or overwrite) a file's full contents. */
  writeFile(path: string, content: string): Promise<void>;
  /**
   * Resolve a link target (as written in `[[...]]` or a markdown link) to a
   * concrete vault path, or null when unresolvable. Implementations may use
   * shortest-path matching, aliases, and folder hints.
   */
  resolvePath(target: string): Promise<string | null>;
  /** Whether a path exists in the vault. */
  exists(path: string): Promise<boolean>;
}

/* ------------------------------------------------------------------ */
/* Parsed note model                                                   */
/* ------------------------------------------------------------------ */

/** Frontmatter values: strings, numbers, booleans, lists, or nested maps. */
export type FrontmatterValue = string | number | boolean | null | FrontmatterValue[] | { [key: string]: FrontmatterValue };

export interface Frontmatter {
  [key: string]: FrontmatterValue;
}

/** A heading occurrence inside a note body. */
export interface Heading {
  level: number;
  text: string;
  /** 0-based line index of the heading within the file. */
  line: number;
}

/** A link written in a note, before resolution. */
export interface Link {
  /** Path of the note containing this link. */
  source: string;
  /** Raw target as written, e.g. "alpha" or "notes/alpha#section". */
  target: string;
  /** Display alias, e.g. "alpha" in "[[alpha|alpha]]". */
  alias?: string;
  /** How the link was written. */
  kind: LinkKind;
  /** 0-based line index of the link within the source file. */
  line: number;
}

export type LinkKind = "wikilink" | "markdown" | "alias-mention";

/** A link after the indexer has resolved it against the vault graph. */
export interface ResolvedLink extends Link {
  /** Concrete vault path of the target, or null when unresolved. */
  resolvedPath: string | null;
  /** Anchor/section part of the target, if any ("notes/alpha#setup" -> "setup"). */
  anchor?: string;
}

/** A `- [ ]` / `- [x]` task line extracted from a note. */
export interface Task {
  /** Path of the note containing the task. */
  note: string;
  /** Raw task text without the checkbox marker. */
  text: string;
  /** True when the line is `- [x]` (done). */
  checked: boolean;
  /** 0-based line index within the note. */
  line: number;
  /** Due date if a `📅 YYYY-MM-DD` or `due: YYYY-MM-DD` marker is present. */
  due?: string;
  /** Priority marker if present (`⏫`, `⏬`, or `A`–`C` style). */
  priority?: string;
  /** Optional task id like `#task/42` or `#2024-11` found in the text. */
  id?: string;
}

/** A code reference: a symbol defined/used in a fenced block or repo path. */
export interface CodeRef {
  /** What kind of thing this refers to. */
  kind: CodeRefKind;
  /** Symbol name, e.g. "parseChunk", or file path, e.g. "src/chunk.ts". */
  name: string;
  /** Language of the enclosing fenced block, when known. */
  lang?: string;
  /** Vault path of the file where this ref appears (note or code file). */
  file: string;
  /** 0-based line index within `file`. */
  line: number;
}

export type CodeRefKind = "function" | "class" | "file" | "symbol";

/** A fully parsed markdown note. */
export interface Note {
  /** Vault-relative path. */
  path: string;
  /** Title: frontmatter `title`/`aliases[0]`, else filename without extension. */
  title: string;
  /** All known aliases (frontmatter `aliases` plus `[[target|alias]]` forms). */
  aliases: string[];
  /** Parsed YAML frontmatter (empty object when absent). */
  frontmatter: Frontmatter;
  /** Headings in document order. */
  headings: Heading[];
  /** Inline `#tag` occurrences (without the leading `#`). */
  tags: string[];
  /** Links as written, before resolution. */
  links: Link[];
  /** Task lines. */
  tasks: Task[];
  /** Code references extracted from fenced blocks and repo-path mentions. */
  codeRefs: CodeRef[];
  /** Body text with frontmatter and fenced code blocks stripped. */
  body: string;
  /** Raw file contents. */
  raw: string;
  /** Size in bytes (UTF-8). */
  sizeBytes: number;
  /** Word count of the body. */
  wordCount: number;
  /** mtime in ms, when known. */
  mtimeMs?: number;
}

/* ------------------------------------------------------------------ */
/* Orphan classification                                               */
/* ------------------------------------------------------------------ */

/** Why a note was flagged. A note may match several kinds. */
export type OrphanKind =
  | "no-inbound"   // nothing links to it
  | "no-outbound"  // it links to nothing
  | "isolated"     // neither inbound nor outbound
  | "alias-only"   // only mentioned via alias, never by canonical title
  | "stub";        // under the configured size threshold

/** One entry of the orphan report. */
export interface OrphanReport {
  /** Vault-relative path of the flagged note. */
  path: string;
  /** Which rules flagged it. */
  kinds: OrphanKind[];
  /** Number of resolved inbound links. */
  inbound: number;
  /** Number of resolved outbound links. */
  outbound: number;
  /** Size in bytes. */
  sizeBytes: number;
}

/* ------------------------------------------------------------------ */
/* Candidate scoring                                                   */
/* ------------------------------------------------------------------ */

/** Weighted score breakdown with human-readable reasons. */
export interface Score {
  /** Final blended score in [0, 1]. */
  total: number;
  /** Per-signal contributions, keyed by signal name (e.g. "bm25", "tags"). */
  components: Record<string, number>;
  /** Explainable reason strings, e.g. "shares 3 tags", "matches fn parseChunk". */
  reasons: string[];
}

/** How a link should be applied to the target note. */
export type ApplyStrategy =
  | "inline"       // insert `[[Note]]` at cursor/anchor
  | "section"      // append under a `## Linked from` heading
  | "frontmatter"; // add to a frontmatter field

/** A ranked link suggestion for one (source, target) pair. */
export interface Candidate {
  /** Note that should receive the link. */
  source: string;
  /** Note (or code ref) to link to. */
  target: string;
  /** Weighted score with reasons. */
  score: Score;
  /** Suggested application strategy (per-folder config may override). */
  strategy: ApplyStrategy;
}

/* ------------------------------------------------------------------ */
/* Applying links                                                      */
/* ------------------------------------------------------------------ */

/** A single file patch produced by an applier. */
export interface FilePatch {
  /** Vault-relative path of the patched file. */
  path: string;
  /** Contents before the patch. */
  before: string;
  /** Contents after the patch. */
  after: string;
  /** Unified-diff-style preview lines for dry-run display. */
  diff: string[];
}

/** An entry in the undo journal: enough info to restore `before`. */
export interface UndoEntry {
  /** When the patch was applied (ms since epoch). */
  timestamp: number;
  /** Files touched, in application order. */
  patches: FilePatch[];
}

/** Result of applying one or more link strategies. */
export interface ApplyResult {
  /** Patches that were (or would be, in dry-run) applied. */
  patches: FilePatch[];
  /** Undo journal entry recorded for this application. */
  undo: UndoEntry;
  /** True when this was a dry run and nothing was written. */
  dryRun: boolean;
}

/* ------------------------------------------------------------------ */
/* Configuration (shape consumed by step 8's loader)                   */
/* ------------------------------------------------------------------ */

/** Orphan detection rules, all optional with sensible defaults. */
export interface OrphanRules {
  /** Flag notes with zero inbound links. Default true. */
  noInbound: boolean;
  /** Flag notes with zero outbound links. Default true. */
  noOutbound: boolean;
  /** Flag notes mentioned only via alias. Default false (a heuristic that
   *  over-flags path-style links like `[[notes/foo]]`). */
  aliasOnly: boolean;
  /** Byte size below which a note counts as a stub. Default 200. */
  stubBytes: number;
}

/** Full `.orphanrc.json` shape. */
export interface OrphanNoteConfig {
  /** Glob patterns to ignore (e.g. "templates/**", "*.tmp.md"). */
  ignore: string[];
  /** Minimum candidate score to suggest. Default 0.2. */
  minScore: number;
  /** Orphan detection rules. */
  orphan: OrphanRules;
  /** Per-folder apply strategies, keyed by folder prefix ("" = vault root). */
  strategies: Record<string, ApplyStrategy>;
  /** Frontmatter field used by the "frontmatter" strategy. Default "links". */
  frontmatterField: string;
}

/** Defaults for {@link OrphanNoteConfig}. */
export const DEFAULT_CONFIG: OrphanNoteConfig = {
  ignore: [".obsidian/**", ".git/**", "node_modules/**"],
  minScore: 0.2,
  orphan: {
    noInbound: true,
    noOutbound: true,
    aliasOnly: false,
    stubBytes: 200,
  },
  strategies: {},
  frontmatterField: "links",
};