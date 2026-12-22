import type { StepFaceRecord, StepFaceRegistry } from "./stepFaces";

type Vec3 = [number, number, number];
type Box = { min: Vec3; max: Vec3 };
type FaceGeometry = { face: StepFaceRecord; triangles: Float64Array; normals: Float64Array; areas: Float64Array; box: Box; size: number };

/** Two faces of different bodies that lie on each other, named by their registry ids. */
export interface TouchingFaces {
  first: string;
  second: string;
  /** Share of the smaller face that touches the other. */
  overlap: number;
}

/** Points tested on the smaller face of a pair. */
const SAMPLES = 400;
/** Gap that counts as touching, relative to the size of the assembly. Imported parts rarely meet exactly. */
const GAP = 1e-4;
/** Tessellated curved faces miss each other by the height of their chords, relative to the size of the face. */
const CURVED_GAP = 0.01;
/** Difference between the radii of a pin and its hole, relative to the radius. A bolt in a clearance hole does not touch. */
const FIT = 0.005;
/** Touching faces look at each other: their normals are opposite within about 15°. */
const FACING = -0.966;

/**
 * Finds where the bodies of an assembly touch. It compares the display mesh, so
 * faces closer than the tolerance count as touching even with a small gap.
 */
export function findTouchingFaces(registry: Pick<StepFaceRegistry, "faces" | "meshes" | "bounds">): TouchingFaces[] {
  const { min, max } = registry.bounds;
  const gap = GAP * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const faces = registry.faces.map((face) => geometryOf(face, registry.meshes[face.meshIndex]!)).filter((face) => face.areas.length > 0);
  // Sorted along x, only neighbours with overlapping boxes need a closer look.
  faces.sort((left, right) => left.box.min[0] - right.box.min[0]);
  const found: TouchingFaces[] = [];
  for (let i = 0; i < faces.length; i += 1) {
    const reach = faces[i]!.box.max[0];
    for (let j = i + 1; j < faces.length; j += 1) {
      const [one, other] = [faces[i]!, faces[j]!];
      const tolerance = one.face.surfaceType === "planar" && other.face.surfaceType === "planar" ? gap : Math.max(gap, CURVED_GAP * Math.min(one.size, other.size));
      if (other.box.min[0] > reach + CURVED_GAP * one.size + gap) break;
      if (one.face.meshIndex === other.face.meshIndex || !boxesMeet(one.box, other.box, tolerance)) continue;
      const [pin, hole] = [one.face.cylinder, other.face.cylinder];
      if (pin && hole && Math.abs(pin.radius - hole.radius) > Math.max(gap, FIT * hole.radius)) continue;
      const [small, large] = one.face.area <= other.face.area ? [one, other] : [other, one];
      const overlap = touchingShare(small, large, tolerance);
      if (overlap > 0) {
        const ordered = one.face.meshIndex < other.face.meshIndex ? [one, other] : [other, one];
        found.push({ first: ordered[0]!.face.faceId, second: ordered[1]!.face.faceId, overlap });
      }
    }
  }
  return found.sort((left, right) => right.overlap - left.overlap);
}

function geometryOf(face: StepFaceRecord, mesh: StepFaceRegistry["meshes"][number]): FaceGeometry {
  const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const triangles: number[] = [];
  const normals: number[] = [];
  const areas: number[] = [];
  for (let triangle = face.triangleRange[0]; triangle <= face.triangleRange[1]; triangle += 1) {
    const corners = [0, 1, 2].flatMap((corner) => {
      const node = mesh.indices[triangle * 3 + corner]!;
      return [mesh.positions[node * 3]!, mesh.positions[node * 3 + 1]!, mesh.positions[node * 3 + 2]!];
    });
    const normal = cross(edge(corners, 1), edge(corners, 2));
    const length = Math.hypot(...normal);
    if (!(length > 0)) continue;
    triangles.push(...corners);
    normals.push(normal[0] / length, normal[1] / length, normal[2] / length);
    areas.push(length / 2);
    corners.forEach((value, index) => {
      box.min[index % 3] = Math.min(box.min[index % 3]!, value);
      box.max[index % 3] = Math.max(box.max[index % 3]!, value);
    });
  }
  return {
    face, triangles: Float64Array.from(triangles), normals: Float64Array.from(normals), areas: Float64Array.from(areas), box,
    size: Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2])
  };
}

