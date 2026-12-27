import type { RigidPart } from "@openfea/core";
import type { Study } from "@openfea/schema";
import { selectionFaceIds } from "./namedSelections";
import { cross, dot, isFlat, minus, type FaceShape, type PartShape, type Vec3 } from "./partShape";
import type { StepFaceRegistry } from "./stepFaces";
import { planStepStructuralBodies, type StepStructuralBodyPlan } from "./stepStructuralBodies";

/** Bodies that the mesh makes one, and how the others are joined. */
export interface Assembly {
  /** The file's bodies in each. */
  bodies: number[][];
  /** The one that a body of the file belongs to; undefined for one that is not meshed. */
  indexOf: (body: number) => number | undefined;
  parts: RigidPart[];
  joints: Joint[];
  isJoined: boolean;
  /** Without the faces inside a body. */
  shape: PartShape;
  plan: StepStructuralBodyPlan | null;
}

export interface Joint {
  /** The smaller face of the two. */
  face: FaceShape;
  parts: readonly [number, number];
  holdsSliding: boolean;
  /** Faces that are curved, but not all on one cylinder: the solver has only the facets of its mesh to go by. */
  isUneven: boolean;
  /** So small that its facets in the mesh may be the sides of a bar, which stops a turn. */
  isSmall: boolean;
  /** The solver works out whether these faces stay together. */
  mayOpen: boolean;
}

/** The work grows with the cube of their number. A larger assembly is left to the solver. */
const MAX_BODIES = 20;
/**
 * Width of the area where faces touch, relative to a body, that is enough for
 * the mesh to keep them from tilting. Nodes on both rims of a face that is
 * covered see more of it than those of a larger one do.
 */
const WIDE_ENOUGH = 0.03;
const WIDE_ENOUGH_COVERED = 0.005;
/** A gap up to this share of a body does not stop the mesher from joining it. */
const NO_GAP = 1e-8;

/** Two faces that lie on each other. */
interface Meeting {
  faces: readonly [FaceShape, FaceShape];
  /** Share of the smaller one. */
  overlap: number;
}

/** Null when the part does not say what the mesh will join. */
export function assemblyOf(study: Study, shape: PartShape, registry: StepFaceRegistry | null): Assembly | null {
  const all = [...shape.bodies.keys()];
  const plan = registry && all.length > 1 ? planStepStructuralBodies(study, registry) : null;
  const meshed = plan?.structuralMeshIndices ?? all;
  if (meshed.length > MAX_BODIES) return null;
  const leader = new Map(meshed.map((body) => [body, body]));
  const leaderOf = (body: number): number => (leader.get(body) === body ? body : leaderOf(leader.get(body)!));
  const join = (one: number, other: number) => leader.set(leaderOf(one), leaderOf(other));

  const connections = [];
  for (const connection of study.contacts) {
    const [sources, targets] = [connection.source, connection.target].map((ref) => selectionFaceIds(study, ref).map(shape.face));
    if (!sources?.[0] || !targets?.[0] || [...sources, ...targets].some((face) => !face)) return null;
    connections.push({ connection, sources: sources as FaceShape[], targets: targets as FaceShape[] });
  }
  const meetings = meshed.length > 1
    ? shape.touching().map(({ first, second, overlap }): Meeting => ({ faces: [shape.face(first)!, shape.face(second)!], overlap })).filter(({ faces }) => faces.every(({ body }) => leader.has(body)))
    : [];
  const meet = (sources: readonly FaceShape[], targets: readonly FaceShape[]) =>
    meetings.filter(({ faces: [one, other] }) => (sources.includes(one) && targets.includes(other)) || (sources.includes(other) && targets.includes(one)));
  const mergeOver = (some: readonly Meeting[]) => {
    for (const meeting of some) {
      const [one, other] = meeting.faces.map(({ body }) => body) as [number, number];
      const radius = Math.max(partOf(shape, [one]).radius, partOf(shape, [other]).radius);
      if (isWide(meeting, radius) && gapOf(meeting) < NO_GAP * radius) join(one, other);
    }
  };

  for (const { connection, sources, targets } of connections) {
    if (connection.type !== "fuse") continue;
    mergeOver(meet(sources, targets));
    if (leaderOf(sources[0]!.body) !== leaderOf(targets[0]!.body)) return null;
  }
  // Without connections, the mesher makes one body of those that touch.
  if (meshed.length > 1 && !connections.length) {
    mergeOver(meetings);
    const areApart = (one: number, other: number) => leaderOf(one) !== leaderOf(other);
    if (meetings.some(({ faces: [one, other] }) => areApart(one.body, other.body))) return null;
    if (meshed.some((one, index) => meshed.slice(index + 1).some((other) => areApart(one, other) && boxesMeet(shape.bodies.get(one)!, shape.bodies.get(other)!)))) return null;
  }

  const leaders = meshed.filter((body) => leaderOf(body) === body);
  const indexOf = (body: number) => (leader.has(body) ? leaders.indexOf(leaderOf(body)) : undefined);
  const bodies = leaders.map((body) => meshed.filter((other) => leaderOf(other) === body));
  const parts = bodies.map((some) => partOf(shape, some));
  // Where bodies became one, their faces are gone, or only partly there.
  const covered = new Set(meetings.flatMap(({ faces }) => (indexOf(faces[0].body) === indexOf(faces[1].body) ? faces : [])));

  const joints: Joint[] = [];
  let isJoined = true;
  for (const { connection, sources, targets } of connections) {
    if (connection.type === "fuse") continue;
    if ([...sources, ...targets].some((face) => covered.has(face))) return null;
    // Within the one body of a part it changes nothing.
    if (bodies.length === 1) continue;
    const ends: [number, number] = [indexOf(sources[0]!.body)!, indexOf(targets[0]!.body)!];
    if (ends[0] === ends[1] || sources.some(({ body }) => indexOf(body) !== ends[0]) || targets.some(({ body }) => indexOf(body) !== ends[1])) {
      isJoined = false;
      continue;
    }
    const pairs = meet(sources, targets);
    const radius = Math.max(parts[ends[0]]!.radius, parts[ends[1]]!.radius);
    // The solver may still find the faces of a loose pin, or not.
    if (!pairs.length || !pairs.every((pair) => isWide(pair, radius))) return null;
    // It also joins faces across a gap, which matters where these hold other directions.
    if (connection.type === "contact" && ![sources, targets].every((side) => side.every((face) => facesTheSameWay(face, side[0]!) && pairs.some(({ faces }) => faces.includes(face))))) return null;
    const mayOpen = study.type === "static_stress" && connection.type === "contact" && connection.separation === true;
    const isUneven = [...sources, ...targets].some((face) => !isFlat(face)) && !areOnOneAxis([...sources, ...targets]);
    const holdsSliding = connection.type === "tie" || (mayOpen && Boolean(connection.frictionCoefficient));
    for (const { faces } of pairs) joints.push({ face: smallerOf(faces), parts: ends, holdsSliding, isUneven, isSmall: faces.some(({ round }) => round?.isSmall), mayOpen });
  }
  const reached = new Set([0]);
  for (let count = 0; count < reached.size;) {
    count = reached.size;
    for (const { parts: ends } of joints) if (ends.some((end) => reached.has(end))) ends.forEach((end) => reached.add(end));
  }
  const face = (id: string) => [shape.face(id)].find((found) => found && !covered.has(found));
  return { bodies, indexOf, parts, joints, isJoined: isJoined && reached.size === leaders.length, shape: { ...shape, face }, plan };
}

