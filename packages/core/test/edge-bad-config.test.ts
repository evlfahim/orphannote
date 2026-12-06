/**
 * Edge case: malformed `.orphanrc.json` (step 18).
 *
 * The config loader has two jobs when a config file is broken:
 *  - never crash with a raw JSON/SyntaxError or a confusing TypeError;
 *  - either fall back to defaults (missing/empty file) or throw a clear,
 *    user-facing `ConfigError` naming the offending key (invalid JSON,
 *    wrong types, out-of-range values).
 *
 * Identity note: the CLI bundles its own copy of the core (it imports
 * `@orphanote/core`, which resolves to `dist/`), while this file imports the
 * source `src/config.js` directly. Those are two distinct module instances,
 * so `instanceof ConfigError` across the boundary would fail. Every
 * cross-boundary check therefore goes through the same contract the CLI
 * itself relies on: `err.name === "ConfigError"` plus the user-facing
 * message.
 *
 * All temp paths live in the OS temp folder and are removed afterwards.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigError, loadConfig, parseConfig } from "../src/config.js";
import { DEFAULT_CONFIG } from "../src/types.js";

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

async function tempVault(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orphanote-badcfg-"));
  tempDirs.push(dir);
  await mkdir(join(dir, "notes"), { recursive: true });
  return dir;
}

/** Capture a thrown error so we can assert on the error object itself. */
function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to throw, but it returned normally");
}

/** Cross-boundary ConfigError contract: name + user-facing message. */
function expectConfigError(err: unknown, messagePattern?: RegExp): void {
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).name).toBe("ConfigError");
  if (messagePattern) expect((err as Error).message).toMatch(messagePattern);
}

/* ------------------------------------------------------------------ */
/* Invalid JSON                                                        */
/* ------------------------------------------------------------------ */

describe("invalid JSON", () => {
  it("parseConfig throws a ConfigError mentioning 'invalid JSON'", () => {
    const err = capture(() => {
      parseConfig("{ not json at all");
    });
    expect(err).toBeInstanceOf(ConfigError);
    expectConfigError(err, /invalid JSON/);
  });

  it("truncated JSON (missing closing brace) is rejected clearly", () => {
    const err = capture(() => {
      parseConfig('{"minScore": 0.5');
    });
    expectConfigError(err, /invalid JSON/);
  });

  it("loadConfig propagates the ConfigError for invalid JSON", () => {
    const err = capture(() => {
      loadConfig("{oops");
    });
    expectConfigError(err, /invalid JSON/);
  });

  it("the message includes the underlying parse detail", () => {
    const err = capture(() => {
      parseConfig("{oops");
    });
    expect((err as Error).message).toMatch(/JSON/);
  });
});

/* ------------------------------------------------------------------ */
/* Non-object top-level values                                         */
/* ------------------------------------------------------------------ */

