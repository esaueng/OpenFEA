import type { Plugin } from "vite";
import { describe, expect, test } from "vitest";
import { workerEntries } from "../workerEntries";

const CLIENT = "/repo/src/workers/solveWorkerClient.ts";
const DYNAMIC_IMPORT_HELPER = "\0vite/preload-helper.js";

type EmittedChunk = { type: string; id: string; importer: string };

function transform(code: string, id: string) {
  const emitted: EmittedChunk[] = [];
  const hook = (workerEntries() as Plugin).transform as (this: unknown, code: string, id: string) => { code: string } | null;
  return { code: hook.call({ emitFile: (chunk: EmittedChunk) => `ref${emitted.push(chunk)}` }, code, id)?.code, emitted };
}

describe("worker entries plugin", () => {
  test("makes a worker an entry of the page's build and starts it from there", () => {
    const { code, emitted } = transform('const worker = new Worker(new URL("./solveWorker.ts", import.meta.url), { type: "module", name: "solve" });', CLIENT);
    expect(emitted).toEqual([{ type: "chunk", id: "./solveWorker.ts", importer: CLIENT }]);
    expect(code).toBe('const worker = new Worker(import.meta.ROLLUP_FILE_URL_ref1, { type: "module", name: "solve" });');
  });

  test("a dynamic import that fails in a worker reports itself, not a missing window", () => {
    const helper = "function handlePreloadError(err) { window.dispatchEvent(e); if (!e.defaultPrevented) throw err; }";
    expect(transform(helper, DYNAMIC_IMPORT_HELPER).code).toBe(helper.replace("window.", "globalThis."));
    expect(() => transform("export const other = 1;", DYNAMIC_IMPORT_HELPER)).toThrow(/helper for dynamic imports changed/);
  });

  test("leaves other modules and other workers alone", () => {
    for (const code of ["window.dispatchEvent(e)", "new Worker(url, options)", 'new URL("./part.step", import.meta.url)']) {
      expect(transform(code, CLIENT)).toEqual({ code: undefined, emitted: [] });
    }
  });
});
