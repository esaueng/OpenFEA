import { describe, expect, test } from "vitest";
import { fitCylinder } from "../src/bearing-load";
import { assembleNodalLoadVectorWithDiagnostics } from "../src/loads";
import { extractBoundarySurfaceFacets } from "../src/mesh";
import { elevateTet4MeshToTet10, TET10_EDGE_VERTEX_PAIRS } from "../src/mesh-elevate";
import type { OpenFEAModelJson } from "../src/model-json";
import { validateModelJson } from "../src/validation";

type Point = [number, number, number];
type Order = "Tet4" | "Tet10";

const FULL = 2 * Math.PI;
const BORE = 10;
const OUTER = 30;
const LENGTH = 8;
/** Peak of a cosine pressure with resultant F over a complete cylinder. */
const peakFor = (force: number, radius: number, length: number) => (2 * force) / (Math.PI * radius * length);

/** Uneven angles, so that no symmetry of the mesh balances the load for us. */
function unevenAngles(from: number, to: number, count: number): number[] {
  return Array.from({ length: count + 1 }, (_, index) => {
    const at = index / count;
    const wobble = index === 0 || index === count ? 0 : 0.28 * Math.sin(7.3 * index + 1.1);
    return from + (to - from) * (at + wobble / count);
  });
}

/**
 * A pipe about z: one layer of cells through the wall and `layers` along it.
 * Surface sets: "bore", "rim", "end", and "boreA"/"boreB", its two halves.
 */
function pipe(options: { angles: number[]; order: Order; layers?: number; inner?: (z: number) => number; outer?: number; place?: (point: Point) => Point }): OpenFEAModelJson {
  const { angles, order, layers = 2, inner = () => BORE, outer = OUTER, place = (point) => point } = options;
  const closed = Math.abs(angles.at(-1)! - angles[0]! - FULL) < 1e-12;
  const columns = closed ? angles.length - 1 : angles.length;
  const flat: Point[] = [];
  for (let k = 0; k <= layers; k += 1) {
    const z = (LENGTH * k) / layers;
    for (let i = 0; i < columns; i += 1) for (const radius of [inner(z), outer]) flat.push([radius * Math.cos(angles[i]!), radius * Math.sin(angles[i]!), z]);
  }
  const at = (i: number, j: number, k: number) => (k * columns + (i % columns)) * 2 + j;
  const connectivity: number[] = [];
  for (let k = 0; k < layers; k += 1) for (let i = 0; i < angles.length - 1; i += 1) {
    const corner = (bits: number) => at(i + (bits & 1), (bits >> 1) & 1, k + ((bits >> 2) & 1));
    for (const [a, b] of [[1, 3], [3, 2], [2, 6], [6, 4], [4, 5], [5, 1]] as const) {
      const tet = [corner(0), corner(a), corner(b), corner(7)];
      connectivity.push(...(volume(flat, tet) > 0 ? tet : [tet[0]!, tet[2]!, tet[1]!, tet[3]!]));
    }
  }
  let nodes = flat;
  let elements = connectivity;
  if (order === "Tet10") {
    const tets = Array.from({ length: connectivity.length / 4 }, (_, index) => connectivity.slice(index * 4, index * 4 + 4));
    const elevated = elevateTet4MeshToTet10({ coordinates: flat.flat(), elements: tets });
    nodes = Array.from({ length: elevated.coordinates.length / 3 }, (_, node) => [...elevated.coordinates.slice(node * 3, node * 3 + 3)] as Point);
    elements = elevated.elements.flat();
    // Midside nodes belong on the CAD surface: move them out along the radius.
    for (let element = 0; element < elements.length; element += 10) TET10_EDGE_VERTEX_PAIRS.forEach(([a, b], edge) => {
      const [left, right] = [flat[elements[element + a]!]!, flat[elements[element + b]!]!];
      const middle = nodes[elements[element + 4 + edge]!]!;
      const radii = [Math.hypot(left[0], left[1]), Math.hypot(right[0], right[1])];
      const wanted = [inner(middle[2]), outer].find((radius, wall) => radii.every((value, end) => Math.abs(value - (wall ? outer : inner([left, right][end]![2]))) < 1e-9 && radius > 0));
      if (wanted === undefined) return;
      const stretch = wanted / Math.hypot(middle[0], middle[1]);
      nodes[elements[element + 4 + edge]!] = [middle[0] * stretch, middle[1] * stretch, middle[2]];
    });
  }
  const model: OpenFEAModelJson = {
    schema: "opencae.model",
    schemaVersion: "0.4.0",
    coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" },
    nodes: { coordinates: nodes.flatMap(place) },
    materials: [{ name: "steel", type: "isotropicLinearElastic", youngModulus: 210_000, poissonRatio: 0.3 }],
    elementBlocks: [{ name: "solid", type: order, material: "steel", connectivity: elements }],
    nodeSets: [],
    elementSets: [{ name: "all", elements: Array.from({ length: elements.length / (order === "Tet4" ? 4 : 10) }, (_, index) => index) }],
    surfaceFacets: [],
    surfaceSets: [],
    boundaryConditions: [],
    loads: [],
    steps: []
  };
  model.surfaceFacets = extractBoundarySurfaceFacets(model);
  const facetsWhere = (select: (points: Point[]) => boolean) => model.surfaceFacets!.filter((facet) => select(facet.nodes.slice(0, 3).map((node) => flat[node]!))).map((facet) => facet.id);
  const onBore = ([x, y, z]: Point) => Math.abs(Math.hypot(x, y) - inner(z)) < 1e-9;
  const bore = facetsWhere((points) => points.every(onBore));
  model.surfaceSets = [
    { name: "bore", facets: bore },
    { name: "boreA", facets: bore.filter((_, index) => index % 2 === 0) },
    { name: "boreB", facets: bore.filter((_, index) => index % 2 === 1) },
    { name: "rim", facets: facetsWhere((points) => points.every(([x, y]) => Math.abs(Math.hypot(x, y) - outer) < 1e-9)) },
    { name: "end", facets: facetsWhere((points) => points.every(([, , z]) => z === 0)) }
  ];
  return model;
}

