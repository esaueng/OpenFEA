import { readFileSync } from "node:fs";
import { createCadReader, type CadReader } from "@openfea/cad";

const CAD_WASM = new URL("../../../../libs/openfea-cad/src/generated/cad.wasm", import.meta.url);
let loading: Promise<CadReader> | undefined;
let chosen: string | URL = CAD_WASM;

/** Our own STEP reader and mesher, from the file that the app ships, or the one of `readCadWasmFrom`. */
export function loadCadReaderFromDisk(): Promise<CadReader> {
  return loading ??= createCadReader(readFileSync(chosen));
}

/** From now on the reader is this build of it, for what the shipped one has no room for. */
export function readCadWasmFrom(file: string): void {
  chosen = file;
  loading = undefined;
}
