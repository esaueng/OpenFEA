import type { PluginOption } from "vite";

const WORKER_FILE = /new Worker\(new URL\("(\.[^"]+)", import\.meta\.url\)/gu;
const DYNAMIC_IMPORT_HELPER = "\0vite/preload-helper.js";
const REPORT_TO_PAGE = "window.dispatchEvent(";

/**
 * Builds the web workers as further entries of the page, so that they share
 * its chunks. Vite bundles each worker by itself, and the code that several
 * workers and the page use then ships once with every one of them. The dev
 * server bundles nothing and keeps Vite's own handling.
 */
export function workerEntries(): PluginOption {
  return {
    name: "openfea:worker-entries",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (id === DYNAMIC_IMPORT_HELPER) {
        if (!code.includes(REPORT_TO_PAGE)) throw new Error("Vite's helper for dynamic imports changed; review workerEntries.ts.");
        // A worker has no window, and would report that instead of the import that failed.
        return { code: code.replace(REPORT_TO_PAGE, "globalThis.dispatchEvent("), map: null };
      }
      const linked = code.replace(WORKER_FILE, (_match, path: string) =>
        `new Worker(import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: "chunk", id: path, importer: id })}`);
      return linked === code ? null : { code: linked, map: null };
    }
  };
}
