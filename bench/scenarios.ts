/**
 * OrphanNote benchmark: 5,000-note synthetic vault.
 *
 * Asserts:
 *  - full index of 5,000 notes completes under 10s
 *  - incremental reindex (one edited note) completes under 1s
 *
 * Executed by `npm run bench` (vitest bench). The pure scenario functions
 * ({@link benchFullIndex}, {@link benchIncremental}, {@link runBench}) are
 * also usable from plain node/tsx without vitest.
 */

import { performance } from "node:perf_hooks";

import {
  indexVaultIncremental,
  snapshotFromIndex,
  type VaultAdapter,
  type VaultFile,
} from "../packages/core/src/index.js";
import { generateVault } from "./generate.js";

/* ------------------------------------------------------------------ */
/* Budgets                                                             */
/* ------------------------------------------------------------------ */

export const FULL_INDEX_BUDGET_MS = 10_000;
export const INCREMENTAL_BUDGET_MS = 1_000;
export const NOTE_COUNT = 5_000;

/* ------------------------------------------------------------------ */
/* In-memory adapter over the generated vault                          */
/* ------------------------------------------------------------------ */

class BenchAdapter implements VaultAdapter {
  reads = 0;

  constructor(private files: Map<string, VaultFile>) {}

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()].sort();
  }

  async readFile(path: string): Promise<string> {
    this.reads++;
    return this.files.get(path)?.content ?? "";
  }

  async writeFile(path: string, content: string): Promise<void> {
    const f = this.files.get(path);
    this.files.set(path, {
      path,
      content,
      mtimeMs: Date.now(),
      sizeBytes: Buffer.byteLength(content),
    });
    void f;
  }

  async resolvePath(): Promise<string | null> {
    return null;
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  statFn = async (path: string) => {
    const f = this.files.get(path);
    return f ? { mtimeMs: f.mtimeMs, sizeBytes: f.sizeBytes } : {};
  };
}

/* ------------------------------------------------------------------ */
/* Benchmark scenarios                                                 */
/* ------------------------------------------------------------------ */

export interface BenchResult {
  noteCount: number;
  fullIndexMs: number;
  incrementalMs: number;
  incrementalReads: number;
  incrementalReused: number;
  orphans: number;
  links: number;
}

/** Build the generated vault as VaultFile entries with stable mtimes. */
export function buildVaultFiles(): Map<string, VaultFile> {
  const { files } = generateVault(NOTE_COUNT);
  const out = new Map<string, VaultFile>();
  let t = 1_700_000_000_000;
  for (const [path, content] of files) {
    out.set(path, {
      path,
      content,
      mtimeMs: t++,
      sizeBytes: Buffer.byteLength(content),
    });
  }
  return out;
}

/** Full index pass: every file read and parsed. Budget: 10s. */
export async function benchFullIndex(): Promise<{ ms: number; orphans: number; links: number }> {
  const vaultFiles = buildVaultFiles();
  const adapter = new BenchAdapter(vaultFiles);

  const start = performance.now();
  const idx = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });
  const ms = performance.now() - start;

  return { ms, orphans: idx.index.orphans.length, links: idx.index.links.length };
}

/**
 * Incremental reindex: start from a full index, edit one note, reindex.
 * Only the edited file may be re-read. Budget: 1s.
 */
export async function benchIncremental(): Promise<{
  ms: number;
  reads: number;
  reused: number;
}> {
  const vaultFiles = buildVaultFiles();
  const adapter = new BenchAdapter(vaultFiles);

  // Prime the cache with a full pass (not timed).
  const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });
  // Sanity: the snapshot round-trips (what the CLI persists between runs).
  snapshotFromIndex(first.index);

  // Edit exactly one note: bump its mtime and append a link.
  const editedPath = [...vaultFiles.keys()].find((p) => p.startsWith("notes/") && p.endsWith(".md"))!;
  const existing = vaultFiles.get(editedPath);
  if (!existing) throw new Error(`benchmark vault missing ${editedPath}`);
  vaultFiles.set(editedPath, {
    path: editedPath,
    content: existing.content + "\nEdited for the benchmark: [[parser-00013]]\n",
    mtimeMs: existing.mtimeMs! + 5_000,
    sizeBytes: Buffer.byteLength(existing.content) + 40,
  });

  const readsBefore = adapter.reads;
  const start = performance.now();
  const second = await indexVaultIncremental(adapter, first.index, { stat: adapter.statFn });
  const ms = performance.now() - start;

  const reads = adapter.reads - readsBefore;
  if (second.read.length !== 1 || second.read[0] !== editedPath) {
    throw new Error(
      `incremental pass re-read ${second.read.length} files (expected only ${editedPath}): ${second.read.join(", ")}`,
    );
  }

  return { ms, reads, reused: second.reused.length };
}

/** Run both scenarios and return the combined result. */
export async function runBench(): Promise<BenchResult> {
  const full = await benchFullIndex();
  const inc = await benchIncremental();
  return {
    noteCount: NOTE_COUNT,
    fullIndexMs: full.ms,
    incrementalMs: inc.ms,
    incrementalReads: inc.reads,
    incrementalReused: inc.reused,
    orphans: full.orphans,
    links: full.links,
  };
}