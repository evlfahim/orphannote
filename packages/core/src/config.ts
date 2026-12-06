/**
 * `.orphanrc.json` configuration loading for OrphanNote.
 *
 * Pure and framework-free: the loader takes the raw JSON text (the caller —
 * CLI, web UI, or Obsidian plugin — reads the file through its own adapter).
 *
 * The config controls:
 *  - `ignore`            — glob patterns skipped during indexing
 *  - `minScore`          — minimum candidate score to suggest
 *  - `orphan`            — orphan detection rules (no-inbound, no-outbound,
 *                          alias-only, stub size threshold)
 *  - `strategies`        — per-folder apply strategies (longest folder prefix
 *                          wins; "" matches the vault root)
 *  - `frontmatterField`  — frontmatter field used by the "frontmatter" strategy
 */

import {
  DEFAULT_CONFIG,
  type ApplyStrategy,
  type OrphanNoteConfig,
  type OrphanRules,
} from "./types.js";

/* ------------------------------------------------------------------ */
/* Glob matching                                                       */
/* ------------------------------------------------------------------ */

/**
 * Compile a glob pattern into a regex. Supported syntax:
 *  - `**`      — any number of path segments (including none)
 *  - `*`       — any run of characters within one segment (not `/`)
 *  - `?`       — a single character within one segment
 *  - `{a,b}`   — brace alternation (nesting not supported)
 * Everything else is matched literally.
 */
export function globToRegExp(pattern: string): RegExp {
  const parts: string[] = [];
  for (const p of expandBraces(pattern)) {
    let i = 0;
    let src = "";
    while (i < p.length) {
      const ch = p[i]!;
      if (ch === "*") {
        if (p[i + 1] === "*") {
          // `**` — any characters including path separators.
          src += ".*";
          i += 2;
          // Consume an optional trailing slash after `**` (e.g. "dir/**/x").
          if (p[i] === "/") i++;
        } else {
          // `*` — any run of characters within one segment.
          src += "[^/]*";
          i++;
        }
      } else if (ch === "?") {
        src += "[^/]";
        i++;
      } else {
        src += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        i++;
      }
    }
    parts.push(src);
  }
  return new RegExp(`^(?:${parts.join("|")})$`);
}

/** Expand `{a,b}` alternations into separate patterns (one level deep). */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  let depth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const body = pattern.slice(open + 1, close);
  const out: string[] = [];
  for (const alt of body.split(",")) {
    for (const rest of expandBraces(head + alt + tail)) out.push(rest);
  }
  return out;
}

/**
 * Whether a vault-relative path matches a glob pattern. A pattern ending in
 * a double-star suffix also matches everything inside the directory, and a
 * directory-style pattern matches files under it.
 */
