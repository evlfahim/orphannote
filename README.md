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

# Re-index changed files on edit (chokidar + mtime cache), printing the orphan report
node packages/cli/dist/index.js watch --vault <vault> --interval 300
```

Every command writes a JSON report to `<vault>/.orphanote/report.json` (override with `--report <path>`); `--json` prints the same report to stdout. `apply` records an undo journal at `<vault>/.orphanote/undo.json` that `undo` replays.

### Incremental reindexing

`scan` and `watch` keep an mtime/size cache at `<vault>/.orphanote/cache.json`. On each pass only files whose stat changed are re-read; unchanged files are reused from the cache, so re-indexing a large vault after a small edit stays fast. The cache is versioned and self-healing: a missing or malformed cache simply triggers a full index. `watch` uses chokidar with write-stability detection and a debounce (`--interval <ms>`, default 300), and prints each `changed:`/`removed:` file plus the refreshed orphan list on every pass.

## Configuration (`.orphanrc.json`)

Every command loads `<vault>/.orphanrc.json` automatically (override with `--config <path>`). All fields are optional; missing values fall back to defaults.

```json
{
  "ignore": ["templates/**", "*.tmp.md", "archive/*"],
  "minScore": 0.3,
  "orphan": {
    "noInbound": true,
    "noOutbound": true,
    "aliasOnly": true,
    "stubBytes": 200
  },
  "strategies": {
    "notes": "section",
    "projects/active": "frontmatter",
    "": "inline"
  },
  "frontmatterField": "links"
}
```

| Field | Meaning | Default |
| --- | --- | --- |
| `ignore` | Glob patterns skipped during indexing (`**`, `*`, `?`, `{a,b}`; a bare `dir` or `dir/` matches everything under it). `.orphanote/` and dotfolders are always skipped. | `[".obsidian/**", ".git/**", "node_modules/**"]` |
| `minScore` | Minimum candidate score to suggest (0–1). CLI `--min-score` overrides it. | `0.2` |
| `orphan.noInbound` | Flag notes with zero inbound links. | `true` |
| `orphan.noOutbound` | Flag notes with zero outbound links. | `true` |
| `orphan.aliasOnly` | Flag notes mentioned only via alias. | `true` |
| `orphan.stubBytes` | Byte size below which a note counts as a stub (0 disables). | `200` |
| `strategies` | Per-folder apply strategy (`inline`, `section`, `frontmatter`); longest folder-prefix key wins, `""` is the vault-root default. | `{}` (inline) |
| `frontmatterField` | Frontmatter field used by the `frontmatter` strategy. | `"links"` |

The core exposes the same machinery as pure functions — `loadConfig`, `parseConfig`, `mergeConfig`, `globToRegExp`, `matchGlob`, `makeIgnorePredicate`, `strategyFor` — so the web UI and Obsidian plugin can reuse it without Node APIs.

## Web UI usage

```bash
npm run build --workspace=@orphanote/web   # static build into packages/web/dist
npm run dev --workspace=@orphanote/web     # local dev server
npx vite preview --outDir packages/web/dist  # serve the built app locally
```

The UI is a Preact + Vite app that runs the same pure `@orphanote/core` engine entirely in the browser — no network calls, no accounts. It boots against an in-memory demo vault (`packages/web/src/demo.ts`) so you can try the full workflow immediately:

- **Orphan list** (left): every flagged note with its orphan kinds (`no inbound`, `stub`, …) and link counts; click to select.
- **Ranked candidates** (middle): for the selected note, every suggestion with its score, apply strategy, and explainable reasons ("shares 3 tags", "matches fn parseChunk", …). Accept with the **link** button or the `a` key; dismiss with **skip** / `s`; move with `j`/`k` or the arrow keys.
- **Diff preview** (right): the exact unified diff the one-click link would write, refreshed live as you move between candidates or change the strategy (inline / section / frontmatter / per-folder default).
- **Undo last link** restores the previous file contents from the in-session undo journal.

The session logic (`packages/web/src/session.ts`) and the in-memory `VaultAdapter` (`packages/web/src/vault.ts`) are framework-free and unit-tested in a node environment:

```bash
npx vitest run --dir packages/web
```

## Obsidian plugin

```bash
npm run package --workspace packages/obsidian   # produces packages/obsidian/main.js
```

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/orphanote/` to load it.

The plugin is a thin shell over the core: `ObsidianVaultAdapter` implements the core `VaultAdapter` over Obsidian's `Vault`/`TFile` API (listing markdown/code files, reading/writing via `Vault.read`/`Vault.modify`, resolving link targets through `MetadataCache`), and the "Find orphan notes" command opens a modal that runs the same pipeline as the CLI — `indexVault` → `suggest` → `applyLink` — rendering each orphan note with up to five ranked candidates, their score and reason strings, a strategy selector (inline / section / frontmatter), and a one-click **Link** button. Every application is recorded in a shared `UndoJournal`, restorable via the "Undo last link" command or the button in the modal. An optional `.orphanrc.json` at the vault root configures ignore globs, min score, orphan rules, and per-folder strategies.

```bash
npx vitest run packages/obsidian/test/vault.test.ts   # adapter tests over a fake Vault API
```

## Core library

`@orphanote/core` exports a pure markdown parser (`parseNote`, `parseFrontmatter`, `parseTaskMeta`) that extracts frontmatter, headings, wikilinks with aliases, markdown links, inline `#tags`, `- [ ]` tasks (with due/priority/id), and code references from fenced blocks and backticked repo paths.

It also exports an indexer (`index`, `indexVault`, `findOrphans`) that resolves wikilinks/markdown links/aliases into a graph and classifies orphan notes (`no-inbound`, `no-outbound`, `isolated`, `alias-only`, `stub`), a candidate engine (`suggest`) that ranks link candidates with explainable scores, and pure link appliers (`applyInline`, `applySection`, `applyFrontmatter`, `applyLink`, `applyCandidates`, `UndoJournal`) that patch notes with inline `[[Note]]` mentions, `## Linked from` sections, or frontmatter fields — each returning `{patched, diff}` plus an undo journal entry. Run the tests with:

```bash
npx vitest run packages/core/test/parse.test.ts
npx vitest run packages/core/test/orphans.test.ts
npx vitest run packages/core/test/suggest.test.ts
npx vitest run packages/core/test/apply.test.ts
npx vitest run packages/core/test/config.test.ts
```

## Benchmark

A 5,000-note synthetic vault benchmark asserts that a full index completes under 10s and an incremental reindex (one edited note, everything else served from the mtime cache) completes under 1s:

```bash
npm run bench          # vitest bench; exits non-zero when a budget is exceeded
npx tsx bench/run.ts   # plain-node harness printing a timing report
```

The vault is generated deterministically (`bench/generate.ts`, seeded PRNG): 5,000 markdown notes across five folders with frontmatter, tags, headings, wikilinks, tasks, and fenced code blocks, plus three code files. `bench/scenarios.ts` holds the pure scenario functions; `bench/suites.bench.ts` wraps them in vitest bench suites that throw on budget overrun.

## Status

