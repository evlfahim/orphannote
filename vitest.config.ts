import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Include patterns use `**/` prefixes so they resolve correctly whether vitest
// runs from the repo root (matching every package) or with `--dir packages/web`
// (where globs are resolved relative to the given dir, still matching the
// package's own test folder).
export default defineConfig({
  test: {
    include: ["**/test/**/*.test.ts?(x)", "**/src/**/*.test.ts?(x)"],
    environment: "node",
    // The `obsidian` package ships only type declarations (no runtime entry),
    // so tests must alias it to a stub module.
    alias: [
      {
        find: /^obsidian$/,
        replacement: fileURLToPath(new URL("./test/obsidian-stub.ts", import.meta.url)),
      },
    ],
  },
});