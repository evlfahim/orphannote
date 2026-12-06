import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  entryMatches,
  index,
  indexVaultIncremental,
  parseSnapshot,
  snapshotFromIndex,
  type CacheSnapshot,
  type VaultAdapter,
  type VaultFile,
} from "../src/index.js";

/* ------------------------------------------------------------------ */
/* In-memory adapter with mutable stat                                 */
/* ------------------------------------------------------------------ */

interface MemFile {
  content: string;
  mtimeMs: number;
}

class MemAdapter implements VaultAdapter {
  files = new Map<string, MemFile>();
  reads = 0;

  constructor(files: Record<string, string>) {
    let t = 1000;
    for (const [p, content] of Object.entries(files)) {
      this.files.set(p, { content, mtimeMs: t++ });
    }
  }

  /** Simulate an edit: new content, bumped mtime. */
  edit(p: string, content: string): void {
    this.files.set(p, { content, mtimeMs: Date.now() + Math.random() * 1000 });
  }

  remove(p: string): void {
    this.files.delete(p);
  }

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()].sort();
  }

  async readFile(p: string): Promise<string> {
    this.reads++;
    return this.files.get(p)?.content ?? "";
  }

  async writeFile(p: string, content: string): Promise<void> {
    this.files.set(p, { content, mtimeMs: Date.now() });
  }

  async resolvePath(): Promise<string | null> {
    return null;
  }

  async exists(p: string): Promise<boolean> {
    return this.files.has(p);
  }

  statFn = async (p: string) => {
    const f = this.files.get(p);
    return f ? { mtimeMs: f.mtimeMs, sizeBytes: Buffer.byteLength(f.content) } : {};
  };
}

function fixtureVault(): Record<string, string> {
  return {
    "notes/alpha.md": "---\ntitle: Alpha\n---\n\nAlpha links to [[beta]].\n",
    "notes/beta.md": "Beta links to [[alpha]].\n",
    "notes/gamma.md": "Gamma is isolated.\n",
    "code/chunk.ts": "export function parseChunk() {}\n",
  };
}

/* ------------------------------------------------------------------ */
/* entryMatches                                                        */
/* ------------------------------------------------------------------ */

