import type { DisplayFace } from "@openfea/schema";
import { blockFaceIdAt } from "./blockSampleGeometry";
import { bracketFaceIdAt } from "./bracketDisplayGeometry";

export type SampleModelKind = "blank" | "bracket" | "plate" | "cantilever" | "column" | "uploaded";
export type ModelHitPoint = { x: number; y: number; z: number };

/** The face of a sample part under a point of its surface. Never a neighbour: a load on the wrong face looks like one on the right face. */
export function faceForModelHit(kind: SampleModelKind, faces: DisplayFace[], point: ModelHitPoint): DisplayFace | null {
  if (kind === "blank" || kind === "uploaded") return null;
  const faceId = kind === "bracket" ? bracketFaceIdAt(point) : blockFaceIdAt(kind, point);
  return faces.find((face) => face.id === faceId) ?? null;
}
