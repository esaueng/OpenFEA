import { displayDirectionToSolverFrame, displayModelUsesUprightSolverFrame, displayPointToSolverFrame } from "@openfea/core-adapter";
import type { DisplayFace, DisplayModel } from "@openfea/schema";
import { pointOnAxis } from "./bearingFaces";
import { stepBodyShapeForMesh, type StepFaceRegistry } from "./stepFaces";
import { findTouchingFaces, type TouchingFaces } from "./touchingFaces";

export type Vec3 = [number, number, number];
type Triangle = [Vec3, Vec3, Vec3];

/**
 * What a rule about supports and loads needs to know of a face. Points are in
 * the units of the view and turned to the global axes, areas in mm².
 */
export interface FaceShape {
  id: string;
  /** Index of the body in the STEP file; 0 for a sample. */
  body: number;
  area: number;
  centroid: Vec3;
  /** Corners that reach as far as the face does. */
  points: Vec3[];
  /** The true normal at each of these points. Absent on a face that is neither flat nor round. */
  normals?: Vec3[];
  round?: {
    axis: Vec3;
    center: Vec3;
    radius: number;
    isHole: boolean;
    /** A coarse mesh may go around it in so few facets that they do not have its shape. */
    isSmall: boolean;
    /** The face ends in circles around the axis, and at the sides in lines along it. */
    hasFlatEnds: boolean;
  };
  /** Its area over its longest reach, in the units of the points. */
  width: number;
  /** Sum of the normals over the area, and that of their moments about the origin. */
  normalSum: Vec3;
  normalMoment: Vec3;
  facets: Array<{ normal: Vec3; area: number }>;
}

export interface BodyShape {
  min: Vec3;
  max: Vec3;
  /** Absent for a sample, whose faces do not say. */
  volume?: { mm3: number; centroid: Vec3 };
}

export interface PartShape {
  bodies: ReadonlyMap<number, BodyShape>;
  /** The id by which the view knows a body. A sample has none. */
  bodyId: (body: number) => string | undefined;
  /** Undefined for a face that the part does not have. */
  face: (id: string) => FaceShape | undefined;
  /** Whether two faces share an edge or a corner, or a corner of one is on the other. The faces of a sample do not say where they end. */
  meet: (one: string, other: string) => boolean;
  /** Pairs of faces where bodies lie on each other. */
  touching: () => readonly TouchingFaces[];
  toGlobal: (displayVector: Vec3) => Vec3;
  toDisplay: (globalVector: Vec3) => Vec3;
}

export function isFlat({ normals, round }: FaceShape): boolean {
  return Boolean(normals) && !round;
}

const shapes = new WeakMap<object, PartShape>();

/** The faces and bodies of a part, worked out once for each geometry. Null while they are not known. */
export function partShape(displayModel: DisplayModel, registry: StepFaceRegistry | null): PartShape | null {
  const source = displayModel.nativeCad ? registry : displayModel;
  if (!source) return null;
  let shape = shapes.get(source);
  if (!shape) {
    const made = displayModel.nativeCad ? shapeOfStep(registry!) : shapeOfSample(displayModel);
    if (!made) return null;
    shapes.set(source, (shape = made));
  }
  return shape;
}

