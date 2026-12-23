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
 * Columns at an angle with a `keyDepth` lie that much deeper, and the wall there is not part of the bore.
 */
function pipe(options: { angles: number[]; order: Order; layers?: number; inner?: (z: number) => number; outer?: number; keyDepth?: (angle: number) => number; place?: (point: Point) => Point }): OpenFEAModelJson {
  const { angles, order, layers = 2, inner = () => BORE, outer = OUTER, keyDepth = () => 0, place = (point) => point } = options;
  const closed = Math.abs(angles.at(-1)! - angles[0]! - FULL) < 1e-12;
  const columns = closed ? angles.length - 1 : angles.length;
  const flat: Point[] = [];
  for (let k = 0; k <= layers; k += 1) {
    const z = (LENGTH * k) / layers;
    for (let i = 0; i < columns; i += 1) for (const radius of [inner(z) + keyDepth(angles[i]!), outer]) flat.push([radius * Math.cos(angles[i]!), radius * Math.sin(angles[i]!), z]);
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
/** Half the opening of an 8 mm keyway in a 28 mm bore. */
const KEY = 16.6 * DEGREE;
/** A bore with a keyway at 0°, from `from` to `to`. */
const keyed = (from: number, to: number, order: Order = "Tet10") => pipe({
  angles: [...new Set([from, ...[-KEY, 0.01 - KEY, 0, KEY - 0.01].filter((angle) => angle > from), ...Array.from({ length: 37 }, (_, index) => KEY + (to - KEY) * index / 36)])],
  order,
  keyDepth: (angle) => (Math.abs(angle) < KEY - 1e-6 ? 3 : 0)
});

/**
 * The highest value of p₀ cos(θ − m) on the arcs of a wall, with m turned until
 * the resultant points along 0. By bisection on the closed form, not by the
 * method that is tested.
 */
function balancedPeak(force: number, radius: number, length: number, arcs: ReadonlyArray<[number, number]>): number {
  const resultantAt = (middle: number) => {
    const integral = (angle: number) => [
      angle * Math.cos(middle) / 2 + Math.sin(2 * angle - middle) / 4,
      angle * Math.sin(middle) / 2 - Math.cos(2 * angle - middle) / 4
    ];
    const total: [number, number] = [0, 0];
    for (const [from, to] of arcs) {
      const [start, end] = [Math.max(from, middle - Math.PI / 2), Math.min(to, middle + Math.PI / 2)];
      if (end > start) for (const axis of [0, 1] as const) total[axis] += integral(end)[axis]! - integral(start)[axis]!;
    }
    return total;
  };
  let [low, high] = [-Math.PI / 2, Math.PI / 2];
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (resultantAt(middle)[1] < 0) low = middle;
    else high = middle;
  }
  const highest = Math.max(...arcs.map(([from, to]) => Math.cos(Math.max(0, from - low, low - to))));
  return force * highest / (radius * length * resultantAt(low)[0]);
}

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

  test("the resultant is the load on a bore with a keyway, at any angle to it", () => {
    for (const order of ["Tet4", "Tet10"] as const) {
      const hub = keyed(-KEY, FULL - KEY, order);
      for (const degrees of [0, 10, 20, 30, 45, 60, 90, 180, 315]) {
        const force = inDirection(degrees, 1000);
        const { errors, load, resultant, moment } = bearing(hub, force);

        expect(errors).toEqual([]);
        for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!), `${order} at ${degrees}°`).toBeLessThan(1e-8);
        expect(Math.abs(moment[2])).toBeLessThan(1e-8);
        expect(load.bearing!.sidewaysForce).toBeUndefined();
      }
    }
    // The key is 45° from the load: the pressure turns away from it and rises.
    const peak = bearing(keyed(-KEY, FULL - KEY), inDirection(45, 1000)).load.bearing!.peakPressure;
    expect(peak / balancedPeak(1000, BORE, LENGTH, [[-Math.PI, -KEY - 45 * DEGREE], [KEY - 45 * DEGREE, Math.PI]])).toBeCloseTo(1, 2);
    expect(peak / peakFor(1000, BORE, LENGTH)).toBeCloseTo(1.314, 2);
  });

  test("the resultant is the load on a whole hole in a plate that gets thicker to one side", () => {
    const plate = pipe({ angles: unevenAngles(0, FULL, 24), order: "Tet10", outer: 18, place: ([x, y, z]) => [x, y, z * (1 + 0.05 * x)] });
    for (const degrees of [0, 45, 90, 200]) {
      const force = inDirection(degrees, 1000);
      const { errors, load, resultant } = bearing(plate, force);

      expect(errors).toEqual([]);
      for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!), `${degrees}°`).toBeLessThan(1e-8);
      expect(load.bearing!.sidewaysForce).toBeUndefined();
    }
  });

  test("an open seat takes a load that points into it, and refuses one that lifts out of it", () => {
    const seat = pipe({ angles: unevenAngles(-Math.PI / 2, Math.PI / 2, 40), order: "Tet10" });
    for (const degrees of [0, 20, 25, 45, -60, 80, 88]) {
      const force = inDirection(degrees, 1000);
      const { errors, load, resultant } = bearing(seat, force);

      expect(errors).toEqual([]);
      for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!), `${degrees}°`).toBeLessThan(1e-8);
      expect(load.bearing!.sidewaysForce).toBeUndefined();
      const turned = Math.abs(degrees) * DEGREE;
      expect(load.bearing!.peakPressure / balancedPeak(1000, BORE, LENGTH, [[-Math.PI / 2 - turned, Math.PI / 2 - turned]]), `${degrees}°`).toBeCloseTo(1, 2);
    }
    for (const degrees of [95, 120, 150, -120]) {
      expect(bearing(seat, inDirection(degrees, 1000)).errors, `${degrees}°`).toEqual([expect.objectContaining({
        code: "bearing-load-faces-away",
        message: expect.stringMatching(/^Bearing load pin presses on one side of its direction only.*turn the load towards the middle of the face\.$/)
      })]);
    }
  });

  test("a clip that is open by less than half a turn holds a pin on both lips", () => {
    // The wall ends at 100° to one side of the load and at 60° to the other.
    const clip = pipe({ angles: unevenAngles(60 * DEGREE, 260 * DEGREE, 40), order: "Tet10" });
    const { errors, load, resultant } = bearing(clip, [1000, 0, 0]);

    expect(errors).toEqual([]);
    expect(resultant[0]).toBeCloseTo(1000, 8);
    expect(resultant[1]).toBeCloseTo(0, 8);
    expect(load.bearing!.peakPressure / balancedPeak(1000, BORE, LENGTH, [[-Math.PI, -100 * DEGREE], [60 * DEGREE, Math.PI]])).toBeCloseTo(1, 1);
  });

  test("half of a split hole in a whole part takes no load along the split", () => {
    const model = pipe({ angles: [...unevenAngles(0, Math.PI, 12), ...unevenAngles(Math.PI, FULL, 12).slice(1)], order: "Tet10" });
    const facets = new Map(model.surfaceFacets!.map((facet) => [facet.id, facet]));
    const upper = model.surfaceSets!.find(({ name }) => name === "bore")!.facets
      .filter((id) => facets.get(id)!.nodes.slice(0, 3).reduce((total, node) => total + model.nodes.coordinates[node * 3 + 1]!, 0) > 0);
    model.surfaceSets!.push({ name: "upper", facets: upper });

    expect(bearing(model, [1000, 0, 0], "upper").errors[0]).toMatchObject({ code: "bearing-load-faces-away", message: expect.stringContaining("Select every face of the hole") });
    for (const force of [[0, 1000, 0], [600, 800, 0]] as Point[]) {
      const { errors, resultant } = bearing(model, force, "upper");
      expect(errors).toEqual([]);
      for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!)).toBeLessThan(1e-8);
    }
  });

  test("a half model cut through a keyway carries what the half of the whole hub does", () => {
    const [half, full] = [keyed(0, Math.PI), keyed(-KEY, FULL - KEY)];
    for (const degrees of [0, 180]) {
      const part = bearing(half, inDirection(degrees, 500));
      const whole = bearing(full, inDirection(degrees, 1000));

      expect(part.errors).toEqual([]);
      expect(Math.abs(part.resultant[0])).toBeCloseTo(500, 8);
      expect(part.load.bearing!.sidewaysForce![1]).toBeCloseTo(part.resultant[1], 8);
      expect(part.load.bearing!.peakPressure / whole.load.bearing!.peakPressure).toBeCloseTo(1, 3);
    }
    // ∫ cosθ sinθ / ∫ cos²θ from the edge of the key to a quarter turn.
    const sideways = Math.cos(KEY) ** 2 / (Math.PI / 2 - KEY - Math.sin(2 * KEY) / 2);
    expect(bearing(half, [500, 0, 0]).resultant[1] / 500).toBeCloseTo(sideways, 3);
    // Square to the cut, the half stands on its own.
    expect(bearing(half, [0, 500, 0]).load.bearing!.sidewaysForce).toBeUndefined();
  });

  test("a half model may stop just short of its symmetry plane, as half a clamp does", () => {
    const { errors, load } = bearing(pipe({ angles: unevenAngles(0.05, Math.PI - 0.05, 24), order: "Tet10" }), [500, 0, 0]);

    expect(errors).toEqual([]);
    expect(load.bearing!.sidewaysForce![1]).toBeGreaterThan(300);
    // A quarter with a straight cut 0.5 mm short of the plane has only one such edge.
    const [short, start] = [0.5, Math.asin(0.5 / BORE)];
    const onCut = ([x, y, z]: Point): Point => (Math.abs(Math.atan2(y, x) - start) < 1e-9 ? [x, short, z] : [x, y, z]);
    const quarter = bearing(pipe({ angles: unevenAngles(start, Math.PI / 2, 12), order: "Tet10", place: onCut }), [500, 0, 0]);

    expect(quarter.errors).toEqual([]);
    expect(quarter.load.bearing!.sidewaysForce![1]).toBeGreaterThan(300);
  });

  test("a load that points just past the edge of a seat does not make it a half model", () => {
    const saddle = pipe({ angles: unevenAngles(-60 * DEGREE, 60 * DEGREE, 16), order: "Tet10" });
    const quarter = pipe({ angles: unevenAngles(0, Math.PI / 2, 12), order: "Tet10" });
    for (const [part, degrees] of [[saddle, 61.5], [saddle, -65], [saddle, 115], [quarter, -2], [quarter, 95]] as const) {
      expect(bearing(part, inDirection(degrees, 1000)).errors, `${degrees}°`).toEqual([expect.objectContaining({
        code: "bearing-load-faces-away",
        message: expect.stringContaining("presses on one side of its direction only")
      })]);
    }
    // In line with its edge the quarter is one, as before.
    expect(bearing(quarter, [1000, 0, 0]).load.bearing!.sidewaysForce![1]).toBeCloseTo(2000 / Math.PI, 0);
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
    // The lips of a ring that is open by 140° barely touch a pin that is pulled out through the opening.
    const ring = pipe({ angles: unevenAngles(70 * DEGREE, 290 * DEGREE, 30), order: "Tet4" });
    expect(bearing(ring, [100, 0, 0]).errors[0]).toMatchObject({ code: "bearing-load-faces-away", message: expect.stringContaining("next to nothing presses on it") });
  });

  test("keeps the small part along the axis of a load that leans by up to a degree", () => {
    const model = pipe({ angles: unevenAngles(0, FULL, 20), order: "Tet4" });
    for (const force of [[1000, 0, 5], [0, -1000 * Math.cos(0.9 * DEGREE), 1000 * Math.sin(0.9 * DEGREE)]] as Point[]) {
      const { errors, load, resultant } = bearing(model, force);

      expect(errors).toEqual([]);
      for (let axis = 0; axis < 3; axis += 1) expect(Math.abs(resultant[axis]! - force[axis]!)).toBeLessThan(1e-8);
      expect(load.forceBalanceError).toBeLessThan(1e-11);
      expect(load.momentBalanceError).toBeLessThan(1e-11);
    }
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
