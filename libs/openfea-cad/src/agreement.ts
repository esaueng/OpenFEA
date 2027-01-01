// Whether two readers found the same bodies and faces in a STEP file, in the
// same order. Projects keep the faces of supports and loads by number, so a
// reader that counts them in another way would move a load to another face.
import type { CadBody, CadSurface } from "./index";

/** The meshes of one body as `occt-import-js` gives them, which the app is written for. */
export type DisplayMesh = {
  name?: string;
  attributes?: { position?: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } };
  index?: { array: ArrayLike<number> };
  /** First and last triangle of each face. */
  brep_faces?: Array<{ first: number; last: number; color: [number, number, number] | null; surface?: CadSurface }>;
};

export function displayMeshOf(body: CadBody): DisplayMesh {
  return {
    ...(body.name ? { name: body.name } : {}),
    attributes: { position: { array: body.positions }, normal: { array: body.normals } },
    index: { array: body.indices },
    brep_faces: Array.from({ length: body.faceOffsets.length - 1 }, (_, face) => ({
      first: body.faceOffsets[face]! / 3,
      last: body.faceOffsets[face + 1]! / 3 - 1,
      color: null,
      ...(body.surfaces[face] ? { surface: body.surfaces[face] } : {})
    }))
  };
}

type Vec3 = [number, number, number];
type Face = {
  area: number;
  centroid: Vec3;
  normal: Vec3;
  /** Mean height of the face over its centre, along its normals. The wall of a pin and the wall of a hole differ in its sign. */
  bulge: number;
  /** Diagonal of the box around the face. */
  size: number;
};

// The two readers place their triangles differently, which moves these values
// a little. On the 81 STEP files where both found the same faces, the largest
// difference was under half of the first tolerance and a fifth of the others.
const AREA_TOLERANCE = 0.01;
/** Of the size of the face, so that two faces close to each other are told apart. */
const POSITION_TOLERANCE = 0.005;
const BULGE_TOLERANCE = 0.01;
const NORMAL_TOLERANCE = 0.02;
/** A core and the rim around it can have the same area, centre and normal. */
const SIZE_TOLERANCE = 0.02;
/** Of the diagonal of the box around the part. */
const BOUNDS_TOLERANCE = 0.002;
/** Rounding of the coordinates, of the same diagonal. */
const ROUNDING = 1e-6;

/** What differs first, or null when a face number means the same face in both. */
export function stepReaderDifference(reference: readonly DisplayMesh[], candidate: readonly DisplayMesh[]): string | null {
  if (reference.length !== candidate.length) return `${reference.length} and ${candidate.length} bodies`;
  const bounds = [boundsOf(reference), boundsOf(candidate)] as const;
  const diagonal = Math.hypot(...([0, 1, 2] as const).map((axis) => bounds[0].max[axis] - bounds[0].min[axis]));
  if (!(diagonal > 0)) return "a part without a size";
  const reach = BOUNDS_TOLERANCE * diagonal;
  if (distance(bounds[0].min, bounds[1].min) > reach || distance(bounds[0].max, bounds[1].max) > reach) return "the size or the place of the part";

  const pairs: Array<{ name: string; expected: Face; found: Face; apart: number }> = [];
  const rounding = ROUNDING * diagonal;
  for (const [body, mesh] of reference.entries()) {
    const other = candidate[body]!;
    const [expected, found] = [mesh.brep_faces ?? [], other.brep_faces ?? []];
    if (expected.length !== found.length) return `body ${body + 1}: ${expected.length} and ${found.length} faces`;
    for (const [index, range] of expected.entries()) {
      const [left, right] = [faceOf(mesh, range), faceOf(other, found[index]!)];
      const pair = { name: `body ${body + 1}, face ${index + 1}`, expected: left, found: right, apart: howFarApart(left, right, rounding) };
      if (pair.apart > 1) return pair.name;
      pairs.push(pair);
    }
  }
  // Thin sheets on top of each other are all within the tolerances. When one
  // took the place of the other, the right face has another number.
  const byPlace = [...pairs].sort((left, right) => left.found.centroid[0] - right.found.centroid[0]);
  for (const { name, expected, apart } of pairs) {
    if (apart === 0) continue;
    const near = POSITION_TOLERANCE * diagonal + rounding;
    for (let at = firstFrom(byPlace, expected.centroid[0] - near); at < byPlace.length; at += 1) {
      const { found } = byPlace[at]!;
      if (found.centroid[0] > expected.centroid[0] + near) break;
      if (howFarApart(expected, found, rounding) < apart / 2) return name;
    }
  }
  return null;
}

/** Where the bodies and faces of a project are in the other reader's list, and how that was found. */
export type FacePlaces = {
  by: "number" | "place";
  /** For each body of the project its place there. */
  bodies: number[];
  /** For each face of the project, counted over all bodies, its number there. */
  faces: number[];
};

/**
 * The number that each face of `reference` has in `candidate`, which may count
 * bodies and faces in another order. Null unless every face has one of its own
 * and `stepReaderDifference` finds nothing once they are put in that order.
 */
