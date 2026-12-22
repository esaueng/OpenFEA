import { describe, expect, test } from "vitest";
import type { SurfaceFacetJson } from "@openfea/core";
import { pressureActionForLoad } from "./pressureAction";
import type { Vec3 } from "./frames";

const SEGMENTS = 24;

function facet(id: number, normal: Vec3): SurfaceFacetJson {
  return { id, element: 0, elementFace: 0, nodes: [0, 1, 2], area: 1, normal };
}

const flatTop = [facet(0, [0, 0, 1]), facet(1, [0, 0, 1])];
const flatSide = [facet(2, [1, 0, 0])];
/** Normals of a cylindrical wall about Z; the part's outward normal of a hole points at the axis. */
const arc = (fromDegrees: number, toDegrees: number, inward: boolean) => Array.from({ length: SEGMENTS }, (_value, index) => {
  const angle = ((fromDegrees + ((index + 0.5) / SEGMENTS) * (toDegrees - fromDegrees)) * Math.PI) / 180;
  const sign = inward ? -1 : 1;
  return facet(100 + index, [sign * Math.cos(angle), sign * Math.sin(angle), 0]);
});
const bore = arc(0, 360, true);
const halfBore = arc(0, 180, true);

const act = (facets: SurfaceFacetJson[], direction: Vec3 | null, directionMode?: string, primaryFacets = facets) =>
  pressureActionForLoad({ facets, primaryFacets, direction, directionMode });

describe("pressure direction", () => {
  test("reads a flat face's stored normal as normal pressure with its sense", () => {
    expect(act(flatTop, [0, 0, -1])).toEqual({ kind: "normal", sense: 1 });
    expect(act(flatTop, [0, 0, 1])).toEqual({ kind: "normal", sense: -1 });
    // The axis choice that happens to be the face normal means the same.
    expect(act(flatTop, [0, 0, -1], "-Z")).toEqual({ kind: "normal", sense: 1 });
    expect(act(flatTop, [0, 0, -1], "Opposite normal")).toEqual({ kind: "normal", sense: 1 });
    expect(act(flatTop, [0, 0, 1], "Normal")).toEqual({ kind: "normal", sense: -1 });
  });

  test("presses into the material when no direction is stored", () => {
    expect(act(flatTop, null)).toEqual({ kind: "normal", sense: 1 });
    expect(act(flatTop, [0, 0, 0])).toEqual({ kind: "normal", sense: 1 });
  });

  test("keeps a direction that is not normal to a flat face as a traction", () => {
    expect(act(flatTop, [1, 0, 0], "+X")).toEqual({ kind: "traction", direction: [1, 0, 0] });
    expect(act(flatTop, [0, 3, -4])).toEqual({ kind: "traction", direction: [0, 0.6, -0.8] });
  });

  test("allows the rounding of a stored normal, and no more", () => {
    const tilted = (degrees: number): Vec3 => [Math.sin((degrees * Math.PI) / 180), 0, -Math.cos((degrees * Math.PI) / 180)];
    expect(act(flatTop, tilted(0.5))).toEqual({ kind: "normal", sense: 1 });
    expect(act(flatTop, tilted(2)).kind).toBe("traction");
  });

  test("acts normal to a full bore, whose stored average normal is zero", () => {
    expect(act(bore, [0, 0, 0], "Opposite normal")).toEqual({ kind: "normal", sense: 1 });
    expect(act(bore, [0, 0, 0], "Normal")).toEqual({ kind: "normal", sense: -1 });
    expect(act(bore, [0, 0, 0])).toEqual({ kind: "normal", sense: 1 });
  });

  test("follows a curved face when the direction was chosen relative to it", () => {
    // Half a hole: its mean outward normal is -Y.
    expect(act(halfBore, [0, 1, 0], "Opposite normal")).toEqual({ kind: "normal", sense: 1 });
    expect(act(halfBore, [0, -1, 0], "Normal")).toEqual({ kind: "normal", sense: -1 });
    // Loads stored before the choice was: the mean normal gives it away.
    expect(act(halfBore, [0, 1, 0])).toEqual({ kind: "normal", sense: 1 });
    expect(act(halfBore, [0, -1, 0])).toEqual({ kind: "normal", sense: -1 });
    // A global axis was a deliberate fixed direction.
    expect(act(halfBore, [0, 1, 0], "+Y")).toEqual({ kind: "traction", direction: [0, 1, 0] });
    expect(act(bore, [1, 0, 0], "+X")).toEqual({ kind: "traction", direction: [1, 0, 0] });
  });

  test("applies the first face's sense to every face of the load", () => {
    const faces = [...flatTop, ...flatSide];
    expect(act(faces, [0, 0, -1], "Opposite normal", flatTop)).toEqual({ kind: "normal", sense: 1 });
    expect(act(faces, [0, 0, 1], "Normal", flatTop)).toEqual({ kind: "normal", sense: -1 });
    // One stored vector over faces that point apart was one direction.
    expect(act(faces, [0, 0, -1], "-Z", flatTop)).toEqual({ kind: "traction", direction: [0, 0, -1] });
    expect(act(faces, [0, 0, -1], undefined, flatTop)).toEqual({ kind: "traction", direction: [0, 0, -1] });
  });

  test("trusts the stored vector when it contradicts the stored choice", () => {
    expect(act(flatTop, [0, 0, 1], "Opposite normal")).toEqual({ kind: "normal", sense: -1 });
    expect(act(flatTop, [1, 0, 0], "Opposite normal")).toEqual({ kind: "traction", direction: [1, 0, 0] });
  });
});
