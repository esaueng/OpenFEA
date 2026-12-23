import type { DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { eventThroughHoleOpening, warmStepFaceRegistry } from "./stepPicking";

// A counterbore wall, its step, and the wall of the bore below it, with one triangle each.
vi.mock("../../../stepFaces", async (original) => {
  const registry = {
    meshes: [{}],
    faces: [
      { faceId: "step-face-1", meshIndex: 0, triangleRange: [0, 0], cylinder: { interior: true } },
      { faceId: "step-face-2", meshIndex: 0, triangleRange: [1, 1] },
      { faceId: "step-face-3", meshIndex: 0, triangleRange: [2, 2], cylinder: { interior: true } }
    ]
  };
  return { ...(await original<typeof import("../../../stepFaces")>()), stepFaceRegistryFromBase64: async () => registry, peekStepFaceRegistryForBase64: () => registry };
});

test("a click over the opening of a hole hits the wall that is seen through it, or else the target over the opening", async () => {
  await warmStepFaceRegistry("AA==");
  const target = new THREE.Mesh();
  target.userData.openfeaStepFaceId = "step-face-1";
  const part = new THREE.Mesh();
  part.userData.openfeaObjectId = "step-object-1";
  // Beside an edge of the part its line is hit first, which has no triangle.
  const edge = new THREE.LineSegments();
  part.add(edge);
  const hitThrough = (faceIndex?: number) => {
    const intersections = [{ object: target, faceIndex: 5 }, { object: edge, faceIndex: null }, ...(faceIndex === undefined ? [] : [{ object: part, faceIndex }])];
    const event = { ...intersections[0], intersections } as unknown as ThreeEvent<MouseEvent>;
    const { object, faceIndex: triangle } = eventThroughHoleOpening(event, { nativeCad: { contentBase64: "AA==" } } as DisplayModel);
    return object === part ? triangle : "target";
  };
  expect([0, 1, 2, undefined].map(hitThrough)).toEqual([0, "target", 2, "target"]);
});
