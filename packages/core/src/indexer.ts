/**
 * Indexer for OrphanNote.
 *
 * Turns parsed notes into a resolved link graph (wikilinks, markdown links,
 * aliases, anchors) and classifies orphan notes: no-inbound, no-outbound,
 * isolated, alias-only mentions, and stubs. Pure and framework-free.
 */

import { parseNote } from "./parse.js";
import {
  DEFAULT_CONFIG,
  type Link,
  type Note,
  type OrphanKind,
  type OrphanReport,
  type OrphanRules,
  type ResolvedLink,
  type VaultAdapter,
  type VaultFile,
} from "./types.js";

/* ------------------------------------------------------------------ */
/* Public shapes                                                       */
/* ------------------------------------------------------------------ */

export interface IndexOptions {
  /** Orphan rule overrides (merged over the defaults). */
  rules?: Partial<OrphanRules>;
  /** Predicate to skip files (e.g. ignore globs from config). */
  isIgnored?: (path: string) => boolean;
}

/** A non-markdown (code) file kept in the index, with stat bookkeeping. */
export interface CodeFile {
  /** Vault-relative path. */
  path: string;
  /** Full file contents. */
  content: string;
  /** mtime in ms since epoch, when the adapter/stat function provided it. */
  mtimeMs?: number;
  /** Size in bytes (UTF-8). */
  sizeBytes: number;
}

