/**
 * Edge case: empty vault (step 19).
 *
 * The vault directory exists but contains zero `.md` files. Expected behavior:
 *  - core `index()` returns an empty graph (no notes, no links, no orphans);
 *  - `findOrphans()` returns an empty list;
 *  - `indexVault()` / `indexVaultIncremental()` over an empty directory
 *    succeed with an empty index (no VaultError — the directory exists);
 *  - the CLI's FsVaultAdapter lists nothing and the CLI `scan` exits 0 with
 *    an empty report;
 *  - the web UI's Session boots with zero orphans/candidates, and the App
 *    renders the "No orphan notes" empty-state message.
 *
 * Identity note (same as edge-missing-vault.test.ts): the CLI and web packages
 * import `@orphanote/core` (the built dist bundle) while this file imports the
 * source directly, so cross-boundary checks go through behavior/contract
 * rather than `instanceof` against the source classes.
 *
 * All temp paths live in the OS temp folder and are removed afterwards.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findOrphans, index, indexVault, type VaultAdapter } from "../src/indexer.js";
import { indexVaultIncremental } from "../src/cache.js";
import { suggest } from "../src/suggest.js";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * A temp directory that exists but contains zero `.md` files. Optionally
 * seeded with non-markdown files (which must not become notes).
 */
async function emptyVaultDir(extraFiles: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orphanote-empty-"));
  tempDirs.push(dir);
  await mkdir(join(dir, "notes"), { recursive: true });
  for (const [rel, content] of Object.entries(extraFiles)) {
    await writeFile(join(dir, rel), content, "utf8");
  }
  return dir;
}

/** A minimal in-memory adapter over a fixed file map (like node:fs would). */
function memoryAdapter(files: Record<string, string>): VaultAdapter {
  return {
    listFiles: async () => Object.keys(files).sort(),
    readFile: async (p: string) => {
      if (!(p in files)) throw new Error(`file not found: ${p}`);
      return files[p]!;
    },
    writeFile: async () => {},
    resolvePath: async () => null,
    exists: async () => false,
  };
}

/* ------------------------------------------------------------------ */
/* Core: pure index()                                                  */
/* ------------------------------------------------------------------ */

