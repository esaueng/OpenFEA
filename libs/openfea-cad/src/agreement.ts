// Whether two readers found the same bodies and faces in a STEP file, in the
// same order. Projects keep the faces of supports and loads by number, so a
// reader that counts them in another way would move a load to another face.
import type { CadBody } from "./index";

/** The meshes of one body as `occt-import-js` gives them, which the app is written for. */
export type DisplayMesh = {
  name?: string;
  attributes?: { position?: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } };
  index?: { array: ArrayLike<number> };
  /** First and last triangle of each face. */
  brep_faces?: Array<{ first: number; last: number; color: [number, number, number] | null }>;
};

export function displayMeshOf(body: CadBody): DisplayMesh {
  return {
    ...(body.name ? { name: body.name } : {}),
    attributes: { position: { array: body.positions }, normal: { array: body.normals } },
    index: { array: body.indices },
    brep_faces: Array.from({ length: body.faceOffsets.length - 1 }, (_, face) => ({
      first: body.faceOffsets[face]! / 3,
      last: body.faceOffsets[face + 1]! / 3 - 1,
      color: null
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

  for (const [body, mesh] of reference.entries()) {
    const other = candidate[body]!;
    const [expected, found] = [mesh.brep_faces ?? [], other.brep_faces ?? []];
    if (expected.length !== found.length) return `body ${body + 1}: ${expected.length} and ${found.length} faces`;
    for (const [index, range] of expected.entries()) {
      const [left, right] = [faceOf(mesh, range), faceOf(other, found[index]!)];
      const size = Math.max(left.size, right.size);
      const rounding = ROUNDING * diagonal;
      // The area and the normal of a sliver are mostly rounding. Its place is not.
      const same = Math.abs(left.area - right.area) <= AREA_TOLERANCE * Math.max(left.area, right.area) + rounding * size
        && distance(left.centroid, right.centroid) <= POSITION_TOLERANCE * size + rounding
        && Math.abs(left.bulge - right.bulge) <= BULGE_TOLERANCE * size + rounding
        && distance(left.normal, right.normal) <= NORMAL_TOLERANCE;
      if (!same) return `body ${body + 1}, face ${index + 1}`;
    }
  }
  return null;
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
