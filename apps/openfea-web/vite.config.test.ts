import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

let outDir: string;
let assets: string[];

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), "openfea-optout-build-"));
  const built = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--sourcemap", "--outDir", outDir], {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { ...process.env, VITE_WASM_MESHING: "0" },
    encoding: "utf8",
    timeout: 55_000,
    maxBuffer: 8 * 1024 * 1024
  });
  expect(built.status, `${built.error ?? ""}\n${built.stderr}\n${built.stdout}`.slice(-6000)).toBe(0);
  assets = readdirSync(join(outDir, "assets"));
}, 60_000);

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

test("the meshing opt-out build excludes the threaded Gmsh runtime from nested workers", () => {
  expect(assets.filter((file) => /^gmsh-core|^gmsh-wasm\.json|^gmsh-[\w-]+\.js$/.test(file))).toEqual([]);
  expect(assets.some((file) => file.startsWith("occt-import-js") && file.endsWith(".wasm"))).toBe(true);
  expect(assets.filter((file) => file.includes("cad") && file.includes(".wasm"))).toEqual([expect.stringMatching(/^openfea-cad-[0-9a-f]{8}\.wasm\.gz$/)]);
});

test("the page and its workers share their code: no module ships twice", () => {
  for (const worker of ["kernelHelperWorker", "performanceWorker", "solveWorker", "stepDisplayWorker", "stepRemusWorker", "validationWorker"]) {
    expect(assets.filter((file) => file.startsWith(`${worker}-`) && file.endsWith(".js"))).toHaveLength(1);
  }
  const modules = assets.filter((file) => file.endsWith(".js.map"))
    .flatMap((file) => [...new Set((JSON.parse(readFileSync(join(outDir, "assets", file), "utf8")) as { sources: string[] }).sources)]);
  expect(modules.length).toBeGreaterThan(500);
  expect(modules.filter((module, index) => modules.indexOf(module) !== index)).toEqual([]);
});
