import { describe, expect, test } from "vitest";
import { extractBoundarySurfaceFacets, solverSurfaceMeshFromModel, type OpenFEAModelJson } from "@openfea/core";
import { peakStressNode } from "./peakStressSite";
import { locatePeakStress, mapStressRegions, regionPeaks } from "./stressRegions";

type Vec3 = [number, number, number];

/** Tet4 mesh of unit cells on an integer grid, keeping only the cells `keep` selects. */
function voxelModel(cells: Vec3, keep: (x: number, y: number, z: number) => boolean, clamped: (x: number, y: number, z: number) => boolean, components: Array<"x" | "y" | "z"> = ["x", "y", "z"]): OpenFEAModelJson {
  const index = (i: number, j: number, k: number) => i + (cells[0] + 1) * (j + (cells[1] + 1) * k);
  const used = new Map<number, number>();
  const coordinates: number[] = [];
  const node = (i: number, j: number, k: number) => {
    const id = index(i, j, k);
    if (!used.has(id)) {
      used.set(id, coordinates.length / 3);
      coordinates.push(i, j, k);
    }
    return used.get(id)!;
  };
  const connectivity: number[] = [];
  const paths: Vec3[][] = [
    [[1, 0, 0], [1, 1, 0]], [[1, 1, 0], [0, 1, 0]], [[0, 1, 0], [0, 1, 1]],
    [[0, 1, 1], [0, 0, 1]], [[0, 0, 1], [1, 0, 1]], [[1, 0, 1], [1, 0, 0]]
  ];
  for (let k = 0; k < cells[2]; k += 1) for (let j = 0; j < cells[1]; j += 1) for (let i = 0; i < cells[0]; i += 1) {
    if (!keep(i, j, k)) continue;
    for (const [b, c] of paths) {
      connectivity.push(node(i, j, k), node(i + b![0], j + b![1], k + b![2]), node(i + c![0], j + c![1], k + c![2]), node(i + 1, j + 1, k + 1));
    }
  }
  const nodes = Array.from({ length: coordinates.length / 3 }, (_, id) => id);
  const at = (id: number) => coordinates.slice(id * 3, id * 3 + 3) as Vec3;
  return {
    schema: "opencae.model",
    schemaVersion: "0.4.0",
    coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" },
    nodes: { coordinates },
    materials: [],
    elementBlocks: [{ name: "body", type: "Tet4", material: "m", connectivity }],
    nodeSets: [{ name: "clamp", nodes: nodes.filter((id) => clamped(...at(id))) }],
    elementSets: [],
    boundaryConditions: [{ name: "fixed", type: "fixed", nodeSet: "clamp", components }],
    loads: [],
    steps: []
  } as unknown as OpenFEAModelJson;
}

function siteAt(model: OpenFEAModelJson, point: Vec3) {
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const nodeIndex = surfaceMesh.nodes.findIndex((node) => node.every((value, axis) => value === point[axis]));
  expect(nodeIndex).toBeGreaterThanOrEqual(0);
  return locatePeakStress(model, mapStressRegions(model), surfaceMesh, { surfaceNodeIndex: nodeIndex })!;
}

describe("peak stress node", () => {
  test("in a linear element it is the most loaded node, whatever order the solver lists them in", () => {
    const model = voxelModel([2, 1, 1], () => true, (x) => x === 0);
    const surfaceMesh = solverSurfaceMeshFromModel(model);
    const averaged = surfaceMesh.nodes.map(([x, y, z]) => 10 * x! + y! + z!);
    const elementIndex = 7;
    const element = model.elementBlocks[0]!.connectivity.slice(28, 32);
    const surfaceNodes = element.map((node) => surfaceMesh.nodeMap.indexOf(node));
    const expected = surfaceNodes.reduce((best, node) => (averaged[node]! > averaged[best]! ? node : best));
    for (const surfaceNodeIndex of surfaceNodes) {
      expect(peakStressNode(model, surfaceMesh, { surfaceNodeIndex, elementIndex }, averaged)).toBe(expected);
    }
    // Without the element, the node the solver named stands.
    expect(peakStressNode(model, surfaceMesh, { surfaceNodeIndex: surfaceNodes[0]! }, averaged)).toBe(surfaceNodes[0]);
    expect(peakStressNode(model, surfaceMesh, undefined, averaged)).toBeUndefined();
  });
});

describe("peak stress site", () => {
  // An L: a 10 x 3 leg with a 3 x 10 upright, so the only inside corner is the line x = 3, z = 3.
  const lShape = voxelModel([10, 2, 10], (x, _y, z) => x < 3 || z < 3, (_x, _y, z) => z === 10);

  test("a right-angle inside corner away from the clamp is singular", () => {
    expect(siteAt(lShape, [3, 1, 3])).toEqual({ pointMm: [3, 1, 3], site: "inside_corner", distanceToSupportMm: 7 });
  });

  test("outside corners and flat faces are not", () => {
    expect(siteAt(lShape, [10, 0, 0]).site).toBe("elsewhere");
    expect(siteAt(lShape, [0, 1, 5]).site).toBe("elsewhere");
    expect(siteAt(lShape, [7, 1, 3]).site).toBe("elsewhere");
  });

  test("the edge of a clamp wins over geometry, and a one-direction hold is not a clamp", () => {
    expect(siteAt(lShape, [3, 1, 10]).site).toBe("support_edge");
    const symmetry = voxelModel([10, 2, 10], (x, _y, z) => x < 3 || z < 3, (_x, _y, z) => z === 10, ["z"]);
    const located = siteAt(symmetry, [3, 1, 10]);
    expect(located.site).toBe("elsewhere");
    expect(located.distanceToSupportMm).toBeUndefined();
  });
});

