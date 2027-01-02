// An empty project outside the repository, with the packed package installed as
// another app would have it, and the files of the proof beside it.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
export const qualification = join(root, "libs/openfea-mesher/qualification");

/** `spec` is what package.json asks for instead of the packed package, such as a commit on GitHub. */
export function makeProject(spec) {
  const folder = mkdtempSync(join(tmpdir(), "openfea-engine-"));
  const run = (args, cwd) => execFileSync("pnpm", args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
  let from = spec;
  if (!from) {
    run(["pack", "--pack-destination", folder], join(root, "packages/engine"));
    from = `file:./${readdirSync(folder).find((name) => name.endsWith(".tgz"))}`;
  }
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "proof", private: true, type: "module", dependencies: { "@openfea/engine": from } }));
  // Without this pnpm would take a folder above for its workspace.
  writeFileSync(join(folder, "pnpm-workspace.yaml"), "packages: []\n");
  run(["install", "--ignore-scripts", ...(spec ? [] : ["--offline"])], folder);
  mkdirSync(join(folder, "proof"));
  for (const name of ["cases.mjs", "large.mjs", "node.mjs", "worker.mjs", "page.mjs"]) copyFileSync(new URL(name, import.meta.url), join(folder, "proof", name));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