function volume(nodes: Point[], [a, b, c, d]: number[]): number {
  const [ab, ac, ad] = [b, c, d].map((node) => nodes[node!]!.map((value, axis) => value - nodes[a!]![axis]!) as Point);
  return dot(cross(ab!, ac!), ad!) / 6;
}

function bearing(model: OpenFEAModelJson, totalForce: Point, surfaceSet = "bore") {
  model.loads = [{ name: "pin", type: "bearingLoad", surfaceSet, totalForce }];
  const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["pin"]);
  const nodeForces = Array.from({ length: vector.length / 3 }, (_, node) => [...vector.slice(node * 3, node * 3 + 3)] as Point);
  const nodes = nodeForces.map((_, node) => model.nodes.coordinates.slice(node * 3, node * 3 + 3) as Point);
  return {
    nodes,
    nodeForces,
    errors: diagnostics.errors,
    load: diagnostics.perLoad[0]!,
    resultant: sum(nodeForces),
    moment: sum(nodeForces.map((force, node) => cross(nodes[node]!, force)))
  };
}

const TILT_AXIS = unit([1, 2, 0.5]);
/** Turns by 0.9 rad about an oblique axis and moves away from the origin. */
function tilted([x, y, z]: Point): Point {
  const angle = 0.9;
  const point: Point = [x, y, z];
  const [across, along] = [cross(TILT_AXIS, point), dot(TILT_AXIS, point)];
  const turned = point.map((value, axis) => value * Math.cos(angle) + across[axis]! * Math.sin(angle) + TILT_AXIS[axis]! * along * (1 - Math.cos(angle))) as Point;
  return [turned[0] + 140, turned[1] - 65, turned[2] + 12];
}
const DEGREE = Math.PI / 180;
const inDirection = (degrees: number, force: number): Point => [force * Math.cos(degrees * DEGREE), force * Math.sin(degrees * DEGREE), 0];
const turnedDirection = (direction: Point): Point => tilted(direction).map((value, axis) => value - tilted([0, 0, 0])[axis]!) as Point;

