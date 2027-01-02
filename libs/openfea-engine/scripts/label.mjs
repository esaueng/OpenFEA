// Each WebAssembly file of the package says in a section of its own which one
// it is and what its code hashes to. The JavaScript has the same hashes, so it
// can refuse a file of another version, also one that is compiled already.
import { createHash } from "node:crypto";

const NAME = Buffer.from("openfea-engine");
const HASH_LENGTH = 64;

export const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash("sha256")).digest("hex");

/** The code with its label after it. `hash` is for tests that want a wrong one. */
export function labelled(code, kind, hash = sha256(code)) {
  const content = Buffer.concat([Buffer.from([NAME.length]), NAME, Buffer.from(`${kind} ${hash}`)]);
  if (content.length > 127) throw new Error("The label is too long for a size of one byte.");
  return Buffer.concat([code, Buffer.from([0, content.length]), content]);
}

/** The code without the label, which has to be the right one. */
export function unlabelled(file, kind) {
  const code = file.subarray(0, file.length - (2 + 1 + NAME.length + kind.length + 1 + HASH_LENGTH));
  if (!labelled(code, kind).equals(file)) throw new Error(`The label of ${kind}.wasm does not fit its code.`);
  return code;
}
