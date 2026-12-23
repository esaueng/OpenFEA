import type { DisplayFace } from "@openfea/schema";
import { bracketHoleAt } from "./bracketDisplayGeometry";

export type SampleModelKind = "blank" | "bracket" | "plate" | "cantilever" | "column" | "uploaded";
export type ModelHitPoint = { x: number; y: number; z: number };

/**
 * The face of a sample part that was hit: that of the triangle, or a hole whose rim is there.
 * Never a neighbour: a load on the wrong face looks like one on the right face.
 */
export function faceForModelHit(kind: SampleModelKind, faces: DisplayFace[], point: ModelHitPoint, triangleFaceId: string | undefined): DisplayFace | null {
  const faceId = (kind === "bracket" && bracketHoleAt(point)) || triangleFaceId;
  return faces.find((face) => face.id === faceId) ?? null;
}
