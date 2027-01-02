// Runs the proof in Node, from the project that `project.mjs` makes.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { prove } from "./cases.mjs";
import { measure } from "./large.mjs";

const [bodies, out, what] = process.argv.slice(2);
const wasm = (name) => readFileSync(fileURLToPath(import.meta.resolve(`@openfea/engine/${name}.wasm`)));
const files = {
  mesher: wasm("mesher"),
  solver: wasm("solver"),
  arena: async (name) => new Uint8Array(readFileSync(`${bodies}/${name}.arena.json`)),
  bodies: JSON.parse(readFileSync(`${bodies}/bodies.json`, "utf8"))
};
const measured = await (what === "large" ? measure(files) : prove(files, console.log));
writeFileSync(out, JSON.stringify(measured));
