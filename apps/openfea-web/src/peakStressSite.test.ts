import { describe, expect, test } from "vitest";
import { extractBoundarySurfaceFacets, solverSurfaceMeshFromModel, type OpenFEAModelJson } from "@openfea/core";
import { peakStressNode } from "./peakStressSite";
import { stressBeyond } from "./stressCurve";
import { distancesOnSurface, locatePeakStress, mapStressRegions, regionPeaks } from "./stressRegions";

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

  const withFaces = (model: OpenFEAModelJson, nameOf: (normal: Vec3, middle: Vec3) => string) => {
    const facets = extractBoundarySurfaceFacets(model);
    const names = facets.map(({ normal, center }) => nameOf(normal as Vec3, center as Vec3));
    const surfaceSets = [...new Set(names)].map((name) => ({ name, facets: facets.filter((_, index) => names[index] === name).map(({ id }) => id) }));
    return { ...model, surfaceFacets: facets, surfaceSets } as OpenFEAModelJson;
  };
  const planeOf = (normal: Vec3, middle: Vec3) => `${normal}:${normal.map((value, axis) => value * middle[axis]!)}`;
  const evenly = (model: OpenFEAModelJson) => middles(model).map(() => 1);

  test("only two different faces of the part meet in a corner", () => {
    const hasCorner = (model: OpenFEAModelJson) => regionPeaks(model, mapStressRegions(model), { stress: stressIn(model) }).corner !== undefined;
    expect(hasCorner(withFaces(lOf(1), planeOf))).toBe(true);
    // A bore in coarse facets turns as sharply, but it is one face.
    expect(hasCorner(withFaces(lOf(1), () => "bore"))).toBe(false);
  });

  test("the band follows the thinner of two walls and stays within a low step", () => {
    const bandOn = (model: OpenFEAModelJson) => regionPeaks(model, mapStressRegions(model), { stress: evenly(model) }).corner!.bandMm;
    const atBottom = (_x: number, _y: number, z: number) => z === 0;
    // A rib 2 mm thick on a block 10 mm thick.
    const rib = voxelModel([12, 2, 16], (x, _y, z) => z < 10 || (x >= 5 && x < 7), atBottom);
    expect(bandOn(rib)).toBeCloseTo(0.8, 9);
    expect(bandOn(withFaces(rib, planeOf))).toBeCloseTo(0.8, 9);
    // A step 1 mm high on that block, where 0.4 of the wall would be 4 mm.
    expect(bandOn(withFaces(voxelModel([24, 2, 11], (x, _y, z) => z < 10 || x < 12, atBottom), planeOf))).toBeCloseTo(1, 9);
  });

  test("a hole beside a corner ends the wall there, so that the band leaves the stress of the hole in the rest", () => {
    const isHole = (x: number, z: number) => x >= 10 && x < 12 && z >= 4 && z < 7;
    const bandAtCorner = (isFilled: (x: number, y: number, z: number) => boolean) =>
      mapStressRegions(withFaces(voxelModel([16, 2, 16], isFilled, () => false), planeOf)).edges.find(({ start }) => start[0] === 8 && start[2] === 8)!.bandWidth;
    expect(bandAtCorner(isL(8))).toBeCloseTo(3.2, 9);
    // The first look under the face goes down at 22.5 degrees and meets the top of the hole 1 mm lower.
    expect(bandAtCorner((x, y, z) => isL(8)(x, y, z) && !isHole(x, z))).toBeCloseTo(0.4 / Math.sin(Math.PI / 8), 9);
  });

  test("a pad held in one direction has an edge on a flat face, a whole face held so has none", () => {
    const heldEdge = (held: (x: number, y: number, z: number) => boolean) => {
      const model = voxelModel([12, 2, 4], () => true, held, ["z"]);
      return regionPeaks(model, mapStressRegions(model), { stress: evenly(model) }).held_edge;
    };
    expect(heldEdge((x, _y, z) => z === 0 && x >= 4 && x <= 8)).toMatchObject({ bandMm: expect.closeTo(1.6, 9) });
    expect(heldEdge((_x, _y, z) => z === 0)).toBeUndefined();
  });

  test("two joined bodies make a corner where one ends on a face of the other", () => {
    const [base, post] = [[8, 2, 3], [4, 2, 6]].map((cells) => voxelModel(cells as Vec3, () => true, () => false)) as [OpenFEAModelJson, OpenFEAModelJson];
    const baseNodes = base.nodes.coordinates.length / 3;
    // The post stands on the base, flush with its left end.
    const bodies = {
      ...base,
      nodes: { coordinates: [...Array.from(base.nodes.coordinates), ...Array.from(post.nodes.coordinates, (value, index) => (index % 3 === 2 ? value + 3 : value))] },
      elementBlocks: [...base.elementBlocks, { ...post.elementBlocks[0]!, name: "post", connectivity: post.elementBlocks[0]!.connectivity.map((node) => node + baseNodes) }]
    } as OpenFEAModelJson;
    const named = withFaces(bodies, planeOf);
    const [top, bottom] = ["0,0,1:0,0,3", "0,0,-1:0,0,-3"];
    expect(named.surfaceSets!.map(({ name }) => name)).toEqual(expect.arrayContaining([top, bottom]));
    expect(mapStressRegions(named).edges).toHaveLength(0);
    for (const type of ["tie", "contact"] as const) {
      const { edges } = mapStressRegions({ ...named, meshConnections: [{ type, source: top!, target: bottom! }] });
      expect(edges.map(({ region, start, end }) => [region, start[0], end[0], start[2]])).toEqual([["corner", 4, 4, 3], ["corner", 4, 4, 3]]);
      // 0.4 of the base, which is thinner than the post.
      expect(edges[0]!.bandWidth).toBeCloseTo(1.2, 9);
    }
  });

  describe("at other distances", () => {
    /** The nearest corner node of each element to something. */
    const nearestNode = (model: OpenFEAModelJson, distance: (point: Vec3) => number) => {
      const { connectivity } = model.elementBlocks[0]!;
      return Array.from({ length: connectivity.length / 4 }, (_, element) =>
        Math.min(...connectivity.slice(element * 4, element * 4 + 4).map((node) => distance(model.nodes.coordinates.slice(node * 3, node * 3 + 3) as unknown as Vec3))));
    };
    const fromCorner = ([x, , z]: Vec3) => Math.hypot(x - 3, z - 3);
    /** The held face is 3 by 2 mm: 0.4 of the 3 mm leg on two of its sides, on the others 0.4 of the 2 mm of depth, which count 1.5 times. */
    const fromHeldEdge = ([x, y, z]: Vec3) => {
      const beside = Math.max(x - 3, 0);
      return Math.min(Math.hypot(Math.min(x, Math.abs(3 - x)), 10 - z), 1.5 * Math.hypot(beside, Math.min(y, 2 - y), 10 - z));
    };
    const highest = (values: readonly number[], keep: (element: number) => boolean) => Math.max(...values.filter((_, element) => keep(element)));

    test.each([1, 0.5])("each value is the highest stress beyond its distance, with the other place left out as usual (%d mm cells)", (cell) => {
      const model = withFaces(lOf(cell), planeOf);
      const stress = stressIn(model);
      const regions = regionPeaks(model, mapStressRegions(model), { stress });
      const [toCorner, toHeldEdge] = [nearestNode(model, fromCorner), nearestNode(model, fromHeldEdge)];
      // The mean side of an element: three sides of a cell, two diagonals of its faces and the one through it.
      const elementSize = (cell * (3 + 2 * Math.SQRT2 + Math.sqrt(3))) / 6;
      for (const [region, own, other] of [["corner", toCorner, toHeldEdge], ["held_edge", toHeldEdge, toCorner]] as const) {
        const { usualMm, meshMm, steps } = regions[region]!.curve!;
        expect(usualMm).toBe(1.2);
        // The next of the distances above the size of the highest element, 0.63 mm, which counts 1.5 times at the thinner sides of the held face.
        expect(meshMm).toBe(cell === 1 ? 1.2 : region === "corner" ? 0.71 : 1);
        for (const distance of [0, 0.01, 0.13, 0.5, 1, 1.1, 1.2, 1.6, 2, 3.2, 5, 5.6]) {
          // An element in both bands is the corner's. One that lies exactly as far away is beyond, except from the usual distance.
          const isOther = (element: number) => other[element]! <= 1.2 && (region === "held_edge" || own[element]! > 1.2);
          const isBeyond = (element: number) => distance === 0 || own[element]! > distance || (own[element] === distance && distance !== 1.2) || (own[element]! <= 1.2 && distance < Math.min(1.2, elementSize));
          expect(stressBeyond({ usualMm, meshMm, steps }, distance).stress).toBe(highest(stress, (element) => !isOther(element) && isBeyond(element)));
        }
        expect(steps[0]).toMatchObject({ fromMm: 0, stress: highest(stress, (element) => !(other[element]! <= 1.2 && (region === "held_edge" || own[element]! > 1.2))) });
        expect(stressBeyond({ usualMm, meshMm, steps }, usualMm).stress).toBe(regions.rest!.stress);
        for (const [index, { fromMm, stress: value }] of steps.slice(1).entries()) {
          expect(fromMm).toBeGreaterThan(steps[index]!.fromMm);
          expect(value).toBeLessThan(steps[index]!.stress);
        }
      }
      expect(regions.corner!.curve!.steps[0]!.stress).toBe(Math.max(...stress));
    });

    test("with two walls the same share of each one's own distance is meant, and the wider one is named", () => {
      // Ribs 2 and 5 mm thick on a block 12 mm thick: 0.8 and 2 mm.
      const model = withFaces(voxelModel([24, 2, 24], (x, _y, z) => z < 12 || (x >= 4 && x < 6) || (x >= 14 && x < 19), (_x, _y, z) => z === 0, ["z"]), planeOf);
      const share = nearestNode(model, ([x, , z]) => Math.min(...[4, 6].map((corner) => Math.hypot(x - corner, z - 12) / 0.8), ...[14, 19].map((corner) => Math.hypot(x - corner, z - 12) / 2)));
      const stress = share.map((value, element) => 100 / (1 + value) + element * 1e-6);
      const { corner, rest } = regionPeaks(model, mapStressRegions(model), { stress });
      expect(corner!.curve!.usualMm).toBeCloseTo(2, 9);
      expect(stressBeyond(corner!.curve!, 2).stress).toBe(rest!.stress);
      expect(rest!.stress).toBe(highest(stress, (element) => share[element]! > 1));
      expect(stressBeyond(corner!.curve!, 5).stress).toBe(highest(stress, (element) => share[element]! > 2.5 - 1e-9));
    });

    test("a part gives the same curve however it lies and in whatever unit it is solved", () => {
      // Elements of different sizes along the corner, so that a node between two of them is as near to both.
      const uneven = withFaces(lOf(0.5), planeOf);
      const moved = (place: (point: Vec3) => Vec3, solverUnits = uneven.coordinateSystem!.solverUnits): OpenFEAModelJson => ({
        ...uneven,
        coordinateSystem: { ...uneven.coordinateSystem!, solverUnits },
        nodes: { coordinates: Array.from({ length: uneven.nodes.coordinates.length / 3 }, (_, node) => {
          const [x, y, z] = uneven.nodes.coordinates.slice(node * 3, node * 3 + 3) as unknown as Vec3;
          return place([x, y * y, z]);
        }).flat() }
      });
      const stress = stressIn(uneven).map((_, element) => 1 + ((element * 37) % 101) + element * 1e-3);
      const curves = (model: OpenFEAModelJson) => {
        const { corner, held_edge: heldEdge } = regionPeaks(model, mapStressRegions(model), { stress });
        return [corner!.curve!, heldEdge!.curve!].map(({ usualMm, meshMm, steps }) => [usualMm.toFixed(6), meshMm.toFixed(6), ...steps.map((step) => [step.fromMm, step.stress])]);
      };
      const [cos, sin] = [Math.cos(0.7), Math.sin(0.7)];
      const expected = curves(moved((point) => point));
      expect(curves(moved(([x, y, z]) => [cos * x - sin * y + 30, sin * x + cos * y - 30, z + 7]))).toEqual(expected);
      expect(curves(moved((point) => point.map((value) => value / 1000) as Vec3, "m-N-s-Pa"))).toEqual(expected);
    });

    test("where bodies differ in strength the lowest safety factor stands for what lies beyond", () => {
      const model = withFaces(lOf(0.5), planeOf);
      const stress = stressIn(model);
      const distance = nearestNode(model, fromCorner);
      const weak = distance.findIndex((value) => value > 2.1 && value < 2.3);
      const safetyFactor = stress.map((value, element) => (element === weak ? 20 : 1000) / value);
      const { curve } = regionPeaks(model, mapStressRegions(model), { stress, safetyFactor }).corner!;
      expect(stressBeyond(curve!, 1.2)).toMatchObject({ stress: stress[weak], safetyFactor: safetyFactor[weak] });
      expect(stressBeyond(curve!, 2.5).safetyFactor).toBeGreaterThan(safetyFactor[weak]!);
    });

    test("a part with neither a corner nor a held edge has no curve", () => {
      const model = voxelModel([6, 2, 2], () => true, (x) => x === 0, ["x"]);
      const regions = regionPeaks(model, mapStressRegions(model), { stress: evenly(model) });
      expect(Object.keys(regions)).toEqual(["rest"]);
      expect(distancesOnSurface(solverSurfaceMeshFromModel(model), model, mapStressRegions(model))).toEqual({});
    });

    test.each([1, 0.5])("outside what the surface marks as left out no stress is higher than the one judged, in whatever frame it is drawn (%d mm cells)", (cell) => {
      const model = withFaces(lOf(cell), planeOf);
      const surface = solverSurfaceMeshFromModel(model);
      const drawn = { ...surface, coordinateSpace: "display_model" as const, nodes: surface.nodes.map((node) => node.map((value) => value * 7 - 3) as Vec3) };
      const map = mapStressRegions(model);
      const leftOutPast = distancesOnSurface(drawn, model, map);
      const elementsAt = surface.nodeMap.map(() => new Set<number>());
      model.elementBlocks[0]!.connectivity.forEach((node, index) => elementsAt[surface.nodeMap.indexOf(node)]?.add(Math.floor(index / 4)));
      const regionOf = (element: number) => map.edges[map.edgeOfElement[element]!]?.region;
      const stress = stressIn(model).map((value, element) => value + ((element * 37) % 101) / 10);
      const regions = regionPeaks(model, map, { stress });
      for (const region of ["corner", "held_edge"] as const) {
        const { usualMm, steps } = regions[region]!.curve!;
        for (const distance of [0, 0.3, 1, usualMm, 1.6, 3, 5.5]) {
          const judged = stressBeyond(regions[region]!.curve!, distance).stress;
          leftOutPast[region]!.forEach((past, node) => {
            const around = [...elementsAt[node]!].filter((element) => regionOf(element) === undefined || regionOf(element) === region);
            if (past >= distance) expect(highest(stress, (element) => around.includes(element))).toBeLessThanOrEqual(judged);
          });
        }
        // At the usual distance it is the elements that the solve keeps apart, no more and no less.
        leftOutPast[region]!.forEach((past, node) => expect(past < usualMm).toBe([...elementsAt[node]!].some((element) => regionOf(element) === region)));
        // Nearer than the elements are large nothing is left out, as the curve has it.
        expect(Math.min(...leftOutPast[region]!)).toBeGreaterThanOrEqual(steps[0]!.fromMm);
        expect(leftOutPast[region]!.some((past) => past < 0.3)).toBe(false);
      }
    });
  });
});
