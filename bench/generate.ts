/**
 * Synthetic vault generator for the OrphanNote benchmark.
 *
 * Builds a deterministic vault of 5,000 markdown notes plus a handful of code
 * files, with realistic structure: frontmatter, tags, headings, wikilinks,
 * tasks, fenced code blocks, and a mix of linked and orphan notes.
 *
 * The generator is pure (seeded PRNG, no I/O) so the benchmark and any test
 * can reproduce the exact same vault.
 */

/* ------------------------------------------------------------------ */
/* Seeded PRNG (mulberry32)                                            */
/* ------------------------------------------------------------------ */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Vocabulary                                                          */
/* ------------------------------------------------------------------ */

const TOPICS = [
  "chunking", "parser", "indexer", "graph", "orphan", "candidate", "score",
  "frontmatter", "wikilink", "alias", "task", "priority", "due", "batch",
  "undo", "journal", "diff", "preview", "strategy", "inline", "section",
  "watch", "cache", "incremental", "reindex", "vault", "note", "link",
  "tag", "stub", "isolated", "mention", "resolve", "anchor", "heading",
  "code", "symbol", "function", "class", "identifier", "repo", "path",
  "config", "ignore", "glob", "folder", "threshold", "confidence", "rank",
];

const FOLDERS = ["notes", "projects", "areas", "archive", "daily"];

const CODE_FILES: Record<string, string> = {
  "src/chunk.ts": [
    "export function parseChunk(input: string): string[] {",
    "  return input.split(/\\n\\n/).map((c) => c.trim()).filter(Boolean);",
    "}",
    "export class ChunkIndex {",
    "  add(chunk: string): void {}",
    "}",
    "",
  ].join("\n"),
  "src/split.py": [
    "def split_text(text: str) -> list[str]:",
    "    return [c for c in text.split('\\n\\n') if c.strip()]",
    "",
    "class SplitIndex:",
    "    def add(self, chunk: str) -> None:",
    "        pass",
    "",
  ].join("\n"),
  "src/resolve.ts": [
    "export function resolvePath(target: string): string | null {",
    "  return null;",
    "}",
    "",
  ].join("\n"),
};

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */

export interface GeneratedVault {
  /** Vault-relative path -> file contents. */
  files: Map<string, string>;
  /** Number of markdown notes generated. */
  noteCount: number;
}

function pick<T>(rng: () => number, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length)]!;
}

function topicWords(rng: () => number, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(pick(rng, TOPICS));
  return out;
}

function sentence(rng: () => number, words: number): string {
  return topicWords(rng, words).join(" ");
}

/**
 * Generate a deterministic synthetic vault.
 *
 * @param noteCount number of markdown notes (default 5,000)
 * @param seed      PRNG seed (default 42)
 */
export function generateVault(noteCount = 5000, seed = 42): GeneratedVault {
  const rng = mulberry32(seed);
  const files = new Map<string, string>();

  // Code files first so notes can reference them.
  for (const [path, content] of Object.entries(CODE_FILES)) {
    files.set(path, content);
  }

  const usedPaths = new Set<string>(Object.keys(CODE_FILES));
  const notePaths: string[] = [];

  for (let i = 0; i < noteCount; i++) {
    // Distribute across folders with unique, deterministic names.
    const folder = FOLDERS[i % FOLDERS.length]!;
    const topic = TOPICS[i % TOPICS.length]!;
    const path = `${folder}/${topic}-${String(i).padStart(5, "0")}.md`;
    usedPaths.add(path);
    notePaths.push(path);

    const title = `${topic} note ${i}`;
    const tags = topicWords(rng, 2 + Math.floor(rng() * 3));
    const bodyWords = 60 + Math.floor(rng() * 140);

    const lines: string[] = [];
    lines.push("---");
    lines.push(`title: ${title}`);
    lines.push(`tags: [${tags.join(", ")}]`);
    lines.push(`created: 2024-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`);
    lines.push("---");
    lines.push("");
    lines.push(`# ${title}`);
    lines.push("");
    lines.push(sentence(rng, bodyWords) + ".");
    lines.push("");

    // A few headings and paragraphs.
    const sections = 1 + Math.floor(rng() * 3);
    for (let s = 0; s < sections; s++) {
      lines.push(`## ${sentence(rng, 3)}`);
      lines.push("");
      lines.push(sentence(rng, 20 + Math.floor(rng() * 30)) + ".");
      lines.push("");
    }

    // Wikilinks: ~70% of notes link to 1-4 earlier notes (creates a real graph).
    if (rng() < 0.7 && notePaths.length > 1) {
      const linkCount = 1 + Math.floor(rng() * 4);
      lines.push("## Links");
      lines.push("");
      for (let l = 0; l < linkCount; l++) {
        const target = notePaths[Math.floor(rng() * notePaths.length)]!;
        lines.push(`- [[${target}]]`);
      }
      lines.push("");
    }

    // Tasks in ~40% of notes.
    if (rng() < 0.4) {
      lines.push("## Tasks");
      lines.push("");
      const taskCount = 1 + Math.floor(rng() * 3);
      for (let t = 0; t < taskCount; t++) {
        const done = rng() < 0.3;
        const id = `#task/${i * 10 + t}`;
        const due = rng() < 0.5 ? ` 📅 2024-${String(1 + (i % 12)).padStart(2, "0")}-28` : "";
        lines.push(`- [${done ? "x" : " "}] ${id} ${sentence(rng, 6)}${due}`);
      }
      lines.push("");
    }

    // Fenced code block in ~25% of notes, referencing a code file.
    if (rng() < 0.25) {
      const codePath = pick(rng, Object.keys(CODE_FILES));
      lines.push(`## Code (${codePath})`);
      lines.push("");
      lines.push("```ts");
      lines.push(`// see ${codePath}`);
      lines.push("export function example() {}");
      lines.push("```");
      lines.push("");
    }

    // Inline #tags sprinkled through the body.
    if (rng() < 0.5) {
      lines.push(`Related: #${pick(rng, tags)} #${pick(rng, TOPICS)}`);
      lines.push("");
    }

    files.set(path, lines.join("\n") + "\n");
  }

  return { files, noteCount };
}