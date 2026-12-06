#!/usr/bin/env node
/**
 * @orphanote/cli — the OrphanNote command line.
 *
 * Commands:
 *   scan    — index the vault and report orphan notes (JSON report)
 *   suggest — rank link candidates for orphan notes with reasons
 *   apply   — apply candidates (one-click link) with dry-run diff preview
 *   undo    — restore the last N applied files from the undo journal
 *   watch   — re-scan on file changes (chokidar) and report orphans
 */

import { Command } from "commander";
import { watch as fsWatch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  applyCandidates,
  indexVault,
  loadConfig,
  makeIgnorePredicate,
  strategyFor,
  suggest,
  UndoJournal,
  VERSION,
  type ApplyStrategy,
  type Candidate,
  type OrphanNoteConfig,
  type UndoEntry,
  type VaultAdapter,
} from "@orphanote/core";
import { FsVaultAdapter } from "./vault.js";
import { envelope, printJson, writeReport } from "./report.js";

/* ------------------------------------------------------------------ */
/* Shared options                                                      */
/* ------------------------------------------------------------------ */

interface CommonOpts {
  vault: string;
  json?: boolean;
  report?: string;
  minScore?: string;
  limit?: string;
  strategy?: ApplyStrategy;
  config?: string;
}

/** Load `.orphanrc.json` from the vault (or an explicit --config path). */
async function loadVaultConfig(opts: CommonOpts): Promise<OrphanNoteConfig> {
  const file = opts.config ?? path.join(path.resolve(opts.vault), ".orphanrc.json");
  let raw: string | null = null;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    raw = null;
  }
  return loadConfig(raw);
}

function makeAdapter(opts: CommonOpts, config: OrphanNoteConfig): VaultAdapter {
  const root = path.resolve(opts.vault);
  return new FsVaultAdapter(root, makeIgnorePredicate(config.ignore));
}

/** Effective min-score: CLI flag wins, else config, else default. */
function minScoreOf(opts: CommonOpts, config: OrphanNoteConfig): number {
  return opts.minScore !== undefined ? Number(opts.minScore) : config.minScore;
}

function limitOf(opts: CommonOpts): number | undefined {
  return opts.limit !== undefined ? Number(opts.limit) : undefined;
}

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* scan                                                                */
/* ------------------------------------------------------------------ */

async function runScan(opts: CommonOpts): Promise<void> {
  const config = await loadVaultConfig(opts);
  const adapter = makeAdapter(opts, config);
  const index = await indexVault(adapter, { rules: config.orphan });
  const report = envelope("scan", opts.vault, {
    notes: index.notes.size,
    codeFiles: index.code.size,
    links: index.links.length,
    orphans: index.orphans,
  });
  const reportPath = await writeReport(opts.vault, report, opts.report);
  if (opts.json) {
    printJson(report);
  } else {
    process.stdout.write(`Indexed ${index.notes.size} notes, ${index.code.size} code files, ${index.links.length} links.\n`);
    process.stdout.write(`${index.orphans.length} orphan notes:\n`);
    for (const o of index.orphans) {
      process.stdout.write(`  ${o.path}  [${o.kinds.join(", ")}] in=${o.inbound} out=${o.outbound} ${o.sizeBytes}B\n`);
    }
    process.stdout.write(`Report written to ${reportPath}\n`);
  }
}

/* ------------------------------------------------------------------ */
/* suggest                                                             */
/* ------------------------------------------------------------------ */

async function runSuggest(opts: CommonOpts): Promise<void> {
  const config = await loadVaultConfig(opts);
  const adapter = makeAdapter(opts, config);
  const index = await indexVault(adapter, { rules: config.orphan });
  const candidates = suggest(index, {
    minScore: minScoreOf(opts, config),
    limitPerSource: limitOf(opts),
  });
  // Apply per-folder strategies from config to each candidate.
  for (const c of candidates) {
    c.strategy = strategyFor(c.source, config.strategies, c.strategy);
  }
  const report = envelope("suggest", opts.vault, {
    orphans: index.orphans.length,
    candidates,
  });
  const reportPath = await writeReport(opts.vault, report, opts.report);
  if (opts.json) {
    printJson(report);
  } else {
    process.stdout.write(`${candidates.length} candidates for ${index.orphans.length} orphan notes:\n`);
    for (const c of candidates) {
      const score = c.score.total.toFixed(3);
      const reasons = c.score.reasons.length > 0 ? ` — ${c.score.reasons.join("; ")}` : "";
      process.stdout.write(`  ${c.source} -> ${c.target}  (${score}, ${c.strategy})${reasons}\n`);
    }
    process.stdout.write(`Report written to ${reportPath}\n`);
  }
}

/* ------------------------------------------------------------------ */
/* apply                                                               */
/* ------------------------------------------------------------------ */

