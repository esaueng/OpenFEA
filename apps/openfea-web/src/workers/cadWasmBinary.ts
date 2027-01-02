import cadWasmUrl from "@openfea/cad/cad.wasm?url";

/** The program of the STEP reader and the mesher, which a build ships compressed. A server may have unpacked it already. */
export async function cadWasmBinary(): Promise<ArrayBuffer> {
  const response = await fetch(cadWasmUrl);
  if (!response.ok) throw new Error(`A part of OpenFEA could not be loaded (HTTP ${response.status}). Reload the page and try again.`);
  const bytes = await response.arrayBuffer();
  const [first, second] = new Uint8Array(bytes);
  if (first !== 0x1f || second !== 0x8b) return bytes;
  return new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
