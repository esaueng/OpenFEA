import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { PluginOption } from "vite";

const CAD_WASM = /\/openfea-cad\/src\/generated\/cad\.wasm\?url$/u;

/**
 * Ships the Remus STEP reader compressed, a third of its size. Every install
 * stores it for use offline, and that store has a budget. The dev server
 * serves the file as it is; `stepRemusWorker.ts` reads both.
 */
export function cadWasmAsset(): PluginOption {
  return {
    name: "openfea:cad-wasm-asset",
    apply: "build",
    enforce: "pre",
    load(id) {
      if (!CAD_WASM.test(id.replaceAll("\\", "/"))) return null;
      const source = gzipSync(readFileSync(id.split("?")[0]!), { level: 9 });
      // Named here, because Vite would put its hash between the two endings.
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 8);
      const asset = this.emitFile({ type: "asset", fileName: `assets/openfea-cad-${hash}.wasm.gz`, source });
      return { code: `export default import.meta.ROLLUP_FILE_URL_${asset};\n`, map: null };
    }
  };
}
