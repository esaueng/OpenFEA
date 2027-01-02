import type { OcctImportOptions } from "occt-import-js";
import occtWasmUrl from "occt-import-js/dist/occt-import-js.wasm?url";

/** Resolve OCCT's default wasm filename to Vite's emitted, content-hashed asset. */
export function validationOcctImportOptions(wasmUrl = occtWasmUrl): OcctImportOptions {
  return {
    locateFile: (path: string) => (path.endsWith(".wasm") ? wasmUrl : path)
  };
}
