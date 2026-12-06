/**
 * Persistent mtime cache for the OrphanNote CLI.
 *
 * Stored as JSON under `<vault>/.orphanote/cache.json`. Lets `scan` and
 * `watch` skip re-reading files whose mtime/size did not change since the
 * previous pass.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  parseSnapshot,
  snapshotFromIndex,
  type CacheSnapshot,
  type FileStat,
  type StatFn,
  type VaultIndex,
} from "@orphanote/core";
import { stat } from "node:fs/promises";

export function cachePath(vault: string): string {
  return path.join(vault, ".orphanote", "cache.json");
}

/** Load the cache from disk; returns null when missing or malformed. */
export async function loadCache(vault: string): Promise<CacheSnapshot | null> {
  try {
    const raw = await readFile(cachePath(vault), "utf8");
    return parseSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Persist a cache snapshot built from an index. */
export async function saveCache(vault: string, idx: VaultIndex): Promise<void> {
  const target = cachePath(vault);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(snapshotFromIndex(idx), null, 2) + "\n", "utf8");
}

/** node:fs stat function for the incremental indexer. Missing files stat as changed. */
export function fsStatFn(root: string): StatFn {
  return async (rel: string): Promise<FileStat> => {
    try {
      const s = await stat(path.join(root, rel));
      return { mtimeMs: s.mtimeMs, sizeBytes: s.size };
    } catch {
      return {};
    }
  };
}