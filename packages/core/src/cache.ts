/**
 * Incremental reindex cache for OrphanNote.
 *
 * Keeps a per-file mtime/size snapshot so a reindex can skip reading files
 * that have not changed since the last pass. Pure and framework-free: the
 * caller supplies the stat function (Node fs, Obsidian TFile, in-memory map).
 */

import type { CodeFile } from "./indexer.js";
import { index, listVault, type IndexOptions, type VaultIndex } from "./indexer.js";
import type { Note, VaultAdapter, VaultFile } from "./types.js";

/* ------------------------------------------------------------------ */
/* Cache shape                                                         */
/* ------------------------------------------------------------------ */

/** What we know about one file at the time it was last indexed. */
export interface CacheEntry {
  /** mtime in ms since epoch, when the adapter can provide it. */
  mtimeMs?: number;
  /** Size in bytes (UTF-8), when the adapter can provide it. */
  sizeBytes?: number;
}

/** A serializable snapshot of the cache (persisted as JSON by the CLI). */
export interface CacheSnapshot {
  /** Schema version, bumped when the entry shape changes. */
  version: 1;
  /** Files keyed by vault-relative path. */
  files: Record<string, CacheEntry>;
}

/** A file stat as seen by the cache (adapter-agnostic). */
export interface FileStat {
  mtimeMs?: number;
  sizeBytes?: number;
}

/** Stat function the incremental indexer calls per listed path. */
export type StatFn = (path: string) => Promise<FileStat>;

/* ------------------------------------------------------------------ */
/* Change detection                                                    */
/* ------------------------------------------------------------------ */

/**
 * Whether a cached entry still matches the current stat. When neither side
 * has an mtime we fall back to size; when both are missing we treat the file
 * as changed (safe default: re-read it).
 *
 * Note: the caller is responsible for storing the stat it passes here (see
 * {@link indexVaultIncremental}), so a later pass compares like with like.
 */
export function entryMatches(entry: CacheEntry | undefined, stat: FileStat): boolean {
  if (!entry) return false;
  if (entry.mtimeMs !== undefined && stat.mtimeMs !== undefined) {
    return entry.mtimeMs === stat.mtimeMs;
  }
  if (entry.sizeBytes !== undefined && stat.sizeBytes !== undefined) {
    return entry.sizeBytes === stat.sizeBytes;
  }
  return false;
}

/**
 * Whether a file may be reused from the previous pass. Reuse requires the
 * previous pass to have recorded a stat for the file *and* the current stat
 * to match it. Files without recorded stats are always re-read, which keeps
 * adapters that cannot stat (or forget to pass `stat`) correct.
 */
export function canReuse(entry: CacheEntry | undefined, stat: FileStat): boolean {
  if (!entry) return false;
  if (entry.mtimeMs === undefined && entry.sizeBytes === undefined) return false;
  return entryMatches(entry, stat);
}

/* ------------------------------------------------------------------ */
/* Incremental indexer                                                 */
/* ------------------------------------------------------------------ */

export interface IncrementalIndexOptions extends IndexOptions {
  /**
   * Stat function used to detect changes. When omitted, every listed file is
   * read (a full index).
   */
  stat?: StatFn;
}

/** Result of an incremental reindex: the index plus what actually changed. */
export interface IncrementalResult {
  /** The freshly built index. */
  index: VaultIndex;
  /** Paths whose contents were (re)read this pass. */
  read: string[];
  /** Paths reused from the cache (stat unchanged). */
  reused: string[];
  /** Paths present in the previous cache but no longer listed. */
  removed: string[];
}

/**
 * Build a {@link VaultIndex}, re-reading only files whose stat changed since
 * the previous pass. Notes are re-parsed from cached raw content when only
 * the stat bookkeeping needs refreshing; link resolution and orphan
 * classification always run over the full note set (they are cheap and
 * graph-wide).
 */
export async function indexVaultIncremental(
  adapter: VaultAdapter,
  previous: VaultIndex | null,
  options: IncrementalIndexOptions = {},
): Promise<IncrementalResult> {
  const paths = await listVault(adapter);
  const listed = new Set(paths);

  // Reuse parsed notes for unchanged files from the previous pass.
  const cachedNotes = new Map<string, Note>();
  for (const note of previous?.notes.values() ?? []) cachedNotes.set(note.path, note);
  // Code files: keep content *and* stat bookkeeping so unchanged code files
  // are reused instead of always re-read.
  const cachedCode = new Map<string, CodeFile>();
  for (const codeFile of previous?.code.values() ?? []) cachedCode.set(codeFile.path, codeFile);

  const files: VaultFile[] = [];
  const read: string[] = [];
  const reused: string[] = [];

  for (const path of paths) {
    if (options.isIgnored?.(path)) continue;
    const stat = options.stat ? await options.stat(path) : {};
    const cached = cachedNotes.get(path) ?? cachedCode.get(path);
    if (cached && canReuse({ mtimeMs: cached.mtimeMs, sizeBytes: cached.sizeBytes }, stat)) {
      files.push({
        path,
        content: "raw" in cached ? cached.raw : cached.content,
        mtimeMs: stat.mtimeMs ?? cached.mtimeMs,
        sizeBytes: stat.sizeBytes ?? cached.sizeBytes,
      });
      reused.push(path);
    } else {
      const content = await adapter.readFile(path);
      files.push({ path, content, mtimeMs: stat.mtimeMs, sizeBytes: stat.sizeBytes });
      read.push(path);
    }
  }

  const removed = previous
    ? [...previous.notes.keys(), ...previous.code.keys()].filter((p) => !listed.has(p))
    : [];

  return { index: index(files, options), read, reused, removed };
}

/* ------------------------------------------------------------------ */
/* Snapshot serialization                                              */
/* ------------------------------------------------------------------ */

/** Build a {@link CacheSnapshot} from a freshly built index. */
export function snapshotFromIndex(idx: VaultIndex): CacheSnapshot {
  const files: Record<string, CacheEntry> = {};
  for (const note of idx.notes.values()) {
    files[note.path] = { mtimeMs: note.mtimeMs, sizeBytes: note.sizeBytes };
  }
  for (const codeFile of idx.code.values()) {
    files[codeFile.path] = { mtimeMs: codeFile.mtimeMs, sizeBytes: codeFile.sizeBytes };
  }
  return { version: 1, files };
}

/**
 * Validate a parsed snapshot. Returns null when the shape is unusable (the
 * caller should fall back to a full index).
 */
export function parseSnapshot(raw: unknown): CacheSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (typeof obj.files !== "object" || obj.files === null) return null;
  const files: Record<string, CacheEntry> = {};
  for (const [path, entry] of Object.entries(obj.files as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) return null;
    const e = entry as Record<string, unknown>;
    const mtimeMs = typeof e.mtimeMs === "number" ? e.mtimeMs : undefined;
    const sizeBytes = typeof e.sizeBytes === "number" ? e.sizeBytes : undefined;
    if (mtimeMs === undefined && sizeBytes === undefined) continue;
    files[path] = { mtimeMs, sizeBytes };
  }
  return { version: 1, files };
}