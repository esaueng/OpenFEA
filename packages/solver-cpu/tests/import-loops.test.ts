import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const SOURCES = new URL("../src/", import.meta.url);

/** The modules of a package that a module loads when it runs, read from its JavaScript: imports of types are gone from that. */
function loadedBy(file: string, source: string): string[] {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return ts.preProcessFile(outputText).importedFiles
    .filter(({ fileName }) => fileName.startsWith("."))
    .map(({ fileName }) => `${posix.join(posix.dirname(file), fileName).replace(/\.js$/u, "")}.ts`);
}

function importLoops(sources: Record<string, string>): string[] {
  const done = new Set<string>();
  const loops: string[] = [];
  const visit = (file: string, path: string[]): void => {
    if (path.includes(file)) loops.push([...path.slice(path.indexOf(file)), file].join(" -> "));
    else if (!done.has(file)) {
      if (sources[file] === undefined) throw new Error(`${path.at(-1)} imports ${file}, which is not there.`);
      for (const next of loadedBy(file, sources[file])) visit(next, [...path, file]);
      done.add(file);
    }
  };
  for (const file of Object.keys(sources)) visit(file, []);
  return loops;
}

test("no module of the solver imports itself through others", () => {
  const files = readdirSync(SOURCES, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
  const sources = Object.fromEntries(files.map((file) => [file.replaceAll("\\", "/"), readFileSync(new URL(file, SOURCES), "utf8")]));
  expect(loadedBy("solver.ts", sources["solver.ts"])).toContain("recovery.ts");
  expect(importLoops(sources)).toEqual([]);
});

test.each([
  ["a named import", `import { b } from "./b"; b();`, true],
  ["a file extension", `import { b } from "./b.js"; b();`, true],
  ["a default import beside a type", `import b, { type T } from "./b"; b();`, true],
  ["an import for its effect", `import "./b";`, true],
  ["a re-export", `export * from "./b";`, true],
  ["an import on demand", `await import("./b");`, true],
  ["a type import", `import type { T } from "./b"; export type U = T;`, false],
  ["a type imported without saying so", `import { T } from "./b"; export type U = T;`, false]
])("tells a loop through %s", (_, a, isLoop) => {
  expect(importLoops({ "a.ts": a, "b.ts": `import { a } from "./a"; a();` })).toEqual(isLoop ? ["a.ts -> b.ts -> a.ts"] : []);
});

test("follows modules in folders", () => {
  expect(importLoops({ "a.ts": `import "./deep/b";`, "deep/b.ts": `import "../a";` })).toEqual(["a.ts -> deep/b.ts -> a.ts"]);
});
