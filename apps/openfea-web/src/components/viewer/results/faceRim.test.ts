import type { DisplayFace } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { faceRim } from "./faceRim";

type Vec3 = [number, number, number];
const face = (patch: Partial<DisplayFace>): DisplayFace => ({ id: "face", label: "Face", color: "#fff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0, ...patch });

/** A plate of 4 x 4 x 1 with a bore of radius 1 through its middle, along Z. */
function boredPlate(sides = 32) {
  const nodes: Vec3[] = [];
  const triangles: Vec3[] = [];
  for (let side = 0; side < sides; side += 1) {
    const angle = (2 * side * Math.PI) / sides;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    const toEdge = 2 / Math.max(Math.abs(x), Math.abs(y));
    nodes.push([x, y, 0.5], [x * toEdge, y * toEdge, 0.5], [x, y, -0.5], [x * toEdge, y * toEdge, -0.5]);
  }
  for (let side = 0; side < sides; side += 1) {
    const [inTop, outTop, inBottom, outBottom] = [0, 1, 2, 3].map((corner) => side * 4 + corner) as [number, number, number, number];
    const [nextInTop, nextOutTop, nextInBottom, nextOutBottom] = [0, 1, 2, 3].map((corner) => ((side + 1) % sides) * 4 + corner) as [number, number, number, number];
    triangles.push([inTop, outTop, nextOutTop], [inTop, nextOutTop, nextInTop], [inBottom, nextOutBottom, outBottom], [inBottom, nextInBottom, nextOutBottom]);
    triangles.push([outTop, outBottom, nextOutBottom], [outTop, nextOutBottom, nextOutTop], [inTop, nextInBottom, inBottom], [inTop, nextInTop, nextInBottom]);
  }
  return { nodes, triangles };
}

const bore = face({ normal: [0, 0, 0], surfaceType: "cylindrical", surfaceAxis: [0, 0, 1], surfaceRadius: 1, surfaceLength: 1, interiorSurface: true });
const same = new THREE.Matrix4();

describe("the rim of a held face", () => {
  const plate = boredPlate();

  test("goes round a plane face and round each hole in it, and leads out of the part", () => {
    const runs = faceRim(plate, face({ center: [0, 1.5, 0.5], surfaceType: "planar" }), same);
    expect(runs.map((run) => run.length)).toEqual([32, 32]);
    for (const { from, to, out } of runs.flat()) {
      expect([plate.nodes[from]![2], plate.nodes[to]![2]]).toEqual([0.5, 0.5]);
      expect(out.z).toBeCloseTo(1);
    }
    // Each edge starts where the one before it ended.
    for (const run of runs) run.forEach(({ from }, index) => expect(from).toBe(run.at(index - 1)!.to));
  });

  test("goes round both mouths of a bore", () => {
    const runs = faceRim(plate, bore, same);
    expect(runs.map((run) => new Set(run.map(({ from }) => plate.nodes[from]![2])))).toEqual(expect.arrayContaining([new Set([0.5]), new Set([-0.5])]));
    expect(runs.flat().every(({ from }) => Math.hypot(plate.nodes[from]![0], plate.nodes[from]![1]) < 1.001)).toBe(true);
  });

  test("stays on the half of a bore that a face covers", () => {
    // The mean normal of the half at +X is 2/pi long; it points at the axis, and so does the way to it.
    const half = { ...bore, surfaceType: "curved" as const, center: [2 / Math.PI, 0, 0] as Vec3, normal: [-2 / Math.PI, 0, 0] as Vec3 };
    const runs = faceRim(plate, half, same);
    expect(runs).toHaveLength(1);
    expect(Math.min(...runs.flat().map(({ from }) => plate.nodes[from]![0]))).toBeGreaterThan(-0.25);
  });

  test("is found in the coordinates of the surface", () => {
    const metres = { ...plate, nodes: plate.nodes.map(([x, y, z]) => [x / 1000 + 3, y / 1000, z / 1000] as Vec3) };
    const toMetres = new THREE.Matrix4().makeTranslation(3, 0, 0).scale(new THREE.Vector3(0.001, 0.001, 0.001));
    expect(faceRim(metres, bore, toMetres).map((run) => run.length)).toEqual([32, 32]);
  });

  test("is empty for a face the surface does not hold", () => {
    expect(faceRim(plate, face({ center: [0, 0, 4], surfaceType: "planar" }), same)).toEqual([]);
  });
});
