import { buildStepAttributionTessellation } from "@openfea/mesh-intake/facetFaceAttribution";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";
import type { StepFaceRegistry } from "../../../stepFaces";
import { createBracketGeometry } from "../model/sampleGeometry";
import { faceRim, partFaces, solvedFaces, type PartFaces } from "./solvedFaces";

type Vec3 = [number, number, number];
interface Surface { nodes: Vec3[]; triangles: Vec3[]; faceIds: string[] }

const same = new THREE.Matrix4();
/** The part drawn from the triangles of a surface, each with its face. */
const drawn = ({ nodes, triangles, faceIds }: Surface): PartFaces => ({
  tessellation: buildStepAttributionTessellation([{ positions: nodes.flat(), indices: triangles.flat(), brepFaces: triangles.map((_, index) => ({ first: index, last: index })) }], { unitScale: 1, faceIds }),
  offset: [0, 0, 0]
});
/** The corners of the rim of one face. */
const rimOf = (surface: Surface, faceId: string, part = drawn(surface)) => faceRim(solvedFaces(surface, part, same).facetsOf(faceId)).map((run) => run.map(({ from }) => surface.nodes[from]!));

/** A plate of 4 x 4 x 1 with a bore of radius 1 through its middle, along Z, whose wall is one face or two halves. */
function boredPlate(sides = 32, halves = false): Surface {
  const surface: Surface = { nodes: [], triangles: [], faceIds: [] };
  for (let side = 0; side < sides; side += 1) {
    const angle = (2 * side * Math.PI) / sides;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    const toEdge = 2 / Math.max(Math.abs(x), Math.abs(y));
    surface.nodes.push([x, y, 0.5], [x * toEdge, y * toEdge, 0.5], [x, y, -0.5], [x * toEdge, y * toEdge, -0.5]);
  }
  for (let side = 0; side < sides; side += 1) {
    const [inTop, outTop, inBottom, outBottom] = [0, 1, 2, 3].map((corner) => side * 4 + corner) as [number, number, number, number];
    const [nextInTop, nextOutTop, nextInBottom, nextOutBottom] = [0, 1, 2, 3].map((corner) => ((side + 1) % sides) * 4 + corner) as [number, number, number, number];
    surface.triangles.push([inTop, outTop, nextOutTop], [inTop, nextOutTop, nextInTop], [inBottom, nextOutBottom, outBottom], [inBottom, nextInBottom, nextOutBottom]);
    surface.triangles.push([outTop, outBottom, nextOutBottom], [outTop, nextOutBottom, nextOutTop], [inTop, nextInBottom, inBottom], [inTop, nextInTop, nextInBottom]);
    const wall = halves && side >= sides / 2 ? "other half" : "bore";
    surface.faceIds.push("top", "top", "bottom", "bottom", "side", "side", wall, wall);
  }
  return surface;
}

/** A profile in X and Z, drawn along Y from 0 to 4: each stretch between two points belongs to a face. */
function extruded(profile: ReadonlyArray<readonly [x: number, z: number, faceId: string]>, end: readonly [number, number]): Surface {
  const rows = 8;
  const corners = [...profile, end];
  const nodes = Array.from({ length: rows + 1 }, (_, row) => corners.map(([x, z]): Vec3 => [x, row * 4 / rows, z])).flat();
  const surface: Surface = { nodes, triangles: [], faceIds: [] };
  for (let row = 0; row < rows; row += 1) profile.forEach(([, , faceId], index) => {
    const [a, b] = [row * corners.length + index, (row + 1) * corners.length + index];
    surface.triangles.push([a, a + 1, b + 1], [a, b + 1, b]);
    surface.faceIds.push(faceId, faceId);
  });
  return surface;
}