/** Share of evenly spread points of one face that lie on the other. */
function touchingShare(small: FaceGeometry, large: FaceGeometry, tolerance: number): number {
  const total = small.areas.reduce((sum, area) => sum + area, 0);
  let touching = 0;
  let passed = 0;
  let sample = 0;
  small.areas.forEach((area, triangle) => {
    passed += area;
    for (; sample < SAMPLES && (sample + 0.5) * total <= passed * SAMPLES; sample += 1) {
      const point = pointInTriangle(small.triangles, triangle, sample);
      const normal = small.normals.subarray(triangle * 3, triangle * 3 + 3);
      if (liesOn(large, point, normal, tolerance)) touching += 1;
    }
  });
  return touching / SAMPLES;
}

/** A point of a triangle from a low-discrepancy sequence, so the points spread evenly. */
function pointInTriangle(triangles: Float64Array, triangle: number, sample: number): Vec3 {
  let u = (0.5 + sample * 0.7548776662466927) % 1;
  let v = (0.5 + sample * 0.5698402909980532) % 1;
  if (u + v > 1) [u, v] = [1 - u, 1 - v];
  const at = (axis: number) => {
    const [a, b, c] = [0, 3, 6].map((corner) => triangles[triangle * 9 + corner + axis]!) as Vec3;
    return a + u * (b - a) + v * (c - a);
  };
  return [at(0), at(1), at(2)];
}

function liesOn(face: FaceGeometry, point: Vec3, normal: ArrayLike<number>, tolerance: number): boolean {
  for (let triangle = 0; triangle < face.areas.length; triangle += 1) {
    const n: Vec3 = [face.normals[triangle * 3]!, face.normals[triangle * 3 + 1]!, face.normals[triangle * 3 + 2]!];
    if (n[0] * normal[0]! + n[1] * normal[1]! + n[2] * normal[2]! > FACING) continue;
    const a = triangle * 9;
    const offset: Vec3 = [point[0] - face.triangles[a]!, point[1] - face.triangles[a + 1]!, point[2] - face.triangles[a + 2]!];
    if (Math.abs(dot(offset, n)) <= tolerance && insideEdges(face.triangles.subarray(a, a + 9), point, n)) return true;
  }
  return false;
}

/** Whether a point, seen along the normal, is inside the triangle. Its rim does not count, so faces that only share an edge do not touch. */
function insideEdges(corners: ArrayLike<number>, point: Vec3, normal: Vec3): boolean {
  return [0, 3, 6].every((from, index) => {
    const to = [3, 6, 0][index]!;
    const side: Vec3 = [corners[to]! - corners[from]!, corners[to + 1]! - corners[from + 1]!, corners[to + 2]! - corners[from + 2]!];
    const offset: Vec3 = [point[0] - corners[from]!, point[1] - corners[from + 1]!, point[2] - corners[from + 2]!];
    return dot(cross(side, offset), normal) >= 0;
  });
}

function boxesMeet(left: Box, right: Box, tolerance: number): boolean {
  return [0, 1, 2].every((axis) => left.min[axis]! <= right.max[axis]! + tolerance && right.min[axis]! <= left.max[axis]! + tolerance);
}

function edge(corners: readonly number[], corner: 1 | 2): Vec3 {
  return [corners[corner * 3]! - corners[0]!, corners[corner * 3 + 1]! - corners[1]!, corners[corner * 3 + 2]! - corners[2]!];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
