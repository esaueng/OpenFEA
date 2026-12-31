import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { reachedFiles } from "./accuracy-imports.mjs";

const root = resolve(import.meta.dirname, "..");
const folder = "libs/openfea-mesher/accuracy";
const list = readFileSync(join(root, folder, "solved-with.txt"), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
const isListed = (file) => [...list, "libs/openfea-mesher"].some((path) => file === path || file.startsWith(`${path}/`));
const reached = reachedFiles(readdirSync(join(root, folder)).filter((name) => name.endsWith(".ts")).map((name) => `${folder}/${name}`));

test("CI runs the accuracy checks when anything they import changed", () => {
  // The solver is four packages deep, and its program is loaded and not imported by name.
  expect(reached).toEqual(expect.arrayContaining(["packages/kernel/src/index.ts", "packages/solver-cpu/src/solver.ts", "libs/openfea-mesh-intake/src/index.ts"]));
  expect(reached.filter((file) => !isListed(file))).toEqual([]);
  expect(list).toContain("pnpm-lock.yaml");
});

test("every path of the list is there, and CI reads the list", () => {
  expect(list.filter((path) => !existsSync(join(root, path)))).toEqual([]);
  expect(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")).toContain(`${folder}/solved-with.txt`);
});
