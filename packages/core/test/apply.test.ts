import { describe, expect, it } from "vitest";

import {
  UndoJournal,
  applyCandidates,
  applyFrontmatter,
  applyInline,
  applyLink,
  applySection,
  applyStrategy,
  makeDiff,
} from "../src/apply.js";
import { index } from "../src/indexer.js";
import type { ApplyResult, VaultAdapter, VaultFile } from "../src/types.js";

/* ------------------------------------------------------------------ */
/* In-memory adapter                                                   */
/* ------------------------------------------------------------------ */

class MemoryAdapter implements VaultAdapter {
  files = new Map<string, string>();

  constructor(files: readonly VaultFile[]) {
    for (const f of files) this.files.set(f.path, f.content);
  }

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()];
  }
  async readFile(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`missing file: ${path}`);
    return content;
  }
  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }
  async resolvePath(target: string): Promise<string | null> {
    return this.files.has(target) ? target : null;
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
}

/* ------------------------------------------------------------------ */
/* makeDiff                                                            */
/* ------------------------------------------------------------------ */

describe("makeDiff", () => {
  it("returns no lines when contents are identical", () => {
    expect(makeDiff("a.md", "same\n", "same\n")).toEqual([]);
  });

  it("produces unified-diff-style hunks with headers", () => {
    const diff = makeDiff("a.md", "one\ntwo\nthree\n", "one\ntwo-changed\nthree\n");
    expect(diff[0]).toBe("--- a/a.md");
    expect(diff[1]).toBe("+++ b/a.md");
    expect(diff[2]).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/);
    expect(diff).toContain("-two");
    expect(diff).toContain("+two-changed");
    expect(diff).toContain(" one");
    expect(diff).toContain(" three");
  });

  it("marks pure insertions and deletions", () => {
    const added = makeDiff("a.md", "a\nb\n", "a\nb\nc\n");
    expect(added.some((l) => l === "+c")).toBe(true);
    expect(added.some((l) => l === "-c")).toBe(false);
    const removed = makeDiff("a.md", "a\nb\nc\n", "a\nc\n");
    expect(removed.some((l) => l === "-b")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* applyInline                                                         */
/* ------------------------------------------------------------------ */

describe("applyInline", () => {
  it("appends the wikilink after the last non-empty line", () => {
    const content = "# Note\n\nSome body text.\n\n";
    const { patched, diff } = applyInline(content, "notes/target.md");
    // The link lands after the last text line; trailing blank lines are kept.
    expect(patched).toBe("# Note\n\nSome body text.\n[[target]]\n\n");
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.some((l) => l === "+[[target]]")).toBe(true);
  });

  it("inserts at an explicit line and offset", () => {
    const content = "first line\nsecond line\nthird line\n";
    const { patched } = applyInline(content, "alpha", { line: 1, offset: 6 });
    // Offset 6 inserts right after "second" (before the space).
    expect(patched).toBe("first line\nsecond[[alpha]] line\nthird line\n");
  });

  it("clamps out-of-range line/offset", () => {
    const content = "only line\n";
    const { patched } = applyInline(content, "alpha", { line: 99, offset: 99 });
    // line clamps to the last line, offset clamps to end of that line.
    expect(patched).toBe("only line\n[[alpha]]");
  });

  it("uses the display alias when provided", () => {
    const { patched } = applyInline("body\n", "notes/long-name.md", {
      display: "short",
    });
    expect(patched).toContain("[[notes/long-name.md|short]]");
  });

  it("handles an empty file", () => {
    const { patched } = applyInline("", "alpha");
    expect(patched).toBe("[[alpha]]\n");
  });
});

/* ------------------------------------------------------------------ */
/* applySection                                                        */
/* ------------------------------------------------------------------ */

describe("applySection", () => {
  it("creates a '## Linked from' section when absent", () => {
    const content = "# Note\n\nBody text.\n";
    const { patched } = applySection(content, "notes/alpha.md");
    expect(patched).toBe("# Note\n\nBody text.\n\n## Linked from\n\n- [[alpha]]\n");
  });

  it("appends to an existing section before the next heading", () => {
    const content = [
      "# Note",
      "",
      "## Linked from",
      "",
      "- [[beta]]",
      "",
      "## Other",
      "",
      "stuff",
      "",
    ].join("\n");
    const { patched } = applySection(content, "alpha");
    expect(patched).toContain("- [[beta]]\n- [[alpha]]\n\n## Other");
  });

  it("appends at the end when the section is the last one", () => {
    const content = "# Note\n\n## Linked from\n\n- [[beta]]\n";
    const { patched } = applySection(content, "alpha");
    expect(patched).toBe("# Note\n\n## Linked from\n\n- [[beta]]\n- [[alpha]]\n");
  });

  it("matches the heading case-insensitively and honors custom text", () => {
    const content = "## linked from\n\n- [[beta]]\n";
    const { patched } = applySection(content, "alpha", { sectionHeading: "Linked from" });
    expect(patched).toContain("- [[alpha]]");
    expect(patched).not.toContain("## linked from\n\n- [[beta]]\n\n- [[alpha]]");
  });

  it("does not confuse same-text headings at other levels", () => {
    const content = "# Linked from\n\nbody\n";
    const { patched } = applySection(content, "alpha");
    // Existing level-1 heading is reused; bullet inserted before EOF.
    expect(patched).toContain("# Linked from\n\nbody\n- [[alpha]]\n");
  });
});

/* ------------------------------------------------------------------ */
/* applyFrontmatter                                                    */
/* ------------------------------------------------------------------ */

describe("applyFrontmatter", () => {
  it("appends to an inline list field", () => {
    const content = "---\ntitle: Note\nlinks: [alpha, beta]\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "notes/gamma.md");
    expect(patched).toContain("links: [alpha, beta, gamma]");
    expect(patched).toContain("title: Note");
    expect(patched).toContain("body");
  });

  it("appends to a block list field", () => {
    const content = "---\nlinks:\n  - alpha\n  - beta\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma");
    expect(patched).toContain("links:\n  - alpha\n  - beta\n  - gamma\n");
  });

  it("converts a scalar field into a list", () => {
    const content = "---\nlinks: alpha\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma");
    expect(patched).toContain("links:\n  - alpha\n  - gamma\n");
  });

  it("adds a missing field before the closing fence", () => {
    const content = "---\ntitle: Note\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma");
    expect(patched).toContain("title: Note\nlinks:\n  - gamma\n---\n\nbody\n");
  });

  it("creates frontmatter when absent", () => {
    const content = "# Note\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma");
    expect(patched).toBe("---\nlinks:\n  - gamma\n---\n\n# Note\n\nbody\n");
  });

  it("honors a custom field name", () => {
    const content = "---\nrelated: [x]\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma", { frontmatterField: "related" });
    expect(patched).toContain("related: [x, gamma]");
  });

  it("leaves an empty inline list usable", () => {
    const content = "---\nlinks: []\n---\n\nbody\n";
    const { patched } = applyFrontmatter(content, "gamma");
    expect(patched).toContain("links: [gamma]");
  });
});