function shapeOfStep(registry: StepFaceRegistry): PartShape {
  const { scale, offset } = registry.normalization;
  const inView = (point: Vec3) => point.map((value, axis) => value * scale + offset[axis]!) as Vec3;
  const displayFaces = new Map(registry.displayFaces.map((face) => [face.id, face]));
  let touching: TouchingFaces[] | undefined;
  const cornersOf = remembered((id): { body: number; corners: Map<string, Vec3> } | undefined => {
    const record = registry.faces.find(({ faceId }) => faceId === id);
    if (!record) return undefined;
    const { positions, indices } = registry.meshes[record.meshIndex]!;
    const first = record.triangleRange[0] * 3;
    return {
      body: record.meshIndex,
      corners: new Map(Array.from({ length: record.triangleCount * 3 }, (_value, index) => {
        const vertex = indices[first + index]! * 3;
        const point: Vec3 = [positions[vertex]!, positions[vertex + 1]!, positions[vertex + 2]!];
        return [point.join(" "), point];
      }))
    };
  });
  /** Whether a corner of one face is on the other, which is of another body. */
  const reaches = (id: string, other: string): boolean => {
    const record = registry.faces.find(({ faceId }) => faceId === other)!;
    const { positions, indices } = registry.meshes[record.meshIndex]!;
    const near = NO_GAP * Math.hypot(...minus(registry.bounds.max, registry.bounds.min));
    const at = (index: number): Vec3 => { const vertex = indices[index]! * 3; return [positions[vertex]!, positions[vertex + 1]!, positions[vertex + 2]!]; };
    const corners = [...cornersOf(id)!.corners.values()];
    return Array.from({ length: record.triangleCount }, (_value, index) => (record.triangleRange[0] + index) * 3)
      .some((first) => { const triangle = [at(first), at(first + 1), at(first + 2)] as const; return corners.some((corner) => distanceToTriangle(corner, triangle) <= near); });
  };
  return {
    bodies: new Map(registry.meshes.flatMap((mesh, index) => {
      const body = mesh.positions.length < 9 ? null : stepBodyShapeForMesh(registry, index);
      if (!body) return [];
      const { min, max, volume, centroid } = body;
      return [[index, { min: inView(min), max: inView(max), ...(volume !== undefined && centroid ? { volume: { mm3: volume, centroid: inView(centroid) } } : {}) }]];
    })),
    face: remembered((id) => {
      const record = registry.faces.find(({ faceId }) => faceId === id);
      const face = displayFaces.get(id);
      if (!record || !face) return undefined;
      const { positions, indices } = registry.meshes[record.meshIndex]!;
      const triangles = Array.from({ length: record.triangleCount }, (_value, index) => [0, 1, 2].map((corner) => {
        const vertex = indices[(record.triangleRange[0] + index) * 3 + corner]! * 3;
        return inView([positions[vertex]!, positions[vertex + 1]!, positions[vertex + 2]!]);
      }) as Triangle);
      return shapeOfFace(face, record.meshIndex, triangles, scale ** -2, scale * Math.hypot(...minus(registry.bounds.max, registry.bounds.min)));
    }),
    bodyId: (body) => `step-object-${body + 1}`,
    meet: (one, other) => {
      const [first, second] = [cornersOf(one), cornersOf(other)];
      if (!first || !second) return false;
      // The triangles of neighbours end in the same points along their common edge.
      if ([...first.corners.keys()].some((corner) => second.corners.has(corner))) return true;
      return first.body !== second.body && (reaches(one, other) || reaches(other, one));
    },
    touching: () => (touching ??= findTouchingFaces(registry)),
    toGlobal: (vector) => vector,
    toDisplay: (vector) => vector
  };
}

/** A sample stores no triangles: its flat faces count as squares, its round ones as whole cylinders. */
function shapeOfSample(displayModel: DisplayModel): PartShape | null {
  if (!displayModelUsesUprightSolverFrame(displayModel)) return null;
  const [origin, unit] = [displayPointToSolverFrame([0, 0, 0], displayModel), displayPointToSolverFrame([1, 0, 0], displayModel)];
  if (!origin || !unit || !displayModel.dimensions) return null;
  const mmPerUnit = 1000 * Math.hypot(...minus(unit, origin));
  const toGlobal = (vector: Vec3) => displayDirectionToSolverFrame(vector, displayModel);
  // A payload is drawn on its beam, with the face in the middle of it; the mesh ends at the top of the beam.
  const top = (displayModel.dimensions.y - 1000 * origin[2]) / mmPerUnit;
  const onMesh = ([x, y, z]: Vec3): Vec3 => [x, y, Math.min(z, top)];
  const faces = new Map(displayModel.faces.map((face) => [face.id, {
    ...face,
    center: onMesh(toGlobal(face.center)),
    normal: toGlobal(face.normal),
    ...(face.surfaceAxis ? { surfaceAxis: toGlobal(face.surfaceAxis) } : {})
  }]));
  const corners = [...faces.values()].flatMap((face) => trianglesOfSampleFace(face, mmPerUnit)).flat();
  if (!corners.length) return null;
  const extreme = (pick: (...values: number[]) => number) => [0, 1, 2].map((axis) => corners.reduce((best, point) => pick(best, point[axis]!), corners[0]![axis]!)) as Vec3;
  const [min, max] = [extreme(Math.min), extreme(Math.max)];
  return {
    bodies: new Map([[0, { min, max }]]),
    face: remembered((id) => {
      const face = faces.get(id);
      const triangles = face ? trianglesOfSampleFace(face, mmPerUnit) : [];
      return face && triangles.length ? shapeOfFace(face, 0, triangles, mmPerUnit ** 2, Math.hypot(...minus(max, min))) : undefined;
    }),
    bodyId: () => undefined,
    meet: (one, other) => one === other && faces.has(one),
    touching: () => [],
    toGlobal,
    toDisplay: ([x, y, z]) => [x, z, -y]
  };
}

