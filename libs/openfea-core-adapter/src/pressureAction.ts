// A pressure acts normal to the surface everywhere. Studies store a direction
// vector with it, written when the load was made from the face's average
// normal ("Into the face" / "Out of the face") or from a global axis. This module
// reads what that vector means on the faces the load is applied to.
import type { SurfaceFacetJson } from "@openfea/core";
import { dot, normalize, type Vec3 } from "./frames";

export type PressureFacet = Pick<SurfaceFacetJson, "normal" | "area">;

export type PressureAction =
  /** Normal to every facet: +1 presses into the material, -1 pulls away from it. */
  | { kind: "normal"; sense: 1 | -1 }
  /** One fixed direction over the full face area, like a surface traction. */
  | { kind: "traction"; direction: Vec3 };

export const PRESSURE_DIRECTION_POLICY = Object.freeze({
  /** Facets within this angle of their mean normal make a flat face, and a stored direction within it is that normal. */
  flatFaceToleranceDegrees: 1,
  /** A curved face's stored mean normal comes from the display tessellation, so it only roughly matches the mesh's. */
  curvedFaceToleranceDegrees: 5
});

const INTO_FACE = "opposite normal";
const OUT_OF_FACE = "normal";

export function pressureActionForLoad(input: {
  /** Stored direction in the solver frame. */
  direction: Vec3 | null;
  /** The direction choice stored with it ("Normal", "Opposite normal" or a global axis). Older studies have none. */
  directionMode: unknown;
  /** Every facet the pressure acts on, and those of the face its direction was taken from. */
  facets: readonly PressureFacet[];
  primaryFacets: readonly PressureFacet[];
}): PressureAction {
  const mode = typeof input.directionMode === "string" ? input.directionMode.trim().toLowerCase().replace(/_/g, " ") : undefined;
  const direction = normalize(input.direction);
  // A full bore's average normal is zero, so its stored vector says nothing and the choice alone does.
  if (!direction) return { kind: "normal", sense: mode === OUT_OF_FACE ? -1 : 1 };

  const aligned = senseAlong(input.facets, direction);
  if (aligned) return { kind: "normal", sense: aligned };

  const faceRelative = mode === INTO_FACE || mode === OUT_OF_FACE;
  if (!faceRelative && mode !== undefined) return { kind: "traction", direction };
  const face = faceOrientation(input.primaryFacets);
  if (!face) return { kind: "traction", direction };
  if (faceRelative && !face.flat) return { kind: "normal", sense: mode === OUT_OF_FACE ? -1 : 1 };
  // Without a stored choice, one direction over several faces that point apart was one direction.
  if (!faceRelative && face.flat) return { kind: "traction", direction };
  const tolerance = face.flat ? PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees : PRESSURE_DIRECTION_POLICY.curvedFaceToleranceDegrees;
  const cosine = dot(face.meanNormal, direction);
  if (Math.abs(cosine) < cosDegrees(tolerance)) return { kind: "traction", direction };
  return { kind: "normal", sense: cosine > 0 ? -1 : 1 };
}

/** The normal-pressure sense when `direction` is the facets' own normal everywhere, else undefined. */
function senseAlong(facets: readonly PressureFacet[], direction: Vec3): 1 | -1 | undefined {
  const minimum = cosDegrees(PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees);
  let sense: 1 | -1 | undefined;
  for (const facet of facets) {
    if (!facet.normal) return undefined;
    const cosine = dot(facet.normal, direction);
    if (Math.abs(cosine) < minimum) return undefined;
    const facetSense = cosine > 0 ? -1 : 1;
    if (sense !== undefined && sense !== facetSense) return undefined;
    sense = facetSense;
  }
  return sense;
}

function faceOrientation(facets: readonly PressureFacet[]): { meanNormal: Vec3; flat: boolean } | undefined {
  const sum: Vec3 = [0, 0, 0];
  for (const facet of facets) {
    if (!facet.normal) return undefined;
    for (let axis = 0; axis < 3; axis += 1) sum[axis]! += facet.normal[axis]! * (facet.area ?? 1);
  }
  const area = facets.reduce((total, facet) => total + (facet.area ?? 1), 0);
  if (!(area > 0)) return undefined;
  const meanNormal = normalize(sum) ?? [0, 0, 0];
  const minimum = cosDegrees(PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees);
  return { meanNormal, flat: facets.every((facet) => dot(facet.normal!, meanNormal) >= minimum) };
}

function cosDegrees(degrees: number): number {
  return Math.cos((degrees * Math.PI) / 180);
}
