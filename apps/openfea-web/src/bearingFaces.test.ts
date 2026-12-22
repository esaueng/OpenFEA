import { describe, expect, test } from "vitest";
import { bearingPressureOnModel, type OpenFEAModelJson } from "@openfea/core";
import type { DisplayFace } from "@openfea/schema";
import { bearingAxis, bearingPeakPressureMpa, bearingProblem, isApartFromCylinder, nearestDirectionAcross, otherFacesOfCylinder, runsAlongAxis } from "./bearingFaces";
import type { LoadDirection } from "./loadPreview";

const RADIUS_MM = 10;
const LENGTH_MM = 20;
/** Viewer units per millimetre: areas stay in mm². */
const SCALE = 0.05;

/** The face of a cylinder about Z at `center` that covers `middle` ± `half` degrees. */
function arc(id: string, middle: number, half: number, { interior = true, center = [0, 0, 0], ...patch }: Partial<DisplayFace> & { interior?: boolean; center?: LoadDirection } = {}): DisplayFace {
  const h = half * Math.PI / 180;
  const mean = Math.sin(h) / h;
  const radial = [Math.cos(middle * Math.PI / 180) * mean, Math.sin(middle * Math.PI / 180) * mean];
  const sign = interior ? -1 : 1;
  const r = RADIUS_MM * SCALE;
  return {
    id, label: id, color: "#fff", stressValue: 0,
    center: [center[0] + r * radial[0]!, center[1] + r * radial[1]!, center[2]],
    normal: [sign * radial[0]!, sign * radial[1]!, 0],
    area: 2 * h * RADIUS_MM * LENGTH_MM,
    surfaceType: half === 180 ? "cylindrical" : "curved",
    surfaceAxis: [0, 0, 1], surfaceRadius: r, surfaceLength: LENGTH_MM * SCALE, interiorSurface: interior,
    ...patch
  };
}

const flat: DisplayFace = { ...arc("flat", 0, 180), surfaceType: "planar", normal: [0, 0, 1] };
const bore = arc("bore", 0, 180);
const right = arc("right", 0, 90);
const left = arc("left", 180, 90);
const FORCE = 1000;
const COMPLETE_PEAK = 2 * FORCE / (Math.PI * RADIUS_MM * LENGTH_MM);

describe("the faces of a bearing load", () => {
  test("have to be one hole or pin", () => {
    expect(bearingProblem([flat], [1, 0, 0])).toMatch(/needs a round hole or a round pin/);
    expect(bearingProblem([bore], [1, 0, 0])).toBeNull();
    expect(bearingProblem([right, left], [1, 0, 0])).toBeNull();
    const separate = /not one round hole or pin/;
    expect(bearingProblem([bore, arc("next", 0, 180, { center: [2, 0, 0] })], [1, 0, 0])).toMatch(separate);
    expect(bearingProblem([right, arc("next", 0, 90, { center: [2, 0, 0] })], [1, 0, 0])).toMatch(separate);
    expect(bearingProblem([bore, arc("pin", 0, 180, { interior: false })], [1, 0, 0])).toMatch(separate);
    expect(bearingProblem([bore, arc("wider", 0, 180, { surfaceRadius: 0.6 })], [1, 0, 0])).toMatch(separate);
    expect(bearingProblem([bore, flat], [1, 0, 0])).toMatch(separate);
    // Two lugs of one clevis share the pin.
    expect(bearingProblem([bore, arc("lug", 0, 180, { center: [0, 0, 5] })], [1, 0, 0])).toBeNull();
  });

  test("of an older file are left to the solver", () => {
    const { surfaceAxis: _axis, surfaceRadius: _radius, ...older } = bore;
    expect(bearingAxis([older])).toBeUndefined();
    expect(bearingProblem([older], [0, 0, 1])).toBeNull();
    expect(bearingPeakPressureMpa([older], [1, 0, 0], FORCE)).toBeUndefined();
    const { surfaceType: _type, ...oldest } = older;
    expect(bearingProblem([oldest], [1, 0, 0])).toBeNull();
  });

  test("lead to the rest of a split hole, and to no other hole", () => {
    const part = [flat, right, left, arc("other", 0, 180, { center: [3, 0, 0] }), arc("pin", 0, 90, { interior: false })];
    expect(otherFacesOfCylinder([right], part)).toEqual([left]);
    expect(otherFacesOfCylinder([right, left], part)).toEqual([]);
    expect(otherFacesOfCylinder([flat], part)).toEqual([]);
  });

  test("are left behind for a face that is not part of the hole", () => {
    expect(isApartFromCylinder([right, left], arc("next", 0, 90, { center: [2, 0, 0] }))).toBe(true);
    expect(isApartFromCylinder([right, left], flat)).toBe(true);
    expect(isApartFromCylinder([right, left], right)).toBe(false);
    expect(isApartFromCylinder([right], left)).toBe(false);
    // Faces that are no hole yet, or that an older file does not describe, may be meant for this one.
    expect(isApartFromCylinder([], bore)).toBe(false);
    expect(isApartFromCylinder([right, flat], left)).toBe(false);
    expect(isApartFromCylinder([{ ...right, surfaceAxis: undefined }], left)).toBe(false);
    // The next seat on the same axis is another hole, also when the faces chosen so far are not one hole.
    const seat = arc("seat", 0, 90, { center: [0, 0, 12] });
    expect(isApartFromCylinder([right, left], seat)).toBe(true);
    expect(isApartFromCylinder([right, flat], seat)).toBe(true);
    expect(isApartFromCylinder([right, seat], left)).toBe(false);
  });

  test("do not lead to another hole on the same axis", () => {
    const along = (id: string, middle: number, half: number, z: number) => arc(id, middle, half, { center: [0, 0, z] });
    // The seats of two bearings, or the ears of a clevis: a face that goes all the way round lacks nothing.
    // A slanted mouth moves the centre of a bore, so that the next one may seem to reach into it.
    expect(otherFacesOfCylinder([bore], [bore, along("seat", 0, 180, 12), along("beyond a slot", 0, 180, 0.9)])).toEqual([]);
    const seat = [along("seat right", 0, 90, 12), along("seat left", 180, 90, 12)];
    expect(otherFacesOfCylinder([right], [right, left, ...seat])).toEqual([left]);
    expect(otherFacesOfCylinder([right, seat[0]!], [right, left, ...seat])).toEqual([left, seat[1]]);
    // The halves may differ in length, and one half may be cut in two along the axis.
    expect(otherFacesOfCylinder([right], [right, along("upper", 180, 90, 0.3), along("lower", 180, 90, -0.3)]).map(({ id }) => id)).toEqual(["upper", "lower"]);
    expect(otherFacesOfCylinder([right], [right, along("touching", 180, 90, LENGTH_MM * SCALE)])).toEqual([]);
  });
});

