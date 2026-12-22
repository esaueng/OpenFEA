import { bodyLabelForId } from "@openfea/materials";
import type { StepFaceRegistry } from "./stepFaces";

/** One solid body of the loaded model, as the viewer and per-body materials name it. */
export type ModelBody = {
  /** Viewer object id, `step-object-<n>` (one-based STEP import order). */
  id: string;
  label: string;
  /** Zero-based STEP face-registry mesh index. */
  meshIndex: number;
  /** STEP face ids on this body, so a viewer face pick resolves to its body. */
  faceIds: ReadonlySet<string>;
};

/** Bodies with real tessellation; empty placeholder meshes keep their index but are not bodies. */
export function modelBodiesForRegistry(registry: Pick<StepFaceRegistry, "meshes" | "faces">): ModelBody[] {
  return registry.meshes.flatMap((mesh, meshIndex) => {
    if (mesh.positions.length < 9) return [];
    const id = `step-object-${meshIndex + 1}`;
    const faceIds = new Set(registry.faces.filter((face) => face.meshIndex === meshIndex).map((face) => face.faceId));
    return [{ id, label: bodyLabelForId(id), meshIndex, faceIds }];
  });
}

export function bodyIdForFace(bodies: readonly ModelBody[], faceId: string | null | undefined): string | undefined {
  return faceId ? bodies.find((body) => body.faceIds.has(faceId))?.id : undefined;
}
