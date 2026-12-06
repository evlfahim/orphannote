# OrphanNote

> A local-first indexer that finds notes with no real links and hands you ranked, explainable link candidates (tasks, code identifiers, tags, text) that you connect with a single click instead of squinting at a graph.

Fully offline: no network calls, no accounts, no paid services.

## Monorepo layout

npm workspaces monorepo (TypeScript + Node 20+):

| Package | Path | Purpose |
| --- | --- | --- |
| `@orphanote/core` | `packages/core` | Pure TS library: parsing, indexing, orphan detection, candidate scoring, link application. Zero Obsidian/DOM/Node deps. |
| `@orphanote/cli` | `packages/cli` | CLI: `scan`, `suggest`, `apply`, `undo`, `watch` (commander + chokidar). |
| `@orphanote/web` | `packages/web` | Local web UI (Preact + Vite): orphan list, ranked candidates, diff preview, one-click link. |
| `@orphanote/obsidian` | `packages/obsidian` | Obsidian plugin wrapper: `VaultAdapter` over the Obsidian Vault API + a "Find orphan notes" command. |

## Getting started

```bash
npm install        # install all workspaces
npm run build      # build all packages (tsup for core/cli/obsidian, vite for web)
npm test           # vitest across all packages (passes with no tests yet)
npm run lint       # eslint (flat config, typescript-eslint)
npm run typecheck  # tsc --noEmit for every package
```

## CLI usage

```bash
npm run build --workspace=@orphanote/cli   # builds packages/cli/dist/index.js

# Index the vault and report orphan notes (writes <vault>/.orphanote/report.json)
node packages/cli/dist/index.js scan --vault <vault> --json

# Rank link candidates for orphan notes, with explainable reasons
node packages/cli/dist/index.js suggest --vault <vault> --limit 3

# Preview patches without writing (dry-run diff), then apply for real
node packages/cli/dist/index.js apply --vault <vault> --dry-run --source notes/gamma.md --target notes/alpha.md
node packages/cli/dist/index.js apply --vault <vault> --all --strategy section

# Restore the last applied file(s) from the undo journal
node packages/cli/dist/index.js undo --vault <vault> --count 1

# Re-scan on file changes (debounced), printing the orphan report
node packages/cli/dist/index.js watch --vault <vault>
```

Every command writes a JSON report to `<vault>/.orphanote/report.json` (override with `--report <path>`); `--json` prints the same report to stdout. `apply` records an undo journal at `<vault>/.orphanote/undo.json` that `undo` replays.

## Web UI usage

```bash
npm run build --workspace=@orphanote/web   # static build into packages/web/dist
npm run dev --workspace=@orphanote/web     # local dev server
```

## Obsidian plugin

```bash
npm run build --workspace=@orphanote/obsidian   # produces packages/obsidian/main.js
```

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/orphanote/` to load it.

## Core library

`@orphanote/core` exports a pure markdown parser (`parseNote`, `parseFrontmatter`, `parseTaskMeta`) that extracts frontmatter, headings, wikilinks with aliases, markdown links, inline `#tags`, `- [ ]` tasks (with due/priority/id), and code references from fenced blocks and backticked repo paths.

It also exports an indexer (`index`, `indexVault`, `findOrphans`) that resolves wikilinks/markdown links/aliases into a graph and classifies orphan notes (`no-inbound`, `no-outbound`, `isolated`, `alias-only`, `stub`), a candidate engine (`suggest`) that ranks link candidates with explainable scores, and pure link appliers (`applyInline`, `applySection`, `applyFrontmatter`, `applyLink`, `applyCandidates`, `UndoJournal`) that patch notes with inline `[[Note]]` mentions, `## Linked from` sections, or frontmatter fields — each returning `{patched, diff}` plus an undo journal entry. Run the tests with:

```bash
npx vitest run packages/core/test/parse.test.ts
npx vitest run packages/core/test/orphans.test.ts
npx vitest run packages/core/test/suggest.test.ts
npx vitest run packages/core/test/apply.test.ts
```

## Status