export function matchGlob(path: string, pattern: string): boolean {
  const norm = path.replace(/^\.\//, "").replace(/\\/g, "/");
  for (const p of expandBraces(pattern)) {
    const regex = globToRegExp(p);
    if (regex.test(norm)) return true;
    // "dir/**" style: also match anything under "dir/".
    const dirMatch = /^(.*)\/\*\*[/]*$/.exec(p);
    if (dirMatch) {
      const dir = dirMatch[1] ?? "";
      if (norm === dir || norm.startsWith(`${dir}/`)) return true;
    }
    // Plain directory prefix: "templates" or "templates/" matches "templates/x.md".
    const plain = p.replace(/\/+$/, "");
    if (plain !== "" && !/[*?{]/.test(plain) && (norm === plain || norm.startsWith(`${plain}/`))) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Ignore predicate                                                    */
/* ------------------------------------------------------------------ */

/**
 * Build an ignore predicate from a list of glob patterns. The predicate also
 * skips the OrphanNote state folder (`.orphanote/`) and any dotfolder.
 */
export function makeIgnorePredicate(patterns: readonly string[]): (path: string) => boolean {
  const compiled = patterns.map(globToRegExp);
  return (path: string): boolean => {
    const norm = path.replace(/^\.\//, "").replace(/\\/g, "/");
    if (norm.startsWith(".orphanote/")) return true;
    const segments = norm.split("/");
    // Dotfolders (any directory segment starting with ".") are always skipped,
    // but a hidden *file* (e.g. "notes/.hidden.md") is not.
    if (segments.slice(0, -1).some((seg) => seg.startsWith(".") && seg.length > 1)) return true;
    for (const regex of compiled) if (regex.test(norm)) return true;
    for (const p of patterns) if (matchGlob(norm, p)) return true;
    return false;
  };
}

/* ------------------------------------------------------------------ */
/* Per-folder strategies                                               */
/* ------------------------------------------------------------------ */

const STRATEGIES: readonly ApplyStrategy[] = ["inline", "section", "frontmatter"];

function isStrategy(value: unknown): value is ApplyStrategy {
  return typeof value === "string" && (STRATEGIES as readonly string[]).includes(value);
}

/**
 * Resolve the apply strategy for a source note path using the per-folder
 * `strategies` map. The longest matching folder prefix wins; `""` matches
 * every path (the vault-root default). Falls back to `fallback` (default
 * "inline") when nothing matches.
 */
export function strategyFor(
  path: string,
  strategies: Readonly<Record<string, ApplyStrategy>>,
  fallback: ApplyStrategy = "inline",
): ApplyStrategy {
  const norm = path.replace(/^\.\//, "").replace(/\\/g, "/");
  let best: { prefix: string; strategy: ApplyStrategy } | null = null;
  for (const [prefix, strategy] of Object.entries(strategies)) {
    if (!isStrategy(strategy)) continue;
    const p = prefix.replace(/^\.\//, "").replace(/\/+$/, "");
    const matches =
      p === "" ? true : norm === p || norm.startsWith(`${p}/`) || norm.startsWith(`${p}.`);
    if (matches && (best === null || p.length > best.prefix.length)) {
      best = { prefix: p, strategy };
    }
  }
  return best?.strategy ?? fallback;
}

/* ------------------------------------------------------------------ */
/* Validation and merging                                              */
/* ------------------------------------------------------------------ */

/** Thrown when `.orphanrc.json` contains invalid values. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function fail(message: string): never {
  throw new ConfigError(message);
}

function asStringArray(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    fail(`"${key}" must be an array of strings`);
  }
  return value as string[];
}

function asNumber(value: unknown, key: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`"${key}" must be a finite number`);
  }
  return value;
}

function asBoolean(value: unknown, key: string): boolean {
  if (typeof value !== "boolean") fail(`"${key}" must be a boolean`);
  return value;
}

/** Validate a partial orphan-rules object, filling gaps with defaults. */
function validateOrphanRules(value: unknown): Partial<OrphanRules> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`"orphan" must be an object`);
  }
  const obj = value as Record<string, unknown>;
  const out: Partial<OrphanRules> = {};
  if (obj.noInbound !== undefined) out.noInbound = asBoolean(obj.noInbound, "orphan.noInbound");
  if (obj.noOutbound !== undefined) out.noOutbound = asBoolean(obj.noOutbound, "orphan.noOutbound");
  if (obj.aliasOnly !== undefined) out.aliasOnly = asBoolean(obj.aliasOnly, "orphan.aliasOnly");
  if (obj.stubBytes !== undefined) {
    const n = asNumber(obj.stubBytes, "orphan.stubBytes");
    if (n < 0) fail(`"orphan.stubBytes" must be >= 0`);
    out.stubBytes = n;
  }
  return out;
}

/** Validate a partial strategies map, filling gaps with defaults. */
function validateStrategies(value: unknown): Record<string, ApplyStrategy> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`"strategies" must be an object`);
  }
  const out: Record<string, ApplyStrategy> = {};
  for (const [folder, strategy] of Object.entries(value as Record<string, unknown>)) {
    if (!isStrategy(strategy)) {
      fail(`"strategies.${folder}" must be one of: ${STRATEGIES.join(", ")}`);
    }
    out[folder] = strategy;
  }
  return out;
}

/**
 * Merge a partial (already validated) config over the defaults. Unknown keys
 * are ignored so future config fields stay backward compatible.
 */
export function mergeConfig(partial: Partial<OrphanNoteConfig> = {}): OrphanNoteConfig {
  return {
    ignore: partial.ignore !== undefined ? [...partial.ignore] : [...DEFAULT_CONFIG.ignore],
    minScore: partial.minScore ?? DEFAULT_CONFIG.minScore,
    orphan: { ...DEFAULT_CONFIG.orphan, ...validateOrphanRules(partial.orphan) },
    strategies: validateStrategies(partial.strategies),
    frontmatterField: partial.frontmatterField ?? DEFAULT_CONFIG.frontmatterField,
  };
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

/**
 * Parse and validate `.orphanrc.json` contents. Throws {@link ConfigError}
 * with a descriptive message on malformed JSON or invalid values.
 */
export function parseConfig(raw: string): OrphanNoteConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    fail(`invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail(`config must be a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;

  const partial: Partial<OrphanNoteConfig> = {};
  if (obj.ignore !== undefined) partial.ignore = asStringArray(obj.ignore, "ignore");
  if (obj.minScore !== undefined) {
    const n = asNumber(obj.minScore, "minScore");
    if (n < 0 || n > 1) fail(`"minScore" must be between 0 and 1`);
    partial.minScore = n;
  }
  if (obj.orphan !== undefined) partial.orphan = validateOrphanRules(obj.orphan) as OrphanRules;
  if (obj.strategies !== undefined) partial.strategies = validateStrategies(obj.strategies);
  if (obj.frontmatterField !== undefined) {
    if (typeof obj.frontmatterField !== "string" || obj.frontmatterField.trim() === "") {
      fail(`"frontmatterField" must be a non-empty string`);
    }
    partial.frontmatterField = obj.frontmatterField;
  }

  return mergeConfig(partial);
}

/**
 * Load a config from raw `.orphanrc.json` text. When `raw` is null/undefined
 * (no config file present), returns the defaults.
 */
export function loadConfig(raw: string | null | undefined): OrphanNoteConfig {
  if (raw === null || raw === undefined || raw.trim() === "") return mergeConfig();
  return parseConfig(raw);
}