describe("bearing load", () => {
  test.each([["Tet4", 9], ["Tet4", 40], ["Tet10", 7], ["Tet10", 24]] as const)("%s with %i facets around: the resultant is the load and it does not turn the hole", (order, count) => {
    for (const angle of [0, 0.4, 1.9, 3.3, 5.6]) {
      const force: Point = [1000 * Math.cos(angle), 1000 * Math.sin(angle), 0];
      const { errors, load, resultant, moment } = bearing(pipe({ angles: unevenAngles(0.2, 0.2 + FULL, count), order }), force);

      expect(errors).toEqual([]);
      for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!)).toBeLessThan(1e-8);
      expect(Math.abs(moment[2])).toBeLessThan(1e-8);
      expect(load.forceBalanceError).toBeLessThan(1e-11);
      expect(load.momentBalanceError).toBeLessThan(1e-11);
      expect(load.bearing!.sidewaysForce).toBeUndefined();
      expect(load.bearing!.cylinder.interior).toBe(true);
      expect(load.bearing!.cylinder.radius).toBeCloseTo(BORE, 9);
    }
  });

  test("follows the cosine law: peak 2F/(πrL) and a total push of 4F/π on the bore wall", () => {
    const { load, nodes, nodeForces } = bearing(pipe({ angles: unevenAngles(0, FULL, 90), order: "Tet10" }), [1000, 0, 0]);
    const wallPush = nodeForces.reduce((total, force, node) => total + dot(force, unit([nodes[node]![0], nodes[node]![1], 0])), 0);

    expect(Math.abs(load.bearing!.peakPressure / peakFor(1000, BORE, LENGTH) - 1)).toBeLessThan(2e-3);
    expect(Math.abs(wallPush / (4000 / Math.PI) - 1)).toBeLessThan(2e-3);
    expect(Math.abs(load.bearing!.loadedArea / (Math.PI * BORE * LENGTH) - 1)).toBeLessThan(0.02);
    // The first moment of the pressure about the plane across the load: ∫ p cos²θ x dA, x = r cosθ.
    const lever = nodeForces.reduce((total, force, node) => total + force[0] * nodes[node]![0], 0);
    expect(Math.abs(lever / (peakFor(1000, BORE, LENGTH) * BORE ** 2 * LENGTH * 4 / 3) - 1)).toBeLessThan(2e-3);
  });

  test("presses on the far wall of a hole and on the near side of a pin", () => {
    const hole = bearing(pipe({ angles: unevenAngles(0, FULL, 24), order: "Tet4" }), [500, 0, 0]);
    const pin = bearing(pipe({ angles: unevenAngles(0, FULL, 24), order: "Tet4" }), [500, 0, 0], "rim");
    const loadedAt = ({ nodes, nodeForces }: typeof hole) => nodeForces.flatMap((force, node) => Math.hypot(...force) > 1 ? [nodes[node]![0]] : []);

    expect(pin.errors).toEqual([]);
    expect(pin.load.bearing!.cylinder).toMatchObject({ interior: false });
    expect(pin.load.bearing!.cylinder.radius).toBeCloseTo(OUTER, 9);
    // Only the facets that the edge of the loaded half runs through reach beyond it.
    expect(Math.min(...loadedAt(hole))).toBeGreaterThan(-BORE * Math.sin(1.5 * FULL / 24));
    expect(Math.max(...loadedAt(pin))).toBeLessThan(OUTER * Math.sin(1.5 * FULL / 24));
    // Into the material on both: against the outward normal of the wall.
    for (const [part, inward] of [[hole, 1], [pin, -1]] as const) {
      part.nodeForces.forEach((force, node) => expect(inward * dot(force, [part.nodes[node]![0], part.nodes[node]![1], 0])).toBeGreaterThan(-1e-9));
    }
  });

  test("works for a hole at any angle and place, in metres as in millimetres", () => {
    const angles = unevenAngles(0, FULL, 16);
    const upright = bearing(pipe({ angles, order: "Tet10" }), [600, 800, 0]);
    const oblique = bearing(pipe({ angles, order: "Tet10", place: tilted }), turnedDirection([600, 800, 0]));
    const metres = bearing(pipe({ angles, order: "Tet10", place: (point) => tilted(point).map((value) => value / 1000) as Point }), turnedDirection([600, 800, 0]));

    expect(oblique.errors).toEqual([]);
    expect(metres.errors).toEqual([]);
    const { axis, center } = oblique.load.bearing!.cylinder;
    expect(Math.abs(dot(axis, turnedDirection([0, 0, 1])))).toBeCloseTo(1, 10);
    tilted([0, 0, LENGTH / 2]).forEach((value, index) => expect(center[index]).toBeCloseTo(value, 7));
    expect(oblique.load.momentBalanceError).toBeLessThan(1e-10);
    expect(metres.load.momentBalanceError).toBeLessThan(1e-10);
    upright.nodeForces.forEach((force, node) => {
      turnedDirection(force).forEach((value, axis) => {
        expect(oblique.nodeForces[node]![axis]).toBeCloseTo(value, 6);
        expect(metres.nodeForces[node]![axis]).toBeCloseTo(value, 6);
      });
    });
    expect(metres.load.bearing!.peakPressure / upright.load.bearing!.peakPressure).toBeCloseTo(1e6, 0);
  });

  test("does not depend on how the CAD system splits the hole", () => {
    const model = pipe({ angles: unevenAngles(0, FULL, 20), order: "Tet4" });
    const whole = bearing(model, [0, -700, 0]);
    model.surfaceSets!.push({ name: "both", facets: [...model.surfaceSets!.find(({ name }) => name === "boreB")!.facets, ...model.surfaceSets!.find(({ name }) => name === "boreA")!.facets] });
    const split = bearing(model, [0, -700, 0], "both");

    whole.nodeForces.forEach((force, node) => force.forEach((value, axis) => expect(split.nodeForces[node]![axis]).toBeCloseTo(value, 8)));
  });

  test("a half model carries half the load and reports what its symmetry plane has to take", () => {
    const angles = Array.from({ length: 13 }, (_, index) => (index / 12) * Math.PI);
    const half = bearing(pipe({ angles, order: "Tet10" }), [500, 0, 0]);
    const full = bearing(pipe({ angles: [...angles, ...angles.slice(1).map((angle) => angle + Math.PI)], order: "Tet10" }), [1000, 0, 0]);

    expect(half.errors).toEqual([]);
    expect(half.resultant[0]).toBeCloseTo(500, 9);
    // ∫ cosθ sinθ / ∫ cos²θ over a quarter turn is 2/π.
    expect(half.resultant[1] / 500).toBeCloseTo(2 / Math.PI, 4);
    half.load.bearing!.sidewaysForce!.forEach((value, axis) => expect(value).toBeCloseTo([0, half.resultant[1], 0][axis]!, 9));
    expect(half.load.forceBalanceError).toBeLessThan(1e-11);
    expect(half.load.bearing!.peakPressure).toBeCloseTo(full.load.bearing!.peakPressure, 9);
    // Away from the cut, where a full model's nodes belong to both halves, the nodal forces are the same.
    const key = (point: Point) => point.map((value) => (Math.abs(value) < 1e-9 ? 0 : value).toFixed(6)).join();
    const fullForces = new Map(full.nodes.map((point, node) => [key(point), full.nodeForces[node]!]));
    half.nodes.forEach((point, node) => {
      if (Math.abs(point[1]) < 1e-9) return;
      fullForces.get(key(point))!.forEach((value, axis) => expect(half.nodeForces[node]![axis]).toBeCloseTo(value, 8));
    });
  });

  test("balances a hole with a notch in it, where part of the loaded side is missing", () => {
    const { errors, load, resultant } = bearing(pipe({ angles: unevenAngles(-1.45, 4.2, 36), order: "Tet10" }), [1000, 0, 0]);

    expect(errors).toEqual([]);
    expect(resultant[0]).toBeCloseTo(1000, 8);
    expect(resultant[1]).toBeCloseTo(0, 8);
    expect(load.bearing!.sidewaysForce).toBeUndefined();
    expect(load.bearing!.peakPressure / peakFor(1000, BORE, LENGTH)).toBeGreaterThan(1);
    expect(load.bearing!.peakPressure / peakFor(1000, BORE, LENGTH)).toBeLessThan(1.1);
  });

  test("loads both lugs of a clevis, whose holes share one axis and radius", () => {
    const angles = unevenAngles(0, FULL, 16);
    const [near, far] = [pipe({ angles, order: "Tet4" }), pipe({ angles, order: "Tet4", place: ([x, y, z]) => [x, y, z + 50] })];
    const { errors, load, resultant } = bearing(joined(near, far), [0, 900, 0]);

    expect(errors).toEqual([]);
    expect(resultant[1]).toBeCloseTo(900, 9);
    expect(load.bearing!.cylinder.center[2]).toBeCloseTo((LENGTH + 50) / 2, 8);
    expect(load.bearing!.peakPressure / peakFor(900, BORE, 2 * LENGTH)).toBeCloseTo(1, 1);
  });

  test("refuses faces that are not one cylinder, by name", () => {
    const angles = unevenAngles(0, FULL, 20);
    const beside = joined(pipe({ angles, order: "Tet4" }), pipe({ angles, order: "Tet4", place: ([x, y, z]) => [x + 80, y, z] }));
    const stepped = joined(pipe({ angles, order: "Tet4" }), pipe({ angles, order: "Tet4", inner: () => BORE + 2, place: ([x, y, z]) => [x, y, z + LENGTH] }));
    const cone = pipe({ angles, order: "Tet4", inner: (z) => BORE + z * Math.tan(5 * Math.PI / 180) });
    for (const [model, surface] of [[beside, "bore"], [stepped, "bore"], [cone, "bore"], [pipe({ angles, order: "Tet4" }), "end"], [pipe({ angles, order: "Tet10" }), "end"]] as const) {
      const { errors, resultant } = bearing(model, [1000, 0, 0], surface);
      expect(errors).toEqual([expect.objectContaining({ code: "bearing-load-not-cylindrical", loadName: "pin", message: expect.stringContaining("Bearing load pin must act on one round hole") })]);
      expect(resultant).toEqual([0, 0, 0]);
    }
  });

  test("refuses a load that its pressure cannot carry", () => {
    const model = pipe({ angles: unevenAngles(0, FULL, 20), order: "Tet4" });
    const strip = pipe({ angles: unevenAngles(0, 1.2, 6), order: "Tet4" });

    expect(bearing(model, [0, 0, 100]).errors[0]).toMatchObject({ code: "bearing-load-axial" });
    expect(bearing(model, [100, 0, 100]).errors[0]).toMatchObject({ code: "bearing-load-axial" });
    expect(bearing(model, [0, 0, 0]).errors[0]).toMatchObject({ code: "zero-bearing-load" });
    expect(bearing(strip, [-100, 0, 0]).errors[0]).toMatchObject({ code: "bearing-load-faces-away" });
    // Only the last few degrees of the strip face this one, which would need a huge pressure.
    expect(bearing(strip, [100 * Math.cos(-1.4), 100 * Math.sin(-1.4), 0]).errors[0]).toMatchObject({ code: "bearing-load-faces-away" });
    expect(bearing(strip, [100, 0, 0]).errors).toEqual([]);
  });

  test("drops the axial part of a load that is square to the hole but for rounding", () => {
    const { errors, resultant } = bearing(pipe({ angles: unevenAngles(0, FULL, 20), order: "Tet4" }), [1000, 0, 5]);

    expect(errors).toEqual([]);
    expect(resultant[0]).toBeCloseTo(1000, 8);
    expect(resultant[2]).toBeCloseTo(0, 8);
  });

  test("finds the cylinder of a very coarse hole wherever it lies", () => {
    for (const [arc, count] of [[FULL, 4], [Math.PI, 2], [Math.PI / 2, 2], [Math.PI / 2, 3]] as const) {
      for (let index = 0; index < 24; index += 1) {
        // A turn about Z, a tilt and a shift, all different each time.
        const [turn, shift] = [0.7 * index, 13 * Math.sin(5 * index)];
        const placed = ([x, y, z]: Point): Point => tilted([x * Math.cos(turn) - y * Math.sin(turn) + shift, x * Math.sin(turn) + y * Math.cos(turn), z - shift]);
        const place = index === 0 ? undefined : placed;
        const model = pipe({ angles: Array.from({ length: count + 1 }, (_, step) => arc * step / count), order: "Tet4", layers: 1, ...(place ? { place } : {}) });
        const at = (point: Point) => (place ?? ((same: Point) => same))(point);
        const [from, to] = [at([0, 0, 0]), at([Math.cos(arc / 2), Math.sin(arc / 2), 0])];
        const { errors, load } = bearing(model, to.map((value, axis) => 1000 * (value - from[axis]!)) as Point);

        expect(errors, `${count} facets over ${arc}, position ${index}`).toEqual([]);
        expect(load.bearing!.cylinder.interior).toBe(true);
        expect(load.bearing!.cylinder.radius).toBeCloseTo(BORE, 6);
      }
    }
  });

  test("refuses a single curved element across a quarter bore, whose corners are in one plane", () => {
    for (let index = 0; index < 12; index += 1) {
      const model = pipe({ angles: [0.5 * index, 0.5 * index + Math.PI / 2], order: "Tet10", layers: 1, place: tilted });
      expect(bearing(model, turnedDirection(inDirection(45 + 0.5 * index / DEGREE, 1000))).errors[0]).toMatchObject({ code: "bearing-load-not-cylindrical" });
    }
  });

  test("refuses a shallow dome and a piece of a cone, which are nearly a cylinder", () => {
    for (const half of [5, 6, 8, 10]) {
      const angles = Array.from({ length: 7 }, (_, index) => (index / 3 - 1) * half * DEGREE);
      const length = 100 * Math.sin(half * DEGREE);
      const dome = pipe({ angles, order: "Tet10", layers: 6, inner: (z) => Math.sqrt(50 ** 2 - ((z / LENGTH - 0.5) * length) ** 2), outer: 60, place: ([x, y, z]) => [x, y, z / LENGTH * length] });
      expect(bearing(dome, [1000, 0, 0]).errors[0], `dome of ±${half}°`).toMatchObject({ code: "bearing-load-not-cylindrical" });
      const cone = pipe({ angles: angles.map((angle) => 3 * angle), order: "Tet10", inner: (z) => BORE + z * Math.tan(5 * DEGREE) });
      expect(bearing(cone, [1000, 0, 0]).errors[0], `cone sector of ±${3 * half}°`).toMatchObject({ code: "bearing-load-not-cylindrical" });
    }
  });

  test("finds the cylinder from a narrow strip, a short ring and a long bore", () => {
    const strip = pipe({ angles: unevenAngles(0.3, 1.1, 5), order: "Tet4", place: tilted });
    const ring = pipe({ angles: unevenAngles(0, FULL, 11), order: "Tet4", layers: 1, place: ([x, y, z]) => tilted([x, y, z / 40]) });
    const long = pipe({ angles: unevenAngles(0, FULL, 7), order: "Tet4", layers: 9, place: ([x, y, z]) => tilted([x, y, z * 40]) });
    for (const model of [strip, ring, long]) {
      const facets = new Map(model.surfaceFacets!.map((facet) => [facet.id, facet]));
      const cylinder = fitCylinder(model.nodes.coordinates, model.surfaceSets!.find(({ name }) => name === "bore")!.facets.map((id) => ({ nodes: facets.get(id)!.nodes, outwardSign: 1 as const })));
      expect(cylinder?.radius).toBeCloseTo(BORE, 6);
      expect(Math.abs(dot(cylinder!.axis, turnedDirection([0, 0, 1])))).toBeCloseTo(1, 9);
    }
  });

  test("is part of schema 0.4.0 and needs its face and force", () => {
    const model = pipe({ angles: unevenAngles(0, FULL, 12), order: "Tet4" });
    model.nodeSets = [{ name: "rim", nodes: [...new Set(model.surfaceSets!.find(({ name }) => name === "rim")!.facets.flatMap((id) => model.surfaceFacets!.find((facet) => facet.id === id)!.nodes))] }];
    model.boundaryConditions = [{ name: "held", type: "fixed", nodeSet: "rim", components: ["x", "y", "z"] }];
    model.loads = [{ name: "pin", type: "bearingLoad", surfaceSet: "bore", totalForce: [10, 0, 0] }];
    model.steps = [{ name: "static", type: "staticLinear", boundaryConditions: ["held"], loads: ["pin"] }];
    const codes = (candidate: unknown) => validateModelJson(candidate as OpenFEAModelJson).errors.map(({ code }) => code);

    expect(codes(model)).toEqual([]);
    expect(codes({ ...model, schemaVersion: "0.3.0" })).toContain("bearing-load-requires-schema-0.4.0");
    expect(codes({ ...model, loads: [{ ...model.loads[0], surfaceSet: "nowhere" }] })).toContain("missing-surface-set-reference");
    expect(codes({ ...model, loads: [{ ...model.loads[0], totalForce: [1, 2] }] })).toContain("invalid-load-vector");
  });
});

