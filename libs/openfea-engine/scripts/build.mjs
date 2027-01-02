// Builds the files of packages/engine, which are committed.
//
//   node scripts/build.mjs                 rebuild all and write packages/engine/lib
//   node scripts/build.mjs --keep-mesher   the same without Rust, with the mesher.wasm that is there
//   node scripts/build.mjs --check         rebuild and fail if a file differs; also with --keep-mesher
//
// The core packages have to be built before (`pnpm build:core`).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import ts from "typescript";
import { compile } from "../../openfea-cad/scripts/compile.mjs";
import { askedOfTheProgram } from "./globals.mjs";
import { labelled, sha256, unlabelled } from "./label.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const at = (...path) => join(root, ...path);
const out = at("packages/engine/lib");
const check = process.argv.includes("--check");
const keepMesher = process.argv.includes("--keep-mesher");

/** Most bytes of each file, plain and compressed. Raise one only on purpose: an app loads them. */
const BUDGET = {
  "index.js": [950_000, 220_000],
  "index.d.ts": [30_000, 9_000],
  "mesher.wasm": [3_200_000, 1_130_000],
  "solver.wasm": [350_000, 125_000]
};

/**
 * All that the code may ask of the program around it. So no `fetch`, worker,
 * page, clock, chance, `eval` or `Function`, and nothing of Node.
 */
const GLOBALS = new Set([
  "undefined", "NaN", "Infinity",
  "Object", "Array", "String", "Number", "Boolean", "Symbol", "Map", "Set", "WeakMap", "Math", "JSON", "Promise",
  "Error", "TypeError", "RangeError", "isFinite",
  "ArrayBuffer", "DataView", "Float32Array", "Float64Array", "Int8Array", "Int32Array", "Uint8Array", "Uint32Array",
  "TextDecoder", "TextEncoder", "WebAssembly", "atob"
]);

const mesherFeatures = ["--no-default-features", "--features", "mesher"];
const mesher = keepMesher ? unlabelled(readFileSync(join(out, "mesher.wasm")), "mesher") : compile(mesherFeatures);
if (!keepMesher) checkNotices();
const [, solverCode] = /export const base64 =\s*"([^"]+)"/.exec(readFileSync(at("packages/kernel/src/generated/single.ts"), "utf8")) ?? [];
if (!solverCode) throw new Error("The compiled kernel is not in packages/kernel/src/generated/single.ts.");
const solver = Buffer.from(solverCode, "base64");

const files = {
  ...await script(),
  "index.d.ts": declarations(),
  "mesher.wasm": labelled(mesher, "mesher"),
  "solver.wasm": labelled(solver, "solver")
};
checkSizes();
if (check) compare();
else write();

async function script() {
  const entry = at("libs/openfea-engine/src/index.ts");
  const { outputFiles, metafile, warnings } = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    // The kernel then takes its code and its memory from the host (packages/kernel/package.json).
    conditions: ["openfea-host"],
    target: "es2022",
    charset: "utf8",
    legalComments: "none",
    metafile: true,
    write: false,
    banner: { js: "// OpenFEA engine, https://github.com/esaueng/OpenFEA. Apache-2.0, see LICENSE and THIRD_PARTY_NOTICES.md.\n// Built by libs/openfea-engine/scripts/build.mjs from the files named below. Do not edit." }
  });
  if (warnings.length) throw new Error(warnings.map(({ text }) => text).join("\n"));
  const inputs = Object.values(metafile.outputs)[0].inputs;
  const foreign = Object.entries(inputs).filter(([path, { bytesInOutput }]) => bytesInOutput > 0 && !/^(packages|libs)\/(?!.*node_modules)/.test(path)).map(([path]) => path);
  if (foreign.length) throw new Error(`The package has no dependencies, but this got in: ${foreign.join(", ")}.`);
  const asked = askedOfTheProgram(outputFiles[0].text).filter((name) => !GLOBALS.has(name));
  if (asked.length) throw new Error(`The package promises not to use this: ${asked.join(", ")}.`);

  const named = fill(outputFiles[0].text, {
    "@version@": JSON.parse(readFileSync(at("packages/engine/package.json"), "utf8")).version,
    "@remus-commit@": remusCommit(),
    "@mesher-hash@": sha256(mesher),
    "@solver-hash@": sha256(solver)
  });
  // The id can not be a part of what it is made of, so the word that stands for it is.
  const id = sha256(named, labelled(mesher, "mesher"), labelled(solver, "solver"));
  return { "index.js": Buffer.from(fill(named, { "@id@": id })) };
}

