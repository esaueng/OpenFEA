import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const source = (path: string) => fileURLToPath(new URL(`src/${path}`, import.meta.url));

// `imports` in package.json names files in `dist`, which can be older than the
// sources that are tested here.
export default defineConfig({
  resolve: { alias: { "#code": source("generated/single.ts"), "#device": source("device.ts") } }
});