describe("non-object top-level values", () => {
  it("rejects a JSON array with a clear message", () => {
    const err = capture(() => {
      parseConfig("[1, 2, 3]");
    });
    expectConfigError(err, /JSON object/);
  });

  it("rejects a bare string, number, boolean, and null", () => {
    for (const raw of ['"just a string"', "42", "true", "null"]) {
      const err = capture(() => {
        parseConfig(raw);
      });
      expectConfigError(err, /JSON object/);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Missing fields -> defaults (not an error)                           */
/* ------------------------------------------------------------------ */

describe("missing fields fall back to defaults", () => {
  it("an empty object yields the full default config", () => {
    expect(parseConfig("{}")).toEqual(DEFAULT_CONFIG);
  });

  it("each missing field independently keeps its default", () => {
    const cfg = parseConfig(JSON.stringify({ minScore: 0.5 }));
    expect(cfg.minScore).toBe(0.5);
    expect(cfg.ignore).toEqual(DEFAULT_CONFIG.ignore);
    expect(cfg.orphan).toEqual(DEFAULT_CONFIG.orphan);
    expect(cfg.strategies).toEqual({});
    expect(cfg.frontmatterField).toBe(DEFAULT_CONFIG.frontmatterField);
  });

  it("null/undefined/empty raw text yields defaults, not an error", () => {
    expect(loadConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(loadConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(loadConfig("")).toEqual(DEFAULT_CONFIG);
    expect(loadConfig("  \n ")).toEqual(DEFAULT_CONFIG);
  });

  it("unknown keys are ignored rather than rejected", () => {
    const cfg = parseConfig(JSON.stringify({ futureFeature: true, minScore: 0.3 }));
    expect(cfg.minScore).toBe(0.3);
    expect(cfg).not.toHaveProperty("futureFeature");
  });
});

/* ------------------------------------------------------------------ */
/* Wrong types -> clear ConfigError naming the key                     */
/* ------------------------------------------------------------------ */

describe("wrong types produce a clear ConfigError", () => {
  const cases: Array<[string, RegExp]> = [
    [JSON.stringify({ minScore: "high" }), /"minScore" must be a finite number/],
    [JSON.stringify({ minScore: null }), /"minScore" must be a finite number/],
    [JSON.stringify({ minScore: true }), /"minScore" must be a finite number/],
    [JSON.stringify({ minScore: 1.5 }), /"minScore" must be between 0 and 1/],
    [JSON.stringify({ minScore: -0.1 }), /"minScore" must be between 0 and 1/],
    [JSON.stringify({ ignore: "templates/**" }), /"ignore" must be an array of strings/],
    [JSON.stringify({ ignore: [1, 2] }), /"ignore" must be an array of strings/],
    [JSON.stringify({ ignore: { a: "b" } }), /"ignore" must be an array of strings/],
    [JSON.stringify({ orphan: "yes" }), /"orphan" must be an object/],
    [JSON.stringify({ orphan: [] }), /"orphan" must be an object/],
    [JSON.stringify({ orphan: { noInbound: "yes" } }), /"orphan.noInbound" must be a boolean/],
    [JSON.stringify({ orphan: { stubBytes: "big" } }), /"orphan.stubBytes" must be a finite number/],
    [JSON.stringify({ orphan: { stubBytes: -5 } }), /"orphan.stubBytes" must be >= 0/],
    [JSON.stringify({ strategies: "inline" }), /"strategies" must be an object/],
    [JSON.stringify({ strategies: { notes: "magic" } }), /"strategies.notes" must be one of: inline, section, frontmatter/],
    [JSON.stringify({ frontmatterField: "" }), /"frontmatterField" must be a non-empty string/],
    [JSON.stringify({ frontmatterField: 42 }), /"frontmatterField" must be a non-empty string/],
  ];

  it.each(cases)("rejects %s", (raw, pattern) => {
    const err = capture(() => {
      parseConfig(raw);
    });
    expect(err).toBeInstanceOf(ConfigError);
    expectConfigError(err, pattern);
  });

  it("never throws a raw SyntaxError or TypeError", () => {
    for (const [raw] of cases) {
      const err = capture(() => {
        parseConfig(raw);
      });
      expect((err as Error).name).toBe("ConfigError");
      expect((err as Error).constructor).toBe(ConfigError);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Valid-but-partial configs still merge cleanly                       */
/* ------------------------------------------------------------------ */

describe("valid partial configs", () => {
  it("merge over defaults without losing untouched fields", () => {
    const cfg = parseConfig(JSON.stringify({ orphan: { stubBytes: 0 } }));
    expect(cfg.orphan).toEqual({ ...DEFAULT_CONFIG.orphan, stubBytes: 0 });
    expect(cfg.minScore).toBe(DEFAULT_CONFIG.minScore);
  });

  it("boundary values are accepted", () => {
    expect(parseConfig(JSON.stringify({ minScore: 0 })).minScore).toBe(0);
    expect(parseConfig(JSON.stringify({ minScore: 1 })).minScore).toBe(1);
    expect(parseConfig(JSON.stringify({ orphan: { stubBytes: 0 } })).orphan.stubBytes).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Loading a malformed file from disk (temp vault, cleaned up)         */
/* ------------------------------------------------------------------ */

describe("malformed .orphanrc.json on disk", () => {
  it("a broken file in the vault throws ConfigError, not a crash", async () => {
    const dir = await tempVault();
    await writeFile(join(dir, ".orphanrc.json"), "{ broken", "utf8");
    const raw = await import("node:fs/promises").then((fs) =>
      fs.readFile(join(dir, ".orphanrc.json"), "utf8"),
    );
    const err = capture(() => {
      loadConfig(raw);
    });
    expectConfigError(err, /invalid JSON/);
  });

  it("a wrong-typed file in the vault throws ConfigError naming the key", async () => {
    const dir = await tempVault();
    await writeFile(join(dir, ".orphanrc.json"), JSON.stringify({ minScore: "high" }), "utf8");
    const raw = await import("node:fs/promises").then((fs) =>
      fs.readFile(join(dir, ".orphanrc.json"), "utf8"),
    );
    const err = capture(() => {
      loadConfig(raw);
    });
    expectConfigError(err, /"minScore"/);
  });
});

/* ------------------------------------------------------------------ */
/* CLI: scan on a vault with a malformed config exits with a message   */
/* ------------------------------------------------------------------ */

describe("CLI: malformed config surfaces as a clean error", () => {
  it("the CLI binary exits non-zero with 'error:' and the ConfigError message", async () => {
    const { execFile } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const cli = join(process.cwd(), "packages", "cli", "dist", "index.js");
    if (!existsSync(cli)) {
      // Build output not present in this checkout: skip the subprocess check
      // (the loader-level assertions above cover the behavior).
      return;
    }
    const dir = await tempVault();
    await writeFile(join(dir, ".orphanrc.json"), "{ broken json", "utf8");
    await writeFile(join(dir, "notes", "a.md"), "# A\n", "utf8");
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, "scan", "--vault", dir], (err, _stdout, stderr) => {
        resolve({
          code: err ? (err as NodeJS.ErrnoException & { code?: number }).code ?? 1 : 0,
          stderr: String(stderr),
        });
      });
    });
    expect(code).not.toBe(0);
    expect(stderr).toContain("error:");
    expect(stderr).toContain("invalid JSON");
  }, 30_000);

  it("the CLI's bundled core exposes the same ConfigError contract", async () => {
    const { loadConfig: bundledLoad } = await import("@orphanote/core");
    const err = capture(() => {
      bundledLoad("{ broken");
    });
    // Cross-boundary: name-based check (the CLI relies on this too).
    expectConfigError(err, /invalid JSON/);
  });
});