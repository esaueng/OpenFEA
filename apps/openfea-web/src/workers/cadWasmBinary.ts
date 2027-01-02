import cadWasmUrl from "@openfea/cad/cad.wasm?url";

/**
 * The same file at an address that is not in the store of the service worker.
 * It answers the first address from there, also when its copy is no good, and
 * only ignores `utm_*` and `fbclid` in an address. This one it leaves to the
 * network, and keeps nothing of it.
 */
const PAST_THE_STORE = `${cadWasmUrl}${cadWasmUrl.includes("?") ? "&" : "?"}again`;

const WASM = [0x00, 0x61, 0x73, 0x6d];
const GZIP = [0x1f, 0x8b];

/**
 * The program of the STEP reader and the mesher, which a build ships compressed.
 * What comes is looked at, because the site answers an address that it no longer
 * has with its page and HTTP 200. Nothing of a failed load is kept.
 */
export async function cadProgram(): Promise<WebAssembly.Module> {
  try {
    return await load(cadWasmUrl, "default");
  } catch (error) {
    console.warn("OpenFEA is loading the STEP reader and mesher a second time.", error);
    // Past both copies that can be the bad answer: that of the service worker, and that of the browser.
    return load(PAST_THE_STORE, "reload");
  }
}

async function load(url: string, cache: RequestCache): Promise<WebAssembly.Module> {
  const response = await fetch(url, { cache }).catch((error: unknown) => { throw notLoaded("no answer", error); });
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