describe("the direction of a bearing load", () => {
  test("crosses the axis, up to one degree", () => {
    const leaning = (degrees: number): LoadDirection => [Math.cos(degrees * Math.PI / 180), 0, Math.sin(degrees * Math.PI / 180)];
    expect(bearingProblem([bore], [0, 0, 5])).toMatch(/has to point across its axis/);
    expect(bearingProblem([bore], leaning(1.1))).toMatch(/has to point across its axis/);
    expect(bearingProblem([bore], leaning(0.9))).toBeNull();
    expect(runsAlongAxis([3, 0, 0], [0, 0, 1])).toBe(false);
    expect(nearestDirectionAcross([2, 0, 2], [0, 0, 1])).toEqual([1, 0, 0]);
    expect(nearestDirectionAcross([0, 0, 2], [0, 0, 1])).toBeNull();
  });

  test("points at the face: into the wall of a hole, against the side of a pin", () => {
    expect(bearingProblem([right], [1, 0, 0])).toBeNull();
    expect(bearingProblem([right], [-1, 0, 0])).toMatch(/points away from this side/);
    const pin = arc("pin", 0, 90, { interior: false });
    expect(bearingProblem([pin], [-1, 0, 0])).toBeNull();
    expect(bearingProblem([pin], [1, 0, 0])).toMatch(/points away from this side/);
  });

  test("does not lift out of an open seat, which could only push sideways", () => {
    const towards = (degrees: number): LoadDirection => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180), 0];
    for (const degrees of [0, 45, 80, -60]) expect(bearingProblem([right], towards(degrees)), `${degrees}°`).toBeNull();
    for (const degrees of [95, 120, 150, -120]) expect(bearingProblem([right], towards(degrees)), `${degrees}°`).toMatch(/presses on one side of its direction only.*turn the load towards the middle of the face/);
    // At a right angle it may be half of a symmetric part, which only the mesh shows.
    expect(bearingProblem([right], towards(90))).toBeNull();
    expect(bearingProblem([right, left], towards(120))).toBeNull();
  });

  test("along the split needs both halves of the hole, unless the part ends there", () => {
    const part = [flat, right, left];
    expect(bearingProblem([right], [0, 1, 0], part)).toMatch(/presses on one side of its direction only.*Add the other faces of the hole/);
    expect(bearingPeakPressureMpa([right], [0, 1, 0], FORCE, part)).toBeUndefined();
    expect(bearingProblem([right, left], [0, 1, 0], part)).toBeNull();
    expect(bearingProblem([right], [1, 0, 0], part)).toBeNull();
    // Half of a symmetric part, with its half hole in one face or in two.
    const [upper, lower] = [arc("upper", 45, 45), arc("lower", -45, 45)];
    expect(bearingProblem([right], [0, 1, 0], [flat, right])).toBeNull();
    expect(bearingProblem([upper], [0, 1, 0], [flat, upper, lower])).toBeNull();
    expect(bearingProblem([upper], [1, 0, 0], [flat, upper, lower])).toMatch(/presses on one side/);
  });
});