describe("stress regions", () => {
  const isL = (leg: number) => (x: number, _y: number, z: number) => x < leg || z < leg;
  /** An L with 3 mm legs, held at the top end, in cells of `cell` mm. */
  const lOf = (cell: number) => {
    const [side, leg, depth] = [10 / cell, 3 / cell, 2 / cell];
    const model = voxelModel([side, depth, side], isL(leg), (_x, _y, z) => z === side);
    return { ...model, nodes: { coordinates: Array.from(model.nodes.coordinates, (value) => value * cell) } };
  };
  const middles = (model: OpenFEAModelJson) => {
    const { connectivity } = model.elementBlocks[0]!;
    return Array.from({ length: connectivity.length / 4 }, (_, element) => [0, 1, 2].map((axis) =>
      connectivity.slice(element * 4, element * 4 + 4).reduce((sum, node) => sum + model.nodes.coordinates[node * 3 + axis]! / 4, 0)) as Vec3);
  };
  /** Falls off from the corner, less so from the held edge, and is flat in the rest. */
  const stressIn = (model: OpenFEAModelJson) => middles(model).map(([x, , z]) =>
    Math.max(100 / (1 + 4 * Math.hypot(x - 3, z - 3)), 60 / (1 + 4 * Math.hypot(Math.min(x, 3 - x), 10 - z)), 10));

  test("the corner, the held edge and the rest each have their own highest stress and place", () => {
    const model = lOf(1);
    const { corner, held_edge: heldEdge, rest } = regionPeaks(model, mapStressRegions(model), { stress: stressIn(model) });
    expect(corner!.stress).toBeGreaterThan(heldEdge!.stress);
    expect(heldEdge!.stress).toBeGreaterThan(rest!.stress);
    expect(Math.hypot(corner!.pointMm[0] - 3, corner!.pointMm[2] - 3)).toBeLessThan(1);
    expect(heldEdge!.pointMm[2]).toBeGreaterThan(9);
    expect(corner!.meshTooCoarse).toBeUndefined();
  });

  test("the band belongs to the part: a finer mesh keeps it", () => {
    for (const cell of [1, 0.5]) {
      const model = lOf(cell);
      const regions = regionPeaks(model, mapStressRegions(model), { stress: stressIn(model) });
      // 0.4 of the 3 mm legs.
      expect(regions.corner!.bandMm).toBeCloseTo(1.2, 9);
      expect(regions.held_edge!.bandMm).toBeCloseTo(1.2, 9);
    }
  });

  test("says so when the elements at a corner are larger than the wall and take the highest stress from the rest", () => {
    const thin = voxelModel([10, 2, 10], isL(1), (_x, _y, z) => z === 10);
    const at = middles(thin).map(([x, , z]) => Math.hypot(x - 1, z - 1));
    const map = mapStressRegions(thin);
    expect(regionPeaks(thin, map, { stress: at.map((distance) => 100 / (1 + distance)) }).corner!.meshTooCoarse).toBe(true);
    expect(regionPeaks(thin, map, { stress: at.map((distance) => 1 + distance) }).corner!.meshTooCoarse).toBeUndefined();
  });

  test("the lowest safety factor decides where bodies differ in strength", () => {
    const model = lOf(1);
    const stress = stressIn(model);
    const inRest = middles(model).findIndex(([x, , z]) => x > 8 && z < 1);
    const safetyFactor = stress.map((value, element) => (element === inRest ? 20 : 1000) / value);
    const { rest } = regionPeaks(model, mapStressRegions(model), { stress, safetyFactor });
    expect(rest).toMatchObject({ stress: stress[inRest], safetyFactor: safetyFactor[inRest] });
  });

  test("only two different faces of the part meet in a corner", () => {
    const facesOf = (nameOf: (normal: Vec3, middle: Vec3) => string) => {
      const model = lOf(1);
      const facets = extractBoundarySurfaceFacets(model);
      const names = facets.map(({ normal, center }) => nameOf(normal as Vec3, center as Vec3));
      const surfaceSets = [...new Set(names)].map((name) => ({ name, facets: facets.filter((_, index) => names[index] === name).map(({ id }) => id) }));
      return { ...model, surfaceFacets: facets, surfaceSets } as OpenFEAModelJson;
    };
    const hasCorner = (model: OpenFEAModelJson) => regionPeaks(model, mapStressRegions(model), { stress: stressIn(model) }).corner !== undefined;
    expect(hasCorner(facesOf((normal, middle) => `${normal}:${normal.map((value, axis) => value * middle[axis]!)}`))).toBe(true);
    // A bore in coarse facets turns as sharply, but it is one face.
    expect(hasCorner(facesOf(() => "bore"))).toBe(false);
  });
});