interface ApplyOpts extends CommonOpts {
  dryRun?: boolean;
  source?: string;
  target?: string;
  all?: boolean;
}

async function runApply(opts: ApplyOpts): Promise<void> {
  const config = await loadVaultConfig(opts);
  const adapter = makeAdapter(opts, config);
  const index = await indexVault(adapter, { rules: config.orphan });

  let requests: Candidate[];
  if (opts.source !== undefined && opts.target !== undefined) {
    requests = [{ source: opts.source, target: opts.target, score: { total: 1, components: {}, reasons: ["explicit pair"] }, strategy: opts.strategy ?? "inline" }];
  } else {
    const candidates = suggest(index, {
      minScore: minScoreOf(opts, config),
      limitPerSource: limitOf(opts),
    });
    for (const c of candidates) {
      c.strategy = strategyFor(c.source, config.strategies, c.strategy);
    }
    requests = opts.all ? candidates : candidates.slice(0, limitOf(opts) ?? candidates.length);
  }

  if (requests.length === 0) {
    process.stdout.write("No candidates to apply.\n");
    return;
  }

  const applyRequests = requests.map((c) => ({
    source: c.source,
    target: c.target,
    strategy: opts.strategy ?? c.strategy,
  }));

  const result = await applyCandidates(adapter, applyRequests, {
    strategy: opts.strategy,
    frontmatterField: config.frontmatterField,
    dryRun: opts.dryRun ?? false,
  });

  // Record the undo entry when we actually wrote.
  if (!result.dryRun) {
    const journal = new UndoJournal();
    journal.record(result.undo);
    await writeJournal(opts.vault, journal);
  }

  const report = envelope("apply", opts.vault, {
    dryRun: result.dryRun,
    applied: result.dryRun ? 0 : result.patches.length,
    patches: result.patches.map((p) => ({ path: p.path, diff: p.diff })),
  });
  const reportPath = await writeReport(opts.vault, report, opts.report);

  if (opts.json) {
    printJson(report);
  } else {
    for (const patch of result.patches) {
      process.stdout.write(`--- ${patch.path} ${result.dryRun ? "(dry run)" : "(applied)"}\n`);
      for (const line of patch.diff) process.stdout.write(`${line}\n`);
    }
    process.stdout.write(
      result.dryRun
        ? `Dry run: ${result.patches.length} patches previewed, nothing written.\n`
        : `Applied ${result.patches.length} patches. Use 'undo' to revert.\n`,
    );
    process.stdout.write(`Report written to ${reportPath}\n`);
  }
}

/* ------------------------------------------------------------------ */
/* undo journal (persisted as JSON next to the report)                 */
/* ------------------------------------------------------------------ */

interface JournalFile {
  entries: UndoEntry[];
}

function journalPath(vault: string): string {
  return path.join(vault, ".orphanote", "undo.json");
}

async function writeJournal(vault: string, journal: UndoJournal): Promise<void> {
  const file: JournalFile = { entries: journal.list() as UndoEntry[] };
  await mkdir(path.dirname(journalPath(vault)), { recursive: true });
  await writeFile(journalPath(vault), JSON.stringify(file, null, 2) + "\n", "utf8");
}

async function readJournal(vault: string): Promise<UndoJournal> {
  const journal = new UndoJournal();
  try {
    const raw = await readFile(journalPath(vault), "utf8");
    const file = JSON.parse(raw) as JournalFile;
    for (const entry of file.entries) journal.record(entry);
  } catch {
    // No journal yet: start empty.
  }
  return journal;
}

/* ------------------------------------------------------------------ */
/* undo                                                                */
/* ------------------------------------------------------------------ */

interface UndoOpts extends CommonOpts {
  count?: string;
}

async function runUndo(opts: UndoOpts): Promise<void> {
  const config = await loadVaultConfig(opts);
  const adapter = makeAdapter(opts, config);
  const journal = await readJournal(opts.vault);
  if (journal.size === 0) {
    process.stdout.write("Nothing to undo: the journal is empty.\n");
    return;
  }
  const count = opts.count !== undefined ? Number(opts.count) : 1;
  const restored = await journal.undo(adapter, count);
  await writeJournal(opts.vault, journal);

  const report = envelope("undo", opts.vault, {
    restored,
    remaining: journal.size,
  });
  const reportPath = await writeReport(opts.vault, report, opts.report);
  if (opts.json) {
    printJson(report);
  } else {
    process.stdout.write(`Restored ${restored.length} file(s): ${restored.join(", ") || "(none)"}\n`);
    process.stdout.write(`Journal entries remaining: ${journal.size}\n`);
    process.stdout.write(`Report written to ${reportPath}\n`);
  }
}

/* ------------------------------------------------------------------ */
/* watch                                                               */
/* ------------------------------------------------------------------ */

interface WatchOpts extends CommonOpts {
  interval?: string;
}

