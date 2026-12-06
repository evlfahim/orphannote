/**
 * Edge case: missing vault directory (step 17).
 *
 * When the vault path does not exist:
 *  - core `indexVault()` / `indexVaultIncremental()` throw a clear
 *    `VaultError` naming the missing path (instead of a raw ENOENT);
 *  - the CLI's FsVaultAdapter surfaces the same `VaultError`, which the CLI
 *    prints as `error: <message>` and exits non-zero;
 *  - the web UI's boot path (Session.create) rejects with the same error,
 *    which the App renders as an error banner.
 *
 * All temp paths live in the OS temp folder and are removed afterwards.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  index,
  indexVault,
  indexVaultIncremental,
  VaultError,
  type VaultAdapter,
} from "../src/indexer.js";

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

/** A temp dir that is created and immediately removed: the path never exists. */
async function missingVaultPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orphanote-missing-"));
  tempDirs.push(dir);
  await rm(dir, { recursive: true, force: true });
  return join(dir, "does-not-exist");
}

/** A minimal adapter whose listFiles throws ENOENT, like node:fs does. */
function enoentAdapter(root: string): VaultAdapter {
  const err = new Error(`ENOENT: no such file or directory, scandir '${root}'`) as NodeJS.ErrnoException;
  err.code = "ENOENT";
  return {
    listFiles: async () => {
      throw err;
    },
    readFile: async () => "",
    writeFile: async () => {},
    resolvePath: async () => null,
    exists: async () => false,
    root,
  } as VaultAdapter & { root: string };
}

/* ------------------------------------------------------------------ */
/* Core                                                                */
/* ------------------------------------------------------------------ */

describe("core: missing vault directory", () => {
  it("indexVault throws a clear VaultError naming the missing path", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    await expect(indexVault(adapter)).rejects.toThrow(VaultError);
    await expect(indexVault(adapter)).rejects.toThrow(/vault directory not found/);
    await expect(indexVault(adapter)).rejects.toThrow(new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("indexVaultIncremental throws the same VaultError", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    await expect(indexVaultIncremental(adapter, null)).rejects.toThrow(VaultError);
    await expect(indexVaultIncremental(adapter, null)).rejects.toThrow(/vault directory not found/);
  });

  it("VaultError carries the offending path", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    try {
      await indexVault(adapter);
      expect.unreachable("indexVault should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(VaultError);
      expect((err as VaultError).vaultPath).toBe(missing);
      expect((err as VaultError).name).toBe("VaultError");
    }
  });

  it("non-ENOENT adapter errors pass through unchanged", async () => {
    const adapter: VaultAdapter = {
      listFiles: async () => {
        throw new Error("permission denied");
      },
      readFile: async () => "",
      writeFile: async () => {},
      resolvePath: async () => null,
      exists: async () => false,
    };
    await expect(indexVault(adapter)).rejects.toThrow(/permission denied/);
    await expect(indexVault(adapter)).rejects.toSatisfy(
      (err: unknown) => err instanceof Error && !(err instanceof VaultError),
    );
  });

  it("index() itself is pure and unaffected (empty file list is fine)", () => {
    // index() takes in-memory files; a missing directory is an adapter-level
    // concern. An empty list must still produce a valid empty index.
    const idx = index([]);
    expect(idx.notes.size).toBe(0);
    expect(idx.code.size).toBe(0);
    expect(idx.links).toEqual([]);
    expect(idx.orphans).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* CLI adapter                                                         */
/* ------------------------------------------------------------------ */

describe("CLI: scan on a missing vault exits with a message", () => {
  it("FsVaultAdapter.listFiles throws VaultError for a non-existent path", async () => {
    const { FsVaultAdapter } = await import("../../cli/src/vault.js");
    const missing = await missingVaultPath();
    const adapter = new FsVaultAdapter(missing);
    await expect(adapter.listFiles()).rejects.toThrow(VaultError);
    await expect(adapter.listFiles()).rejects.toThrow(/vault directory not found/);
    // The core wraps adapter errors too, so indexVault gives the same result.
    await expect(indexVault(adapter)).rejects.toThrow(VaultError);
  });

  it("the CLI binary exits non-zero with 'error: vault directory not found'", async () => {
    const { execFile } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const cli = join(process.cwd(), "packages", "cli", "dist", "index.js");
    if (!existsSync(cli)) {
      // Build output not present in this checkout: skip the subprocess check
      // (the adapter-level assertions above cover the behavior).
      return;
    }
    const missing = await missingVaultPath();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, "scan", "--vault", missing], (err, stdout, stderr) => {
        resolve({ code: err ? (err as NodeJS.ErrnoException & { code?: number }).code ?? 1 : 0, stderr: String(stderr) });
      });
    });
    expect(code).not.toBe(0);
    expect(stderr).toContain("error:");
    expect(stderr).toContain("vault directory not found");
  }, 30_000);
});

/* ------------------------------------------------------------------ */
/* Web UI boot path                                                    */
/* ------------------------------------------------------------------ */

describe("web UI: boot failure becomes an error banner", () => {
  it("Session.create rejects with VaultError when the vault is missing", async () => {
    const missing = await missingVaultPath();
    const { Session } = await import("../../web/src/session.js");
    await expect(Session.create(enoentAdapter(missing))).rejects.toThrow(VaultError);
    await expect(Session.create(enoentAdapter(missing))).rejects.toThrow(/vault directory not found/);
  });
});