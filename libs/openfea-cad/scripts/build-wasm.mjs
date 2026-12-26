// Compiles the adapter and the pinned Remus commit to one WebAssembly file.
//
//   node scripts/build-wasm.mjs           rebuild and write src/generated
//   node scripts/build-wasm.mjs --check   rebuild and fail if the bytes differ
//   node scripts/build-wasm.mjs --mesher FILE   build with the mesher too and write FILE
//   node scripts/build-wasm.mjs --mesher-compiles   check only that this build compiles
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
const checkMesher = process.argv.includes("--mesher-compiles");

execFileSync("cargo", [checkMesher ? "check" : "build", "--release", "--locked", "--lib", "--target", target, ...(withMesher || checkMesher ? ["--features", "mesher"] : [])], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    ...process.env,
    CARGO_ENCODED_RUSTFLAGS: [
      "-Ctarget-feature=+simd128,+bulk-memory",
      // Remus walks deep shapes by recursion; the default is 1 MiB.
      "-Clink-arg=-zstack-size=8388608",
      // Panic messages embed source paths; map them so every machine builds the same bytes.
      `--remap-path-prefix=${root}=/cad`,
      `--remap-path-prefix=${rustup}=/rustup`,
      `--remap-path-prefix=${cargo}=/cargo`
    ].join("\x1f")
  }
});
if (checkMesher) process.exit(0);
const bytes = readFileSync(join(root, "target", target, "release", "openfea_cad.wasm"));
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
