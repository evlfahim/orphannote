# OrphanNote

> A local-first indexer that finds notes with no real links and hands you ranked, explainable link candidates (tasks, code identifiers, tags, text) that you connect with a single click instead of squinting at a graph.

Task: OrphanNote: local-first orphan note finder linking unlinked notes to tasks/code with one-click link; better than graph views by ending in one link action #obsidian #web _(idea from Jarvis)_

## Why it is better than what exists
- Obsidian graph view (shows orphans but gives no action)
- Obsidian core 'Unlinked mentions' (exact-title matches only, no suggestions)
- Dataview/manual queries for orphan lists
- Smart Connections & AI-link plugins (need API keys or paid services)
- One-off orphan-finder scripts with no undo or code/task awareness

## Features
- Orphan detection: zero inbound links, zero outbound links, alias-only mentions, and stub notes under a size threshold
- Candidate engine blending BM25 text overlap, tag/frontmatter overlap, filename+alias fuzzy match, code identifier match, and open-task keyword match
- Explainable scores: every suggestion carries the reasons ('shares 3 tags', 'matches fn parseChunk in src/chunk.ts', 'task #2024-11 due')
- Code awareness: parses fenced blocks and repo paths to link notes to functions, files, and symbols
- Task awareness: extracts `- [ ]` lines and links notes to the tasks they describe
- One-click apply with three strategies: inline `[[Note]]` at cursor/anchor, appended `## Linked from` section, or frontmatter field
- Dry-run diff preview before any write, plus an undo journal (`undo` restores the last N applied files)
- Batch mode: accept all candidates above a confidence threshold in one command
- Incremental reindex with mtime cache and chokidar watch mode for large vaults
- Config via `.orphanrc.json`: ignore globs, min score, orphan rules, per-folder strategies
- Three surfaces on one core: CLI, local web UI, and Obsidian plugin wrapper
- Fully offline: no network calls, no accounts, no paid services

## Stack
TypeScript + Node 20 monorepo (npm workspaces): packages/core (pure TS, zero Obsidian/DOM deps), packages/cli (commander + chokidar), packages/web (Preact + Vite, static build served locally), packages/obsidian (Obsidian API wrapper); vitest + tsup, JSON index cache, no database or cloud services

## Becoming a plugin
Core is a framework-free library exposing `VaultAdapter` (listFiles, readFile, writeFile, resolvePath) and pure functions `index`, `findOrphans`, `suggest`, `applyLink`. packages/obsidian implements VaultAdapter over Obsidian's `Vault`/`TFile` API, registers a 'Find orphan notes' command that opens a modal rendering the same ranked list, and calls `applyLink` then `vault.modifyFile` — so the plugin is a ~200-line shell and the same core powers the CLI and web UI.

## Steps
- [x] 1. Scaffold the npm-workspaces monorepo (packages/core, cli, web, obsidian) with tsup, vitest, eslint and a root `npm test` script; verify with `npm test` passing on an empty suite.
- [x] 2. Define core types (VaultFile, Note, Link, Task, CodeRef, Candidate, Score, VaultAdapter) in `packages/core/src/types.ts` and add a fixture vault under `packages/core/test/fixtures`; verify with `npx tsc -p packages/core --noEmit`.
- [x] 3. Write the markdown parser: frontmatter, headings, `[[wikilinks]]` with aliases, markdown links, `#tags`, `- [ ]` tasks, fenced code blocks; verify with `npx vitest run packages/core/test/parse.test.ts`.
- [x] 4. Build the indexer that resolves links and aliases into a graph and classifies orphans (no inbound, no outbound, stub); verify with `npx vitest run packages/core/test/orphans.test.ts`.
- [x] 5. Implement the candidate engine (BM25 + tag/frontmatter overlap + filename fuzzy + code identifier + task keyword) returning weighted scores with reason strings; verify with `npx vitest run packages/core/test/suggest.test.ts` against golden scores.
- [x] 6. Implement pure link appliers for inline mention, `## Linked from` section, and frontmatter field, each returning `{patched, diff}` plus an undo journal entry; verify with `npx vitest run packages/core/test/apply.test.ts`.
- [x] 7. Build the CLI with `scan`, `suggest`, `apply`, `undo`, `watch` commands writing a JSON report; verify with `node packages/cli/dist/index.js scan --vault packages/core/test/fixtures --json`.
- [x] 8. Add `.orphanrc.json` config loading with ignore globs, min-score, orphan rules and per-folder strategies; verify with `npx vitest run packages/core/test/config.test.ts`.
- [x] 9. Add incremental reindexing with an mtime cache and chokidar watch mode; verify with `node packages/cli/dist/index.js watch --vault packages/core/test/fixtures` reporting a changed file on edit.
- [x] 10. Build the Preact+Vite web UI: orphan list, ranked candidates with reasons, diff preview, one-click link, keyboard accept/skip; verify with `npm run build --workspace packages/web && npx vitest run --dir packages/web`.
- [x] 11. Write packages/obsidian: VaultAdapter over the Obsidian Vault API, a 'Find orphan notes' command, and a modal that reuses core `suggest`/`applyLink`; verify with `npm run package --workspace packages/obsidian` producing `main.js`.
- [x] 12. Add a 5,000-note synthetic vault benchmark asserting full index under 10s and incremental reindex under 1s; verify with `npm run bench`.
- [x] 13. Write README.md with install, CLI usage, web UI usage, config reference, and a step-by-step 'turn it into a plugin' section; verify with `npm test && npm run lint` green.
- [x] 14. Fix the mtime cache bug so code files (chunk.ts, split.py) store mtimeMs and watch mode reuses unchanged files instead of reporting all as changed
- [x] 15. Run npm run bench and confirm the 5,000-note index-under-10s and incremental-under-1s claims
- [x] 16. Fix the keyboard test in `packages/web/test/ui.test.tsx`: replace the `press()` helper to use `window.dispatchEvent(new KeyboardEvent('keydown', {key: ...}))` instead of directly calling the captured handler, so Preact's scheduler flushes re-renders; verify with `npx vitest run packages/web/test/ui.test.tsx` — all 6 tests pass
- [x] 17. Add edge-case test: missing vault directory (non-existent path) — core `index()` should throw a clear error, CLI `scan` should exit with message, web UI should show an error banner; verify with `npx vitest run packages/core/test/edge-missing-vault.test.ts`
- [ ] 18. Add edge-case test: malformed `.orphanrc.json` (invalid JSON, missing required fields, wrong types) — config loader should return defaults or a clear parse error; verify with `npx vitest run packages/core/test/edge-bad-config.test.ts`
- [ ] 19. Add edge-case test: empty vault (directory exists but contains zero `.md` files) — `index()` returns empty graph, `findOrphans()` returns empty list, web UI shows 'no orphans' message; verify with `npx vitest run packages/core/test/edge-empty-vault.test.ts`
- [ ] 20. Add tests for edge cases: missing vault, malformed .orphanrc.json, and empty vault
