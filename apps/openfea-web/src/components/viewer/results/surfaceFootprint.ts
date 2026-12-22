import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";

// Uniform scale and translation that place the solver surface mesh (solver space, metres) in
// the display model's bounds. Both come from the two bounds alone. The display bounds live
// inside the base rotation that turns the Y-up display model, so they are rotated into the
// Z-up frame the surface is drawn in before the extents are compared.
export function solverSurfaceDisplayFootprint(
  surfaceMesh: SolverSurfaceMesh,
  displayBounds: THREE.Box3 | null,
  baseModelRotation: [number, number, number]
): { scale: number; position: [number, number, number] } {
  const identity = { scale: 1, position: [0, 0, 0] as [number, number, number] };
  const surfaceBounds = new THREE.Box3();
  for (const node of surfaceMesh.nodes) {
    if (node.length === 3 && node.every(Number.isFinite)) {
      surfaceBounds.expandByPoint(new THREE.Vector3(node[0], node[1], node[2]));
    }
  }
  if (surfaceBounds.isEmpty()) return identity;
  const surfaceSize = surfaceBounds.getSize(new THREE.Vector3());
  const surfaceMaxDimension = Math.max(surfaceSize.x, surfaceSize.y, surfaceSize.z);
  if (!Number.isFinite(surfaceMaxDimension) || surfaceMaxDimension <= 1e-12) return identity;
  if (!displayBounds || displayBounds.isEmpty()) return identity;
  const rotation = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...baseModelRotation));
  const displayOuterBounds = displayBounds.clone().applyMatrix4(rotation);
  const displaySize = displayOuterBounds.getSize(new THREE.Vector3());
  const displayMaxDimension = Math.max(displaySize.x, displaySize.y, displaySize.z);
  if (!Number.isFinite(displayMaxDimension) || displayMaxDimension <= 1e-12) return identity;
  const scale = displayMaxDimension / surfaceMaxDimension;
  const displayCenter = displayOuterBounds.getCenter(new THREE.Vector3());
  const surfaceCenter = surfaceBounds.getCenter(new THREE.Vector3());
  return {
    scale,
    position: [
      displayCenter.x - surfaceCenter.x * scale,
      displayCenter.y - surfaceCenter.y * scale,
      displayCenter.z - surfaceCenter.z * scale
    ]
  };
}
