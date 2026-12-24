import type { DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { eventThroughHoleOpening, warmStepFaceRegistry } from "./stepPicking";

// A counterbore from z = 6 to 10, and the bore below it down to z = 0, drawn at a tenth of their size.
vi.mock("../../../stepFaces", async (original) => {
  const hole = (faceId: string, z: number, radius: number, length: number) => ({ faceId, centroid: [20, 0, z], cylinder: { axis: [0, 0, 1], radius, length, interior: true } });
  const registry = { faces: [hole("step-face-1", 8, 5, 4), hole("step-face-2", 3, 2, 6), { faceId: "step-face-3", centroid: [0, 0, 5] }], normalization: { scale: 0.1, offset: [-2, 0, 0] } };
  return { ...(await original<typeof import("../../../stepFaces")>()), stepFaceRegistryFromBase64: async () => registry, peekStepFaceRegistryForBase64: () => registry };
});

test("a click over the opening of a hole hits what is seen in the hole, or else the target over the opening", async () => {
  await warmStepFaceRegistry("AA==");
  const target = new THREE.Mesh();
  target.userData.openfeaStepFaceId = "step-face-1";
  const part = new THREE.Mesh();
  part.userData.openfeaObjectId = "step-object-1";
  const isHit = (at?: [number, number, number], faceIndex: number | undefined = 0) => {
    const intersections = [{ object: target, faceIndex: 5 }, ...(at ? [{ object: part, faceIndex, point: new THREE.Vector3(...at) }] : [])];
    const event = { ...intersections[0], intersections } as unknown as ThreeEvent<MouseEvent>;
    return eventThroughHoleOpening(event, { nativeCad: { contentBase64: "AA==" } } as DisplayModel).object === part;
  };
  expect({ wall: isHit([0.5, 0, 0.8]), seat: isHit([0.35, 0, 0.6]), wallBelow: isHit([0.2, 0, 0.3]), floorBelow: isHit([0.1, 0, 0]) }).toEqual({ wall: true, seat: true, wallBelow: true, floorBelow: true });
  expect({ nothing: isHit(), farBehind: isHit([0, 0, -3]), besideTheHole: isHit([0.6, 0, 0.8]) }).toEqual({ nothing: false, farBehind: false, besideTheHole: false });
});

test("the cut face of a section, which has no triangle, is not hit through an opening", async () => {
  await warmStepFaceRegistry("AA==");
  const target = Object.assign(new THREE.Mesh(), { userData: { openfeaStepFaceId: "step-face-1" } });
  const part = Object.assign(new THREE.Mesh(), { userData: { openfeaObjectId: "step-object-1" } });
  const event = { object: target, intersections: [{ object: target, faceIndex: 5 }, { object: part, point: new THREE.Vector3(0, 0, 0.8) }] } as unknown as ThreeEvent<MouseEvent>;
  expect(eventThroughHoleOpening(event, { nativeCad: { contentBase64: "AA==" } } as DisplayModel)).toBe(event);
});
