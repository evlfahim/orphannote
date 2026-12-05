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
node packages/cli/dist/index.js --version
```

The `scan`, `suggest`, `apply`, `undo`, and `watch` commands are wired up in later steps.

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

## Status

Step 1 of the plan is complete: the monorepo scaffold (workspaces, tsup, vitest, eslint, root scripts) is in place and `npm test` passes on an empty suite. Core features (parser, indexer, candidate engine, appliers, config, watch mode, full UI) land in subsequent steps — see `SENTRY-PLAN.md`.