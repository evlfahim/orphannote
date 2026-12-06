import { defineConfig } from "vitest/config";

// Include patterns use `**/` prefixes so they resolve correctly whether vitest
// runs from the repo root (matching every package) or with `--dir packages/web`
// (where globs are resolved relative to the given dir, still matching the
// package's own test folder).
export default defineConfig({
  test: {
    include: ["**/test/**/*.test.ts", "**/src/**/*.test.ts"],
    environment: "node",
  },
});