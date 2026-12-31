import { readFileSync } from "node:fs";
import { createCadReader, type CadReader } from "@openfea/cad";

const CAD_WASM = new URL("../../../../libs/openfea-cad/src/generated/cad.wasm", import.meta.url);
let loading: Promise<CadReader> | undefined;

/** Our own STEP reader and mesher, from the file that the app ships. */
export function loadCadReaderFromDisk(): Promise<CadReader> {
  return loading ??= createCadReader(readFileSync(CAD_WASM));
}
