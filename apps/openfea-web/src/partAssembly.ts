import type { RigidPart } from "@openfea/core";
import type { Study } from "@openfea/schema";
import { selectionFaceIds } from "./namedSelections";
import { isFlat, minus, type FaceShape, type PartShape, type Vec3 } from "./partShape";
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
  isRound: boolean;
  /** The solver works out whether these faces stay together. */
  mayOpen: boolean;
}

/** The work grows with the cube of their number. A larger assembly is left to the solver. */
const MAX_BODIES = 20;

/** Null when the part does not say what the mesh will join. */
export function assemblyOf(study: Study, shape: PartShape, registry: StepFaceRegistry | null): Assembly | null {
  const all = [...shape.bodies.keys()];
  const plan = registry && all.length > 1 ? planStepStructuralBodies(study, registry) : null;
  const meshed = plan?.structuralMeshIndices ?? all;
  const leader = new Map(meshed.map((body) => [body, body]));
  const leaderOf = (body: number): number => (leader.get(body) === body ? body : leaderOf(leader.get(body)!));
  const join = (one: number, other: number) => leader.set(leaderOf(one), leaderOf(other));

  const connections = [];
  for (const connection of study.contacts) {
    const [sources, targets] = [connection.source, connection.target].map((ref) => selectionFaceIds(study, ref).map(shape.face));
    if (!sources?.[0] || !targets?.[0] || [...sources, ...targets].some((face) => !face)) return null;
    connections.push({ connection, sources: sources as FaceShape[], targets: targets as FaceShape[] });
  }
  const touching = meshed.length > 1 ? shape.touching().map((pair) => pair.map((id) => shape.face(id)!) as [FaceShape, FaceShape]) : [];
  const touch = (sources: readonly FaceShape[], targets: readonly FaceShape[]) =>
    touching.filter(([one, other]) => (sources.includes(one) && targets.includes(other)) || (sources.includes(other) && targets.includes(one)));

  for (const { connection, sources, targets } of connections) {
    if (connection.type !== "fuse") continue;
    if (!touch(sources, targets).length) return null;
    join(sources[0]!.body, targets[0]!.body);
  }
  // Without connections, the mesher makes one body of those that touch.
  if (meshed.length > 1 && !connections.length) {
    for (const [one, other] of touching) if (leader.has(one.body) && leader.has(other.body)) join(one.body, other.body);
    const boxes = meshed.map((body) => ({ body: leaderOf(body), ...shape.bodies.get(body)! }));
    if (boxes.some((one, index) => boxes.slice(index + 1).some((other) => one.body !== other.body && boxesMeet(one, other)))) return null;
  }

  const leaders = meshed.filter((body) => leaderOf(body) === body);
  if (leaders.length > MAX_BODIES) return null;
  const indexOf = (body: number) => (leader.has(body) ? leaders.indexOf(leaderOf(body)) : undefined);
  const bodies = leaders.map((body) => meshed.filter((other) => leaderOf(other) === body));
  const parts = bodies.map((some): RigidPart => {
    const boxes = some.map((body) => shape.bodies.get(body)!);
    const [min, max] = [Math.min, Math.max].map((pick, end) => [0, 1, 2].map((axis) => pick(...boxes.map((box) => [box.min, box.max][end]![axis]!))) as Vec3) as [Vec3, Vec3];
    return { center: [0, 1, 2].map((axis) => (min[axis]! + max[axis]!) / 2), radius: Math.hypot(...minus(max, min)) / 4 };
  });

  const joints: Joint[] = [];
  let isJoined = true;
  for (const { connection, sources, targets } of connections) {
    if (connection.type === "fuse") continue;
    const ends: [number, number] = [indexOf(sources[0]!.body)!, indexOf(targets[0]!.body)!];
    if (ends[0] === ends[1] || sources.some(({ body }) => indexOf(body) !== ends[0]) || targets.some(({ body }) => indexOf(body) !== ends[1])) {
      isJoined = false;
      continue;
    }
    const pairs = touch(sources, targets);
    // The solver may still find the faces of a loose pin, or not.
    if (!pairs.length) return null;
    const mayOpen = study.type === "static_stress" && connection.type === "contact" && connection.separation === true;
    const holdsSliding = connection.type === "tie" || (mayOpen && Boolean(connection.frictionCoefficient));
    for (const pair of pairs) joints.push({ face: smallerOf(pair), parts: ends, holdsSliding, isRound: !pair.every(isFlat), mayOpen });
  }
  const reached = new Set([0]);
  for (let count = 0; count < reached.size;) {
    count = reached.size;
    for (const { parts: ends } of joints) if (ends.some((end) => reached.has(end))) ends.forEach((end) => reached.add(end));
  }
  // Where bodies became one, their faces are gone, or only partly there.
  const covered = new Set(touching.filter(([one, other]) => leader.has(one.body) && indexOf(one.body) === indexOf(other.body)).flat());
  const face = (id: string) => [shape.face(id)].find((found) => found && !covered.has(found));
  return { bodies, indexOf, parts, joints, isJoined: isJoined && reached.size === leaders.length, shape: { ...shape, face }, plan };
}

function smallerOf([one, other]: readonly [FaceShape, FaceShape]): FaceShape {
  return one.area <= other.area ? one : other;
}

function boxesMeet(one: { min: Vec3; max: Vec3 }, other: { min: Vec3; max: Vec3 }): boolean {
  return one.min.every((value, axis) => value <= other.max[axis]! && other.min[axis]! <= one.max[axis]!);
}
