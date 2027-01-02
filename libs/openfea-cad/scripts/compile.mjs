// Compiles this crate, the mesher and the pinned Remus commit to WebAssembly.
// `build-wasm.mjs` makes cad.wasm with it, and packages/engine its mesher.wasm.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The root of the Cargo workspace. Both this package and the mesher lie in it, which keeps the bytes the same in every checkout.
const workspace = join(root, "..");
const target = "wasm32-unknown-unknown";
const rustup = process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
const cargo = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
// Remus is compiled for a small file, because every install stores it for use
// offline. The mesher stays at the speed of the workspace's profile: nearly all
// the time of a mesh is spent there. Three quarters of it can go to splines in
// `remus-math`, as in an assembly of 18 bodies, which "z" makes more than twice
// as slow. "s" is within a tenth of 2 and 3 there, and smaller. The meshes are
// the same bytes either way (docs/architecture/mesher.md, Checking and repairing).
const kernel = [...new Set([...readFileSync(join(workspace, "Cargo.lock"), "utf8").matchAll(/^name = "(remus-[^"]+)"$/gm)].map(([, name]) => name))];
const small = kernel.flatMap((name) => ["--config", `profile.release.package.${name}.opt-level="${name === "remus-math" ? "s" : "z"}"`]);

/** The bytes of the file with these features of the crate, such as `["--features", "joining,repair"]`. */
export function compile(features) {
  execFileSync("cargo", [...small, "build", "--release", "--locked", "--lib", "--target", target, ...features], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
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
  return readFileSync(join(workspace, "target", target, "release", "openfea_cad.wasm"));
}
