/**
 * Tests for the Obsidian plugin's VaultAdapter over a fake Vault/TFile API.
 *
 * The `obsidian` module is mocked with minimal stand-ins (TFile, Vault,
 * MetadataCache) so the adapter can be exercised in the node environment.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => {
  /** Minimal TFile stand-in. */
  class TFile {
    constructor(
      public path: string,
      public basename: string,
      public extension: string,
    ) {}
  }
  return { TFile };
});

import { TFile } from "obsidian";
import { ObsidianVaultAdapter } from "../src/vault.js";

/* ------------------------------------------------------------------ */
/* Fake vault                                                          */
/* ------------------------------------------------------------------ */

interface FakeFile {
  path: string;
  content: string;
}

function makeFakeVault(files: FakeFile[]) {
  const store = new Map(files.map((f) => [f.path, f.content]));
  const tfiles = new Map<string, TFile>();
  for (const f of files) {
    const dot = f.path.lastIndexOf(".");
    const slash = f.path.lastIndexOf("/");
    const ext = dot === -1 ? "" : f.path.slice(dot + 1);
    const base = f.path.slice(slash + 1, dot === -1 ? undefined : dot);
    tfiles.set(f.path, new TFile(f.path, base, ext));
  }
  const vault = {
    getFiles: () => [...tfiles.values()],
    getMarkdownFiles: () => [...tfiles.values()].filter((f) => f.extension === "md"),
    getAbstractFileByPath: (path: string) => tfiles.get(path) ?? null,
    read: async (file: TFile) => store.get(file.path) ?? "",
    modify: async (file: TFile, data: string) => {
      store.set(file.path, data);
    },
    create: async (path: string, content: string) => {
      const dot = path.lastIndexOf(".");
      const slash = path.lastIndexOf("/");
      const ext = dot === -1 ? "" : path.slice(dot + 1);
      const base = path.slice(slash + 1, dot === -1 ? undefined : dot);
      const file = new TFile(path, base, ext);
      tfiles.set(path, file);
      store.set(path, content);
      return file;
    },
    createFolder: async (_path: string) => undefined,
  };
  const metadata = {
    // Shortest-path style resolution: basename match among markdown files.
    getFirstLinkpathDest: (linkpath: string, _source: string) => {
      const base = linkpath.toLowerCase();
      for (const file of vault.getMarkdownFiles()) {
        if (file.basename.toLowerCase() === base) return file;
      }
      return null;
    },
  };
  return { vault, metadata, store };
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe("ObsidianVaultAdapter", () => {
  let fake: ReturnType<typeof makeFakeVault>;
  let adapter: ObsidianVaultAdapter;

  beforeEach(() => {
    fake = makeFakeVault([
      { path: "notes/alpha.md", content: "# Alpha\n\nSome text about chunking.\n" },
      { path: "notes/beta.md", content: "# Beta\n\nLinks to [[alpha]].\n" },
      { path: "code/chunk.ts", content: "export function parseChunk() {}\n" },
      { path: "image.png", content: "binary" },
    ]);
    adapter = new ObsidianVaultAdapter(
      fake.vault as never,
      fake.metadata as never,
    );
  });

  it("lists markdown and code files, skipping others", async () => {
    expect(await adapter.listFiles()).toEqual([
      "code/chunk.ts",
      "notes/alpha.md",
      "notes/beta.md",
    ]);
  });

  it("reads and writes through the vault", async () => {
    expect(await adapter.readFile("notes/alpha.md")).toContain("Some text");
    await adapter.writeFile("notes/alpha.md", "# Alpha\n[[beta]]\n");
    expect(await adapter.readFile("notes/alpha.md")).toBe("# Alpha\n[[beta]]\n");
  });

  it("creates missing files (and parent folders)", async () => {
    await adapter.writeFile("notes/new/note.md", "# New\n");
    expect(await adapter.exists("notes/new/note.md")).toBe(true);
    expect(await adapter.readFile("notes/new/note.md")).toBe("# New\n");
  });

  it("reports existence", async () => {
    expect(await adapter.exists("notes/alpha.md")).toBe(true);
    expect(await adapter.exists("nope.md")).toBe(false);
  });

  it("throws when reading a missing file", async () => {
    await expect(adapter.readFile("nope.md")).rejects.toThrow(/not found/);
  });

  it("resolves targets by exact path, linkpath, and basename", async () => {
    expect(await adapter.resolvePath("notes/alpha.md")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("alpha")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("alpha#section")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("missing")).toBeNull();
  });
});