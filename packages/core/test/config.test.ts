import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ConfigError,
  globToRegExp,
  loadConfig,
  makeIgnorePredicate,
  matchGlob,
  mergeConfig,
  parseConfig,
  strategyFor,
} from "../src/config.js";
import { DEFAULT_CONFIG } from "../src/types.js";
import { index } from "../src/indexer.js";
import type { VaultFile } from "../src/types.js";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function withTempVault(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "orphanote-config-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

describe("loadConfig defaults", () => {
  it("returns the defaults when no config file exists", () => {
    expect(loadConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(loadConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(loadConfig("")).toEqual(DEFAULT_CONFIG);
    expect(loadConfig("   \n")).toEqual(DEFAULT_CONFIG);
  });

  it("defaults include ignore globs, minScore, orphan rules, strategies", () => {
    const cfg = loadConfig(null);
    expect(cfg.ignore).toContain(".obsidian/**");
    expect(cfg.minScore).toBe(0.2);
    expect(cfg.orphan).toEqual({ noInbound: true, noOutbound: true, aliasOnly: false, stubBytes: 200 });
    expect(cfg.strategies).toEqual({});
    expect(cfg.frontmatterField).toBe("links");
  });
});

/* ------------------------------------------------------------------ */
/* Parsing and merging                                                 */
/* ------------------------------------------------------------------ */

describe("parseConfig", () => {
  it("parses a full .orphanrc.json", () => {
    const cfg = parseConfig(
      JSON.stringify({
        ignore: ["templates/**", "*.tmp.md", "archive/*"],
        minScore: 0.45,
        orphan: { noInbound: true, noOutbound: false, aliasOnly: false, stubBytes: 500 },
        strategies: { "projects/": "section", "": "frontmatter", "daily": "inline" },
        frontmatterField: "related",
      }),
    );
    expect(cfg.ignore).toEqual(["templates/**", "*.tmp.md", "archive/*"]);
    expect(cfg.minScore).toBe(0.45);
    expect(cfg.orphan).toEqual({ noInbound: true, noOutbound: false, aliasOnly: false, stubBytes: 500 });
    expect(cfg.strategies).toEqual({ "projects/": "section", "": "frontmatter", daily: "inline" });
    expect(cfg.frontmatterField).toBe("related");
  });

  it("merges partial configs over the defaults", () => {
    const cfg = parseConfig(JSON.stringify({ minScore: 0.5, orphan: { stubBytes: 0 } }));
    expect(cfg.minScore).toBe(0.5);
    expect(cfg.orphan).toEqual({ ...DEFAULT_CONFIG.orphan, stubBytes: 0 });
    expect(cfg.ignore).toEqual(DEFAULT_CONFIG.ignore);
    expect(cfg.frontmatterField).toBe(DEFAULT_CONFIG.frontmatterField);
  });

  it("ignores unknown keys", () => {
    const cfg = parseConfig(JSON.stringify({ futureFeature: true, minScore: 0.3 }));
    expect(cfg.minScore).toBe(0.3);
    expect(cfg).not.toHaveProperty("futureFeature");
  });

  it("rejects malformed JSON with a ConfigError", () => {
    expect(() => parseConfig("{ not json")).toThrow(ConfigError);
    expect(() => parseConfig("[1,2]")).toThrow(/JSON object/);
  });

  it("rejects invalid values with descriptive messages", () => {
    expect(() => parseConfig(JSON.stringify({ minScore: 1.5 }))).toThrow(/between 0 and 1/);
    expect(() => parseConfig(JSON.stringify({ minScore: "high" }))).toThrow(/finite number/);
    expect(() => parseConfig(JSON.stringify({ ignore: "templates/**" }))).toThrow(/array of strings/);
    expect(() => parseConfig(JSON.stringify({ orphan: { stubBytes: -5 } }))).toThrow(/>= 0/);
    expect(() => parseConfig(JSON.stringify({ orphan: { noInbound: "yes" } }))).toThrow(/boolean/);
    expect(() => parseConfig(JSON.stringify({ strategies: { a: "magic" } }))).toThrow(/inline, section, frontmatter/);
    expect(() => parseConfig(JSON.stringify({ frontmatterField: "" }))).toThrow(/non-empty/);
  });

  it("mergeConfig fills gaps and copies arrays defensively", () => {
    const cfg = mergeConfig({ ignore: ["x/**"] });
    expect(cfg.ignore).toEqual(["x/**"]);
    cfg.ignore.push("y/**");
    expect(mergeConfig({ ignore: ["x/**"] }).ignore).toEqual(["x/**"]);
  });
});

/* ------------------------------------------------------------------ */
/* Glob matching                                                       */
/* ------------------------------------------------------------------ */

describe("glob matching", () => {
  it("globToRegExp handles **, *, ?, and literals", () => {
    expect(globToRegExp("templates/**").test("templates/a/b.md")).toBe(true);
    expect(globToRegExp("templates/**").test("templates")).toBe(false); // bare dir handled by matchGlob
    expect(globToRegExp("*.tmp.md").test("draft.tmp.md")).toBe(true);
    expect(globToRegExp("*.tmp.md").test("notes/draft.tmp.md")).toBe(false); // * does not cross /
    expect(globToRegExp("*.tmp.md").test("draft.tmp.mdx")).toBe(false);
    expect(globToRegExp("a?c.md").test("abc.md")).toBe(true);
    expect(globToRegExp("a?c.md").test("ac.md")).toBe(false);
    expect(globToRegExp("a?c.md").test("a/c.md")).toBe(false); // ? does not cross /
    expect(globToRegExp("src/chunk.ts").test("src/chunk.ts")).toBe(true);
    expect(globToRegExp("src/chunk.ts").test("srcXchunkXts")).toBe(false); // dots are literal
  });

  it("matchGlob supports directory prefixes and brace alternation", () => {
    expect(matchGlob("templates/new.md", "templates/**")).toBe(true);
    expect(matchGlob("templates", "templates/**")).toBe(true); // the dir itself
    expect(matchGlob("other/x.md", "templates/**")).toBe(false);
    expect(matchGlob("notes/todo.md", "notes/todo.md")).toBe(true);
    expect(matchGlob("notes/todo.md", "notes")).toBe(true); // plain prefix
    expect(matchGlob("notes/todo.md", "notes/")).toBe(true);
    expect(matchGlob("a.md", "{a,b}.md")).toBe(true);
    expect(matchGlob("b.md", "{a,b}.md")).toBe(true);
    expect(matchGlob("c.md", "{a,b}.md")).toBe(false);
    expect(matchGlob("deep/x/y.md", "**/y.md")).toBe(true);
    expect(matchGlob("y.md", "**/y.md")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Ignore predicate                                                    */
/* ------------------------------------------------------------------ */

describe("makeIgnorePredicate", () => {
  const ignore = makeIgnorePredicate(["templates/**", "*.tmp.md", "archive/*"]);

  it("ignores configured patterns", () => {
    expect(ignore("templates/new.md")).toBe(true);
    expect(ignore("templates/deep/x.md")).toBe(true);
    expect(ignore("draft.tmp.md")).toBe(true);
    expect(ignore("archive/old.md")).toBe(true);
  });

  it("keeps regular files", () => {
    expect(ignore("notes/alpha.md")).toBe(false);
    expect(ignore("code/chunk.ts")).toBe(false);
    expect(ignore("templates.md")).toBe(false); // not under templates/
    expect(ignore("notes/draft.tmp.md")).toBe(false); // *.tmp.md is root-level only
  });

  it("always skips .orphanote state and dotfolders", () => {
    expect(ignore(".orphanote/report.json")).toBe(true);
    expect(ignore(".obsidian/plugins/x/main.js")).toBe(true);
    expect(ignore("notes/.hidden.md")).toBe(false); // hidden file, not a dotfolder
  });
});

/* ------------------------------------------------------------------ */
/* Per-folder strategies                                               */
/* ------------------------------------------------------------------ */

describe("strategyFor", () => {
  const strategies = {
    "projects/": "section" as const,
    "projects/active": "frontmatter" as const,
    daily: "inline" as const,
    "": "frontmatter" as const,
  };

  it("picks the longest matching folder prefix", () => {
    expect(strategyFor("projects/active/idea.md", strategies)).toBe("frontmatter");
    expect(strategyFor("projects/idea.md", strategies)).toBe("section");
    expect(strategyFor("daily/2024-01-01.md", strategies)).toBe("inline");
  });

  it("falls back to the vault-root entry", () => {
    expect(strategyFor("notes/alpha.md", strategies)).toBe("frontmatter");
  });

  it("falls back to 'inline' when nothing matches", () => {
    expect(strategyFor("notes/alpha.md", { "projects/": "section" })).toBe("inline");
    expect(strategyFor("notes/alpha.md", {})).toBe("inline");
  });

  it("matches folder names without trailing slash and root files", () => {
    expect(strategyFor("projects/idea.md", { projects: "section" })).toBe("section");
    expect(strategyFor("root.md", { "": "frontmatter" })).toBe("frontmatter");
  });

  it("ignores invalid strategy values", () => {
    expect(strategyFor("a.md", { "": "magic" as never })).toBe("inline");
  });
});

/* ------------------------------------------------------------------ */
/* Integration: config drives the indexer                              */
/* ------------------------------------------------------------------ */

describe("config integration with index()", () => {
  const files: VaultFile[] = [
    { path: "notes/alpha.md", content: "alpha links to [[beta]]" },
    { path: "notes/beta.md", content: "beta" },
    { path: "templates/scratch.md", content: "template [[beta]]" },
    { path: "draft.tmp.md", content: "scratch [[beta]]" },
    { path: "code/chunk.ts", content: "function parseChunk() {}" },
  ];

  it("ignore globs skip files during indexing", () => {
    const cfg = parseConfig(JSON.stringify({ ignore: ["templates/**", "*.tmp.md"] }));
    const idx = index(files, { isIgnored: makeIgnorePredicate(cfg.ignore) });
    expect([...idx.notes.keys()].sort()).toEqual(["notes/alpha.md", "notes/beta.md"]);
    expect(idx.code.size).toBe(1);
  });

  it("orphan rules from config change classification", () => {
    const cfg = parseConfig(
      JSON.stringify({ orphan: { noOutbound: false, stubBytes: 0 } }),
    );
    const idx = index(files, { rules: cfg.orphan });
    const byPath = new Map(idx.orphans.map((o) => [o.path, o]));
    // beta has no outbound but noOutbound is off; stubBytes 0 disables stubs.
    expect(byPath.get("notes/beta.md")).toBeUndefined();
    // alpha has no inbound -> still flagged.
    expect(byPath.get("notes/alpha.md")?.kinds).toEqual(["no-inbound"]);
  });

  it("per-folder strategies resolve the apply strategy for candidates", () => {
    const cfg = parseConfig(
      JSON.stringify({ strategies: { notes: "section", "": "frontmatter" } }),
    );
    expect(strategyFor("notes/alpha.md", cfg.strategies)).toBe("section");
    expect(strategyFor("top.md", cfg.strategies)).toBe("frontmatter");
  });
});

/* ------------------------------------------------------------------ */
/* File loading (temp vault, cleaned up)                               */
/* ------------------------------------------------------------------ */

describe("loading .orphanrc.json from disk", () => {
  it("reads a config file from a temp vault directory", async () => {
    await withTempVault(async (dir) => {
      await mkdir(join(dir, "notes"), { recursive: true });
      await writeFile(join(dir, ".orphanrc.json"), JSON.stringify({ minScore: 0.6, orphan: { stubBytes: 10 } }), "utf8");
      const raw = await import("node:fs/promises").then((fs) => fs.readFile(join(dir, ".orphanrc.json"), "utf8"));
      const cfg = loadConfig(raw);
      expect(cfg.minScore).toBe(0.6);
      expect(cfg.orphan.stubBytes).toBe(10);
    });
  });

  it("missing config file yields defaults", async () => {
    await withTempVault(async (dir) => {
      let raw: string | null = null;
      try {
        raw = await import("node:fs/promises").then((fs) => fs.readFile(join(dir, ".orphanrc.json"), "utf8"));
      } catch {
        raw = null;
      }
      expect(loadConfig(raw)).toEqual(DEFAULT_CONFIG);
    });
  });
});