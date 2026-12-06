/**
 * Vitest bench suites for the 5,000-note synthetic vault benchmark.
 *
 * Run with `npm run bench` (vitest bench --run). Each suite throws when its
 * budget is exceeded, so `npm run bench` exits non-zero on regression:
 *
 *   - full index under 10s
 *   - incremental reindex (one edited note) under 1s
 */

import { bench, describe } from "vitest";

import {
  benchFullIndex,
  benchIncremental,
  FULL_INDEX_BUDGET_MS,
  INCREMENTAL_BUDGET_MS,
} from "./scenarios.js";

describe("5,000-note synthetic vault", () => {
  bench(
    `full index under ${FULL_INDEX_BUDGET_MS / 1000}s`,
    async () => {
      const { ms } = await benchFullIndex();
      if (ms >= FULL_INDEX_BUDGET_MS) {
        throw new Error(`full index took ${ms.toFixed(0)}ms (budget ${FULL_INDEX_BUDGET_MS}ms)`);
      }
    },
    { time: 1_000, iterations: 1, throws: true },
  );

  bench(
    `incremental reindex under ${INCREMENTAL_BUDGET_MS / 1000}s`,
    async () => {
      const { ms } = await benchIncremental();
      if (ms >= INCREMENTAL_BUDGET_MS) {
        throw new Error(
          `incremental reindex took ${ms.toFixed(0)}ms (budget ${INCREMENTAL_BUDGET_MS}ms)`,
        );
      }
    },
    { time: 1_000, iterations: 1, throws: true },
  );
});