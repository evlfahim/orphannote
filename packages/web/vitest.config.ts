import { defineConfig } from "vitest/config";

// Standalone config so `npx vitest run --dir packages/web` works from the
// repo root: vitest then uses this file as the project root config. The
// include patterns are anchored to the package folder so they resolve the
// same whether vitest runs from the repo root or from packages/web.
export default defineConfig({
  test: {
    include: ["packages/web/test/**/*.test.ts", "packages/web/src/**/*.test.ts"],
    environment: "node",
  },
});