describe("entryMatches", () => {
  it("is false for a missing entry", () => {
    expect(entryMatches(undefined, { mtimeMs: 1 })).toBe(false);
  });

  it("compares mtimes when both sides have them", () => {
    expect(entryMatches({ mtimeMs: 5 }, { mtimeMs: 5 })).toBe(true);
    expect(entryMatches({ mtimeMs: 5 }, { mtimeMs: 6 })).toBe(false);
  });

  it("falls back to size when mtime is missing on one side", () => {
    expect(entryMatches({ sizeBytes: 10 }, { sizeBytes: 10 })).toBe(true);
    expect(entryMatches({ sizeBytes: 10 }, { sizeBytes: 11 })).toBe(false);
  });

  it("treats fully unknown stats as changed", () => {
    expect(entryMatches({ mtimeMs: 5 }, {})).toBe(false);
    expect(entryMatches({}, {})).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* indexVaultIncremental                                               */
/* ------------------------------------------------------------------ */

describe("indexVaultIncremental", () => {
  it("reads everything on the first pass and nothing on an unchanged second pass", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });
    expect(first.read.sort()).toEqual(Object.keys(fixtureVault()).sort());
    expect(first.reused).toEqual([]);
    expect(first.removed).toEqual([]);
    expect(first.index.notes.size).toBe(3);
    expect(first.index.code.size).toBe(1);

    const readsAfterFirst = adapter.reads;
    const second = await indexVaultIncremental(adapter, first.index, { stat: adapter.statFn });
    expect(second.read).toEqual([]);
    expect(second.reused.sort()).toEqual(Object.keys(fixtureVault()).sort());
    expect(adapter.reads).toBe(readsAfterFirst); // no extra reads
    // The rebuilt index is equivalent to the first one.
    expect(second.index.orphans).toEqual(first.index.orphans);
  });

  it("re-reads only the edited file and updates the graph", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });

    // Make gamma link to alpha: gamma stops being fully isolated.
    adapter.edit("notes/gamma.md", "Gamma links to [[alpha]].\n");

    const second = await indexVaultIncremental(adapter, first.index, { stat: adapter.statFn });
    expect(second.read).toEqual(["notes/gamma.md"]);
    expect(second.reused).toContain("notes/alpha.md");
    expect(second.reused).toContain("notes/beta.md");
    expect(second.reused).toContain("code/chunk.ts");

    const gamma = second.index.orphans.find((o) => o.path === "notes/gamma.md");
    // gamma now links out and is linked to by alpha, but nothing links to it
    // by canonical title yet -> still a stub, still no-inbound.
    expect(gamma?.kinds).toEqual(["no-inbound", "stub"]);
    expect(gamma?.inbound).toBe(0);
    expect(gamma?.outbound).toBe(1);
  });

  it("reports removed files", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });

    adapter.remove("notes/gamma.md");
    const second = await indexVaultIncremental(adapter, first.index, { stat: adapter.statFn });
    expect(second.removed).toEqual(["notes/gamma.md"]);
    expect(second.index.notes.has("notes/gamma.md")).toBe(false);
  });

  it("reuses unchanged code files across a persisted snapshot round-trip", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });

    // Simulate a CLI restart: persist the snapshot, reload it, rebuild the
    // previous index from it (as the CLI's indexFromSnapshot does), then
    // reindex. Unchanged files — including code files — must be reused.
    const snap = snapshotFromIndex(first.index);
    const reloaded = parseSnapshot(JSON.parse(JSON.stringify(snap)));
    expect(reloaded).toEqual(snap);

    const files: VaultFile[] = [];
    for (const [p, entry] of Object.entries(reloaded!.files)) {
      files.push({ path: p, content: await adapter.readFile(p), mtimeMs: entry.mtimeMs, sizeBytes: entry.sizeBytes });
    }
    const previous = index(files);

    const readsAfterFirst = adapter.reads;
    const second = await indexVaultIncremental(adapter, previous, { stat: adapter.statFn });
    expect(second.read).toEqual([]);
    expect(second.reused.sort()).toEqual(Object.keys(fixtureVault()).sort());
    expect(second.reused).toContain("code/chunk.ts");
    expect(adapter.reads).toBe(readsAfterFirst); // no extra reads
    expect(second.index.orphans).toEqual(first.index.orphans);
  });

  it("re-reads a code file whose mtime changed", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });

    adapter.edit("code/chunk.ts", "export function parseChunk() {}\n// edited\n");
    const second = await indexVaultIncremental(adapter, first.index, { stat: adapter.statFn });
    expect(second.read).toEqual(["code/chunk.ts"]);
    expect(second.reused).toContain("notes/alpha.md");
    expect(second.index.code.get("code/chunk.ts")?.content).toContain("// edited");
  });

  it("works without a stat function (full re-read every pass)", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const first = await indexVaultIncremental(adapter, null);
    const second = await indexVaultIncremental(adapter, first.index);
    expect(second.read.sort()).toEqual(Object.keys(fixtureVault()).sort());
    expect(second.reused).toEqual([]);
  });

  it("honors isIgnored on both passes", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const opts = { stat: adapter.statFn, isIgnored: (p: string) => p.startsWith("code/") };
    const first = await indexVaultIncremental(adapter, null, opts);
    expect(first.index.code.size).toBe(0);
    expect(first.read).not.toContain("code/chunk.ts");
    const second = await indexVaultIncremental(adapter, first.index, opts);
    expect(second.read).toEqual([]);
    expect(second.reused).not.toContain("code/chunk.ts");
  });

  it("produces the same index as a full index() pass", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const files: VaultFile[] = [];
    for (const [p, f] of adapter.files) files.push({ path: p, content: f.content, mtimeMs: f.mtimeMs });
    const full = index(files);

    const inc = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });
    expect(inc.index.orphans).toEqual(full.orphans);
    expect([...inc.index.notes.keys()].sort()).toEqual([...full.notes.keys()].sort());
  });
});

