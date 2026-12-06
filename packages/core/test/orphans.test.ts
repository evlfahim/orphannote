import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findOrphans, index, indexVault } from "../src/indexer.js";
import { parseNote } from "../src/parse.js";
import type { ResolvedLink, VaultAdapter, VaultFile } from "../src/types.js";

const FIXTURES = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures");

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

function fixtureFiles(): VaultFile[] {
  return [
    { path: "notes/alpha.md", content: fixture("notes/alpha.md") },
    { path: "notes/beta.md", content: fixture("notes/beta.md") },
    { path: "notes/gamma.md", content: fixture("notes/gamma.md") },
    { path: "notes/delta.md", content: fixture("notes/delta.md") },
    { path: "notes/epsilon.md", content: fixture("notes/epsilon.md") },
    { path: "code/chunk.ts", content: fixture("code/chunk.ts") },
    { path: "code/split.py", content: fixture("code/split.py") },
  ];
}

function link(
  source: string,
  target: string,
  resolvedPath: string | null,
  extra: Partial<ResolvedLink> = {},
): ResolvedLink {
  return { source, target, kind: "wikilink", line: 0, resolvedPath, ...extra };
}

describe("index (fixture vault)", () => {
  const idx = index(fixtureFiles());

  it("separates markdown notes from code files", () => {
    expect([...idx.notes.keys()].sort()).toEqual([
      "notes/alpha.md",
      "notes/beta.md",
      "notes/delta.md",
      "notes/epsilon.md",
      "notes/gamma.md",
    ]);
    expect([...idx.code.keys()].sort()).toEqual(["code/chunk.ts", "code/split.py"]);
  });

  it("resolves wikilinks to concrete paths", () => {
    const alphaOut = idx.outbound.get("notes/alpha.md") ?? [];
    expect(alphaOut.map((l) => l.resolvedPath)).toEqual(["notes/beta.md"]);
    const betaOut = idx.outbound.get("notes/beta.md") ?? [];
    expect(betaOut.map((l) => l.resolvedPath)).toEqual(["notes/alpha.md"]);
  });

  it("resolves alias mentions ([[delta|the delta note]])", () => {
    const epsOut = idx.outbound.get("notes/epsilon.md") ?? [];
    const byTarget = new Map(epsOut.map((l) => [l.target, l.resolvedPath]));
    expect(byTarget.get("delta")).toBe("notes/delta.md");
    expect(byTarget.get("alpha")).toBe("notes/alpha.md");
    const aliasLink = epsOut.find((l) => l.target === "delta");
    expect(aliasLink?.alias).toBe("the delta note");
  });

  it("builds inbound/outbound maps without self-links", () => {
    expect((idx.inbound.get("notes/alpha.md") ?? []).map((l) => l.source).sort()).toEqual([
      "notes/beta.md",
      "notes/epsilon.md",
    ]);
    expect((idx.inbound.get("notes/gamma.md") ?? [])).toEqual([]);
    // No self-links appear in the inbound/outbound maps.
    for (const list of idx.inbound.values()) {
      for (const l of list) expect(l.source).not.toBe(l.resolvedPath);
    }
    for (const list of idx.outbound.values()) {
      for (const l of list) expect(l.source).not.toBe(l.resolvedPath);
    }
  });

  it("classifies orphans per the fixture README", () => {
    const byPath = new Map(idx.orphans.map((o) => [o.path, o]));

    // gamma: isolated stub, no inbound, no outbound.
    const gamma = byPath.get("notes/gamma.md");
    expect(gamma).toBeDefined();
    expect(gamma!.kinds).toEqual(["no-inbound", "no-outbound", "isolated", "stub"]);
    expect(gamma!.inbound).toBe(0);
    expect(gamma!.outbound).toBe(0);

    // delta: inbound only via alias mention; alias-only is off by default,
    // so only the stub kind applies.
    const delta = byPath.get("notes/delta.md");
    expect(delta).toBeDefined();
    expect(delta!.kinds).toEqual(["stub"]);
    expect(delta!.inbound).toBe(1);
    expect(delta!.outbound).toBe(2); // [[beta]] appears twice in the prose

    // epsilon: links out, but nothing links to it -> no-inbound (and it is short).
    const epsilon = byPath.get("notes/epsilon.md");
    expect(epsilon).toBeDefined();
    expect(epsilon!.kinds).toEqual(["no-inbound", "stub"]);
    expect(epsilon!.inbound).toBe(0);
    expect(epsilon!.outbound).toBe(2);

    // alpha and beta are fully linked and not stubs.
    expect(byPath.has("notes/alpha.md")).toBe(false);
    expect(byPath.has("notes/beta.md")).toBe(false);
  });

  it("sorts orphan reports by path", () => {
    const paths = idx.orphans.map((o) => o.path);
    expect(paths).toEqual([...paths].sort());
  });
});

