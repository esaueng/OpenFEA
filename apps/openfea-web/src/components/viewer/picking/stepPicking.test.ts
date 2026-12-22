import * as THREE from "three";
import { expect, test } from "vitest";
import type { StepFaceRecord, StepFaceRegistry } from "../../../stepFaces";
import { createStepFaceHighlightMesh } from "./stepPicking";

test("a face tint covers exactly that face, in the marker's colour, and cannot be picked", () => {
  const registry = {
    meshes: [{ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 4, 0, 1, 2, 0, 2, 3] }]
  } as unknown as StepFaceRegistry;
  const record = { meshIndex: 0, triangleRange: [1, 2] } as unknown as StepFaceRecord;
  const tint = createStepFaceHighlightMesh(registry, record, "#f59e0b", 0.3);

  expect(Array.from(tint.geometry.getAttribute("position").array)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  expect((tint.material as THREE.MeshBasicMaterial).color.getHexString()).toBe("f59e0b");
  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.25, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(tint)).toEqual([]);
});
