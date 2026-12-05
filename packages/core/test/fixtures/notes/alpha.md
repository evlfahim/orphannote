---
title: Alpha Project
aliases: [Alpha, A-Project]
tags: [project, active]
---

# Alpha Project

The Alpha project is our main parser rewrite. It parses markdown chunks
and links them together. See [[beta]] for the companion design doc.

- [ ] Finish the chunk parser for Alpha #task/12 📅 2024-11-20
- [x] Draft the Alpha RFC

```ts
// src/chunk.ts
export function parseChunk(input: string): Chunk[] {
  return splitChunks(input);
}
```

The parser lives in `src/chunk.ts` and exposes `parseChunk`.