describe("findOrphans (unit)", () => {
  it("treats canonical-title mentions as non-alias-only", () => {
    const notes = [
      parseNote("a.md", "---\ntitle: A\n---\n\nlinks to [[b|Bee]]."),
      parseNote("b.md", "---\ntitle: B\n---\n\nlinks to [[a]] and [[a|the A note]]."),
    ];
    const links: ResolvedLink[] = [
      link("a.md", "b", "b.md", { alias: "Bee" }),
      link("b.md", "a", "a.md"),
      link("b.md", "a", "a.md", { alias: "the A note" }),
    ];
    const reports = findOrphans(notes, links, { stubBytes: 0, aliasOnly: true });
    // b: inbound only via alias mentions ("Bee"). a: has a canonical [[a]]
    // inbound, so it is not flagged.
    const byPath = new Map(reports.map((r) => [r.path, r]));
    expect(byPath.get("b.md")!.kinds).toEqual(["alias-only"]);
    expect(byPath.has("a.md")).toBe(false);
  });

  it("does not flag alias-only when the note is linked by its title", () => {
    const notes = [
      parseNote("a.md", "---\ntitle: A\n---\n\nsee [[b|Bee]]"),
      parseNote("b.md", "---\ntitle: B\n---\n\nlinks to [[a]] and [[a|Bee]]"),
    ];
    const links: ResolvedLink[] = [
      link("a.md", "b", "b.md", { alias: "Bee" }),
      link("b.md", "a", "a.md"),
      link("b.md", "a", "a.md", { alias: "Bee" }),
    ];
    const reports = findOrphans(notes, links, { stubBytes: 0, aliasOnly: true });
    // a is linked by its canonical title ([[a]]), so only b (alias-only)
    // is flagged.
    expect(reports.map((r) => r.path)).toEqual(["b.md"]);
  });

  it("respects rule overrides", () => {
    const notes = [parseNote("a.md", "no links here")];
    const reports = findOrphans(notes, [], { noOutbound: false, stubBytes: 0 });
    expect(reports).toEqual([
      { path: "a.md", kinds: ["no-inbound"], inbound: 0, outbound: 0, sizeBytes: notes[0]!.sizeBytes },
    ]);
  });

  it("flags isolated notes with both kinds when rules allow", () => {
    const notes = [parseNote("a.md", "lonely")];
    const reports = findOrphans(notes, []);
    expect(reports[0]!.kinds).toContain("isolated");
  });

  it("ignores self-links when counting", () => {
    const notes = [parseNote("a.md", "see [[a]]")];
    const links: ResolvedLink[] = [link("a.md", "a", "a.md")];
    const reports = findOrphans(notes, links, { stubBytes: 0 });
    expect(reports[0]!.kinds).toEqual(["no-inbound", "no-outbound", "isolated"]);
  });
});

describe("link resolution edge cases", () => {
  it("resolves relative markdown links and anchors", () => {
    const files: VaultFile[] = [
      { path: "notes/a.md", content: "see [b](./b.md#setup) and [c](../top/c.md)" },
      { path: "notes/b.md", content: "b" },
      { path: "top/c.md", content: "c" },
    ];
    const idx = index(files);
    const out = idx.outbound.get("notes/a.md") ?? [];
    const setup = out.find((l) => l.target.includes("#"));
    expect(setup?.resolvedPath).toBe("notes/b.md");
    expect(setup?.anchor).toBe("setup");
    expect(out.find((l) => l.target === "../top/c.md")?.resolvedPath).toBe("top/c.md");
  });

  it("resolves [[#heading]] to the source note", () => {
    const idx = index([{ path: "a.md", content: "jump to [[#section]]" }]);
    expect(idx.links[0]?.resolvedPath).toBe("a.md");
    expect(idx.links[0]?.anchor).toBe("section");
  });

  it("prefers the shortest path on basename collisions", () => {
    const idx = index([
      { path: "deep/notes/setup.md", content: "x" },
      { path: "setup.md", content: "y" },
      { path: "a.md", content: "[[setup]]" },
    ]);
    expect(idx.outbound.get("a.md")?.[0]?.resolvedPath).toBe("setup.md");
  });

  it("leaves unresolvable targets as null", () => {
    const idx = index([{ path: "a.md", content: "[[nowhere]]" }]);
    expect(idx.links[0]?.resolvedPath).toBeNull();
    expect(idx.inbound.size).toBe(0);
  });

  it("resolves links by frontmatter title and aliases", () => {
    const idx = index([
      { path: "a.md", content: "[[Alpha Project]] and [[A-Project]]" },
      {
        path: "notes/alpha.md",
        content: "---\ntitle: Alpha Project\naliases: [A-Project]\n---\nbody",
      },
    ]);
    const out = idx.outbound.get("a.md") ?? [];
    expect(out.map((l) => l.resolvedPath)).toEqual(["notes/alpha.md", "notes/alpha.md"]);
  });
});

describe("indexVault + ignore", () => {
  it("reads files through a VaultAdapter and applies isIgnored", async () => {
    const files = fixtureFiles();
    const adapter: VaultAdapter = {
      listFiles: async () => files.map((f) => f.path),
      readFile: async (p) => files.find((f) => f.path === p)?.content ?? "",
      writeFile: async () => {},
      resolvePath: async () => null,
      exists: async (p) => files.some((f) => f.path === p),
    };
    const idx = await indexVault(adapter, {
      isIgnored: (p) => p.startsWith("code/"),
    });
    expect(idx.code.size).toBe(0);
    expect(idx.notes.size).toBe(5);
    expect(idx.orphans.map((o) => o.path)).toEqual([
      "notes/delta.md",
      "notes/epsilon.md",
      "notes/gamma.md",
    ]);
  });
});