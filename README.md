# OrphanNote

> A local-first indexer that finds notes with no real links and hands you ranked, explainable link candidates (tasks, code identifiers, tags, text) that you connect with a single click instead of squinting at a graph.

Fully offline: no network calls, no accounts, no paid services.

## Why OrphanNote?

Graph views show you that a note is disconnected — but they give you nothing to *do* about it. OrphanNote ends the workflow in a single link action: every suggestion carries a score, human-readable reasons, and a one-click apply with a dry-run diff and undo.

| | OrphanNote | Obsidian graph view | Obsidian "Unlinked mentions" | Smart Connections / AI-link plugins | One-off orphan scripts |
| --- | --- | --- | --- | --- | --- |
| Finds orphan notes | ✅ (no inbound, no outbound, alias-only, stubs) | ⚠️ shows them, no action | ❌ | ❌ | ⚠️ varies |
| Ranked link suggestions | ✅ BM25 + tags + fuzzy filename + code + tasks | ❌ | ❌ | ✅ | ❌ |
| Explainable scores ("shares 3 tags", "matches fn parseChunk") | ✅ | ❌ | ❌ | ⚠️ opaque | ❌ |
| Code & task awareness | ✅ parses fenced blocks, repo paths, `- [ ]` tasks | ❌ | ❌ | ❌ | ❌ |
| One-click apply with diff preview + undo | ✅ inline / section / frontmatter | ❌ | ❌ | ❌ | ❌ |
| Batch mode above a confidence threshold | ✅ | ❌ | ❌ | ⚠️ | ❌ |
| Works offline, no API keys | ✅ | ✅ | ✅ | ❌ needs keys/paid services | ✅ |
| CLI + web UI + Obsidian plugin on one core | ✅ | — | — | — | — |

## Features

- **Orphan detection** — zero inbound links, zero outbound links, alias-only mentions, and stub notes under a size threshold.
- **Candidate engine** — blends BM25 text overlap, tag/frontmatter overlap, filename+alias fuzzy match, code identifier match, and open-task keyword match into weighted scores.
- **Explainable scores** — every suggestion carries reason strings: *"shares 3 tags"*, *"matches fn parseChunk in src/chunk.ts"*, *"task #2024-11 due"*.
- **Code awareness** — parses fenced blocks and repo paths to link notes to functions, files, and symbols.
- **Task awareness** — extracts `- [ ]` lines and links notes to the tasks they describe.
- **One-click apply, three strategies** — inline `[[Note]]` at cursor/anchor, appended `## Linked from` section, or frontmatter field.
- **Safe writes** — dry-run diff preview before any write, plus an undo journal (`undo` restores the last N applied files).
- **Batch mode** — accept all candidates above a confidence threshold in one command.
- **Fast on large vaults** — incremental reindex with an mtime cache and chokidar watch mode; a 5,000-note vault indexes in ~0.4s and incremental reindex in ~0.4s (benchmarked, budgets 10s / 1s).
- **Configurable** — `.orphanrc.json`: ignore globs, min score, orphan rules, per-folder strategies.
- **Three surfaces, one core** — CLI, local web UI, and Obsidian plugin, all powered by the same pure TypeScript engine.

## Install and run

Requires Node 20+.

```bash
npm install        # install all workspaces
npm run build      # build all packages (tsup for core/cli/obsidian, vite for web)
```

### CLI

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

`scan` and `watch` keep an mtime/size cache at `<vault>/.orphanote/cache.json`: only files whose stat changed are re-read, so re-indexing a large vault after a small edit stays fast. The cache is versioned and self-healing — a missing or malformed cache simply triggers a full index.

### Web UI

```bash
npm run build --workspace=@orphanote/web   # static build into packages/web/dist
npm run dev --workspace=@orphanote/web     # local dev server
npx vite preview --outDir packages/web/dist  # serve the built app locally
```

The UI runs the same pure `@orphanote/core` engine entirely in the browser — no network calls, no accounts. It boots against an in-memory demo vault so you can try the full workflow immediately:

- **Orphan list** (left): every flagged note with its orphan kinds and link counts; click to select.
- **Ranked candidates** (middle): score, apply strategy, and explainable reasons. Accept with the **link** button or the `a` key; dismiss with **skip** / `s`; move with `j`/`k` or the arrow keys.
- **Diff preview** (right): the exact unified diff the one-click link would write, refreshed live as you move between candidates or change the strategy.
- **Undo last link** restores the previous file contents from the in-session undo journal.

### Configuration (`.orphanrc.json`)

Every command loads `<vault>/.orphanrc.json` automatically (override with `--config <path>`). All fields are optional; missing values fall back to defaults, and malformed input never throws — it falls back to defaults or a clear `ConfigError`.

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
| `orphan.aliasOnly` | Flag notes mentioned only via alias. | `false` |
| `orphan.stubBytes` | Byte size below which a note counts as a stub (0 disables). | `200` |
| `strategies` | Per-folder apply strategy (`inline`, `section`, `frontmatter`); longest folder-prefix key wins, `""` is the vault-root default. | `{}` (inline) |
| `frontmatterField` | Frontmatter field used by the `frontmatter` strategy. | `"links"` |

