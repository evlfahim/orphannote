/**
 * Candidate engine for OrphanNote.
 *
 * For each orphan note, ranks every other note (and code file) as a link
 * candidate by blending five explainable signals:
 *
 *  1. bm25     — BM25 text overlap between source query and target document
 *  2. tags     — tag + frontmatter value overlap
 *  3. filename — filename/title/alias fuzzy similarity (Levenshtein + tokens)
 *  4. code     — code identifier match (functions, classes, symbols, paths)
 *  5. tasks    — open-task keyword match against the target
 *
 * Every candidate carries a {@link Score} with per-signal components and
 * human-readable reason strings. Pure and framework-free.
 */

import type { VaultIndex } from "./indexer.js";
import type { Candidate, CodeRef, Note, Task } from "./types.js";

/* ------------------------------------------------------------------ */
/* Weights and options                                                 */
/* ------------------------------------------------------------------ */

/** Per-signal blend weights. Components are each in [0, 1]. */
export interface SignalWeights {
  bm25: number;
  tags: number;
  filename: number;
  code: number;
  tasks: number;
}

/** Default blend: text dominates, structure signals support it. */
export const DEFAULT_WEIGHTS: SignalWeights = {
  bm25: 0.35,
  tags: 0.25,
  filename: 0.15,
  code: 0.15,
  tasks: 0.1,
};

export interface SuggestOptions {
  /** Drop candidates whose total score is below this. Default 0.2. */
  minScore?: number;
  /** Weight overrides, merged over {@link DEFAULT_WEIGHTS}. */
  weights?: Partial<SignalWeights>;
  /**
   * Which notes to generate candidates for. Defaults to the orphan notes in
   * the index.
   */
  sources?: Iterable<string>;
  /** Maximum candidates kept per source note. Default: unlimited. */
  limitPerSource?: number;
}

/* ------------------------------------------------------------------ */
/* Tokenization                                                        */
/* ------------------------------------------------------------------ */

const TOKEN_RE = /[^a-z0-9]+/;

/** Lowercase word tokens (length >= 2) from arbitrary text. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(TOKEN_RE)
    .filter((t) => t.length >= 2);
}

function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}

/* ------------------------------------------------------------------ */
/* BM25                                                                */
/* ------------------------------------------------------------------ */

const BM25_K1 = 1.2;
const BM25_B = 0.75;

/** Inverted index over note/code documents for BM25 scoring. */
class Bm25Index {
  private tf = new Map<string, Map<string, number>>();
  private df = new Map<string, number>();
  private docLen = new Map<string, number>();
  private totalLen = 0;
  private docCount = 0;

  add(path: string, tokens: readonly string[]): void {
    const freq = new Map<string, number>();
    for (const t of tokens) freq.set(t, (freq.get(t) ?? 0) + 1);
    this.tf.set(path, freq);
    for (const t of freq.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.docLen.set(path, tokens.length);
    this.totalLen += tokens.length;
    this.docCount++;
  }

  /** Raw BM25 score of `query` tokens against document `path`. */
  score(query: readonly string[], path: string): number {
    const freq = this.tf.get(path);
    if (!freq || this.docCount === 0) return 0;
    const avgdl = this.totalLen / this.docCount;
    const dl = this.docLen.get(path) ?? 0;
    let s = 0;
    for (const t of new Set(query)) {
      const f = freq.get(t);
      if (!f) continue;
      const n = this.df.get(t) ?? 0;
      const idf = Math.log(1 + (this.docCount - n + 0.5) / (n + 0.5));
      s += (idf * (f * (BM25_K1 + 1))) / (f + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl));
    }
    return s;
  }
}

/** Map a raw BM25 score into [0, 1). */
function normalizeBm25(raw: number): number {
  if (raw <= 0) return 0;
  return 1 - Math.exp(-raw);
}

/* ------------------------------------------------------------------ */
/* Fuzzy filename matching                                             */
/* ------------------------------------------------------------------ */

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return m + n;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n]!;
}

function levenshteinSim(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return 1 - levenshtein(a, b) / maxLen;
}