/** Puts each value in the place of its word, which has to be there once. */
function fill(text, values) {
  return Object.entries(values).reduce((filled, [word, value]) => {
    const parts = filled.split(word);
    if (parts.length !== 2) throw new Error(`${word} is ${parts.length - 1} times in the code instead of once.`);
    return parts.join(value);
  }, text);
}

function remusCommit() {
  const [commit, ...others] = new Set([...readFileSync(at("libs/Cargo.toml"), "utf8").matchAll(/rev = "([0-9a-f]{40})"/g)].map(([, rev]) => rev));
  if (!commit || others.length) throw new Error("libs/Cargo.toml has to name one commit of Remus.");
  return commit;
}

/** `api.ts` imports nothing, so its declarations stand for themselves. */
function declarations() {
  const file = at("libs/openfea-engine/src/api.ts");
  const { outputText, diagnostics } = ts.transpileDeclaration(readFileSync(file, "utf8"), { fileName: file, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, strict: true } });
  if (diagnostics?.length) throw new Error(diagnostics.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")).join("\n"));
  if (/^\s*(import|export .* from)\b/m.test(outputText)) throw new Error("The declarations have to stand for themselves, without imports.");
  return Buffer.from(outputText);
}

/** Every crate that is compiled in has to be in the notices, with its version. */
function checkNotices() {
  const tree = execFileSync("cargo", ["tree", "--locked", "--target", "wasm32-unknown-unknown", ...mesherFeatures, "-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}"], { cwd: at("libs/openfea-cad"), encoding: "utf8" });
  const notices = readFileSync(at("packages/engine/THIRD_PARTY_NOTICES.md"), "utf8");
  const crates = new Set(tree.split("\n").filter((line) => line && !/ \((\/|https:)/.test(line)).map((line) => line.replace(/ \(\*\)$/, "").replace(" v", " ")));
  const missing = [...crates].filter((crate) => !notices.includes(`| ${crate} |`));
  if (missing.length) throw new Error(`packages/engine/THIRD_PARTY_NOTICES.md does not name ${missing.join(", ")}.`);
}

function checkSizes() {
  const over = Object.entries(files).flatMap(([name, bytes]) => {
    const sizes = [bytes.length, gzipSync(bytes, { level: 9 }).length];
    console.log(`${name}: ${sizes[0]} bytes, ${sizes[1]} compressed.`);
    return sizes.some((size, which) => size > BUDGET[name][which]) ? [`${name} is above ${BUDGET[name].join(" bytes, or ")} compressed`] : [];
  });
  if (over.length) throw new Error(`${over.join("; ")}. Find out why before you raise BUDGET in this script.`);
}

function write() {
  mkdirSync(out, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(out, name), bytes);
}

function compare() {
  const found = existsSync(out) ? readdirSync(out) : [];
  const wrong = [...new Set([...found, ...Object.keys(files)])].filter((name) => !files[name] || !found.includes(name) || !readFileSync(join(out, name)).equals(files[name]));
  if (!wrong.length) return console.log("packages/engine/lib is up to date.");
  console.error(`In ${relative(root, out)} these files do not match the sources: ${wrong.join(", ")}.`);
  console.error("Run `pnpm build:core && pnpm --filter @openfea/engine-source build` and commit the result. Without a change to Rust sources add `--keep-mesher`.");
  process.exit(1);
}