export function stepFacePlaces(reference: readonly DisplayMesh[], candidate: readonly DisplayMesh[]): FacePlaces | null {
  const starts = startsOf(candidate);
  if (stepReaderDifference(reference, candidate) === null) {
    return { by: "number", bodies: reference.map((_, body) => body), faces: Array.from({ length: starts.at(-1)! }, (_, face) => face) };
  }
  const { min, max } = boundsOf(reference);
  const rounding = ROUNDING * distance(min, max);
  const open = candidate.flatMap((mesh, body) => (mesh.brep_faces ?? []).map((range, place) => ({ body, place, found: faceOf(mesh, range) })))
    .sort((left, right) => left.found.centroid[0] - right.found.centroid[0]);
  const bodies: number[] = [];
  const faces: number[] = [];
  const inOrder: DisplayMesh[] = [];
  for (const mesh of reference) {
    const own: Array<{ body: number; place: number }> = [];
    for (const range of mesh.brep_faces ?? []) {
      const expected = faceOf(mesh, range);
      const near = POSITION_TOLERANCE * expected.size * (1 + 2 * SIZE_TOLERANCE) + rounding;
      let best: { at: number; apart: number } | null = null;
      for (let at = firstFrom(open, expected.centroid[0] - near); at < open.length && open[at]!.found.centroid[0] <= expected.centroid[0] + near; at += 1) {
        const apart = howFarApart(expected, open[at]!.found, rounding);
        if (apart <= (best?.apart ?? 1)) best = { at, apart };
      }
      if (!best) return null;
      own.push(...open.splice(best.at, 1));
    }
    const body = own[0]?.body;
    if (body === undefined || bodies.includes(body) || own.some((face) => face.body !== body)) return null;
    bodies.push(body);
    faces.push(...own.map(({ place }) => starts[body]! + place));
    inOrder.push({ ...candidate[body]!, brep_faces: own.map(({ place }) => candidate[body]!.brep_faces![place]!) });
  }
  return open.length === 0 && stepReaderDifference(reference, inOrder) === null ? { by: "place", bodies, faces } : null;
}

/** The number of the first face of each body, and then how many there are. */
function startsOf(meshes: readonly DisplayMesh[]): number[] {
  const starts = [0];
  for (const { brep_faces } of meshes) starts.push(starts.at(-1)! + (brep_faces?.length ?? 0));
  return starts;
}

/** 0 for the same face up to rounding, and over 1 for another one. */
function howFarApart(left: Face, right: Face, rounding: number): number {
  const size = Math.max(left.size, right.size);
  const share = (difference: number, allowed: number, tolerance: number) => {
    const rest = difference - allowed;
    return rest > 0 ? rest / tolerance : 0;
  };
  return Math.max(
    // The area and the normal of a sliver are mostly rounding. Its place is not.
    share(Math.abs(left.area - right.area), rounding * size, AREA_TOLERANCE * Math.max(left.area, right.area)),
    share(distance(left.centroid, right.centroid), rounding, POSITION_TOLERANCE * size),
    share(Math.abs(left.size - right.size), rounding, SIZE_TOLERANCE * size),
    share(Math.abs(left.bulge - right.bulge), rounding, BULGE_TOLERANCE * size),
    share(distance(left.normal, right.normal), 0, NORMAL_TOLERANCE)
  );
}

function firstFrom(sorted: ReadonlyArray<{ found: Face }>, x: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]!.found.centroid[0] < x) low = middle + 1;
    else high = middle;
  }
  return low;
}

function boundsOf(meshes: readonly DisplayMesh[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    const positions = mesh.attributes?.position?.array ?? [];
    for (let index = 0; index + 2 < positions.length; index += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[index + axis]!;
        if (value < min[axis]!) min[axis] = value;
        if (value > max[axis]!) max[axis] = value;
      }
    }
  }
  return { min, max };
}

/** Area, area-weighted centre and mean normal as `stepFaces.ts` measures them, and what tells apart faces that share those. */
function faceOf(mesh: DisplayMesh, range: { first: number; last: number }): Face {
  const positions = mesh.attributes?.position?.array ?? [];
  const indices = mesh.index?.array ?? [];
  const point = (corner: number): Vec3 => {
    const at = 3 * indices[corner]!;
    return [positions[at]!, positions[at + 1]!, positions[at + 2]!];
  };
  let area = 0;
  let height = 0;
  const centroid: Vec3 = [0, 0, 0];
  const normal: Vec3 = [0, 0, 0];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  // From a point of the face, so that the sums do not grow with the distance to the origin.
  const start = point(3 * range.first);
  for (let triangle = range.first; triangle <= range.last; triangle += 1) {
    const [a, b, c] = [point(3 * triangle), point(3 * triangle + 1), point(3 * triangle + 2)];
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross: Vec3 = [(uy * vz - uz * vy) / 2, (uz * vx - ux * vz) / 2, (ux * vy - uy * vx) / 2];
    const share = Math.hypot(...cross);
    area += share;
    for (let axis = 0; axis < 3; axis += 1) {
      const middle = (a[axis]! + b[axis]! + c[axis]!) / 3 - start[axis]!;
      centroid[axis]! += middle * share;
      normal[axis]! += cross[axis]!;
      height += middle * cross[axis]!;
      min[axis] = Math.min(min[axis]!, a[axis]!, b[axis]!, c[axis]!);
      max[axis] = Math.max(max[axis]!, a[axis]!, b[axis]!, c[axis]!);
    }
  }
  if (!(area > 0)) return { area: 0, centroid: start, normal: [0, 0, 0], bulge: 0, size: 0 };
  const mean = centroid.map((value) => value / area) as Vec3;
  return {
    area,
    centroid: mean.map((value, axis) => value + start[axis]!) as Vec3,
    normal: normal.map((value) => value / area) as Vec3,
    bulge: (height - mean[0] * normal[0] - mean[1] * normal[1] - mean[2] * normal[2]) / area,
    size: distance(min, max)
  };
}

function distance(left: Vec3, right: Vec3): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}