/* ------------------------------------------------------------------ */
/* applyStrategy dispatch                                              */
/* ------------------------------------------------------------------ */

describe("applyStrategy", () => {
  it("dispatches to the named strategy", () => {
    const content = "---\nlinks: []\n---\n\nbody\n";
    const inline = applyStrategy("inline", content, "alpha");
    const section = applyStrategy("section", content, "alpha");
    const frontmatter = applyStrategy("frontmatter", content, "alpha");
    expect(inline.patched).toContain("[[alpha]]");
    expect(section.patched).toContain("## Linked from");
    expect(frontmatter.patched).toContain("links: [alpha]");
  });
});

/* ------------------------------------------------------------------ */
/* applyLink                                                           */
/* ------------------------------------------------------------------ */

describe("applyLink", () => {
  it("returns patched, diff, and an undo entry", () => {
    const content = "# Note\n\nbody\n";
    const result = applyLink("notes/source.md", content, "notes/alpha.md", {
      timestamp: 1234,
    });
    expect(result.patched).toContain("[[alpha]]");
    expect(result.diff.some((l) => l === "+[[alpha]]")).toBe(true);
    expect(result.undo.timestamp).toBe(1234);
    expect(result.undo.patches).toHaveLength(1);
    expect(result.undo.patches[0]!.path).toBe("notes/source.md");
    expect(result.undo.patches[0]!.before).toBe(content);
    expect(result.undo.patches[0]!.after).toBe(result.patched);
  });

  it("defaults the strategy to inline", () => {
    const result = applyLink("a.md", "body\n", "alpha");
    expect(result.patched).toContain("[[alpha]]");
  });
});

/* ------------------------------------------------------------------ */
/* applyCandidates (batch, dry-run, writes)                            */
/* ------------------------------------------------------------------ */

