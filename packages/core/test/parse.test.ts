import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseFrontmatter, parseNote, parseTaskMeta } from "../src/parse.js";

const FIXTURES = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures");

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

describe("parseFrontmatter", () => {
  it("parses scalars, inline lists, and block lists", () => {
    const raw = [
      "---",
      "title: Hello World",
      "aliases: [Alpha, A-Project]",
      "draft: false",
      "count: 42",
      "tags:",
      "  - project",
      "  - active",
      "meta:",
      "  owner: jarvis",
      "---",
      "body text",
    ].join("\n");
    const { frontmatter, body, frontmatterLines } = parseFrontmatter(raw);
    expect(frontmatter.title).toBe("Hello World");
    expect(frontmatter.aliases).toEqual(["Alpha", "A-Project"]);
    expect(frontmatter.draft).toBe(false);
    expect(frontmatter.count).toBe(42);
    expect(frontmatter.tags).toEqual(["project", "active"]);
    expect(frontmatter.meta).toEqual({ owner: "jarvis" });
    expect(frontmatterLines).toBe(11);
    expect(body.trim()).toBe("body text");
  });

  it("returns empty frontmatter when absent", () => {
    const { frontmatter, body, frontmatterLines } = parseFrontmatter("# Just a note\n");
    expect(frontmatter).toEqual({});
    expect(frontmatterLines).toBe(0);
    expect(body).toBe("# Just a note\n");
  });
});

describe("parseTaskMeta", () => {
  it("extracts due, priority, and id", () => {
    const meta = parseTaskMeta("Finish the chunk parser #task/12 📅 2024-11-20");
    expect(meta).toEqual({ due: "2024-11-20", id: "12" });
  });

  it("extracts emoji priority and due: markers", () => {
    const meta = parseTaskMeta("Urgent thing ⏫ due: 2025-01-02");
    expect(meta).toEqual({ due: "2025-01-02", priority: "highest", id: undefined });
  });

  it("extracts letter priority and month ids", () => {
    const meta = parseTaskMeta("Plan sprint (B) #2024-11");
    expect(meta.priority).toBe("B");
    expect(meta.id).toBe("2024-11");
  });
});

