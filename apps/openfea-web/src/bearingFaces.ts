import { BEARING_LOAD_POLICY, bearingAmplitude, type BearingWallPiece } from "@openfea/core";
import type { DisplayFace } from "@openfea/schema";
import type { LoadDirection } from "./loadPreview";

/**
 * What the faces of the part say about a bearing load before there is a mesh:
 * whether they are one hole or pin, whether the load crosses its axis, and how
 * high the pressure peaks. Core checks the same on the solver mesh, which decides,
 * and works out the pressure here too.
 *
 * Directions and axes are in display-model coordinates, as faces store them.
 */

type Vec3 = readonly [number, number, number];

/** Two faces are one cylinder when their radii and their axes agree this well, relative to the radius. */
const SAME_RADIUS = 0.01;
const MAXIMUM_AXIAL_SHARE = Math.sin(BEARING_LOAD_POLICY.maximumAxialAngleDegrees * Math.PI / 180);
/** The mean normal of a face this short of 1 is that of a flat strip, or of an older file that stored a unit vector. */
const FLAT_MEAN_NORMAL = 0.9999;
/** The mean normal of a face that goes all the way round, but for a gap of 4° at most. */
const CLOSED_MEAN_NORMAL = 0.01;
/** Each face goes to Core as this many strips. An even number, so that opposite sides of a complete hole match. */
const STRIPS = 720;
const HALF_MODEL_SLOPE = Math.sin(BEARING_LOAD_POLICY.halfModelAngleDegrees * Math.PI / 180);

/** The axis the faces share. Null when they are not one hole or pin; undefined when the part does not say. */
export function bearingAxis(faces: readonly DisplayFace[]): LoadDirection | null | undefined {
  if (faces.some(({ surfaceType }) => surfaceType === "planar")) return null;
  // Older files name neither the surface nor its axis; a curved face without an axis may be one of theirs.
  const first = faces.find(({ surfaceAxis }) => surfaceAxis);
  if (!first?.surfaceAxis) return undefined;
  const axis = first.surfaceAxis;
  return faces.every((face) => sameCylinder(first, axis, face) !== false) ? axis : null;
}

/**
 * The faces of the part that complete this hole or pin, such as the other half
 * of a split hole. They lie beside a chosen face that does not go all the way
 * round. A bore further along the same axis is a hole of its own.
 */
export function otherFacesOfCylinder(faces: readonly DisplayFace[], partFaces: readonly DisplayFace[]): DisplayFace[] {
  const axis = bearingAxis(faces);
  if (!axis) return [];
  const open = faces.filter((face) => !goesAllRound(face));
  return partFaces.filter((face) => face.surfaceType !== "planar" && !faces.some(({ id }) => id === face.id)
    && open.some((chosen) => sameCylinder(chosen, axis, face) === true && overlapAlongAxis(chosen, face, axis)));
}

/** A face of a hole or pin that is the whole of it. */
export function goesAllRound({ normal, surfaceAxis }: DisplayFace): boolean {
  return surfaceAxis !== undefined && Math.hypot(...perpendicular(normal, surfaceAxis)) <= CLOSED_MEAN_NORMAL;
}

/** True when this face is part of another hole or pin than each of these, also when that lies further along the same axis. */
export function isApartFromCylinder(faces: readonly DisplayFace[], face: DisplayFace): boolean {
  return faces.length > 0 && faces.every((chosen) => {
    if (chosen.id === face.id) return false;
    const axis = bearingAxis([chosen, face]);
    return axis === null || Boolean(axis && chosen.surfaceLength && face.surfaceLength && !overlapAlongAxis(chosen, face, axis));
  });
}

