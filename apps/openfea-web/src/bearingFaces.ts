import { BEARING_LOAD_POLICY } from "@openfea/core";
import type { DisplayFace } from "@openfea/schema";
import type { LoadDirection } from "./loadPreview";

/**
 * What the faces of the part say about a bearing load before there is a mesh:
 * whether they are one hole or pin, whether the load crosses its axis, and how
 * high the pressure peaks. Core checks the same on the solver mesh, which decides.
 *
 * Directions and axes are in display-model coordinates, as faces store them.
 */

type Vec3 = readonly [number, number, number];

/** Two faces are one cylinder when their radii and their axes agree this well, relative to the radius. */
const SAME_RADIUS = 0.01;
const MAXIMUM_AXIAL_SHARE = Math.sin(BEARING_LOAD_POLICY.maximumAxialAngleDegrees * Math.PI / 180);
/** The mean normal of a face this short of 1 is that of a flat strip, or of an older file that stored a unit vector. */
const FLAT_MEAN_NORMAL = 0.9999;

/** The axis the faces share. Null when they are not one hole or pin; undefined when the part does not say. */
export function bearingAxis(faces: readonly DisplayFace[]): LoadDirection | null | undefined {
  if (faces.some(({ surfaceType }) => surfaceType === "planar")) return null;
  // Older files name neither the surface nor its axis; a curved face without an axis may be one of theirs.
  const first = faces.find(({ surfaceAxis }) => surfaceAxis);
  if (!first?.surfaceAxis) return undefined;
  const axis = first.surfaceAxis;
  return faces.every((face) => sameCylinder(first, axis, face) !== false) ? axis : null;
}

/** The faces of the part that complete this hole or pin, such as the other half of a split hole. */
export function otherFacesOfCylinder(faces: readonly DisplayFace[], partFaces: readonly DisplayFace[]): DisplayFace[] {
  const [first] = faces;
  const axis = bearingAxis(faces);
  if (!first || !axis) return [];
  return partFaces.filter((face) => face.surfaceType !== "planar" && !faces.some(({ id }) => id === face.id) && sameCylinder(first, axis, face) === true);
}

/** True for a global axis or typed direction that a bearing load on this axis cannot have. */
export function runsAlongAxis(direction: Vec3, axis: Vec3): boolean {
  return Math.abs(dot(direction, axis)) > MAXIMUM_AXIAL_SHARE * Math.hypot(...direction);
}

/** The direction across the axis that is nearest to this one, or null for the axis itself. */
export function nearestDirectionAcross(direction: Vec3, axis: Vec3): LoadDirection | null {
  const across = perpendicular(direction, axis);
  const length = Math.hypot(...across);
  return length > 1e-6 * Math.hypot(...direction) ? across.map((component) => component / length) as LoadDirection : null;
}

/** Why the faces and the direction are no bearing load, or null. */
export function bearingProblem(faces: readonly DisplayFace[], direction: Vec3 | undefined): string | null {
  const axis = bearingAxis(faces);
  if (axis === null) {
    return faces.length > 1
      ? "These faces are not one round hole or pin. Add a separate bearing load for each hole."
      : "A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin.";
  }
  if (!axis || !direction || !(Math.hypot(...direction) > 0)) return null;
  if (runsAlongAxis(direction, axis)) return "A bearing load presses on the side of a hole or pin, so it has to point across its axis. Use a force for a load along the axis.";
  const pressed = pressedAreas(faces, direction, axis);
  return pressed && pressed.weighted <= BEARING_LOAD_POLICY.minimumLoadedShare * pressed.total
    ? "The load points away from this side of the hole or pin, so nothing presses on it. Reverse the direction, or pick the other side."
    : null;
}

/** The highest pressure of a total force in newtons, in MPa. Undefined when the faces do not say enough. */
export function bearingPeakPressureMpa(faces: readonly DisplayFace[], direction: Vec3, force: number): number | undefined {
  const axis = bearingAxis(faces);
  if (!axis || !faces.every(({ area }) => area) || bearingProblem(faces, direction)) return undefined;
  const pressed = pressedAreas(faces, direction, axis);
  return pressed ? force * pressed.highestCosine / pressed.weighted : undefined;
}

