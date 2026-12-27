import { facetQuadrature, RigidResistance, type BearingCylinder, type NormalizedOpenFEAModel, type RigidPart, type RigidTerm } from "@openfea/core";
import { radialAt, type CadFace, type CadFaces } from "./cad-faces";
import type { ContactPoints } from "./contact-geometry";
import { activeElasticSupports } from "./elastic-support";
import type { CpuSolverError } from "./types";
import { along, dot as dotOf, subtract, unit, type Vec3 } from "./vectors";

/**
 * Rigid motion of whole parts that no support, tie or contact resists, such as
 * a pin that can slide along its bore.
 *
 * The matrix cannot be trusted to show it. The facets of a bore are not an
 * exact cylinder, so they brake the pin a little. Solved like that, a small
 * push along the bore moves the pin by metres. Here the shape of the joints
 * decides instead: the cylinder that the corners of the facets are on, and on
 * other curved faces the facets, with their error as the tolerance.
 *
 * A free motion the load does not drive is held at one unknown, which adds no
 * force and changes no stress.
 */
export type FreeMotion = {
  /** Displacement of every unknown, at most 1. */
  displacement: Float64Array;
  /** How well the motion is known, relative to its size. */
  tolerance: number;
  /** Body of each node, -1 for a node of none. */
  partOf: Int32Array;
  /** The motion of a body at a point of it. */
  at: (part: number, point: ArrayLike<number>) => Vec3;
  /** How much a body turns. */
  turn: (part: number) => number;
  /** Unknown that holds the motion while the model is solved. */
  heldDof: number;
};

export type Joint = {
  points: ContactPoints;
  /** Whether a pair also resists sliding, as ties and friction do. */
  holdsSliding: (pair: number) => boolean;
};

export const FREE_MOTION_WARNING = "The supports and contacts leave something free to move. The load does not push it that way, " +
  "so stresses are valid, but displacements are only relative.";

export const FREE_MOTION_ERROR: CpuSolverError = {
  code: "singular-system",
  message: "The supports leave something free to move under this load, so the run has no single answer."
};

/** Motion at a support, relative to the largest motion of the part, below which the support does not resist it. */
const SUPPORT_TOLERANCE = 1e-4;
/** A body that moves less than this share of the most stays where it is: a loose pin does not move the block that is held. */
const AT_REST = 1e-3;
/** Two round faces on one axis, relative to their radius. */
const SAME_AXIS = 1e-3;
/** The most the error of coarse facets may excuse. */
const LARGEST_TOLERANCE = 0.01;
/** Six unknowns per part; beyond this the search would cost more than the solve. */
const MAX_PARTS = 200;

