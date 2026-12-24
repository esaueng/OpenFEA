import type { PluginOption } from "vite";

const GENERATED_CODE = /\/packages\/kernel\/dist\/generated\/(single|threads)\.js$/u;

/**
 * Ships the numerical kernel as files. The package embeds its WebAssembly as
 * base64 text so that it runs anywhere without a fetch; as JavaScript the text
 * would be a third larger than the file and count against the budget for
 * scripts. The dev server keeps the embedded text.
 */
export function kernelWasmAsset(): PluginOption {
  return {
    name: "openfea:kernel-wasm-asset",
    apply: "build",
    transform(code, id) {
      const variant = GENERATED_CODE.exec(id.split("?")[0]!.replaceAll("\\", "/"))?.[1];
      if (!variant) return null;
      const base64 = /export const base64 = "([^"]+)"/u.exec(code)?.[1];
      if (!base64) throw new Error(`The kernel's generated module ${id} holds no WebAssembly; review kernelWasmAsset.ts.`);
      const asset = this.emitFile({ type: "asset", name: `openfea-kernel-${variant}.wasm`, source: Buffer.from(base64, "base64") });
      return { code: `export const base64 = "";\nexport const url = import.meta.ROLLUP_FILE_URL_${asset};\n`, map: null };
    }
  };
}