/* ------------------------------------------------------------------ */
/* Snapshot serialization                                              */
/* ------------------------------------------------------------------ */

describe("snapshot serialization", () => {
  it("round-trips through parseSnapshot", async () => {
    const adapter = new MemAdapter(fixtureVault());
    const { index: idx } = await indexVaultIncremental(adapter, null, { stat: adapter.statFn });
    const snap = snapshotFromIndex(idx);
    expect(snap.version).toBe(1);
    // Notes and code files both carry their real mtime/size bookkeeping.
    expect(Object.keys(snap.files).sort()).toEqual(Object.keys(fixtureVault()).sort());
    expect(snap.files["notes/alpha.md"]!.mtimeMs).toBeTypeOf("number");
    expect(snap.files["code/chunk.ts"]!.mtimeMs).toBeTypeOf("number");
    expect(snap.files["code/chunk.ts"]!.sizeBytes).toBeGreaterThan(0);

    const parsed = parseSnapshot(JSON.parse(JSON.stringify(snap)));
    expect(parsed).toEqual(snap);
  });

  it("rejects malformed snapshots", () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot("nope")).toBeNull();
    expect(parseSnapshot({ version: 2, files: {} })).toBeNull();
    expect(parseSnapshot({ version: 1 })).toBeNull();
    expect(parseSnapshot({ version: 1, files: { "a.md": 5 } })).toBeNull();
    // Entries with neither mtime nor size are dropped.
    expect(parseSnapshot({ version: 1, files: { "a.md": {} } })).toEqual({ version: 1, files: {} });
  });
});

/* ------------------------------------------------------------------ */
/* Real filesystem temp vault (cleaned up)                             */
/* ------------------------------------------------------------------ */

describe("incremental reindex on a real temp vault", () => {
  it("reuses unchanged files after an edit", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "orphanote-cache-"));
    try {
      await mkdir(path.join(dir, "notes"), { recursive: true });
      await writeFile(path.join(dir, "notes", "a.md"), "A links to [[b]].\n", "utf8");
      await writeFile(path.join(dir, "notes", "b.md"), "B is plain.\n", "utf8");

      const { stat } = await import("node:fs/promises");
      const statFn = async (rel: string) => {
        try {
          const s = await stat(path.join(dir, rel));
          return { mtimeMs: s.mtimeMs, sizeBytes: s.size };
        } catch {
          return {};
        }
      };

      const adapter: VaultAdapter = {
        listFiles: async () => {
          const { readdir } = await import("node:fs/promises");
          const out: string[] = [];
          for (const e of await readdir(path.join(dir, "notes"))) out.push(`notes/${e}`);
          return out.sort();
        },
        readFile: async (rel) => (await import("node:fs/promises")).readFile(path.join(dir, rel), "utf8"),
        writeFile: async () => {},
        resolvePath: async () => null,
        exists: async () => true,
      };

      const first = await indexVaultIncremental(adapter, null, { stat: statFn });
      expect(first.read.sort()).toEqual(["notes/a.md", "notes/b.md"]);

      await writeFile(path.join(dir, "notes", "b.md"), "B now links to [[a]].\n", "utf8");
      // Force a distinct mtime so the change is detectable even on coarse clocks.
      const { utimes } = await import("node:fs/promises");
      await utimes(path.join(dir, "notes", "b.md"), new Date(2_000_000_000_000), new Date(2_000_000_000_000));
      const second = await indexVaultIncremental(adapter, first.index, { stat: statFn });
      expect(second.read).toEqual(["notes/b.md"]);
      expect(second.reused).toEqual(["notes/a.md"]);
      // After the edit both notes link to each other, but both are tiny
      // (< 200 bytes) so each is flagged as a stub.
      expect(second.index.orphans.map((o) => o.path)).toEqual(["notes/a.md", "notes/b.md"]);
      for (const o of second.index.orphans) expect(o.kinds).toEqual(["stub"]);
      expect((second.index.outbound.get("notes/b.md") ?? []).length).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/** Type-only check that the snapshot shape is what the CLI persists. */
export type _Snapshot = CacheSnapshot;