describe("the highest pressure", () => {
  test("of a complete hole or pin is 2F/πrL, whatever the direction or the split", () => {
    for (const direction of [[1, 0, 0], [0, -1, 0], [0.6, 0.8, 0]] as LoadDirection[]) {
      expect(bearingPeakPressureMpa([bore], direction, FORCE)).toBeCloseTo(COMPLETE_PEAK, 6);
      expect(bearingPeakPressureMpa([right, left], direction, FORCE)).toBeCloseTo(COMPLETE_PEAK, 6);
      expect(bearingPeakPressureMpa([arc("pin", 0, 180, { interior: false })], direction, FORCE)).toBeCloseTo(COMPLETE_PEAK, 6);
    }
  });

  test("agrees with Core on a part of a hole", () => {
    // Among them half a hole along its cut, a seat at 45° and 60° to the load, and a bore with a keyway at 10°, 45° and 90° to it.
    for (const [middle, half] of [[0, 90], [0, 50], [30, 60], [150, 100], [90, 90], [45, 90], [-60, 90], [190, 163.4], [225, 163.4], [270, 163.4]] as const) {
      const peak = bearingPeakPressureMpa([arc("part", middle, half)], [1, 0, 0], FORCE)!;
      const core = corePeakPressure(middle, half);
      expect(Math.abs(peak / core - 1), `${middle}° ± ${half}°`).toBeLessThan(0.02);
    }
  });
});

/** The peak on a ring sector meshed fine enough that its facets do not matter. */
function corePeakPressure(middle: number, half: number): number {
  const steps = 200;
  const nodes: number[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (middle - half + 2 * half * step / steps) * Math.PI / 180;
    for (const radius of [RADIUS_MM, 2 * RADIUS_MM]) for (const z of [0, LENGTH_MM]) nodes.push(radius * Math.cos(angle), radius * Math.sin(angle), z);
  }
  const connectivity: number[] = [];
  const facets: OpenFEAModelJson["surfaceFacets"] = [];
  const wall: number[] = [];
  for (let step = 0; step < steps; step += 1) {
    const [a0, a1, b0, b1, c0, c1, d0, d1] = Array.from({ length: 8 }, (_value, offset) => 4 * step + offset) as [number, number, number, number, number, number, number, number];
    // Six tetrahedra about the diagonal a0–d1 of the cell.
    for (const [p, q] of [[b0, b1], [b1, a1], [a1, c1], [c1, c0], [c0, d0], [d0, b0]] as const) connectivity.push(...positive(nodes, [a0, p, q, d1]));
    for (const inner of [[a0, a1, c1], [a0, c1, c0]]) {
      const element = connectivityElement(connectivity, inner);
      wall.push(facets!.length);
      facets!.push({ id: facets!.length, element, elementFace: 0, nodes: inner as [number, number, number], sourceFaceId: "wall" });
    }
  }
  const model = {
    schema: "openfea.model", schemaVersion: "0.4.0",
    nodes: { coordinates: nodes }, elementBlocks: [{ name: "solid", type: "Tet4", material: "m", connectivity }],
    surfaceFacets: facets
  } as unknown as OpenFEAModelJson;
  const pressure = bearingPressureOnModel(model, wall, [FORCE, 0, 0]);
  if (!pressure.ok) throw new Error(pressure.problem.message);
  return pressure.bearing.peakPressure;
}

function connectivityElement(connectivity: readonly number[], corners: readonly number[]): number {
  for (let element = 0; element < connectivity.length / 4; element += 1) {
    const nodes = connectivity.slice(4 * element, 4 * element + 4);
    if (corners.every((corner) => nodes.includes(corner))) return element;
  }
  throw new Error("No element has this facet.");
}

function positive(nodes: readonly number[], tet: number[]): number[] {
  const at = (node: number) => nodes.slice(3 * node, 3 * node + 3) as [number, number, number];
  const [a, b, c, d] = tet.map(at) as [LoadDirection, LoadDirection, LoadDirection, LoadDirection];
  const [u, v, w] = [b, c, d].map((point) => point.map((value, axis) => value - a[axis]!)) as [LoadDirection, LoadDirection, LoadDirection];
  const volume = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
  return volume > 0 ? tet : [tet[0]!, tet[2]!, tet[1]!, tet[3]!];
}