/**
 * Watch mode: re-index the vault whenever a file changes (debounced) and
 * print the orphan report. Uses node:fs.watch with a debounce so it works
 * everywhere chokidar's native bindings might not.
 */
async function runWatch(opts: WatchOpts): Promise<void> {
  const config = await loadVaultConfig(opts);
  const root = path.resolve(opts.vault);
  const adapter = makeAdapter(opts, config);
  const debounceMs = opts.interval !== undefined ? Number(opts.interval) : 300;

  let timer: NodeJS.Timeout | undefined;
  let scanning = false;

  const rescan = async (): Promise<void> => {
    if (scanning) return;
    scanning = true;
    try {
      const index = await indexVault(adapter, { rules: config.orphan });
      const report = envelope("watch", opts.vault, {
        notes: index.notes.size,
        orphans: index.orphans,
      });
      await writeReport(opts.vault, report, opts.report);
      const stamp = new Date().toISOString();
      process.stdout.write(`[${stamp}] reindexed: ${index.notes.size} notes, ${index.orphans.length} orphans\n`);
      for (const o of index.orphans) {
        process.stdout.write(`  ${o.path}  [${o.kinds.join(", ")}]\n`);
      }
    } catch (err) {
      process.stderr.write(`watch: reindex failed: ${String(err)}\n`);
    } finally {
      scanning = false;
    }
  };

  const onChange = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void rescan(), debounceMs);
  };

  process.stdout.write(`Watching ${root} for changes (Ctrl+C to stop)...\n`);
  await rescan();

  const watcher = fsWatch(root, { recursive: true }, (_event, filename) => {
    const rel = filename ? filename.toString() : "";
    if (rel.startsWith(".orphanote")) return; // ignore our own report writes
    onChange();
  });

  const stop = (): void => {
    watcher.close();
    if (timer) clearTimeout(timer);
    process.stdout.write("Stopped watching.\n");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/* ------------------------------------------------------------------ */
/* Program                                                             */
/* ------------------------------------------------------------------ */

const program = new Command();

program
  .name("orphanote")
  .description("Local-first orphan note finder: ranked, explainable link candidates with one-click apply")
  .version(VERSION);

program
  .command("scan")
  .description("Index the vault and report orphan notes")
  .requiredOption("--vault <path>", "vault directory")
  .option("--json", "print the JSON report to stdout")
  .option("--report <path>", "report file path (default: <vault>/.orphanote/report.json)")
  .option("--config <path>", "config file (default: <vault>/.orphanrc.json)")
  .action((opts: CommonOpts) => void runScan(opts));

program
  .command("suggest")
  .description("Rank link candidates for orphan notes with reasons")
  .requiredOption("--vault <path>", "vault directory")
  .option("--json", "print the JSON report to stdout")
  .option("--report <path>", "report file path")
  .option("--config <path>", "config file (default: <vault>/.orphanrc.json)")
  .option("--min-score <n>", "minimum candidate score (default from config)")
  .option("--limit <n>", "max candidates per source note")
  .action((opts: CommonOpts) => void runSuggest(opts));

program
  .command("apply")
  .description("Apply link candidates (one-click link) with dry-run diff preview")
  .requiredOption("--vault <path>", "vault directory")
  .option("--json", "print the JSON report to stdout")
  .option("--report <path>", "report file path")
  .option("--config <path>", "config file (default: <vault>/.orphanrc.json)")
  .option("--min-score <n>", "minimum candidate score")
  .option("--limit <n>", "max candidates per source note")
  .option("--strategy <name>", "inline | section | frontmatter")
  .option("--dry-run", "preview diffs without writing")
  .option("--all", "apply every candidate above min-score")
  .option("--source <path>", "explicit source note (with --target)")
  .option("--target <path>", "explicit target note (with --source)")
  .action((opts: ApplyOpts) => void runApply(opts));

program
  .command("undo")
  .description("Restore the last N applied files from the undo journal")
  .requiredOption("--vault <path>", "vault directory")
  .option("--json", "print the JSON report to stdout")
  .option("--report <path>", "report file path")
  .option("--config <path>", "config file (default: <vault>/.orphanrc.json)")
  .option("--count <n>", "number of journal entries to undo (default 1)")
  .action((opts: UndoOpts) => void runUndo(opts));

program
  .command("watch")
  .description("Re-scan on file changes and report orphans")
  .requiredOption("--vault <path>", "vault directory")
  .option("--json", "print the JSON report to stdout")
  .option("--report <path>", "report file path")
  .option("--config <path>", "config file (default: <vault>/.orphanrc.json)")
  .option("--interval <ms>", "debounce interval in ms (default 300)")
  .action((opts: WatchOpts) => void runWatch(opts));

program.parseAsync(process.argv).catch((err: unknown) => {
  fail(err instanceof Error ? err.message : String(err));
});