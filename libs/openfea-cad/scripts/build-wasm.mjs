// Compiles the STEP reader, the mesher and the pinned Remus commit to one
// WebAssembly file.
//
//   node scripts/build-wasm.mjs           rebuild and write src/generated
//   node scripts/build-wasm.mjs --check   rebuild and fail if the bytes differ
//   node scripts/build-wasm.mjs --joining FILE   build with what joins bodies too and write FILE
//   ... --quick     without optimisation: it compiles faster and runs slower
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The root of the Cargo workspace. Both this package and the mesher lie in it, which keeps the bytes the same in every checkout.
const workspace = join(root, "..");
const target = "wasm32-unknown-unknown";
const rustup = process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
const cargo = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const joining = process.argv.includes("--joining") ? process.argv[process.argv.indexOf("--joining") + 1] : null;
if (joining === undefined || joining?.startsWith("--")) throw new Error("--joining needs the file to write.");
const isQuick = process.argv.includes("--quick");
if (isQuick && !joining) throw new Error("--quick is only for --joining: the committed file is optimised.");
// Code without optimisation has a folder of its own, so that neither build throws the other away.
const folder = join(workspace, isQuick ? "target/quick" : "target");

execFileSync("cargo", ["build", "--release", "--locked", "--lib", "--target", target, "--target-dir", folder, "--features", joining ? "joining" : "mesher"], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    ...process.env,
    ...(isQuick ? { CARGO_PROFILE_RELEASE_OPT_LEVEL: "0", CARGO_PROFILE_RELEASE_LTO: "off", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "256" } : {}),
    CARGO_ENCODED_RUSTFLAGS: [
      "-Ctarget-feature=+simd128,+bulk-memory",
      // Remus walks deep shapes by recursion; the default is 1 MiB.
      "-Clink-arg=-zstack-size=8388608",
      // Panic messages embed source paths; map them so every machine builds the same bytes.
      `--remap-path-prefix=${workspace}=/libs`,
      `--remap-path-prefix=${rustup}=/rustup`,
      `--remap-path-prefix=${cargo}=/cargo`
    ].join("\x1f")
  }
});
const bytes = readFileSync(join(folder, target, "release", "openfea_cad.wasm"));
const sha256 = createHash("sha256").update(bytes).digest("hex");
const file = join(root, "src/generated/cad.wasm");
if (joining) {
  writeFileSync(joining, bytes);
  console.log(`${joining}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} compressed.`);
} else if (!process.argv.includes("--check")) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  console.log(`cad.wasm: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} compressed, ${sha256}.`);
} else if (existsSync(file) && readFileSync(file).equals(bytes)) {
  console.log(`cad.wasm: up to date (${bytes.length} bytes, ${sha256}).`);
} else {
  console.error(`src/generated/cad.wasm does not match the Rust sources (built ${sha256}).`);
  console.error("Run `pnpm --filter @openfea/cad build:wasm` and commit the result.");
  process.exit(1);
}
