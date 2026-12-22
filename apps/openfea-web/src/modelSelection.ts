import type { DisplayFace } from "@openfea/schema";
import { bracketFaceIdAt } from "./bracketDisplayGeometry";

export type SampleModelKind = "blank" | "bracket" | "plate" | "cantilever" | "column" | "uploaded";
export type ModelHitPoint = { x: number; y: number; z: number };

export function faceForModelHit(kind: SampleModelKind, faces: DisplayFace[], point: ModelHitPoint): DisplayFace | null {
  if (!faces.length || kind === "blank") return null;
  if (kind === "bracket") {
    const faceId = bracketFaceIdAt(point);
    return faces.find((face) => face.id === faceId) ?? nearestFace(faces, point);
  }
  return nearestFace(faces, point);
}

function nearestFace(faces: DisplayFace[], point: ModelHitPoint): DisplayFace | null {
  let bestFace: DisplayFace | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const face of faces) {
    const distance = distance3d(point, face.center);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestFace = face;
    }
  }
  return bestFace;
}

function distance3d(point: ModelHitPoint, center: [number, number, number]) {
  return Math.hypot(point.x - center[0], point.y - center[1], point.z - center[2]);
}
