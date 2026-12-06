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
 * Identity note: the CLI and web packages import `@orphanote/core`, which
 * resolves to the built `dist/` bundle, while this file imports the source
 * `src/indexer.js` directly. Those are two distinct module instances, so
 * `instanceof VaultError` across the boundary would fail. Every cross-boundary
 * check therefore goes through the same contract the CLI itself relies on:
 * `err.name === "VaultError"` plus the user-facing message.
 *
 * All temp paths live in the OS temp folder and are removed afterwards.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { index, indexVault, VaultError, type VaultAdapter } from "../src/indexer.js";
import { indexVaultIncremental } from "../src/cache.js";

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

/**
 * Capture the rejection reason of a promise, so we can assert on the error
 * object itself (name, message, properties) rather than only via matchers.
 */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the promise to reject, but it resolved");
}

/** Cross-boundary VaultError contract: name + user-facing message. */
function expectVaultError(err: unknown, path?: string): void {
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).name).toBe("VaultError");
  expect((err as Error).message).toMatch(/vault directory not found/);
  if (path !== undefined) {
    expect((err as Error).message).toContain(path);
  }
}

/* ------------------------------------------------------------------ */
/* Core                                                                */
/* ------------------------------------------------------------------ */

describe("core: missing vault directory", () => {
  it("indexVault throws a clear VaultError naming the missing path", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    const err = await rejection(indexVault(adapter));
    expect(err).toBeInstanceOf(VaultError);
    expectVaultError(err, missing);
  });

  it("indexVaultIncremental throws the same VaultError", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    const err = await rejection(indexVaultIncremental(adapter, null));
    expect(err).toBeInstanceOf(VaultError);
    expectVaultError(err, missing);
  });

  it("VaultError carries the offending path", async () => {
    const missing = await missingVaultPath();
    const adapter = enoentAdapter(missing);
    const err = await rejection(indexVault(adapter));
    expect(err).toBeInstanceOf(VaultError);
    expect((err as VaultError).vaultPath).toBe(missing);
    expect((err as VaultError).name).toBe("VaultError");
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
    const err = await rejection(indexVault(adapter));
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/permission denied/);
    expect((err as Error).name).not.toBe("VaultError");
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
    // The CLI imports @orphanote/core (dist), so check the error contract by
    // name/message rather than instanceof against the source class.
    expectVaultError(await rejection(adapter.listFiles()), missing);
    expectVaultError(await rejection(indexVault(adapter)), missing);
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
    // Cross-boundary (web imports @orphanote/core dist): contract check.
    expectVaultError(await rejection(Session.create(enoentAdapter(missing))), missing);
  });
});