import { EngineError, messageOf } from "./errors";
import { WASM_HASHES } from "./info";

/** The section of each file that says which one it is. */
export const LABEL_SECTION = "openfea-engine";

/** Compiles the file if it is not compiled yet, and makes sure that it is the one this code was built with. */
export async function moduleOf(source: BufferSource | WebAssembly.Module, kind: keyof typeof WASM_HASHES): Promise<WebAssembly.Module> {
  const file = `${kind}.wasm`;
  let compiled: WebAssembly.Module;
  try {
    compiled = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  } catch (error) {
    throw new EngineError("wrong-wasm", `The file ${file} could not be loaded. It is damaged, or the page does not allow WebAssembly.`, { cause: messageOf(error) });
  }
  const [label] = WebAssembly.Module.customSections(compiled, LABEL_SECTION);
  const text = label ? new TextDecoder().decode(label) : "no label";
  if (text !== `${kind} ${WASM_HASHES[kind]}`) {
    throw new EngineError("wrong-wasm", `This is not the ${file} of this version of the package. Load the file that comes with it.`, { cause: text });
  }
  return compiled;
}
