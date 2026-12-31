/// <reference lib="webworker" />

import { createCadReader } from "@openfea/cad";
import { stepDisplayTessellationParameters, type StepDisplayLod } from "../stepDisplayTessellation";
import { cadWasmBinary } from "./cadWasmBinary";

type Request = { id: number; content: ArrayBuffer; lod: StepDisplayLod };

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, content, lod } = event.data;
  try {
    const reader = await createCadReader(await cadWasmBinary());
    const { linearDeflection, angularDeflection } = stepDisplayTessellationParameters(lod);
    const bodies = reader.readStep(new Uint8Array(content), { chordRatio: linearDeflection!, angle: angularDeflection! });
    const transfer = bodies.flatMap(({ positions, normals, indices, faceOffsets }) => [positions.buffer, normals.buffer, indices.buffer, faceOffsets.buffer]);
    self.postMessage({ id, bodies }, transfer as Transferable[]);
  } catch (error) {
    self.postMessage({ id, refusal: error instanceof Error ? error.message : String(error) });
  }
};