export function findFreeMotions(
  model: NormalizedOpenFEAModel,
  constraints: Map<number, number>,
  boundaryConditionNames: readonly string[],
  joints: readonly Joint[],
  faces: CadFaces
): FreeMotion[] {
  const coordinates = model.nodes.coordinates;
  const { partOf, parts } = findParts(model);
  if (parts.length > MAX_PARTS) return [];
  const resistance = new RigidResistance(parts);
  const supportWeight = 1 / SUPPORT_TOLERANCE ** 2;
  for (const dof of constraints.keys()) {
    const node = Math.floor(dof / 3);
    if (partOf[node] >= 0) resistance.resist([{ part: partOf[node], point: positionOf(coordinates, node), factor: 1 }], AXES[dof % 3], supportWeight);
  }
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (supports.length) {
    const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
    const surfaces = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
    for (const support of supports) {
      const slides = !(support.tangentialStiffness > 0);
      for (const id of surfaces.get(support.surfaceSet)?.facets ?? []) {
        const { nodes } = facets.get(id)!;
        const { cylinder, isRound } = faces.faceOf(id);
        for (const { shape, normal } of facetQuadrature(coordinates, nodes)) {
          const point = [0, 1, 2].map((axis) => shape.reduce((sum, share, local) => sum + share * coordinates[nodes[local] * 3 + axis], 0));
          const terms = [{ part: partOf[nodes[0]], point, factor: 1 }];
          if (slides) resistance.resist(terms, cylinder ? (isRound ? radialAt(point, cylinder) : acrossAxis(cylinder.axis, normal)) : normal, supportWeight);
          else for (const axis of AXES) resistance.resist(terms, axis, supportWeight);
        }
      }
    }
  }

  let loosest = SUPPORT_TOLERANCE;
  for (const { points, holdsSliding } of joints) {
    const slideways = points.facets.map((facets) => slidewayOf(facets.map((id) => faces.faceOf(id))));
    const area: number[] = [];
    const uneven: number[] = [];
    const tilt: number[] = [];
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      area[pair] = (area[pair] ?? 0) + points.area[point];
      if (slideways[point]?.isRound) continue;
      uneven[pair] = (uneven[pair] ?? 0) + points.area[point];
      tilt[pair] = (tilt[pair] ?? 0) + (points.area[point] * points.stray[point]) / points.facetSize[point];
    }
    const tolerance = uneven.map((total, pair) => Math.min(LARGEST_TOLERANCE, Math.max(SUPPORT_TOLERANCE, tilt[pair] / total)));
    for (const each of tolerance) loosest = Math.max(loosest, each ?? 0);
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      const terms = sidesOf(points, point, partOf, coordinates);
      const slideway = slideways[point];
      const weight = points.area[point] / (area[pair] * (slideway?.isRound ? SUPPORT_TOLERANCE : tolerance[pair]) ** 2);
      const normal = points.normal.subarray(point * 3, point * 3 + 3);
      // The averages lie off the face, each side somewhere else. With two points, bodies that turn together would seem to slip.
      const touching = (at: number[]) => terms.map((term) => ({ ...term, point: at }));
      const between = [0, 1, 2].map((axis) => terms.reduce((sum, term) => sum + term.point[axis] / terms.length, 0));
      if (holdsSliding(pair)) for (const axis of AXES) resistance.resist(touching(between), axis, weight);
      else if (!slideway) resistance.resist(touching(between), normal, weight);
      else if (!slideway.isRound) resistance.resist(touching(between), acrossAxis(slideway.cylinder.axis, normal), weight);
      else {
        const at = positionOf(coordinates, points.owner[point]);
        resistance.resist(touching(at), radialAt(at, slideway.cylinder), weight);
      }
    }
  }

  const motions = resistance.freeMotions().map((motion) => {
    const rate = motion.slice();
    const at = (part: number, point: ArrayLike<number>): Vec3 => {
      const { center, radius } = parts[part];
      const arm = [0, 1, 2].map((axis) => (point[axis] - center[axis]) / radius);
      return [0, 1, 2].map((axis) => {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        return rate[part * 6 + axis] + rate[part * 6 + 3 + next] * arm[last] - rate[part * 6 + 3 + last] * arm[next];
      }) as Vec3;
    };
    const displacement = new Float64Array(coordinates.length);
    const largest = new Float64Array(parts.length);
    for (let node = 0; node < partOf.length; node += 1) {
      const part = partOf[node];
      if (part < 0) continue;
      at(part, positionOf(coordinates, node)).forEach((value, axis) => {
        displacement[node * 3 + axis] = value;
        largest[part] = Math.max(largest[part], Math.abs(value));
      });
    }
    const most = largest.reduce((one, other) => Math.max(one, other), 0);
    const moves = largest.map((own) => Number(own >= AT_REST * most));
    for (let entry = 0; entry < rate.length; entry += 1) rate[entry] *= moves[Math.floor(entry / 6)] / most;
    for (let dof = 0; dof < displacement.length; dof += 1) displacement[dof] *= (moves[partOf[Math.floor(dof / 3)]] ?? 0) / most;
    const turn = (part: number) => Math.hypot(...rate.subarray(part * 6 + 3, part * 6 + 6)) / parts[part].radius;
    return { displacement, at, turn };
  });

  // Hold each motion where it is largest, once the motions held before it are taken out.
  const left = motions.map(({ displacement }) => displacement.slice());
  return motions.map((found, index) => {
    const motion = left[index];
    let heldDof = 0;
    for (let dof = 1; dof < motion.length; dof += 1) if (Math.abs(motion[dof]) > Math.abs(motion[heldDof])) heldDof = dof;
    for (const other of left.slice(index + 1)) subtractShare(other, other[heldDof] / motion[heldDof], motion);
    return { ...found, tolerance: loosest, partOf, heldDof };
  });
}

/**
 * The axis along which bodies slide where these faces touch: that of a pin in
 * its hole, also where it has flats. They turn about it too when all of the
 * faces are round and on that axis. Undefined where the facets have to tell.
 */
function slidewayOf(faces: readonly CadFace[]): { cylinder: BearingCylinder; isRound: boolean } | undefined {
  const cylinder = faces.find((face) => face.cylinder)?.cylinder;
  if (!cylinder) return undefined;
  const { center, axis, radius } = cylinder;
  const lengthAcross = (vector: Vec3) => Math.hypot(...along(vector, axis, -dotOf(vector, axis)));
  const areAlong = faces.every((face) => (face.cylinder ? lengthAcross(face.cylinder.axis) <= SUPPORT_TOLERANCE : face.flat && Math.abs(dotOf(face.flat, axis)) <= SUPPORT_TOLERANCE));
  if (!areAlong) return undefined;
  return { cylinder, isRound: faces.every((face) => face.isRound && lengthAcross(subtract(face.cylinder!.center, center)) <= SAME_AXIS * radius) };
}