/** A fully resolved vault graph. */
export interface VaultIndex {
  /** Markdown notes keyed by vault path. */
  notes: Map<string, Note>;
  /** Non-markdown (code) files keyed by vault path, with stat bookkeeping. */
  code: Map<string, CodeFile>;
  /** Every link found in notes, with resolution results. */
  links: ResolvedLink[];
  /** Resolved inbound links per target path (self-links excluded). */
  inbound: Map<string, ResolvedLink[]>;
  /** Resolved outbound links per source path (self-links excluded). */
  outbound: Map<string, ResolvedLink[]>;
  /** Orphan classification, sorted by path. */
  orphans: OrphanReport[];
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/**
 * Raised when a vault cannot be indexed at all — e.g. the vault directory
 * does not exist. Carries the offending path so callers (CLI, web UI,
 * Obsidian plugin) can surface a clear, actionable message.
 */
export class VaultError extends Error {
  constructor(message: string, readonly vaultPath?: string) {
    super(message);
    this.name = "VaultError";
  }
}

/* ------------------------------------------------------------------ */
/* Path helpers                                                        */
/* ------------------------------------------------------------------ */

const MD_RE = /\.mdx?$/i;

function basenameNoExt(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? base : base.slice(0, dot);
}

function parentDir(path: string): string[] {
  return path.split("/").slice(0, -1);
}

/** Resolve a relative markdown target against the source note's directory. */
function resolveRelative(fromPath: string, target: string): string {
  const stack = parentDir(fromPath);
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

/** Pick the shortest (then lexicographically smallest) candidate path. */
function pick(candidates: string[] | undefined): string | null {
  if (!candidates || candidates.length === 0) return null;
  let best = candidates[0] as string;
  for (const c of candidates.slice(1)) {
    if (c.length < best.length || (c.length === best.length && c < best)) best = c;
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Link resolution                                                     */
/* ------------------------------------------------------------------ */

/**
 * Resolves raw links against the note graph using, in order:
 * exact vault path, basename (without extension), title, and aliases.
 * Collisions resolve to the shortest path.
 */
class LinkResolver {
  private byPath = new Map<string, string>();
  private byBasename = new Map<string, string[]>();
  private byName = new Map<string, string[]>();

  constructor(notes: Map<string, Note>) {
    for (const note of notes.values()) {
      this.byPath.set(note.path.toLowerCase(), note.path);
      const base = basenameNoExt(note.path).toLowerCase();
      pushUnique(this.byBasename, base, note.path);
      for (const name of [note.title, ...note.aliases]) {
        if (name.trim() !== "") pushUnique(this.byName, name.toLowerCase(), note.path);
      }
    }
  }

  resolve(link: Link, source: Note): ResolvedLink {
    const raw = link.target;
    const hash = raw.indexOf("#");
    const pathPart = hash === -1 ? raw : raw.slice(0, hash);
    const anchor = hash === -1 ? undefined : raw.slice(hash + 1) || undefined;

    // Internal anchor link like [[#heading]]: points at the source note.
    if (pathPart === "") {
      return { ...link, resolvedPath: source.path, anchor };
    }

    let candidate = pathPart;
    if (link.kind === "markdown") {
      try {
        candidate = decodeURIComponent(candidate);
      } catch {
        // Leave malformed escapes as-is.
      }
      const q = candidate.indexOf("?");
      if (q !== -1) candidate = candidate.slice(0, q);
      if (candidate.startsWith("/")) candidate = candidate.slice(1);
      candidate = resolveRelative(source.path, candidate);
      if (MD_RE.test(candidate)) candidate = candidate.slice(0, candidate.length - candidate.match(MD_RE)![0].length);
    }

    const resolvedPath =
      this.byPath.get(candidate.toLowerCase()) ??
      pick(this.byBasename.get(basenameNoExt(candidate).toLowerCase())) ??
      pick(this.byName.get(candidate.toLowerCase()));

    return { ...link, resolvedPath, anchor };
  }
}

function pushUnique(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else {
    map.set(key, [value]);
  }
}

/* ------------------------------------------------------------------ */
/* Orphan classification                                               */
/* ------------------------------------------------------------------ */

/**
 * Whether an inbound link *mentions* the note by its canonical name. A link
 * is canonical when its display text (alias if present, else the raw target)
 * matches the note's basename or title. Otherwise it counts as an alias-only
 * mention.
 */
function isCanonicalMention(link: ResolvedLink, note: Note): boolean {
  const hash = link.target.indexOf("#");
  const rawTarget = hash === -1 ? link.target : link.target.slice(0, hash);
  let display = link.alias ?? rawTarget;
  if (MD_RE.test(display)) display = display.slice(0, display.length - display.match(MD_RE)![0].length);
  const displayLower = display.trim().toLowerCase();
  if (displayLower === "") return false;
  if (displayLower === basenameNoExt(note.path).toLowerCase()) return true;
  if (displayLower === note.title.toLowerCase()) return true;
  return false;
}

function pushLink(map: Map<string, ResolvedLink[]>, key: string, link: ResolvedLink): void {
  const list = map.get(key);
  if (list) list.push(link);
  else map.set(key, [link]);
}

/**
 * Classify orphan notes from a note set and its resolved links. A note may
 * match several kinds at once (e.g. an isolated stub). Reports are sorted by
 * path.
 */
export function findOrphans(
  notes: Iterable<Note>,
  links: readonly ResolvedLink[],
  rules: Partial<OrphanRules> = {},
): OrphanReport[] {
  const r: OrphanRules = { ...DEFAULT_CONFIG.orphan, ...rules };

  const inbound = new Map<string, ResolvedLink[]>();
  const outbound = new Map<string, ResolvedLink[]>();
  for (const link of links) {
    const target = link.resolvedPath;
    if (target === null || target === link.source) continue;
    pushLink(inbound, target, link);
    pushLink(outbound, link.source, link);
  }

  const reports: OrphanReport[] = [];
  for (const note of notes) {
    const inb = inbound.get(note.path) ?? [];
    const outb = outbound.get(note.path) ?? [];
    const kinds: OrphanKind[] = [];
    if (r.noInbound && inb.length === 0) kinds.push("no-inbound");
    if (r.noOutbound && outb.length === 0) kinds.push("no-outbound");
    if (r.noInbound && r.noOutbound && inb.length === 0 && outb.length === 0) kinds.push("isolated");
    if (r.aliasOnly && inb.length > 0 && !inb.some((l) => isCanonicalMention(l, note))) {
      kinds.push("alias-only");
    }
    if (r.stubBytes > 0 && note.sizeBytes < r.stubBytes) kinds.push("stub");
    if (kinds.length > 0) {
      reports.push({
        path: note.path,
        kinds,
        inbound: inb.length,
        outbound: outb.length,
        sizeBytes: note.sizeBytes,
      });
    }
  }
  reports.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return reports;
}

/* ------------------------------------------------------------------ */
/* Index building                                                      */
/* ------------------------------------------------------------------ */

/**
 * Build a {@link VaultIndex} from in-memory files. Markdown files become
 * notes; everything else is kept as code content for later steps.
 */
export function index(files: readonly VaultFile[], options: IndexOptions = {}): VaultIndex {
  const notes = new Map<string, Note>();
  const code = new Map<string, CodeFile>();
  for (const file of files) {
    if (options.isIgnored?.(file.path)) continue;
    if (MD_RE.test(file.path)) {
      notes.set(file.path, parseNote(file.path, file.content, file.mtimeMs));
    } else {
      code.set(file.path, {
        path: file.path,
        content: file.content,
        mtimeMs: file.mtimeMs,
        sizeBytes: file.sizeBytes ?? new TextEncoder().encode(file.content).length,
      });
    }
  }

  const resolver = new LinkResolver(notes);
  const links: ResolvedLink[] = [];
  for (const note of notes.values()) {
    for (const link of note.links) {
      links.push(resolver.resolve(link, note));
    }
  }

  const inbound = new Map<string, ResolvedLink[]>();
  const outbound = new Map<string, ResolvedLink[]>();
  for (const link of links) {
    const target = link.resolvedPath;
    if (target === null || target === link.source) continue;
    pushLink(inbound, target, link);
    pushLink(outbound, link.source, link);
  }

  return {
    notes,
    code,
    links,
    inbound,
    outbound,
    orphans: findOrphans(notes.values(), links, options.rules),
  };
}

/** Build a {@link VaultIndex} by reading every listed file through an adapter. */
export async function indexVault(
  adapter: VaultAdapter,
  options: IndexOptions = {},
): Promise<VaultIndex> {
  const paths = await listVault(adapter);
  const files: VaultFile[] = [];
  for (const path of paths) {
    if (options.isIgnored?.(path)) continue;
    files.push({ path, content: await adapter.readFile(path) });
  }
  return index(files, options);
}

/**
 * List files through an adapter, translating a missing vault directory into a
 * clear {@link VaultError} instead of a raw ENOENT. Adapters that surface
 * their own "not found" errors (e.g. the CLI's FsVaultAdapter) pass through.
 */
/**
 * List files through an adapter, translating a missing vault directory into a
 * clear {@link VaultError} instead of a raw ENOENT. Adapters that surface
 * their own "not found" errors (e.g. the CLI's FsVaultAdapter) pass through.
 * Exported so the incremental indexer (cache.ts) shares the same behavior.
 */
export async function listVault(adapter: VaultAdapter): Promise<string[]> {
  try {
    return await adapter.listFiles();
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) {
      const where = "root" in adapter ? String((adapter as { root: string }).root) : undefined;
      throw new VaultError(
        `vault directory not found: ${where ?? "unknown path"}` +
          ` — check the --vault path (or vault folder) and try again`,
        where,
      );
    }
    throw err;
  }
}