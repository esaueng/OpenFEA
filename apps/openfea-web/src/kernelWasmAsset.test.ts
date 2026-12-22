import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { describe, expect, test } from "vitest";
import { kernelWasmAsset } from "../kernelWasmAsset";

type EmittedFile = { type: string; name: string; source: Uint8Array };

function transform(code: string, id: string) {
  const emitted: EmittedFile[] = [];
  const hook = (kernelWasmAsset() as Plugin).transform as (this: unknown, code: string, id: string) => { code: string } | null;
  return { result: hook.call({ emitFile: (file: EmittedFile) => `ref${emitted.push(file)}` }, code, id), emitted };
}

describe("kernel wasm asset plugin", () => {
  test.each(["single", "threads"])("ships the %s kernel's exact bytes as a file and drops the text", (variant) => {
    const path = resolve(__dirname, `../../../packages/kernel/dist/generated/${variant}.js`);
    const code = readFileSync(path, "utf8");
    const { result, emitted } = transform(code, path);
    expect(emitted.map(({ type, name }) => ({ type, name }))).toEqual([{ type: "asset", name: `openfea-kernel-${variant}.wasm` }]);
    expect(createHash("sha256").update(emitted[0]!.source).digest("hex")).toBe(/sha256 = "([0-9a-f]+)"/.exec(code)?.[1]);
    expect(result?.code).toBe('export const base64 = "";\nexport const url = import.meta.ROLLUP_FILE_URL_ref1;\n');
  });

  test("fails loudly when the generated module changes shape, and leaves other modules alone", () => {
    expect(() => transform("export const bytes = 1;", "/repo/packages/kernel/dist/generated/single.js")).toThrow(/holds no WebAssembly/);
    expect(transform("export const base64 = \"AA==\";", "/repo/packages/kernel/dist/index.js").result).toBeNull();
  });
});
