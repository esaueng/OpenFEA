import cadWasmUrl from "@openfea/cad/cad.wasm?url";

const WASM = [0x00, 0x61, 0x73, 0x6d];
const GZIP = [0x1f, 0x8b];

/**
 * The program of the STEP reader and the mesher, which a build ships compressed.
 * What comes is looked at, because the site answers an address that it no longer
 * has with its page and HTTP 200. Nothing of a failed load is kept.
 */
export async function cadProgram(): Promise<WebAssembly.Module> {
  try {
    return await load("default");
  } catch (error) {
    console.warn("OpenFEA is loading the STEP reader and mesher a second time.", error);
    // Past the copies of the browser, as one of them can be the bad answer.
    return load("reload");
  }
}

async function load(cache: RequestCache): Promise<WebAssembly.Module> {
  const response = await fetch(cadWasmUrl, { cache }).catch((error: unknown) => { throw notLoaded("no answer", error); });
  if (!response.ok) throw notLoaded(`HTTP ${response.status}`);
  try {
    return await WebAssembly.compile(await unpacked(await response.arrayBuffer()));
  } catch (error) {
    throw error instanceof NotLoaded ? error : notLoaded("it did not arrive whole", error);
  }
}

/** A server may have unpacked it already. */
async function unpacked(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const first = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  const startsWith = (sign: number[]) => sign.every((byte, place) => first[place] === byte);
  if (startsWith(WASM)) return bytes;
  if (!startsWith(GZIP)) throw notLoaded("something else came in its place");
  if (typeof DecompressionStream === "undefined") throw new NotLoaded("This browser is too old to read and mesh parts. Update it, or use another one.");
  return new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

class NotLoaded extends Error {}

const notLoaded = (why: string, cause?: unknown) =>
  new NotLoaded(`The STEP reader and mesher could not be loaded (${why}). Check the connection, then reload the page and try again.`, { cause });