const SAMPLE_SIDES = 24;

function trianglesOfSampleFace({ area, center, normal, surfaceType, surfaceAxis, surfaceRadius, surfaceLength }: DisplayFace, mmPerUnit: number): Triangle[] {
  const at = (...steps: Array<readonly [Vec3, number]>) => steps.reduce((point, [direction, length]) => minus(point, direction, -length), center);
  if (surfaceType === "cylindrical") {
    if (!surfaceAxis || !surfaceRadius || !surfaceLength) return [];
    const [first, second] = across(surfaceAxis);
    const rim = (side: number, end: number) => {
      const angle = (2 * Math.PI * side) / SAMPLE_SIDES;
      return at([first, surfaceRadius * Math.cos(angle)], [second, surfaceRadius * Math.sin(angle)], [surfaceAxis, end * surfaceLength / 2]);
    };
    return Array.from({ length: SAMPLE_SIDES }, (_value, side): Triangle[] => [
      [rim(side, -1), rim(side + 1, 1), rim(side + 1, -1)],
      [rim(side, -1), rim(side, 1), rim(side + 1, 1)]
    ]).flat();
  }
  if (surfaceType !== "planar" || !area) return [];
  const [first, second] = across(normal);
  const half = Math.sqrt(area) / mmPerUnit / 2;
  const corner = (u: number, v: number) => at([first, u * half], [second, v * half]);
  return [[corner(-1, -1), corner(1, -1), corner(1, 1)], [corner(-1, -1), corner(1, 1), corner(-1, 1)]];
}

/** Faces of two bodies closer than this share of the part touch. */
const NO_GAP = 1e-7;

function distanceToTriangle(point: Vec3, [a, b, c]: readonly [Vec3, Vec3, Vec3]): number {
  const normal = cross(minus(b, a), minus(c, a));
  const size = Math.sqrt(dot(normal, normal));
  if (!(size > 0)) return Infinity;
  const isInside = ([[a, b], [b, c], [c, a]] as const).every(([start, end]) => dot(cross(minus(end, start), minus(point, start)), normal) >= 0);
  if (isInside) return Math.abs(dot(minus(point, a), normal)) / size;
  return Math.min(...([[a, b], [b, c], [c, a]] as const).map(([start, end]) => {
    const [side, arm] = [minus(end, start), minus(point, start)];
    const share = Math.min(1, Math.max(0, dot(arm, side) / (dot(side, side) || 1)));
    return Math.hypot(...minus(arm, side, share));
  }));
}

/** Directions in which the corners of a face are looked for. */
const REACHES: readonly Vec3[] = [1, -1].flatMap((sign) => [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1], [1, 1, -1], [1, -1, 1], [-1, 1, 1]].map((direction) => direction.map((value) => sign * value) as Vec3));

/** Radius, relative to the diagonal of the part, that the coarsest elements still go around in eight. */
const ROUND_ENOUGH = 0.025;

