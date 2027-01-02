// Compiles the STEP reader, the mesher and the pinned Remus commit to one
// WebAssembly file.
//
//   node scripts/build-wasm.mjs          rebuild and write src/generated
//   node scripts/build-wasm.mjs --check  rebuild and fail if the bytes differ
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { compile } from "./compile.mjs";

const bytes = compile(["--features", "joining,repair"]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const file = join(dirname(fileURLToPath(import.meta.url)), "../src/generated/cad.wasm");
if (!process.argv.includes("--check")) {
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
