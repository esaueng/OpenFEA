import { defineConfig } from "vitest/config";

// The files are not called `*.test.ts`, because they solve for over a minute.
// CI runs them when the mesher or the solver changed, not with `pnpm test`.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.accuracy.ts"],
    maxWorkers: 3,
    // A mesh with 150,000 unknowns takes 20 s to solve, and longer in CI.
    testTimeout: 300_000,
    disableConsoleIntercept: true
  }
});
