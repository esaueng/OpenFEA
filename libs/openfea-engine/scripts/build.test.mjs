import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";
import { askedOfTheProgram } from "./globals.mjs";
import { labelled, sha256, unlabelled } from "./label.mjs";

test("the check of the code finds what it asks of the program", () => {
  expect(askedOfTheProgram("const a = { fetch: 1, b() {} }; a.fetch; a.eval(); export function f(window) { return window; }")).toEqual([]);
  expect(askedOfTheProgram("export const a = () => fetch('x'); eval('1'); new Function('1'); new Worker('x'); const { document } = globalThis; const b = { navigator };"))
    .toEqual(["Function", "Worker", "eval", "fetch", "globalThis", "navigator"]);
  expect(askedOfTheProgram("import x from 'x'; import('y'); import.meta.url; x;")).toEqual(["import", "import.meta", "meta"]);
});

test("a label says which file it is, and the file still compiles", () => {
  const code = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const file = labelled(code, "solver");
  const [section] = WebAssembly.Module.customSections(new WebAssembly.Module(file), "openfea-engine");
  expect(Buffer.from(section).toString()).toBe(`solver ${sha256(code)}`);
  expect(unlabelled(file, "solver")).toEqual(code);
  expect(() => unlabelled(labelled(code, "solver", sha256("other")), "solver")).toThrow("does not fit");
});

const engine = fileURLToPath(new URL("../../../packages/engine/", import.meta.url));
const readme = readFileSync(`${engine}README.md`, "utf8");

test("the example of the README fits the types of the package", () => {
  const [, example] = /```ts\n(.*?)```/s.exec(readme);
  const files = { "/example.ts": example, "/assets.d.ts": 'declare module "*?url" { const url: string; export default url; }' };
  const options = { target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.webworker.d.ts"], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, exactOptionalPropertyTypes: true, noEmit: true, types: [], paths: { "@openfea/engine": [`${engine}lib/index.d.ts`] } };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (name, ...rest) => (files[name] ? ts.createSourceFile(name, files[name], ts.ScriptTarget.ES2022) : getSourceFile(name, ...rest));
  host.fileExists = (name) => name in files || fileExists(name);
  host.readFile = (name) => files[name] ?? readFile(name);
  const problems = (text) => {
    files["/example.ts"] = text;
    return ts.getPreEmitDiagnostics(ts.createProgram(Object.keys(files), options, host)).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, " "));
  };
  expect(problems(example)).toEqual([]);
  expect(problems(example.replace("sizeMm", "size"))).toHaveLength(1);
});

test("the README has every code of an error", () => {
  const [, union] = /EngineErrorCode =(.*?);/s.exec(readFileSync(`${engine}lib/index.d.ts`, "utf8"));
  const codes = [...union.matchAll(/\| "([a-z-]+)"/g)].map(([, code]) => code);
  expect(codes.length).toBeGreaterThan(15);
  expect(codes.filter((code) => !new RegExp(`^\\|.*\`${code}\``, "m").test(readme))).toEqual([]);
});
