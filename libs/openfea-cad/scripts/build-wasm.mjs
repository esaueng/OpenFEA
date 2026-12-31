// Compiles the adapter and the pinned Remus commit to one WebAssembly file.
//
//   node scripts/build-wasm.mjs           rebuild and write src/generated
//   node scripts/build-wasm.mjs --check   rebuild and fail if the bytes differ
//   node scripts/build-wasm.mjs --mesher FILE   build with the mesher too and write FILE
//   node scripts/build-wasm.mjs --mesher-works   build that without optimisation and mesh one file
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = "wasm32-unknown-unknown";
const rustup = process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
const cargo = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const withMesher = process.argv.includes("--mesher") ? process.argv[process.argv.indexOf("--mesher") + 1] : null;
if (withMesher === undefined) throw new Error("--mesher needs the file to write.");
const tryMesher = process.argv.includes("--mesher-works");
const mesher = withMesher !== null || tryMesher;
// Unoptimised code goes to a folder of its own, so that neither build throws the other away.
const folder = join(root, tryMesher ? "target/unoptimised" : "target");

execFileSync("cargo", ["build", "--release", "--locked", "--lib", "--target", target, "--target-dir", folder, ...(mesher ? ["--features", "mesher"] : [])], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    ...process.env,
    ...(tryMesher ? { CARGO_PROFILE_RELEASE_OPT_LEVEL: "0", CARGO_PROFILE_RELEASE_LTO: "off", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "256" } : {}),
    CARGO_ENCODED_RUSTFLAGS: [
      "-Ctarget-feature=+simd128,+bulk-memory",
      // Remus walks deep shapes by recursion; the default is 1 MiB.
      "-Clink-arg=-zstack-size=8388608",
      // Panic messages embed source paths; map them so every machine builds the same bytes.
      ...(mesher ? [`--remap-path-prefix=${join(root, "../openfea-mesher")}=/mesher`] : []),
      `--remap-path-prefix=${root}=/cad`,
      `--remap-path-prefix=${rustup}=/rustup`,
      `--remap-path-prefix=${cargo}=/cargo`
    ].join("\x1f")
  }
});
const bytes = readFileSync(join(folder, target, "release", "openfea_cad.wasm"));
if (tryMesher) {
  await meshOneFile(bytes);
  process.exit(0);
}
const sha256 = createHash("sha256").update(bytes).digest("hex");
const file = join(root, "src/generated/cad.wasm");
if (withMesher) {
  writeFileSync(withMesher, bytes);
  console.log(`${withMesher}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} compressed.`);
} else if (!process.argv.includes("--check")) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  console.log(`cad.wasm: ${bytes.length} bytes, ${sha256}.`);
} else if (existsSync(file) && readFileSync(file).equals(bytes)) {
  console.log(`cad.wasm: up to date (${bytes.length} bytes, ${sha256}).`);
} else {
  console.error(`src/generated/cad.wasm does not match the Rust sources (built ${sha256}).`);
  console.error("Run `pnpm --filter @openfea/cad build:wasm` and commit the result.");
  process.exit(1);
}

/** Calls `cad_mesh_step` as a browser would: a size of 6 mm, 2 mm at least, 9 elements around a circle, 2,500 nodes at most. */
async function meshOneFile(bytes) {
  const step = readFileSync(join(root, "../openfea-mesh-intake/fixtures/box-with-bore.step"));
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const { cad_alloc, cad_mesh_step, memory } = instance.exports;
  const input = cad_alloc(step.length);
  new Uint8Array(memory.buffer, input, step.length).set(step);
  // The call makes the memory grow, which replaces the buffer.
  const block = cad_mesh_step(input, step.length, 6, 2, 9, 2500);
  const [at, length] = new Uint32Array(memory.buffer, block, 2);
  const answer = Buffer.from(memory.buffer, at, length);
  const header = JSON.parse(answer.toString("utf8", 4, 4 + answer.readUInt32LE(0)));
  const data = 24 * header.nodes + 40 * header.tets + 28 * header.triangles;
  const isRight = !header.refusal && header.nodes > 500 && header.nodes <= 2500 && header.coarsening?.requestedSize === 6
    && header.coarsening.maxNodes === 2500 && length === 4 + answer.readUInt32LE(0) + data;
  if (!isRight) throw new Error(`The mesher does not work in WebAssembly: ${JSON.stringify(header)}`);
  if (!instance.exports.cad_mesh_arena) throw new Error("The call for a body of Remus is missing.");
  console.log(`The mesher works in WebAssembly: ${header.nodes} nodes, ${header.tets} elements.`);
}
