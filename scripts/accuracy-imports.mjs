// Which files of the workspace the accuracy checks of the mesher run, found by
// following their imports. CI runs these checks when one of them changed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");

/** Folder and entry points of every package of the workspace, by name. */
function workspacePackages() {
  const packages = new Map();
  for (const folder of ["packages", "libs", "apps"].flatMap((parent) => readdirSync(join(root, parent)).map((name) => join(root, parent, name)))) {
    const file = join(folder, "package.json");
    if (!existsSync(file)) continue;
    const { name, exports = {} } = JSON.parse(readFileSync(file, "utf8"));
    packages.set(name, { folder, exports });
  }
  return packages;
}

/** The source of an entry point. Packages that are built first name what the build writes. */
function entryOf({ folder, exports }, subpath) {
  const target = exports[subpath];
  const path = typeof target === "string" ? target : target?.import;
  if (!path) throw new Error(`${relative(root, folder)} has no entry point ${subpath}.`);
  return join(folder, path.replace(/^\.\/dist\/(.+)\.js$/, "./src/$1.ts"));
}

/**
 * Specifiers a file loads when it runs. Imports of types alone are gone by
 * then. What the app loads on demand, in most cases a worker, only runs in a
 * browser, which the checks do not have.
 */
function importsOf(file) {
  const isApp = relative(root, file).startsWith("apps/");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    const isStatic = (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && !node.isTypeOnly);
    const specifier = isStatic ? node.moduleSpecifier
      : isApp ? undefined
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0]
        // new URL("./kernel.wasm", import.meta.url)
        : ts.isNewExpression(node) && node.expression.getText() === "URL" && node.arguments?.[1]?.getText() === "import.meta.url" ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) found.push(specifier.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Files of the workspace that `entries` reach, relative to the root. */
export function reachedFiles(entries) {
  const packages = workspacePackages();
  const reached = new Set();
  const waiting = entries.map((entry) => join(root, entry));
  const add = (from, specifier) => {
    const name = /^@openfea\/[^/]+/.exec(specifier)?.[0];
    if (name) {
      const target = packages.get(name);
      if (!target) throw new Error(`${relative(root, from)} imports ${specifier}, which is no package of the workspace.`);
      return waiting.push(entryOf(target, `.${specifier.slice(name.length).split("?")[0]}`));
    }
    if (!specifier.startsWith(".")) return undefined;
    const path = resolve(dirname(from), specifier.split("?")[0]);
    const file = [path, `${path}.ts`, `${path}.tsx`, path.replace(/\.js$/, ".ts"), join(path, "index.ts")].find((candidate) => existsSync(candidate) && /\.\w+$/.test(candidate));
    // A folder, as in `new URL("../../", import.meta.url)`, is no file to follow.
    return file && waiting.push(file);
  };
  while (waiting.length) {
    const file = waiting.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    if (/\.tsx?$/.test(file)) for (const specifier of importsOf(file)) add(file, specifier);
  }
  return [...reached].map((file) => relative(root, file)).sort();
}