function acrossAxis(axis: Vec3, vector: ArrayLike<number>): Vec3 {
  return unit(along(vector, axis, -dotOf(vector, axis)));
}

/**
 * Takes the free motions out of a field over the nodes. A displacement without
 * them shows a part that is free to move where it moved least; holding it at
 * one point leaves it turned by whatever that point moved. Loads without them
 * are in balance, so that the points which hold the motions take no force.
 */
export function removeFreeMotions(motions: readonly FreeMotion[], displacement: Float64Array): void {
  const directions: Float64Array[] = [];
  for (const { displacement: motion } of motions) {
    const direction = motion.slice();
    for (const earlier of directions) subtractShare(direction, dot(direction, earlier) / dot(earlier, earlier), earlier);
    directions.push(direction);
  }
  for (const direction of directions) subtractShare(displacement, dot(displacement, direction) / dot(direction, direction), direction);
}

function subtractShare(from: Float64Array, share: number, values: Float64Array): void {
  for (let dof = 0; dof < from.length; dof += 1) from[dof] -= share * values[dof];
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let dof = 0; dof < a.length; dof += 1) sum += a[dof] * b[dof];
  return sum;
}

const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;

/** Pieces of the mesh that share no node, with their middle and their typical distance from it. */
function findParts(model: NormalizedOpenFEAModel): { partOf: Int32Array; parts: RigidPart[] } {
  const leader = Int32Array.from({ length: model.counts.nodes }, (_, node) => node);
  const leaderOf = (node: number): number => {
    while (leader[node] !== node) node = leader[node] = leader[leader[node]];
    return node;
  };
  const partOf = new Int32Array(model.counts.nodes).fill(-1);
  for (const { type, connectivity } of model.elementBlocks) {
    const nodesPerElement = type === "Tet10" ? 10 : 4;
    for (let entry = 0; entry < connectivity.length; entry += 1) {
      const node = connectivity[entry];
      partOf[node] = 0;
      if (entry % nodesPerElement) leader[leaderOf(node)] = leaderOf(connectivity[entry - 1]);
    }
  }
  const coordinates = model.nodes.coordinates;
  const partLedBy = new Map<number, number>();
  const parts: Array<{ center: number[]; radius: number }> = [];
  const counts: number[] = [];
  for (let node = 0; node < partOf.length; node += 1) {
    if (partOf[node] < 0) continue;
    let part = partLedBy.get(leaderOf(node));
    if (part === undefined) {
      part = parts.push({ center: [0, 0, 0], radius: 0 }) - 1;
      partLedBy.set(leaderOf(node), part);
      counts.push(0);
    }
    partOf[node] = part;
    counts[part] += 1;
    for (let axis = 0; axis < 3; axis += 1) parts[part].center[axis] += coordinates[node * 3 + axis];
  }
  parts.forEach((part, index) => { part.center = part.center.map((sum) => sum / counts[index]); });
  partOf.forEach((part, node) => {
    if (part >= 0) parts[part].radius += Math.hypot(...positionOf(coordinates, node).map((value, axis) => value - parts[part].center[axis])) / counts[part];
  });
  return { partOf, parts };
}

function positionOf(coordinates: ArrayLike<number>, node: number): number[] {
  return [coordinates[node * 3], coordinates[node * 3 + 1], coordinates[node * 3 + 2]];
}

/** The averaged position of a constraint on each of the parts it joins. */
function sidesOf(points: ContactPoints, point: number, partOf: Int32Array, coordinates: ArrayLike<number>): RigidTerm[] {
  const sides = new Map<number, { factor: number; moment: number[] }>();
  points.nodes[point].forEach((node, local) => {
    const weight = points.weights[point][local];
    let side = sides.get(partOf[node]);
    if (!side) sides.set(partOf[node], (side = { factor: 0, moment: [0, 0, 0] }));
    side.factor += weight;
    for (let axis = 0; axis < 3; axis += 1) side.moment[axis] += weight * coordinates[node * 3 + axis];
  });
  // Both surfaces on one part leave no relative rigid motion.
  if (sides.size < 2) return [];
  return [...sides].map(([part, { factor, moment }]) => ({ part, factor, point: moment.map((value) => value / factor) }));
}
