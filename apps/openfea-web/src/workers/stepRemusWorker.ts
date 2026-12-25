/// <reference lib="webworker" />

import { createCadReader } from "@openfea/cad";
import cadWasmUrl from "@openfea/cad/cad.wasm?url";
import { stepDisplayTessellationParameters, type StepDisplayLod } from "../stepDisplayTessellation";

type Request = { id: number; content: ArrayBuffer; lod: StepDisplayLod };

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, content, lod } = event.data;
  try {
    const reader = await createCadReader(await cadWasm());
    const { linearDeflection, angularDeflection } = stepDisplayTessellationParameters(lod);
    const bodies = reader.readStep(new Uint8Array(content), { chordRatio: linearDeflection!, angle: angularDeflection! });
    const transfer = bodies.flatMap(({ positions, normals, indices, faceOffsets }) => [positions.buffer, normals.buffer, indices.buffer, faceOffsets.buffer]);
    self.postMessage({ id, bodies }, transfer as Transferable[]);
  } catch (error) {
    self.postMessage({ id, refusal: error instanceof Error ? error.message : String(error) });
  }
};

/** The program, which a build ships compressed. A server may have unpacked it already. */
async function cadWasm(): Promise<ArrayBuffer> {
  const response = await fetch(cadWasmUrl);
  if (!response.ok) throw new Error(`its program was not found (HTTP ${response.status})`);
  const bytes = await response.arrayBuffer();
  const [first, second] = new Uint8Array(bytes);
  if (first !== 0x1f || second !== 0x8b) return bytes;
  return new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