function shapeOfFace(face: DisplayFace, body: number, triangles: readonly Triangle[], mm2PerUnit: number, diagonal: number): FaceShape {
  const farthest = REACHES.map(() => ({ reach: -Infinity, point: triangles[0]![0] }));
  const [centroid, normalSum, normalMoment]: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const facets: FaceShape["facets"] = [];
  let area = 0;
  for (const triangle of triangles) {
    const [a, b, c] = triangle;
    const twice = cross(minus(b, a), minus(c, a));
    const size = Math.sqrt(dot(twice, twice)) / 2 * mm2PerUnit;
    if (!(size > 0)) continue;
    const middle = [0, 1, 2].map((axis) => (a[axis]! + b[axis]! + c[axis]!) / 3) as Vec3;
    const normal = unit(twice);
    const moment = cross(middle, normal);
    area += size;
    for (let axis = 0; axis < 3; axis += 1) {
      centroid[axis]! += size * middle[axis]!;
      normalSum[axis]! += size * normal[axis]!;
      normalMoment[axis]! += size * moment[axis]!;
    }
    // Every facet of a flat face looks the same way.
    if (face.surfaceType !== "planar" || !facets.length) facets.push({ normal, area: size });
    for (const point of triangle) for (let index = 0; index < REACHES.length; index += 1) {
      const reach = dot(point, REACHES[index]!);
      if (reach > farthest[index]!.reach + 1e-9) farthest[index] = { reach, point };
    }
  }
  const points = farthest.map(({ point }) => point).filter((point, index, all) => all.findIndex((other) => Math.hypot(...minus(point, other)) < 1e-9) === index);
  const axis = face.surfaceType === "planar" ? undefined : face.surfaceAxis;
  const center = axis && pointOnAxis(face, axis);
  const round = axis && center
    ? {
      axis, center, radius: face.surfaceRadius!, isHole: Boolean(face.interiorSurface), isSmall: face.surfaceRadius! < ROUND_ENOUGH * diagonal,
      hasFlatEnds: hasFlatEnds(triangles, axis)
    }
    : undefined;
  return {
    id: face.id,
    body,
    area,
    centroid: centroid.map((sum) => sum / area) as Vec3,
    points,
    width: area / mm2PerUnit / Math.max(...points.flatMap((one) => points.map((other) => Math.hypot(...minus(one, other))))),
    ...(round ? { round, normals: points.map((point) => { const arm = minus(point, round.center); return unit(minus(arm, round.axis, dot(arm, round.axis))); }) } : {}),
    ...(face.surfaceType === "planar" ? { normals: points.map(() => unit(normalSum)) } : {}),
    normalSum,
    normalMoment,
    facets
  };
}

/** Whether each edge on the rim of a round face lies at its ends or runs along the axis. Corners inside the face say nothing about that. */
function hasFlatEnds(triangles: readonly Triangle[], axis: Vec3): boolean {
  let [start, end] = [Infinity, -Infinity];
  for (const triangle of triangles) for (const point of triangle) {
    const at = dot(point, axis);
    if (at < start) start = at;
    if (at > end) end = at;
  }
  const near = 1e-6 * (end - start);
  const isAtEnd = (point: Vec3) => { const at = dot(point, axis); return Math.min(at - start, end - at) < near; };
  // The edges that are neither. One inside the face belongs to two triangles.
  const open = new Set<string>();
  for (const triangle of triangles) for (const [from, to] of [[0, 1], [1, 2], [2, 0]] as const) {
    const [one, other] = [triangle[from], triangle[to]];
    if (isAtEnd(one) && isAtEnd(other)) continue;
    const edge = minus(other, one);
    if (Math.hypot(...minus(edge, axis, dot(edge, axis))) < near) continue;
    const key = [one, other].map(String).sort().join(";");
    if (!open.delete(key)) open.add(key);
  }
  return open.size === 0;
}

function remembered<T>(make: (id: string) => T): (id: string) => T {
  const made = new Map<string, T>();
  return (id) => {
    if (!made.has(id)) made.set(id, make(id));
    return made.get(id)!;
  };
}

/** Two directions at right angles to this one and to each other. */
export function across(direction: Vec3): [Vec3, Vec3] {
  const other: Vec3 = Math.abs(direction[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0];
  const first = unit(cross(direction, other));
  return [first, cross(unit(direction), first)];
}

export function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

export function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

/** `left`, less `share` times `right`. */
export function minus(left: Vec3, right: Vec3, share = 1): Vec3 {
  return [left[0] - share * right[0], left[1] - share * right[1], left[2] - share * right[2]];
}

export function unit(vector: Vec3): Vec3 {
  const length = Math.sqrt(dot(vector, vector));
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}
