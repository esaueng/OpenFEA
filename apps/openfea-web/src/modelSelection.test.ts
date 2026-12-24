import type { DisplayFace } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { BLOCK_SAMPLE_BOXES, BLOCK_SAMPLE_FACES, type BlockSampleId } from "./blockSampleGeometry";
import { BRACKET_DISPLAY, BRACKET_DISPLAY_FACES, bracketDisplayPoint } from "./bracketDisplayGeometry";
import * as THREE from "three";
import { createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry, sampleFaceIds } from "./components/viewer/model/sampleGeometry";
import { faceForModelHit } from "./modelSelection";

/** The face at a point of the surface, found by the triangle there, as a click finds it. */
function hitAt(kind: BlockSampleId | "bracket", geometry: THREE.BufferGeometry, faces: DisplayFace[], point: { x: number; y: number; z: number }) {
  const { array } = geometry.getAttribute("position");
  const [at, nearest] = [new THREE.Vector3(point.x, point.y, point.z), new THREE.Vector3()];
  const distances = sampleFaceIds(geometry).map((_, triangle) => {
    const [a, b, c] = [0, 1, 2].map((corner) => new THREE.Vector3().fromArray(array, 3 * (geometry.index?.getX(3 * triangle + corner) ?? 3 * triangle + corner)));
    return new THREE.Triangle(a, b, c).closestPointToPoint(at, nearest).distanceTo(at);
  });
  return faceForModelHit(kind, faces, point, sampleFaceIds(geometry)[distances.indexOf(Math.min(...distances))]);
}

const bracket = createBracketGeometry();
const pick = (x: number, y: number, z: number) => hitAt("bracket", bracket, BRACKET_DISPLAY_FACES, { x, y, z })?.id;
const pickMm = (x: number, y: number, z: number) => pick(...bracketDisplayPoint([x, y, z]));

describe("model hit selection", () => {
  test("selects the upright through hole instead of the broad upright face", () => {
    expect(pickMm(9, 0, 56)).toBe("face-upright-hole");
    expect(pickMm(9, 0, 61.5)).toBe("face-upright-hole");
    expect(pickMm(4, 17, 56)).toBe("face-upright-hole");
  });

  test("selects the upright front face away from the through hole", () => {
    expect(pickMm(9, 0, 80)).toBe("face-upright-front");
    expect(pickMm(9, 0, 30)).toBe("face-upright-front");
  });

  test("selects the solved support face from below and the base top from above", () => {
    expect(pickMm(20, 5, 0)).toBe("face-base-left");
    expect(pickMm(112, 5, 10)).toBe("face-base-bottom");
  });

  test("tells the rib from the upright it meets", () => {
    expect(pickMm(30, 11, 20)).toBe("face-web-front");
    expect(pickMm(38, 17, 30)).toBe("face-rib-side");
    expect(pickMm(18, 5, 30)).toBe("face-upright-right");
  });

  test("tells the hidden sides apart from the ones in view", () => {
    expect(pickMm(60, 34, 5)).toBe("face-base-back");
    expect(pickMm(9, 34, 80)).toBe("face-upright-back");
    expect(pickMm(30, 23, 20)).toBe("face-web-back");
    expect(pickMm(0, 5, 5)).toBe("face-base-heel");
    expect(pickMm(0, 5, 50)).toBe("face-upright-left");
    expect(pick(BRACKET_DISPLAY.endX, 0.5, -BRACKET_DISPLAY.halfWidth / 2)).toBe("face-base-end");
  });

  test("picks what was hit right beside an edge, not a face that starts there", () => {
    const { baseTopY, halfWidth, outerX } = BRACKET_DISPLAY;
    const hit = (x: number, y: number, z: number, triangleFaceId: string) => faceForModelHit("bracket", BRACKET_DISPLAY_FACES, { x, y, z }, triangleFaceId)?.id;
    for (const side of [-1, 1]) expect(hit(0.5, baseTopY + 1e-6, side * (halfWidth - 1e-3), "face-base-bottom")).toBe("face-base-bottom");
    expect(hit(outerX, baseTopY + 1e-6, 0, "face-base-heel")).toBe("face-base-heel");
  });

  test("picks a hole of the base by its wall or its rim, from either side", () => {
    expect(pickMm(74, 17, 5)).toBe("face-base-hole-1");
    expect(pickMm(100, 23.5, 10)).toBe("face-base-hole-2");
    expect(pickMm(100, 23.5, 0)).toBe("face-base-hole-2");
    expect(pickMm(84, 17, 10)).toBe("face-base-bottom");
  });

  test.each(["plate", "cantilever", "column"] as const)("finds each side of the %s bar", (sample: BlockSampleId) => {
    const { size, centerY } = BLOCK_SAMPLE_BOXES[sample];
    const faces = BLOCK_SAMPLE_FACES[sample];
    const found = [0, 1, 2].flatMap((axis) => [-1, 1].map((side) => {
      // A corner of the side, not its middle: a long bar's sides are far from their centres there.
      const point = [0.45 * size[0], centerY + 0.45 * size[1], 0.45 * size[2]];
      point[axis] = (axis === 1 ? centerY : 0) + (side * size[axis]!) / 2;
      const face = hitAt(sample, createBlockGeometry(sample), faces, { x: point[0]!, y: point[1]!, z: point[2]! });
      expect(face?.normal[axis]).toBe(side);
      return face!.id;
    }));
    expect(new Set(found).size).toBe(6);
  });

  test("picks the payload, not the beam's top under it", () => {
    const [x, y, z] = BLOCK_SAMPLE_FACES.plate.find((face) => face.id === "face-load-top")!.center;
    expect(hitAt("plate", createBeamPayloadGeometry(), BLOCK_SAMPLE_FACES.plate, { x, y, z })?.id).toBe("face-load-top");
    // It is wider than the beam, so its underside sticks out on both sides.
    const { size, centerY } = BLOCK_SAMPLE_BOXES.plate;
    for (const side of [-1, 1]) {
      expect(hitAt("plate", createBeamPayloadGeometry(), BLOCK_SAMPLE_FACES.plate, { x, y: centerY + size[1] / 2, z: side * size[2] * 0.55 })?.id).toBe("face-load-top");
    }
  });

  test("selects nothing where the model lists no face, instead of a neighbour", () => {
    expect(hitAt("bracket", bracket, BRACKET_DISPLAY_FACES.slice(0, 1), { x: BRACKET_DISPLAY.endX, y: 0.5, z: 0 })).toBeNull();
    expect(faceForModelHit("bracket", BRACKET_DISPLAY_FACES, { x: BRACKET_DISPLAY.endX, y: 0.5, z: 0 }, undefined)).toBeNull();
  });
});