function partOf({ bodies }: PartShape, some: readonly number[]): RigidPart {
  const boxes = some.map((body) => bodies.get(body)!);
  const [min, max] = [Math.min, Math.max].map((pick, end) => [0, 1, 2].map((axis) => pick(...boxes.map((box) => [box.min, box.max][end]![axis]!))) as Vec3) as [Vec3, Vec3];
  return { center: [0, 1, 2].map((axis) => (min[axis]! + max[axis]!) / 2), radius: Math.hypot(...minus(max, min)) / 4 };
}

/** Whether faces meet over an area, and not just along a line: flat on flat, round in a hole, or of a shape that the faces do not tell. */
function isWide({ faces, overlap }: Meeting, radius: number): boolean {
  const [one, other] = faces;
  if (isFlat(one) !== isFlat(other) || Boolean(one.round) !== Boolean(other.round) || (one.round && one.round.isHole === other.round!.isHole)) return false;
  return overlap * smallerOf(faces).width > (overlap > 0.95 ? WIDE_ENOUGH_COVERED : WIDE_ENOUGH) * radius;
}

/** Infinite where the faces do not say. */
function gapOf({ faces: [one, other] }: Meeting): number {
  if (one.round && other.round) return Math.abs(one.round.radius - other.round.radius);
  return isFlat(one) && isFlat(other) ? Math.abs(dot(minus(one.points[0]!, other.points[0]!), other.normals![0]!)) : Infinity;
}

function facesTheSameWay(one: FaceShape, other: FaceShape): boolean {
  if (one === other) return true;
  const [first, second] = [one, other].map((face) => face.round?.axis ?? face.normals?.[0]);
  return Boolean(one.round) === Boolean(other.round) && Boolean(first && second) && Math.hypot(...cross(first!, second!)) < 1e-6;
}

function areOnOneAxis(faces: readonly FaceShape[]): boolean {
  const first = faces[0]!.round;
  return Boolean(first) && faces.every(({ round }) => {
    if (!round) return false;
    const between = minus(round.center, first!.center);
    return Math.hypot(...cross(round.axis, first!.axis)) < 1e-5 && Math.hypot(...minus(between, first!.axis, dot(between, first!.axis))) < 5e-4 * first!.radius;
  });
}

function smallerOf([one, other]: readonly [FaceShape, FaceShape]): FaceShape {
  return one.area <= other.area ? one : other;
}

function boxesMeet(one: { min: Vec3; max: Vec3 }, other: { min: Vec3; max: Vec3 }): boolean {
  return one.min.every((value, axis) => value <= other.max[axis]! && other.min[axis]! <= one.max[axis]!);
}