/** Best fuzzy similarity between two sets of names (0..1). */
function nameSimilarity(aNames: readonly string[], bNames: readonly string[]): number {
  let best = 0;
  for (const a of aNames) {
    const aNorm = a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (aNorm === "") continue;
    const aTokens = new Set(aNorm.split(" "));
    for (const b of bNames) {
      const bNorm = b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (bNorm === "") continue;
      const sim = levenshteinSim(aNorm, bNorm);
      const bTokens = new Set(bNorm.split(" "));
      let shared = 0;
      for (const t of aTokens) if (bTokens.has(t)) shared++;
      const jaccard = shared / Math.min(aTokens.size, bTokens.size);
      best = Math.max(best, Math.max(sim, jaccard));
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Code identifiers                                                    */
/* ------------------------------------------------------------------ */

const DECL_RE = /\b(?:function|def|func|fn)\s+([A-Za-z_]\w*)|\bclass\s+([A-Za-z_]\w*)/g;

function basenameNoExt(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? base : base.slice(0, dot);
}

/** Identifiers declared in a code file's contents, lowercased. */
function codeFileIdentifiers(content: string): Set<string> {
  const ids = new Set<string>();
  for (const m of content.matchAll(DECL_RE)) {
    ids.add(((m[1] ?? m[2]) as string).toLowerCase());
  }
  return ids;
}

/** All identifier names a note exposes via its code refs, lowercased. */
function noteCodeNames(note: Note): Set<string> {
  const names = new Set<string>();
  for (const ref of note.codeRefs) {
    names.add(ref.name.toLowerCase());
    if (ref.kind === "file") names.add(basenameNoExt(ref.name).toLowerCase());
  }
  return names;
}

/** Original-cased display name for a lowercased identifier. */
function originalName(names: Iterable<string>, lower: string): string {
  for (const n of names) if (n.toLowerCase() === lower) return n;
  return lower;
}

/* ------------------------------------------------------------------ */
/* Signal computations                                                 */
/* ------------------------------------------------------------------ */

function metaSignal(
  source: Note,
  target: Note,
): { value: number; reasons: string[] } {
  const reasons: string[] = [];

  // Tag overlap: inline #tags plus frontmatter `tags`/`tag` values.
  const tagsOf = (note: Note): Set<string> => {
    const set = new Set(note.tags.map((t) => t.toLowerCase()));
    const fmTags = note.frontmatter.tags ?? note.frontmatter.tag;
    if (typeof fmTags === "string") set.add(fmTags.toLowerCase());
    if (Array.isArray(fmTags)) {
      for (const v of fmTags) if (typeof v === "string") set.add(v.toLowerCase());
    }
    return set;
  };
  const aTags = tagsOf(source);
  const bTags = tagsOf(target);
  const sharedTags = [...aTags].filter((t) => bTags.has(t));
  const tagPart =
    aTags.size > 0 && bTags.size > 0
      ? Math.min(1, sharedTags.length / Math.min(aTags.size, bTags.size))
      : 0;
  if (sharedTags.length > 0) {
    const shown = sharedTags.slice(0, 3).join(", ");
    const more = sharedTags.length > 3 ? ", …" : "";
    reasons.push(`shares ${sharedTags.length} tag${sharedTags.length === 1 ? "" : "s"}: ${shown}${more}`);
  }

  // Frontmatter value overlap (skip structural keys handled elsewhere).
  const SKIP = new Set(["title", "aliases", "tags"]);
  const fmValues = (note: Note): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [key, value] of Object.entries(note.frontmatter)) {
      if (SKIP.has(key.toLowerCase())) continue;
      if (typeof value === "string" && value.trim() !== "") {
        out.set(`${key.toLowerCase()}=${value.toLowerCase().trim()}`, key);
      }
    }
    return out;
  };
  const aFm = fmValues(source);
  const bFm = fmValues(target);
  const sharedFm: string[] = [];
  for (const [k, key] of aFm) {
    if (bFm.has(k)) sharedFm.push(key);
  }
  const fmPart =
    aFm.size > 0 && bFm.size > 0
      ? Math.min(1, sharedFm.length / Math.min(aFm.size, bFm.size))
      : 0;
  for (const key of sharedFm.slice(0, 2)) {
    reasons.push(`shares frontmatter ${key}`);
  }

  return { value: Math.min(1, 0.7 * tagPart + 0.3 * fmPart), reasons };
}

function codeSignal(
  source: Note,
  targetPath: string,
  targetNames: Set<string>,
): { value: number; reasons: string[] } {
  const sourceNames = noteCodeNames(source);
  const shared = [...sourceNames].filter((n) => targetNames.has(n));
  if (shared.length === 0) return { value: 0, reasons: [] };

  const reasons: string[] = [];
  const allNames = [...source.codeRefs.map((r) => r.name), ...targetNames];
  for (const name of shared.slice(0, 3)) {
    const ref: CodeRef | undefined = source.codeRefs.find(
      (r) => r.name.toLowerCase() === name || (r.kind === "file" && basenameNoExt(r.name).toLowerCase() === name),
    );
    // Prefer a declaration-style ref (function/class) for the label; code
    // identifiers are camelCase, so compare case-insensitively.
    const decl = source.codeRefs.find(
      (r) => (r.kind === "function" || r.kind === "class") && r.name.toLowerCase() === name,
    );
    const kind = decl?.kind ?? ref?.kind ?? "symbol";
    const label = kind === "function" ? "fn" : kind === "class" ? "class" : kind === "file" ? "file" : "symbol";
    reasons.push(`matches ${label} ${originalName(allNames, name)} in ${targetPath}`);
  }
  return { value: Math.min(1, shared.length / 3), reasons };
}

function taskSignal(
  source: Note,
  targetTokens: Set<string>,
  targetTitle: string,
): { value: number; reasons: string[] } {
  const open = source.tasks.filter((t) => !t.checked);
  if (open.length === 0) return { value: 0, reasons: [] };

  let best = 0;
  let bestTask: Task | null = null;
  for (const task of open) {
    const words = tokenize(task.text).filter((w) => w.length >= 3);
    if (words.length === 0) continue;
    let shared = 0;
    for (const w of words) if (targetTokens.has(w)) shared++;
    const coverage = shared / words.length;
    if (coverage > best) {
      best = coverage;
      bestTask = task;
    }
  }
  if (!bestTask || best === 0) return { value: 0, reasons: [] };

  const reasons: string[] = [];
  if (bestTask.id) {
    reasons.push(bestTask.due ? `task #${bestTask.id} due ${bestTask.due}` : `task #${bestTask.id}`);
  } else {
    const text = bestTask.text.length > 40 ? `${bestTask.text.slice(0, 40)}…` : bestTask.text;
    reasons.push(`open task "${text}"`);
  }

  // Mention the matched target title when the task text overlaps it.
  const titleTokens = tokenSet(targetTitle);
  let titleShared = 0;
  for (const w of tokenize(bestTask.text)) if (titleTokens.has(w)) titleShared++;
  if (titleShared > 0) reasons.push(`mentions "${targetTitle}"`);

  return { value: Math.min(1, best), reasons };
}

/* ------------------------------------------------------------------ */
/* Main entry point                                                    */
/* ------------------------------------------------------------------ */

/** Names (basename, title, aliases) used for fuzzy filename matching. */
function displayNames(path: string, note: Note | undefined): string[] {
  const names = [basenameNoExt(path)];
  if (note) {
    if (note.title !== basenameNoExt(path)) names.push(note.title);
    names.push(...note.aliases);
  }
  return names;
}

/**
 * Rank link candidates for orphan notes (or an explicit source set). Returns
 * candidates sorted by total score descending, filtered by `minScore`.
 */
export function suggest(index: VaultIndex, options: SuggestOptions = {}): Candidate[] {
  const weights: SignalWeights = { ...DEFAULT_WEIGHTS, ...options.weights };
  const minScore = options.minScore ?? 0.2;

  // BM25 corpus: every note body plus every code file's contents.
  const bm25 = new Bm25Index();
  const docTokens = new Map<string, string[]>();
  for (const note of index.notes.values()) {
    const tokens = tokenize(`${note.title}\n${note.body}`);
    docTokens.set(note.path, tokens);
    bm25.add(note.path, tokens);
  }
  for (const codeFile of index.code.values()) {
    const tokens = tokenize(codeFile.content);
    docTokens.set(codeFile.path, tokens);
    bm25.add(codeFile.path, tokens);
  }

  // Identifier sets for code-file targets.
  const codeIdents = new Map<string, Set<string>>();
  for (const codeFile of index.code.values()) {
    const ids = codeFileIdentifiers(codeFile.content);
    ids.add(basenameNoExt(codeFile.path).toLowerCase());
    codeIdents.set(codeFile.path, ids);
  }

  // Source set: orphans by default.
  const sourcePaths =
    options.sources !== undefined
      ? [...options.sources]
      : index.orphans.map((o) => o.path);

  // Existing resolved outbound links per source, to skip already-linked pairs.
  const linked = new Map<string, Set<string>>();
  for (const [src, links] of index.outbound) {
    const set = new Set<string>();
    for (const l of links) if (l.resolvedPath !== null) set.add(l.resolvedPath);
    linked.set(src, set);
  }

  const candidates: Candidate[] = [];
  for (const sourcePath of sourcePaths) {
    const source = index.notes.get(sourcePath);
    if (!source) continue;
    const alreadyLinked = linked.get(sourcePath) ?? new Set<string>();
    const queryTokens = docTokens.get(sourcePath) ?? [];
    const sourceNames = displayNames(sourcePath, source);

    const perSource: Candidate[] = [];
    const consider = (targetPath: string, targetNote: Note | undefined): void => {
      if (targetPath === sourcePath) return;
      if (alreadyLinked.has(targetPath)) return;

      const components: Record<string, number> = {};
      const reasons: string[] = [];

      // 1. BM25 text overlap.
      const bm25Raw = bm25.score(queryTokens, targetPath);
      components.bm25 = normalizeBm25(bm25Raw);
      if (components.bm25 > 0.1) reasons.push(`text overlap with ${targetPath}`);

      // 2. Tag/frontmatter overlap.
      if (targetNote) {
        const meta = metaSignal(source, targetNote);
        components.tags = meta.value;
        reasons.push(...meta.reasons);
      } else {
        components.tags = 0;
      }

      // 3. Filename + alias fuzzy match.
      const targetNames = displayNames(targetPath, targetNote);
      const fuzzy = nameSimilarity(sourceNames, targetNames);
      components.filename = fuzzy;
      if (fuzzy >= 0.5) {
        reasons.push(`filename similar to "${targetNames[0] ?? targetPath}"`);
      }

      // 4. Code identifier match.
      const targetIds = targetNote
        ? noteCodeNames(targetNote)
        : codeIdents.get(targetPath) ?? new Set<string>();
      const code = codeSignal(source, targetPath, targetIds);
      components.code = code.value;
      reasons.push(...code.reasons);

      // 5. Open-task keyword match.
      const targetDocTokens = new Set(docTokens.get(targetPath) ?? []);
      const tasks = taskSignal(source, targetDocTokens, targetNote?.title ?? basenameNoExt(targetPath));
      components.tasks = tasks.value;
      reasons.push(...tasks.reasons);

      let total = 0;
      for (const [name, weight] of Object.entries(weights)) {
        total += weight * (components[name] ?? 0);
      }
      total = Math.min(1, Math.max(0, total));
      if (total < minScore) return;

      perSource.push({
        source: sourcePath,
        target: targetPath,
        score: { total, components, reasons },
        strategy: "inline",
      });
    };

    for (const note of index.notes.values()) consider(note.path, note);
    for (const path of index.code.keys()) consider(path, undefined);

    perSource.sort((a, b) => b.score.total - a.score.total || (a.target < b.target ? -1 : 1));
    const limited =
      options.limitPerSource !== undefined ? perSource.slice(0, options.limitPerSource) : perSource;
    candidates.push(...limited);
  }

  candidates.sort((a, b) => b.score.total - a.score.total || (a.source < b.source ? -1 : 1));
  return candidates;
}