/** Touching ends are no overlap. */
function overlapAlongAxis(left: DisplayFace, right: DisplayFace, axis: Vec3): boolean {
  if (!left.surfaceLength || !right.surfaceLength) return false;
  const [from, to] = [left.center, right.center];
  return Math.abs(dot([to[0] - from[0], to[1] - from[1], to[2] - from[2]], axis)) < 0.99 * (left.surfaceLength + right.surfaceLength) / 2;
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

/** Why the faces and the direction are no bearing load, or null. The faces of the part tell half of a split hole from half of a symmetric part. */
export function bearingProblem(faces: readonly DisplayFace[], direction: Vec3 | undefined, partFaces: readonly DisplayFace[] = []): string | null {
  const axis = bearingAxis(faces);
  if (axis === null) {
    return faces.length > 1
      ? "These faces are not one round hole or pin. Add a separate bearing load for each hole."
      : "A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin.";
  }
  if (!axis || !direction || !(Math.hypot(...direction) > 0)) return null;
  if (runsAlongAxis(direction, axis)) return "A bearing load presses on the side of a hole or pin, so it has to point across its axis. Use a force for a load along the axis.";
  switch (pressureOn(faces, direction, axis, partFaces)) {
    case "faces-away":
      return "The load points away from this side of the hole or pin, so next to nothing presses on it. Reverse the direction, or pick the other side.";
    case "one-sided":
      return "The load presses on one side of its direction only, so it would push the part sideways as well. Add the other faces of the hole or pin, or turn the load towards the middle of the face.";
    default:
      return null;
  }
}

/** The highest pressure of a total force in newtons, in MPa. Undefined when the faces do not say enough. */
export function bearingPeakPressureMpa(faces: readonly DisplayFace[], direction: Vec3, force: number, partFaces: readonly DisplayFace[] = []): number | undefined {
  const axis = bearingAxis(faces);
  if (!axis || !faces.every(({ area }) => area) || bearingProblem(faces, direction, partFaces)) return undefined;
  const peak = pressureOn(faces, direction, axis, partFaces);
  return typeof peak === "number" ? force * peak : undefined;
}

/**
 * The highest pressure of a unit force, or why Core refuses the load. Null when
 * the faces do not say. Faces on one side of the plane through the axis and the
 * load are taken for half of a symmetric part, whose wall may start at a keyway,
 * unless the hole goes on beyond that plane. Core refuses the load if the mesh
 * does not end there.
 */
function pressureOn(faces: readonly DisplayFace[], direction: Vec3, axis: Vec3, partFaces: readonly DisplayFace[]): number | "faces-away" | "one-sided" | null {
  const arcs: Arc[] = [];
  const wall: BearingWallPiece[] = [];
  for (const face of faces) {
    const arc = arcOf(face, direction, axis);
    if (!arc) return null;
    arcs.push(arc);
    wall.push(...wallOf(face, arc));
  }
  const hole = [...wall, ...otherFacesOfCylinder(faces, partFaces).flatMap((face) => {
    const arc = arcOf(face, direction, axis);
    return arc ? wallOf(face, arc) : [];
  })];
  const halfModel = [1, -1].some((side) => hole.every(({ across }) => side * across < HALF_MODEL_SLOPE));
  const found = bearingAmplitude(wall, 1, halfModel);
  if (typeof found === "string") return found;
  const [along, across] = found.amplitude;
  const towards = Math.atan2(across, along);
  return Math.hypot(along, across) * Math.max(...arcs.map(({ middle, halfAngle }) => {
    const away = Math.abs(Math.atan2(Math.sin(towards - middle), Math.cos(towards - middle)));
    return Math.cos(Math.max(0, away - halfAngle));
  }));
}

function wallOf(face: DisplayFace, arc: Arc): BearingWallPiece[] {
  return Array.from({ length: STRIPS }, (_value, strip) => {
    const angle = arc.middle + arc.halfAngle * ((2 * strip + 1) / STRIPS - 1);
    return { area: (face.area ?? 1) / STRIPS, along: Math.cos(angle), across: Math.sin(angle) };
  });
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

/** The part of the circle that a face covers, as angles from the load direction about the axis. */
interface Arc { middle: number; halfAngle: number }

function arcOf(face: DisplayFace, direction: Vec3, axis: Vec3): Arc | null {
  const along = nearestDirectionAcross(direction, axis);
  const mean = perpendicular(face.normal, axis);
  const length = Math.hypot(...mean);
  if (!along || length > FLAT_MEAN_NORMAL) return null;
  const across = [axis[1] * along[2] - axis[2] * along[1], axis[2] * along[0] - axis[0] * along[2], axis[0] * along[1] - axis[1] * along[0]] as const;
  // A pressure pushes against the normal. A face that goes all the way round has no middle.
  return { middle: length > 1e-6 ? Math.atan2(-dot(mean, across), -dot(mean, along)) : 0, halfAngle: arcHalfAngle(length) };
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
