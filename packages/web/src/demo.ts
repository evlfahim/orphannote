/**
 * Demo vault for the OrphanNote web UI.
 *
 * A small hand-crafted vault with orphan notes, shared tags, code references,
 * and open tasks so every candidate signal has something to rank. Used when
 * the page loads without a vault attached; linking writes to the in-memory
 * copy only (nothing leaves the browser).
 */

export const DEMO_VAULT: Readonly<Record<string, string>> = {
  "notes/alpha.md": `---
title: Alpha
tags: [chunking, typescript]
---

# Alpha

Notes about splitting large documents into chunks before embedding them.
See also the chunking pipeline write-up. #chunking
`,
  "notes/beta.md": `---
title: Beta
tags: [embedding, python]
---

# Beta

How embeddings are computed per chunk and stored in the local index. #embedding
`,
  "notes/gamma.md": `Chunking strategy for the indexer: split on headings first, then on
paragraphs, then hard-wrap long lines. The parseChunk helper in
src/chunk.ts implements this. #chunking
`,
  "notes/delta.md": `---
title: Delta
tags: [chunking]
---

# Delta

Short stub about chunk boundaries and overlap windows. #chunking
`,
  "notes/epsilon.md": `---
title: Epsilon
tags: [tasks]
---

# Epsilon

- [ ] Benchmark parseChunk against the 5k-note vault 📅 2024-12-01
- [x] Write the chunker unit tests
- [ ] Review the embedding cache eviction policy #task/42
`,
  "notes/zeta.md": `Random scratch note with no links and nothing to match against.
`,
  "code/chunk.ts": `export function parseChunk(text: string): string[] {
  const parts = text.split(/\\n\\n+/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

export function chunkWithOverlap(text: string, size = 512): string[] {
  return parseChunk(text);
}
`,
  "code/split.py": `def split_paragraphs(text):
    return [p for p in text.split("\\n\\n") if p.strip()]
`,
};