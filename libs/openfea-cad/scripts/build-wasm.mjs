// Compiles the STEP reader, the mesher and the pinned Remus commit to one
// WebAssembly file.
//
//   node scripts/build-wasm.mjs           rebuild and write src/generated
//   node scripts/build-wasm.mjs --check   rebuild and fail if the bytes differ
//   node scripts/build-wasm.mjs --repair FILE    build with what closes gaps too and write FILE
//   node scripts/build-wasm.mjs --joining FILE   the same with what joins bodies too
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
// What the app has no room for yet.
const more = { "--repair": "mesher,repair", "--joining": "joining,repair" };
const option = Object.keys(more).find((name) => process.argv.includes(name));
const other = option ? process.argv[process.argv.indexOf(option) + 1] : null;
if (other === undefined || other?.startsWith("--")) throw new Error(`${option} needs the file to write.`);
const isQuick = process.argv.includes("--quick");
if (isQuick && !other) throw new Error("--quick is only for another file: the committed one is optimised.");
// Code without optimisation has a folder of its own, so that neither build throws the other away.
const folder = join(workspace, isQuick ? "target/quick" : "target");
// Remus is compiled for a small file, because every install stores it for use
// offline. The mesher stays at the speed of the workspace's profile: nearly all
// the time of a mesh is spent there. Three quarters of it can go to splines in
// `remus-math`, as in an assembly of 18 bodies, which "z" makes more than twice
// as slow. "s" is within a tenth of 2 and 3 there, and smaller. The meshes are
// the same bytes either way (docs/architecture/mesher.md, Checking and repairing).
const kernel = [...new Set([...readFileSync(join(workspace, "Cargo.lock"), "utf8").matchAll(/^name = "(remus-[^"]+)"$/gm)].map(([, name]) => name))];
const small = isQuick ? [] : kernel.flatMap((name) => ["--config", `profile.release.package.${name}.opt-level="${name === "remus-math" ? "s" : "z"}"`]);

execFileSync("cargo", [...small, "build", "--release", "--locked", "--lib", "--target", target, "--target-dir", folder, "--features", option ? more[option] : "mesher,solids"], {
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
if (other) {
  writeFileSync(other, bytes);
  console.log(`${other}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} compressed.`);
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
