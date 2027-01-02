import { defineConfig } from "vitest/config";

// The files are not called `*.test.ts`, because they mesh the whole
// qualification list. CI runs them in the job `engine`, not with `pnpm test`.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.proof.ts"],
    maxWorkers: 3,
    testTimeout: 300_000,
    hookTimeout: 120_000
  }
});
