import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const SOURCE_ROOT = resolve(__dirname, "..");
// `import type` and `export type` leave nothing behind, and `import()` starts a chunk of its own.
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gmu;

/**
 * Everything that is downloaded along with a source file: its static imports
 * and theirs. Files are given relative to src, packages by name.
 */
export function staticImportsOf(entry: string): ReadonlySet<string> {
  const reached = new Set<string>();
  const visit = (file: string) => {
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      const imported = specifier!.startsWith(".") ? sourceFile(resolve(dirname(file), specifier!)) : null;
      const name = imported ? relative(SOURCE_ROOT, imported) : specifier!;
      if (reached.has(name)) continue;
      reached.add(name);
      if (imported && /\.tsx?$/u.test(imported)) visit(imported);
    }
  };
  visit(resolve(SOURCE_ROOT, entry));
  return reached;
}

function sourceFile(path: string): string {
  const withoutQuery = path.replace(/\?.*$/u, "");
  const found = [withoutQuery, `${withoutQuery}.ts`, `${withoutQuery}.tsx`, `${withoutQuery}/index.ts`].find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  if (!found) throw new Error(`Cannot find the import ${path}.`);
  return found;
}
