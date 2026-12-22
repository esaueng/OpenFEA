import type { DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { solverSurfaceDisplayBoundsForDisplayModel } from "../model/displayModelBounds";
import { solverSurfaceDisplayFootprint } from "./surfaceFootprint";

function expectVectorCloseTo(actual: THREE.Vector3, expected: number[]) {
  expect(actual.x).toBeCloseTo(expected[0] ?? 0);
  expect(actual.y).toBeCloseTo(expected[1] ?? 0);
  expect(actual.z).toBeCloseTo(expected[2] ?? 0);
}

describe("surface footprint", () => {
  test("computes the surface footprint deterministically from display and surface bounds", () => {
    const surfaceMesh = {
      id: "solver-surface",
      nodes: [
        [0, 0, 0],
        [0.16, 0, 0],
        [0, 0.02, 0],
        [0, 0, 0.02]
      ] as [number, number, number][],
      triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][],
      nodeMap: [0, 1, 2, 3],
      coordinateSpace: "solver"
    };
    const baseModelRotation: [number, number, number] = [Math.PI / 2, 0, 0];
    const displayBounds = new THREE.Box3(new THREE.Vector3(-1.9, -0.07, -0.36), new THREE.Vector3(1.9, 0.43, 0.36));
    const footprint = solverSurfaceDisplayFootprint(surfaceMesh, displayBounds, baseModelRotation);

    // Max display dimension (3.8) over max surface dimension (0.16) — no ratio heuristic.
    expect(footprint.scale).toBeCloseTo(3.8 / 0.16, 9);
    // The bounds centers must coincide after the transform. The display bounds live inside
    // the legacy base rotation, so compare in the outer (Z-up) frame where the mesh renders.
    const rotation = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...baseModelRotation));
    const displayCenter = displayBounds.clone().applyMatrix4(rotation).getCenter(new THREE.Vector3());
    const surfaceCenter = new THREE.Vector3(0.08, 0.01, 0.01);
    expectVectorCloseTo(surfaceCenter.multiplyScalar(footprint.scale).add(new THREE.Vector3(...footprint.position)), displayCenter.toArray());
  });

  test("fits beam solver surfaces to the structural body instead of the payload assembly", () => {
    const beamDisplayModel: DisplayModel = {
      id: "display-plate",
      name: "end loaded beam assembly",
      bodyCount: 1,
      dimensions: { x: 160, y: 160 * (0.28 / 3.8), z: 160 * (0.36 / 3.8), units: "mm" },
      faces: []
    };
    const bounds = solverSurfaceDisplayBoundsForDisplayModel(beamDisplayModel, null);
    const size = bounds?.getSize(new THREE.Vector3());

    expect(size?.toArray()).toEqual([3.8, 0.28, 0.36]);
  });

  test("recenters near-unit-scale surface meshes too instead of gating on a scale ratio", () => {
    const surfaceMesh = {
      id: "solver-surface",
      nodes: [
        [10, 0, 0],
        [13.8, 0, 0],
        [10, 0.5, 0],
        [10, 0, 0.5]
      ] as [number, number, number][],
      triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][],
      nodeMap: [0, 1, 2, 3]
    };
    const displayBounds = new THREE.Box3(new THREE.Vector3(-1.9, -0.25, -0.36), new THREE.Vector3(1.9, 0.25, 0.36));
    const footprint = solverSurfaceDisplayFootprint(surfaceMesh, displayBounds, [0, 0, 0]);
    // Same extent -> scale 1, but the offset origin still recenters onto the display bounds.
    expect(footprint.scale).toBeCloseTo(1, 9);
    expect(footprint.position[0]).toBeCloseTo(-11.9, 9);
  });

  test("returns an identity footprint for degenerate bounds", () => {
    const degenerateMesh = {
      id: "solver-surface",
      nodes: [] as [number, number, number][],
      triangles: [] as [number, number, number][],
      nodeMap: [] as number[]
    };
    expect(solverSurfaceDisplayFootprint(degenerateMesh, new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)), [0, 0, 0])).toEqual({ scale: 1, position: [0, 0, 0] });
    const validMesh = {
      id: "solver-surface",
      nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as [number, number, number][],
      triangles: [[0, 1, 2]] as [number, number, number][],
      nodeMap: [0, 1, 2]
    };
    expect(solverSurfaceDisplayFootprint(validMesh, null, [0, 0, 0])).toEqual({ scale: 1, position: [0, 0, 0] });
  });
});