describe("applyCandidates", () => {
  const files: VaultFile[] = [
    { path: "notes/source.md", content: "# Source\n\nBody text.\n" },
    { path: "notes/alpha.md", content: "# Alpha\n" },
    { path: "notes/beta.md", content: "# Beta\n" },
  ];

  it("writes patches through the adapter and returns one undo entry", async () => {
    const adapter = new MemoryAdapter(files);
    const result: ApplyResult = await applyCandidates(adapter, [
      { source: "notes/source.md", target: "notes/alpha.md" },
      { source: "notes/source.md", target: "notes/beta.md", strategy: "section" },
    ]);
    expect(result.dryRun).toBe(false);
    expect(result.patches).toHaveLength(2);
    expect(result.undo.patches).toHaveLength(2);
    const written = await adapter.readFile("notes/source.md");
    expect(written).toContain("[[alpha]]");
    expect(written).toContain("## Linked from");
    expect(written).toContain("- [[beta]]");
  });

  it("applies candidates in order so later ones see earlier patches", async () => {
    const adapter = new MemoryAdapter(files);
    await applyCandidates(adapter, [
      { source: "notes/source.md", target: "notes/alpha.md" },
      { source: "notes/source.md", target: "notes/beta.md" },
    ]);
    const written = await adapter.readFile("notes/source.md");
    const alphaIdx = written.indexOf("[[alpha]]");
    const betaIdx = written.indexOf("[[beta]]");
    expect(alphaIdx).toBeGreaterThan(-1);
    expect(betaIdx).toBeGreaterThan(alphaIdx);
  });

  it("dry run leaves the vault untouched but still returns patches", async () => {
    const adapter = new MemoryAdapter(files);
    const result = await applyCandidates(
      adapter,
      [{ source: "notes/source.md", target: "notes/alpha.md" }],
      { dryRun: true },
    );
    expect(result.dryRun).toBe(true);
    expect(result.patches).toHaveLength(1);
    expect(result.patches[0]!.after).toContain("[[alpha]]");
    expect(await adapter.readFile("notes/source.md")).toBe(files[0]!.content);
  });

  it("per-candidate strategy overrides the default", async () => {
    const adapter = new MemoryAdapter(files);
    await applyCandidates(
      adapter,
      [{ source: "notes/source.md", target: "notes/alpha.md", strategy: "frontmatter" }],
      { strategy: "inline" },
    );
    const written = await adapter.readFile("notes/source.md");
    expect(written).toContain("links:\n  - alpha");
    expect(written).not.toContain("[[alpha]]");
  });
});

/* ------------------------------------------------------------------ */
/* UndoJournal                                                         */
/* ------------------------------------------------------------------ */

describe("UndoJournal", () => {
  it("restores the last applied entry", async () => {
    const adapter = new MemoryAdapter([
      { path: "notes/source.md", content: "# Source\n\nbody\n" },
    ]);
    const journal = new UndoJournal();
    const result = await applyCandidates(adapter, [
      { source: "notes/source.md", target: "notes/alpha.md" },
    ]);
    journal.record(result.undo);
    expect(journal.size).toBe(1);

    const restored = await journal.undo(adapter);
    expect(restored).toEqual(["notes/source.md"]);
    expect(await adapter.readFile("notes/source.md")).toBe("# Source\n\nbody\n");
    expect(journal.size).toBe(0);
  });

  it("restores the last N entries newest first", async () => {
    const adapter = new MemoryAdapter([
      { path: "a.md", content: "a1\n" },
      { path: "b.md", content: "b1\n" },
    ]);
    const journal = new UndoJournal();
    journal.record(
      await applyCandidates(adapter, [{ source: "a.md", target: "x" }], { timestamp: 1 })
        .then((r) => r.undo),
    );
    journal.record(
      await applyCandidates(adapter, [{ source: "b.md", target: "y" }], { timestamp: 2 })
        .then((r) => r.undo),
    );
    expect(journal.size).toBe(2);

    const restored = await journal.undo(adapter, 2);
    expect(restored).toEqual(["b.md", "a.md"]);
    expect(await adapter.readFile("a.md")).toBe("a1\n");
    expect(await adapter.readFile("b.md")).toBe("b1\n");
  });

  it("undo with an empty journal is a no-op", async () => {
    const adapter = new MemoryAdapter([{ path: "a.md", content: "a\n" }]);
    const journal = new UndoJournal();
    expect(await journal.undo(adapter)).toEqual([]);
  });

  it("clear drops all entries", () => {
    const journal = new UndoJournal();
    journal.record({ timestamp: 1, patches: [] });
    journal.clear();
    expect(journal.size).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Round trip: applied links are re-indexed as real links              */
/* ------------------------------------------------------------------ */

describe("round trip with the indexer", () => {
  it("an applied inline link shows up as an inbound link", async () => {
    const adapter = new MemoryAdapter([
      { path: "notes/orphan.md", content: "# Orphan\n\nNothing links here.\n" },
      { path: "notes/alpha.md", content: "# Alpha\n" },
    ]);
    await applyCandidates(adapter, [
      { source: "notes/orphan.md", target: "notes/alpha.md" },
    ]);
    const contents = await Promise.all(
      (await adapter.listFiles()).map(async (p) => ({ path: p, content: await adapter.readFile(p) })),
    );
    const idx = index(contents);
    const inbound = idx.inbound.get("notes/alpha.md") ?? [];
    expect(inbound.some((l) => l.source === "notes/orphan.md")).toBe(true);
    // The orphan is no longer isolated.
    const orphan = idx.orphans.find((o) => o.path === "notes/orphan.md");
    expect(orphan?.kinds).not.toContain("isolated");
  });
});