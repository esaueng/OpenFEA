import type { EngineInfo } from "./api";

// `scripts/build.mjs` puts the real values in the place of these words.
const VERSION = "@version@";
const ID = "@id@";
const REMUS_COMMIT = "@remus-commit@";

export const engineInfo: EngineInfo = { version: VERSION, id: ID, remusCommit: REMUS_COMMIT };

/** SHA-256 of the code in each WebAssembly file. The file carries the same one in a section of its own. */
export const WASM_HASHES = { mesher: "@mesher-hash@", solver: "@solver-hash@" };