## Tests

```bash
npm test           # vitest across all packages (196 tests)
npm run lint       # eslint (flat config, typescript-eslint)
npm run typecheck  # tsc --noEmit for every package
npm run bench      # 5,000-note synthetic vault benchmark; exits non-zero on budget overrun
```

Targeted runs:

```bash
npx vitest run packages/core/test/parse.test.ts     # markdown parser
npx vitest run packages/core/test/orphans.test.ts   # indexer + orphan classification
npx vitest run packages/core/test/suggest.test.ts   # candidate engine golden scores
npx vitest run packages/core/test/apply.test.ts     # link appliers + undo journal
npx vitest run packages/core/test/config.test.ts    # .orphanrc.json loading
npx vitest run packages/core/test/edge-missing-vault.test.ts
npx vitest run packages/core/test/edge-bad-config.test.ts
npx vitest run packages/core/test/edge-empty-vault.test.ts
npx vitest run --dir packages/web                   # web UI + session logic
npx vitest run packages/obsidian/test/vault.test.ts # Obsidian adapter over a fake Vault API
```

The benchmark generates a deterministic 5,000-note vault (seeded PRNG) and asserts a full index under 10s and an incremental reindex under 1s:

```bash
npm run bench          # vitest bench; exits non-zero when a budget is exceeded
npx tsx bench/run.ts   # plain-node harness printing a timing report
```

Latest verified run: full index **0.40s** (budget 10s), incremental reindex **0.41s** (budget 1s) with 1 file re-read and 5,002 cached files reused.

## Turn it into a plugin

Yes — the core is a framework-free library: it never touches Node APIs, the DOM, or Obsidian. Everything it needs is the four-method `VaultAdapter` interface (`listFiles`, `readFile`, `writeFile`, `resolvePath`, plus `exists`) and the pure functions `indexVault`, `findOrphans`, `suggest`, and `applyLink`. That is why the same engine powers the CLI, the web UI, and the shipped Obsidian plugin. To wrap it for a new host:

1. **Implement `VaultAdapter` for your host.** Map the four methods onto your environment's file APIs: list candidate files (markdown + code), read full contents, write full contents (creating parents when needed), and resolve a `[[link target]]` to a concrete vault path (exact path first, then basename/alias fallback). See `packages/obsidian/src/vault.ts` for a ~150-line reference implementation over Obsidian's `Vault`/`TFile` API.
2. **Load config.** Read your host's config file (or embed defaults) and pass the raw JSON string to core `loadConfig` — it validates, merges defaults, and never throws on malformed input.
3. **Index and find orphans.** Call `indexVault(adapter, { config })` (or `indexVaultIncremental` with an mtime cache for large vaults), then `findOrphans(index)` to get the flagged notes with their orphan kinds.
4. **Rank candidates.** Call `suggest(index, orphan, { minScore, limit })` — each candidate carries a score, an apply strategy, and human-readable reason strings.
5. **Apply with one click.** Call `applyLink(index, candidate, adapter, { strategy })` — it returns `{patched, diff}` and records an `UndoJournal` entry, so you can show a dry-run diff first and restore later. `applyCandidates` does the same for batch mode above a confidence threshold.
6. **Render.** Your UI only draws what the core returns: the orphan list, the ranked candidates with reasons, and the diff. No scoring logic belongs in the host layer.

The shipped Obsidian plugin (`packages/obsidian`) follows exactly these six steps and stays a ~200-line shell: `main.ts` registers the "Find orphan notes" and "Undo last link" commands, `modal.ts` renders the ranked list and wires the Link buttons, `vault.ts` is the adapter. Build and install it:

```bash
npm run package --workspace packages/obsidian   # bundles main.js
```

Then copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/orphanote/` and enable the plugin in Obsidian's community-plugin settings (developer mode).

## Monorepo layout

npm workspaces monorepo (TypeScript + Node 20+):

| Package | Path | Purpose |
| --- | --- | --- |
| `@orphanote/core` | `packages/core` | Pure TS library: parsing, indexing, orphan detection, candidate scoring, link application. Zero Obsidian/DOM/Node deps. |
| `@orphanote/cli` | `packages/cli` | CLI: `scan`, `suggest`, `apply`, `undo`, `watch` (commander + chokidar). |
| `@orphanote/web` | `packages/web` | Local web UI (Preact + Vite): orphan list, ranked candidates, diff preview, one-click link. |
| `@orphanote/obsidian` | `packages/obsidian` | Obsidian plugin wrapper: `VaultAdapter` over the Obsidian Vault API + a "Find orphan notes" command. |

## License

MIT