/** Two pipes as one model, with their surface sets of the same name put together. */
function joined(first: OpenFEAModelJson, second: OpenFEAModelJson): OpenFEAModelJson {
  const [nodes, elements, facets] = [first.nodes.coordinates.length / 3, first.elementSets[0]!.elements.length, first.surfaceFacets!.length];
  return {
    ...first,
    nodes: { coordinates: [...first.nodes.coordinates, ...second.nodes.coordinates] },
    elementBlocks: [...first.elementBlocks, { ...second.elementBlocks[0]!, name: "second", connectivity: second.elementBlocks[0]!.connectivity.map((node) => node + nodes) }],
    surfaceFacets: [...first.surfaceFacets!, ...second.surfaceFacets!.map((facet) => ({ ...facet, id: facet.id + facets, element: facet.element + elements, nodes: facet.nodes.map((node) => node + nodes) }))],
    surfaceSets: first.surfaceSets!.map((set, index) => ({ ...set, facets: [...set.facets, ...second.surfaceSets![index]!.facets.map((id) => id + facets)] }))
  };
}

function sum(vectors: Point[]): Point {
  return vectors.reduce<Point>((total, vector) => [total[0] + vector[0], total[1] + vector[1], total[2] + vector[2]], [0, 0, 0]);
}

function dot(left: Point, right: Point): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left: Point, right: Point): Point {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function unit(vector: Point): Point {
  const length = Math.hypot(...vector);
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}
