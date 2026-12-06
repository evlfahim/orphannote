/**
 * `npm run bench` harness for OrphanNote.
 *
 * Runs the 5,000-note synthetic vault benchmark (bench/scenarios.ts),
 * prints a timing report, and exits non-zero when a budget is exceeded:
 *
 *   - full index under 10s
 *   - incremental reindex (one edited note) under 1s
 *
 * Run directly with vitest's node loader so TypeScript needs no build step:
 *   npx vitest bench --run  (not used; this file is the entry point)
 */

import { runBench, FULL_INDEX_BUDGET_MS, INCREMENTAL_BUDGET_MS } from "./scenarios.js";

function fmt(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

async function main(): Promise<void> {
  console.log("OrphanNote benchmark: 5,000-note synthetic vault");
  console.log("=".repeat(52));

  const result = await runBench();

  console.log(`notes indexed:        ${result.noteCount}`);
  console.log(`resolved links:       ${result.links}`);
  console.log(`orphans flagged:      ${result.orphans}`);
  console.log("");
  console.log(`full index:           ${fmt(result.fullIndexMs)}  (budget ${fmt(FULL_INDEX_BUDGET_MS)})`);
  console.log(
    `incremental reindex:    ${fmt(result.incrementalMs)}  (budget ${fmt(INCREMENTAL_BUDGET_MS)})`,
  );
  console.log(
    `  re-read ${result.incrementalReads} file(s), reused ${result.incrementalReused} cached file(s)`,
  );

  const failures: string[] = [];
  if (result.fullIndexMs >= FULL_INDEX_BUDGET_MS) {
    failures.push(`full index took ${fmt(result.fullIndexMs)} (budget ${fmt(FULL_INDEX_BUDGET_MS)})`);
  }
  if (result.incrementalMs >= INCREMENTAL_BUDGET_MS) {
    failures.push(
      `incremental reindex took ${fmt(result.incrementalMs)} (budget ${fmt(INCREMENTAL_BUDGET_MS)})`,
    );
  }

  if (failures.length > 0) {
    console.error("\nBENCHMARK FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exitCode = 1;
    return;
  }

  console.log("\nAll budgets met. ✔");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});