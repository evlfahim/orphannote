# Changelog

All notable changes to this project are documented in this file.

## 0.1.0

Initial release.

### Core engine (`@orphanote/core`)

- Markdown parser: frontmatter, headings, `[[wikilinks]]` with aliases, markdown links, inline `#tags`, `- [ ]` tasks (with due/priority/id), and code references from fenced blocks and backticked repo paths.
- Indexer that resolves wikilinks, markdown links, and aliases into a graph and classifies orphan notes: `no-inbound`, `no-outbound`, `isolated`, `alias-only`, and `stub` (under a configurable byte threshold).
- Candidate engine blending BM25 text overlap, tag/frontmatter overlap, filename+alias fuzzy match, code identifier match, and open-task keyword match into weighted scores.
- Explainable scores: every suggestion carries human-readable reason strings ("shares 3 tags", "matches fn parseChunk in src/chunk.ts", "task #2024-11 due").
- Code awareness: parses fenced blocks and repo paths to link notes to functions, files, and symbols.
- Task awareness: extracts `- [ ]` lines and links notes to the tasks they describe.
- Pure link appliers with three strategies — inline `[[Note]]` mention, appended `## Linked from` section, and frontmatter field — each returning `{patched, diff}` plus an undo journal entry.
- Batch mode: `applyCandidates` accepts all candidates above a confidence threshold in one call.
- Config loading (`.orphanrc.json`): ignore globs, min score, orphan rules, per-folder strategies; malformed input falls back to defaults or a clear `ConfigError`.
- Framework-free `VaultAdapter` interface (`listFiles`, `readFile`, `writeFile`, `resolvePath`, `exists`) so the same engine powers every surface.

### CLI (`@orphanote/cli`)

- `scan`, `suggest`, `apply`, `undo`, and `watch` commands, each writing a JSON report to `<vault>/.orphanote/report.json`.
- Dry-run diff preview before any write; undo journal at `<vault>/.orphanote/undo.json` restores the last N applied files.
- Incremental reindexing with a versioned, self-healing mtime/size cache; chokidar watch mode with write-stability detection and debounce.

### Web UI (`@orphanote/web`)

- Preact + Vite app running the core engine entirely in the browser — no network calls, no accounts.
- Orphan list, ranked candidates with reasons, live unified diff preview, one-click link, keyboard accept/skip (`a`/`s`, `j`/`k`, arrows), and undo last link.
- Boots against an in-memory demo vault for immediate try-out.

### Obsidian plugin (`@orphanote/obsidian`)

- `ObsidianVaultAdapter` implementing the core `VaultAdapter` over Obsidian's `Vault`/`TFile` API.
- "Find orphan notes" command opening a modal that reuses core `suggest`/`applyLink`: ranked candidates with score and reasons, strategy selector, one-click Link, and "Undo last link".

### Performance

- 5,000-note synthetic vault benchmark: full index under 10s (measured ~0.4s) and incremental reindex under 1s (measured ~0.4s) via `npm run bench`.

### Quality

- 196 vitest tests across all packages, including edge cases: missing vault directory, malformed `.orphanrc.json`, and empty vault.
- ESLint (flat config, typescript-eslint) and `tsc --noEmit` typecheck green for every package.
- Fully offline: no network calls, no accounts, no paid services.