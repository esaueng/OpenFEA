import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, test } from "vitest";

const SOURCES = new URL("../src/", import.meta.url);

/** The modules of this package that a module loads when it runs: an import of types alone leaves no trace. */
function loadedBy(file: string): string[] {
  const { statements } = ts.createSourceFile(file, readFileSync(new URL(file, SOURCES), "utf8"), ts.ScriptTarget.Latest);
  return statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || !from.text.startsWith("./")) return [];
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
    const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    const onlyTypes = clause?.isTypeOnly ||
      (names && (ts.isNamedImports(names) || ts.isNamedExports(names)) && names.elements.every((name) => name.isTypeOnly));
    return onlyTypes ? [] : [`${from.text.slice(2)}.ts`];
  });
}

test("no module of the solver imports itself through others", () => {
  const loads = new Map(readdirSync(SOURCES).filter((file) => file.endsWith(".ts")).map((file) => [file, loadedBy(file)]));
  const done = new Set<string>();
  const loops: string[] = [];
  const visit = (file: string, path: string[]): void => {
    if (path.includes(file)) loops.push([...path.slice(path.indexOf(file)), file].join(" -> "));
    else if (!done.has(file)) {
      for (const next of loads.get(file) ?? []) visit(next, [...path, file]);
      done.add(file);
    }
  };
  for (const file of loads.keys()) visit(file, []);
  expect(loads.get("solver.ts")).toContain("recovery.ts");
  expect(loops).toEqual([]);
});