/** The area of the faces in mm², whole and weighted by the cos²θ of the pressure's own component along the load; and the largest cos θ on them. */
function pressedAreas(faces: readonly DisplayFace[], direction: Vec3, axis: Vec3): { total: number; weighted: number; highestCosine: number } | null {
  let [total, weighted, highestCosine] = [0, 0, 0];
  for (const face of faces) {
    const pressed = pressedShare(face, direction, axis);
    if (!pressed) return null;
    const area = face.area ?? 1;
    total += area;
    weighted += area * pressed.share;
    highestCosine = Math.max(highestCosine, pressed.highestCosine);
  }
  return { total, weighted, highestCosine };
}

/** Undefined when the faces do not say. */
function sameCylinder(first: DisplayFace, axis: Vec3, face: DisplayFace): boolean | undefined {
  if (face === first) return true;
  const { surfaceAxis, surfaceRadius: radius } = face;
  if (!surfaceAxis || !radius || !first.surfaceRadius) return undefined;
  if (Boolean(face.interiorSurface) !== Boolean(first.interiorSurface)) return false;
  if (Math.abs(radius - first.surfaceRadius) > SAME_RADIUS * first.surfaceRadius) return false;
  if (Math.abs(dot(surfaceAxis, axis)) < 1 - SAME_RADIUS ** 2) return false;
  const [start, end] = [pointOnAxis(first, axis), pointOnAxis(face, axis)];
  if (!start || !end) return undefined;
  const apart = perpendicular([end[0] - start[0], end[1] - start[1], end[2] - start[2]], axis);
  return Math.hypot(...apart) < 2 * SAME_RADIUS * first.surfaceRadius;
}

/** The point of the axis beside the centroid. The mean of a face's normals also says how far its centroid is from the axis. */
export function pointOnAxis({ center, normal, surfaceRadius, interiorSurface }: DisplayFace, axis: Vec3): LoadDirection | null {
  const across = perpendicular(normal, axis);
  if (!surfaceRadius || Math.hypot(...across) > FLAT_MEAN_NORMAL) return null;
  const toAxis = interiorSurface ? surfaceRadius : -surfaceRadius;
  return [0, 1, 2].map((index) => center[index]! + toAxis * across[index]!) as LoadDirection;
}

/** The mean of cos²θ over a face, counting only the half that takes load: 1/4 for a complete cylinder. And its largest cos θ. */
function pressedShare(face: DisplayFace, direction: Vec3, axis: Vec3): { share: number; highestCosine: number } | null {
  const across = nearestDirectionAcross(direction, axis);
  const mean = perpendicular(face.normal, axis);
  const length = Math.hypot(...mean);
  if (!across || length > FLAT_MEAN_NORMAL) return null;
  const halfAngle = arcHalfAngle(length);
  // A pressure pushes against the normal. A face that goes all the way round has no middle.
  const middle = length > 1e-6 ? Math.acos(Math.min(1, Math.max(-1, -dot(mean, across) / length))) : 0;
  const integral = (angle: number) => angle / 2 + Math.sin(2 * angle) / 4;
  let [pressed, highestCosine] = [0, 0];
  for (const turn of [0, 2 * Math.PI]) {
    const start = Math.max(middle - halfAngle - turn, -Math.PI / 2);
    const end = Math.min(middle + halfAngle - turn, Math.PI / 2);
    if (end <= start) continue;
    pressed += integral(end) - integral(start);
    highestCosine = Math.max(highestCosine, Math.cos(Math.max(0, start, -end)));
  }
  return { share: pressed / (2 * halfAngle), highestCosine };
}

/** The mean normal of an arc of half angle h is sin h / h long. */
function arcHalfAngle(meanNormal: number): number {
  let [low, high] = [0, Math.PI];
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (Math.sin(middle) / middle > meanNormal) low = middle;
    else high = middle;
  }
  return high;
}

function perpendicular(vector: Vec3, axis: Vec3): Vec3 {
  const along = dot(vector, axis);
  return [vector[0] - along * axis[0], vector[1] - along * axis[1], vector[2] - along * axis[2]];
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