describe("parseNote", () => {
  it("parses frontmatter, title, and aliases from the alpha fixture", () => {
    const note = parseNote("notes/alpha.md", fixture("notes/alpha.md"));
    expect(note.title).toBe("Alpha Project");
    expect(note.aliases).toEqual(["Alpha", "A-Project"]);
    expect(note.frontmatter.tags).toEqual(["project", "active"]);
  });

  it("falls back to filename when no title or aliases exist", () => {
    const note = parseNote("notes/gamma.md", fixture("notes/gamma.md"));
    expect(note.title).toBe("gamma");
    expect(note.aliases).toEqual([]);
  });

  it("extracts headings with levels and line numbers", () => {
    const note = parseNote("notes/alpha.md", fixture("notes/alpha.md"));
    expect(note.headings).toEqual([{ level: 1, text: "Alpha Project", line: 6 }]);
  });

  it("extracts wikilinks with and without aliases", () => {
    const aliased = parseNote("notes/epsilon.md", fixture("notes/epsilon.md"));
    expect(aliased.links.filter((l) => l.kind === "wikilink")).toEqual([
      { source: "notes/epsilon.md", target: "delta", alias: "the delta note", kind: "wikilink", line: 2 },
      { source: "notes/epsilon.md", target: "alpha", kind: "wikilink", line: 2 },
    ]);

    const plain = parseNote("notes/delta.md", fixture("notes/delta.md"));
    expect(plain.links.filter((l) => l.kind === "wikilink")).toEqual([
      { source: "notes/delta.md", target: "beta", kind: "wikilink", line: 3 },
      { source: "notes/delta.md", target: "beta", kind: "wikilink", line: 3 },
    ]);
  });

  it("extracts markdown links with display text as alias", () => {
    const note = parseNote(
      "notes/md.md",
      "See [the docs](docs/readme.md) and [bare](notes/alpha.md#setup).\n",
    );
    expect(note.links).toEqual([
      { source: "notes/md.md", target: "docs/readme.md", alias: "the docs", kind: "markdown", line: 0 },
      { source: "notes/md.md", target: "notes/alpha.md#setup", alias: "bare", kind: "markdown", line: 0 },
    ]);
  });

  it("extracts inline #tags without the leading hash", () => {
    const note = parseNote(
      "notes/tags.md",
      "# Heading not a tag\n\nSome #project work tagged #area/parser with #tag2.\n",
    );
    expect(note.tags).toEqual(["project", "area/parser", "tag2"]);
  });

  it("extracts tasks with checked state, due, and id", () => {
    const note = parseNote("notes/alpha.md", fixture("notes/alpha.md"));
    expect(note.tasks).toEqual([
      {
        note: "notes/alpha.md",
        text: "Finish the chunk parser for Alpha #task/12 📅 2024-11-20",
        checked: false,
        line: 11,
        due: "2024-11-20",
        id: "12",
      },
      {
        note: "notes/alpha.md",
        text: "Draft the Alpha RFC",
        checked: true,
        line: 12,
      },
    ]);
  });

  it("extracts code refs from fenced blocks and backticked paths", () => {
    const note = parseNote("notes/alpha.md", fixture("notes/alpha.md"));
    const refs = note.codeRefs;
    expect(refs).toContainEqual({
      kind: "function",
      name: "parseChunk",
      lang: "ts",
      file: "notes/alpha.md",
      line: 16,
    });
    expect(refs).toContainEqual({
      kind: "file",
      name: "src/chunk.ts",
      lang: "ts",
      file: "notes/alpha.md",
      line: 15,
    });
    // Prose backticks: path -> file ref, identifier -> symbol ref.
    expect(refs).toContainEqual({ kind: "file", name: "src/chunk.ts", file: "notes/alpha.md", line: 21 });
    expect(refs).toContainEqual({ kind: "symbol", name: "parseChunk", file: "notes/alpha.md", line: 21 });
  });

  it("extracts python defs from fenced blocks", () => {
    const note = parseNote("notes/epsilon.md", fixture("notes/epsilon.md"));
    expect(note.codeRefs).toContainEqual({
      kind: "function",
      name: "split_chunks",
      lang: "python",
      file: "notes/epsilon.md",
      line: 7,
    });
    expect(note.codeRefs).toContainEqual({
      kind: "file",
      name: "tools/split.py",
      lang: "python",
      file: "notes/epsilon.md",
      line: 6,
    });
  });

  it("strips frontmatter and fenced blocks from the body but keeps prose", () => {
    const note = parseNote("notes/alpha.md", fixture("notes/alpha.md"));
    expect(note.body).not.toContain("export function parseChunk");
    expect(note.body).not.toContain("title: Alpha Project");
    expect(note.body).toContain("The parser lives in");
    expect(note.wordCount).toBeGreaterThan(10);
  });

  it("reports size in UTF-8 bytes and keeps raw content", () => {
    const content = "héllo\n";
    const note = parseNote("notes/x.md", content);
    expect(note.raw).toBe(content);
    expect(note.sizeBytes).toBe(new TextEncoder().encode(content).length);
    expect(note.sizeBytes).toBe(7);
  });

  it("handles CRLF line endings", () => {
    const note = parseNote(
      "notes/crlf.md",
      "---\r\ntitle: Crlf\r\n---\r\n\r\n# Crlf\r\n\r\n- [ ] do a thing #task/7\r\n\r\n[[alpha]]\r\n",
    );
    expect(note.title).toBe("Crlf");
    expect(note.headings).toEqual([{ level: 1, text: "Crlf", line: 4 }]);
    expect(note.tasks).toHaveLength(1);
    expect(note.tasks[0].id).toBe("7");
    expect(note.links).toHaveLength(1);
  });

  it("does not treat tags inside fenced blocks as tags", () => {
    const note = parseNote(
      "notes/fence.md",
      "Real #tag here.\n\n```sh\n# not a tag, it is a comment\n```\n",
    );
    expect(note.tags).toEqual(["tag"]);
  });
});