import { describe, expect, test } from "vitest";
import { solverSurfaceMeshFromModel, type OpenFEAModelJson } from "@openfea/core";
import { locatePeakStress, peakStressNode } from "./peakStressSite";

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
  return locatePeakStress(model, surfaceMesh, nodeIndex)!;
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