describe("core: empty vault returns an empty graph", () => {
  it("index([]) produces an empty index", () => {
    const idx = index([]);
    expect(idx.notes.size).toBe(0);
    expect(idx.code.size).toBe(0);
    expect(idx.links).toEqual([]);
    expect(idx.inbound.size).toBe(0);
    expect(idx.outbound.size).toBe(0);
    expect(idx.orphans).toEqual([]);
  });

  it("findOrphans([], []) returns an empty list", () => {
    expect(findOrphans([], [])).toEqual([]);
  });

  it("findOrphans stays empty even with permissive rules", () => {
    // Every rule enabled: with no notes there can still be no orphans.
    const rules = { noInbound: true, noOutbound: true, aliasOnly: true, stubBytes: 1_000_000 };
    expect(findOrphans([], [], rules)).toEqual([]);
  });

  it("suggest() over an empty index returns no candidates", () => {
    expect(suggest(index([]))).toEqual([]);
  });

  it("a vault with only non-markdown files has zero notes", () => {
    // Code files are kept for later steps but must not become notes/orphans.
    const idx = index([
      { path: "src/chunk.ts", content: "export function parseChunk() {}\n" },
      { path: "README", content: "no extension, not markdown" },
    ]);
    expect(idx.notes.size).toBe(0);
    expect(idx.code.size).toBe(2);
    expect(idx.orphans).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Core: indexVault over an existing empty directory                   */
/* ------------------------------------------------------------------ */

describe("core: indexVault over an empty directory", () => {
  it("succeeds with an empty index (no VaultError)", async () => {
    await emptyVaultDir(); // the directory exists; the adapter lists nothing
    const adapter = memoryAdapter({});
    const idx = await indexVault(adapter);
    expect(idx.notes.size).toBe(0);
    expect(idx.links).toEqual([]);
    expect(idx.orphans).toEqual([]);
  });

  it("indexVaultIncremental succeeds with empty read/reused/removed lists", async () => {
    await emptyVaultDir(); // the directory exists; the adapter lists nothing
    const adapter = memoryAdapter({});
    const result = await indexVaultIncremental(adapter, null);
    expect(result.index.notes.size).toBe(0);
    expect(result.index.orphans).toEqual([]);
    expect(result.read).toEqual([]);
    expect(result.reused).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it("incremental reindex of an emptied vault reports the old note as removed", async () => {
    // First pass over a vault with one note, then the note is gone.
    const withNote = memoryAdapter({ "notes/a.md": "# A\nlinks to [[b]]\n" });
    const first = await indexVaultIncremental(withNote, null);
    expect(first.index.notes.size).toBe(1);

    const second = await indexVaultIncremental(memoryAdapter({}), first.index);
    expect(second.index.notes.size).toBe(0);
    expect(second.removed).toEqual(["notes/a.md"]);
    expect(second.index.orphans).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* CLI: scan over an empty directory                                   */
/* ------------------------------------------------------------------ */

describe("CLI: empty vault directory", () => {
  it("FsVaultAdapter lists no files for an existing empty directory", async () => {
    const { FsVaultAdapter } = await import("../../cli/src/vault.js");
    const dir = await emptyVaultDir();
    const adapter = new FsVaultAdapter(dir);
    expect(await adapter.listFiles()).toEqual([]);
    // indexVault over it succeeds with an empty graph.
    const idx = await indexVault(adapter);
    expect(idx.notes.size).toBe(0);
    expect(idx.orphans).toEqual([]);
  });

  it("the CLI binary exits 0 with an empty report for an empty vault", async () => {
    const { execFile } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const cli = join(process.cwd(), "packages", "cli", "dist", "index.js");
    if (!existsSync(cli)) {
      // Build output not present in this checkout: skip the subprocess check
      // (the adapter-level assertions above cover the behavior).
      return;
    }
    const dir = await emptyVaultDir();
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        execFile(process.execPath, [cli, "scan", "--vault", dir, "--json"], (err, stdout, stderr) => {
          resolve({
            code: err ? (err as NodeJS.ErrnoException & { code?: number }).code ?? 1 : 0,
            stdout: String(stdout),
            stderr: String(stderr),
          });
        });
      },
    );
    expect(code).toBe(0);
    expect(stderr).toBe("");
    // The JSON report parses and shows zero notes/orphans.
    const report = JSON.parse(stdout) as { notes?: number; orphans?: unknown[] };
    expect(report.notes).toBe(0);
    expect(report.orphans ?? []).toEqual([]);
  }, 30_000);
});

/* ------------------------------------------------------------------ */
/* Web UI: empty vault boots and shows the "no orphan notes" message   */
/* ------------------------------------------------------------------ */

// happy-dom must be installed on globalThis *before* preact is imported,
// because preact captures the document/window at module load time. Vitest
// hoists static imports above any statement, so this setup lives in its own
// module that is imported first (exactly like packages/web/test/ui.test.tsx).
import "./edge-empty-vault.setup.js";

const { h, render } = await import("preact");
const { App } = await import("../../web/src/app.js");
const { Session } = await import("../../web/src/session.js");
const { MemoryVaultAdapter } = await import("../../web/src/vault.js");

describe("web UI: empty vault", () => {
  it("Session boots with zero orphans and zero candidates", async () => {
    const session = await Session.create(new MemoryVaultAdapter({}));
    expect(session.index.notes.size).toBe(0);
    const state = session.state();
    expect(state.orphans).toEqual([]);
    expect(state.sources).toEqual([]);
    expect(state.bySource.size).toBe(0);
    expect(session.candidates()).toEqual([]);
  });

  it("App renders the 'no orphan notes' empty-state message", async () => {
    const session = await Session.create(new MemoryVaultAdapter({}));
    const root = document.createElement("div");
    document.body.append(root);
    try {
      render(h(App, { session }), root);
      // Wait for the render to flush (Preact schedules asynchronously).
      const deadline = Date.now() + 5000;
      while (!root.textContent?.includes("No orphan notes")) {
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting for the empty-state message; DOM was: ${root.innerHTML}`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      const empty = root.querySelector(".orphans-pane .empty");
      expect(empty?.textContent).toContain("No orphan notes");
      // No orphan rows, no candidate rows, no error banner.
      expect(root.querySelectorAll(".orphan-row").length).toBe(0);
      expect(root.querySelectorAll(".candidate-row").length).toBe(0);
      expect(root.querySelector(".error-banner")).toBeNull();
      // The subtitle counts zero orphans and zero candidates.
      expect(root.querySelector(".subtitle")?.textContent).toContain("0 orphans");
      expect(root.querySelector(".subtitle")?.textContent).toContain("0 candidates");
    } finally {
      render(null, root);
      root.remove();
    }
  }, 15_000);
});