describe("the rim of a held face", () => {
  const plate = boredPlate();

  test("goes round a plane face and round each hole in it, and leads out of the part", () => {
    const runs = faceRim(solvedFaces(plate, drawn(plate), same).facetsOf("top"));
    expect(runs.map((run) => run.length)).toEqual([32, 32]);
    for (const { from, to, out } of runs.flat()) {
      expect([plate.nodes[from]![2], plate.nodes[to]![2]]).toEqual([0.5, 0.5]);
      expect(out.z).toBeCloseTo(1);
    }
    // Each edge starts where the one before it ended.
    for (const run of runs) run.forEach(({ from }, index) => expect(from).toBe(run.at(index - 1)!.to));
  });

  test("goes round both mouths of a bore", () => {
    const runs = rimOf(plate, "bore");
    expect(runs.map((run) => run.length)).toEqual([32, 32]);
    expect(runs.map((run) => new Set(run.map(([, , z]) => z)))).toEqual(expect.arrayContaining([new Set([0.5]), new Set([-0.5])]));
    expect(runs.flat().every(([x, y]) => Math.hypot(x, y) < 1.001)).toBe(true);
  });

  test("stays on the half of a bore that a face covers, also where the part is drawn finer than it is solved", () => {
    const runs = rimOf(plate, "bore", drawn(boredPlate(96, true)));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toHaveLength(34);
    for (const [x, y] of runs[0]!) {
      expect(Math.hypot(x, y)).toBeCloseTo(1);
      expect(y).toBeGreaterThan(-1e-9);
    }
  });

  test("ends where a face ends that lies in one plane with the next", () => {
    const top = extruded([[0, 1, "pad"], [0.5, 1, "pad"], [1, 1, "rest"], [2, 1, "rest"], [3, 1, "rest"]], [4, 1]);
    const [rim, ...more] = rimOf(top, "pad");
    expect(more).toEqual([]);
    expect([Math.min(...rim!.map(([x]) => x)), Math.max(...rim!.map(([x]) => x))]).toEqual([0, 1]);
  });

  test("ends where a fillet runs smoothly into the faces beside it", () => {
    // A quarter round of radius 1 between a floor at z = 0 and a wall at x = 3.
    const filleted = (steps: number) => {
      const arc = Array.from({ length: steps }, (_, step) => {
        const angle = (step / steps) * (Math.PI / 2);
        return [2 + Math.sin(angle), 1 - Math.cos(angle), "fillet"] as const;
      });
      return extruded([[0, 0, "floor"], [1, 0, "floor"], ...arc, [3, 1, "wall"], [3, 2, "wall"]], [3, 3]);
    };
    for (const steps of [3, 6]) {
      const [rim, ...more] = rimOf(filleted(steps), "fillet", drawn(filleted(24)));
      expect(more).toEqual([]);
      expect([Math.min(...rim!.map(([x]) => x)), Math.max(...rim!.map(([, , z]) => z))]).toEqual([2, 1]);
    }
  });

  test("is found in the coordinates of the surface", () => {
    const metres = { ...plate, nodes: plate.nodes.map(([x, y, z]) => [x / 1000 + 3, y / 1000, z / 1000] as Vec3) };
    const toMetres = new THREE.Matrix4().makeTranslation(3, 0, 0).scale(new THREE.Vector3(0.001, 0.001, 0.001));
    expect(faceRim(solvedFaces(metres, drawn(plate), toMetres).facetsOf("top")).map((run) => run.length)).toEqual([32, 32]);
  });

  test("is empty for a face the surface does not hold", () => {
    expect(rimOf(plate, "elsewhere")).toEqual([]);
  });
});

test("the faces of a sample and of a STEP part come from what is drawn of them", () => {
  const position = createBracketGeometry().getAttribute("position");
  const nodes: Vec3[] = [];
  const nodeAt = new Map<string, number>();
  const corners = Array.from({ length: position.count }, (_, index) => {
    const point = new THREE.Vector3().fromBufferAttribute(position, index).toArray();
    const key = point.map((value) => value.toFixed(5)).join();
    if (!nodeAt.has(key)) nodeAt.set(key, nodes.push(point) - 1);
    return nodeAt.get(key)!;
  });
  const surface = { nodes, triangles: Array.from({ length: corners.length / 3 }, (_, index) => corners.slice(3 * index, 3 * index + 3) as Vec3) };
  // The heel of the base and the outer side of the upright lie in one plane.
  const rim = faceRim(solvedFaces(surface, partFaces("bracket", null)!, same).facetsOf("face-base-heel")).flat();
  expect(rim.length).toBeGreaterThan(3);
  expect(Math.max(...rim.map(({ from }) => nodes[from]![1]))).toBeCloseTo(BRACKET_DISPLAY.baseTopY);

  const plate = boredPlate();
  const registry = {
    normalization: { scale: 0.1, offset: [5, 0, 0] },
    meshes: [{ positions: Float32Array.from(plate.nodes.flat()), indices: Uint32Array.from(plate.triangles.flat()), faceRanges: plate.triangles.map((_, index) => ({ first: index, last: index })) }]
  } as unknown as StepFaceRegistry;
  const display = new THREE.Matrix4().makeTranslation(5, 0, 0).scale(new THREE.Vector3(0.1, 0.1, 0.1)).invert();
  expect(solvedFaces(plate, partFaces("uploaded", registry)!, display).facetsOf("step-face-1").map(({ triangle }) => triangle)).toEqual([plate.triangles[1]]);
  expect(partFaces("uploaded", null)).toBeNull();
});

test("a load whose point the part covers stands on the nearest free place of its face", () => {
  // A wall from z = 0 to 4 at x = 0, with a rib on it that hides z = 1 to 2.
  const wall = extruded([[0, 4, "wall"], [0, 3.5, "wall"], [0, 3, "wall"], [0, 2.5, "wall"], [0, 2, "rib"], [1, 2, "rib"], [1, 1, "rib"], [0, 1, "wall"], [0, 0.5, "wall"]], [0, 0]);
  const { freePoint } = solvedFaces(wall, drawn(wall), same);
  expect(freePoint("wall", [0, 2, 3.2], 0.1)).toEqual([0, 2, 3.2]);
  const [x, , z] = freePoint("wall", [0, 2, 1.6], 0.1);
  expect(x).toBe(0);
  expect(z).toBeGreaterThan(2.1);
  expect(z).toBeLessThan(2.5);
  expect(freePoint("elsewhere", [0, 2, 1.6], 0.1)).toEqual([0, 2, 1.6]);
});
