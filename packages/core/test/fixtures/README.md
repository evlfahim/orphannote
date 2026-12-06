# Fixture vault

Small deterministic vault used by core tests (steps 3–12).

- `notes/alpha.md` — rich note: frontmatter (title, aliases, tags), wikilink
  to beta, tasks (one open with `#task/12` and a due date, one done), a fenced
  `ts` block defining `parseChunk`, and a repo-path mention of `src/chunk.ts`.
- `notes/beta.md` — links to alpha, has an open task, mentions `parseChunk`
  and `src/chunk.ts` in prose.
- `notes/gamma.md` — isolated stub: no inbound, no outbound, under the stub
  threshold.
- `notes/delta.md` — linked to only via alias (`[[delta|the delta note]]`),
  so it exercises the alias-only orphan rule; links out to beta twice.
- `notes/epsilon.md` — links to delta and alpha by alias/title, but nothing
  links to it (no inbound); contains a fenced `python` block with
  `split_chunks`.
- `code/chunk.ts` — defines `Chunk`, `parseChunk`, `splitChunks` (code-ref
  matching target).
- `code/split.py` — defines `split_chunks`, `merge_chunks`.

Expected graph shape (resolved links):
- alpha → beta
- beta → alpha
- delta → beta (twice)
- epsilon → delta (alias), alpha
- gamma → (nothing); inbound: none
- delta inbound: only the alias mention from epsilon