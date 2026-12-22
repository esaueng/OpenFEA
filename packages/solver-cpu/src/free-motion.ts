import { facetQuadrature, type NormalizedOpenFEAModel } from "@openfea/core";
import type { ContactPoints } from "./contact-geometry";
import { activeElasticSupports } from "./elastic-support";
import type { CpuSolverError } from "./types";

/**
 * Rigid motion of whole parts that no support, tie or contact resists, such as
 * a pin that can slide along its bore.
 *
 * The matrix cannot be trusted to show it. The facets of a bore are not an
 * exact cylinder, so they brake the pin a little. Solved like that, a small
 * push along the bore moves the pin by metres. Here the shape of the joints
 * decides instead, with that error of the facets as the tolerance.
 *
 * A free motion the load does not drive is held at one unknown, which adds no
 * force and changes no stress.
 */
export type FreeMotion = {
  /** Displacement of every unknown, at most 1. */
  displacement: Float64Array;
  /** Share of the load that may act along the motion and still count as none. */
  loadTolerance: number;
  /** Unknown that holds the motion while the model is solved. */
  heldDof: number;
};

export type Joint = {
  points: ContactPoints;
  /** Whether a pair also resists sliding, as ties and friction do. */
  holdsSliding: (pair: number) => boolean;
};

export const FREE_MOTION_WARNING = "The supports and contacts leave part of the model free to move. The load does not push it that way, " +
  "so stresses are valid, but displacements are only relative.";

export const FREE_MOTION_ERROR: CpuSolverError = {
  code: "singular-system",
  message: "The stiffness matrix is singular: the supports leave part of the model free to move under this load."
};

/** Motion at a support, relative to the largest motion of the part, below which the support does not resist it. */
const SUPPORT_TOLERANCE = 1e-4;
const LOAD_TOLERANCE = 1e-3;
/** The most the error of coarse facets may excuse. */
const LARGEST_TOLERANCE = 0.01;
/** Six unknowns per part; beyond this the search would cost more than the solve. */
const MAX_PARTS = 200;

/** One resisted displacement as a sum over rigid motions: `values[k]` times unknown `first + k` of a part. */
type Term = { part: number; point: ArrayLike<number>; factor: number };

export function findFreeMotions(
  model: NormalizedOpenFEAModel,
  constraints: Map<number, number>,
  boundaryConditionNames: readonly string[],
  joints: readonly Joint[]
): FreeMotion[] {
  const coordinates = model.nodes.coordinates;
  const { partOf, parts } = findParts(model);
  if (parts.length > MAX_PARTS) return [];
  const size = parts.length * 6;
  const resistance = new Float64Array(size * size);
  const row = new Float64Array(size);

  /** Adds the resistance to the displacement along `direction` summed over `terms`. */
  const resist = (terms: Term[], direction: ArrayLike<number>, weight: number): void => {
    const touched = [...new Set(terms.map(({ part }) => part))];
    for (const part of touched) row.fill(0, part * 6, part * 6 + 6);
    for (const { part, point, factor } of terms) {
      const { center, radius } = parts[part];
      const arm = [0, 1, 2].map((axis) => (point[axis] - center[axis]) / radius);
      for (let axis = 0; axis < 3; axis += 1) {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        row[part * 6 + axis] += factor * direction[axis];
        row[part * 6 + 3 + axis] += factor * (arm[next] * direction[last] - arm[last] * direction[next]);
      }
    }
    const unknowns = touched.flatMap((part) => Array.from({ length: 6 }, (_, k) => part * 6 + k));
    for (const i of unknowns) for (const j of unknowns) resistance[i * size + j] += weight * row[i] * row[j];
  };

  const supportWeight = 1 / SUPPORT_TOLERANCE ** 2;
  for (const dof of constraints.keys()) {
    const node = Math.floor(dof / 3);
    if (partOf[node] >= 0) resist([{ part: partOf[node], point: positionOf(coordinates, node), factor: 1 }], AXES[dof % 3], supportWeight);
  }
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (supports.length) {
    const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
    const surfaces = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
    for (const support of supports) for (const id of surfaces.get(support.surfaceSet)?.facets ?? []) {
      const { nodes } = facets.get(id)!;
      for (const { shape, normal } of facetQuadrature(coordinates, nodes)) {
        const point = [0, 1, 2].map((axis) => shape.reduce((sum, share, local) => sum + share * coordinates[nodes[local] * 3 + axis], 0));
        const terms = [{ part: partOf[nodes[0]], point, factor: 1 }];
        if (support.tangentialStiffness > 0) for (const axis of AXES) resist(terms, axis, supportWeight);
        else resist(terms, normal, supportWeight);
      }
    }
  }

  let loadTolerance = LOAD_TOLERANCE;
  for (const { points, holdsSliding } of joints) {
    const area: number[] = [];
    const tilt: number[] = [];
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      area[pair] = (area[pair] ?? 0) + points.area[point];
      tilt[pair] = (tilt[pair] ?? 0) + (points.area[point] * points.stray[point]) / points.facetSize[point];
    }
    const tolerance = area.map((total, pair) => Math.min(LARGEST_TOLERANCE, Math.max(SUPPORT_TOLERANCE, tilt[pair] / total)));
    for (const each of tolerance) loadTolerance = Math.max(loadTolerance, each ?? 0);
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      const terms = sidesOf(points, point, partOf, coordinates);
      const weight = points.area[point] / (area[pair] * tolerance[pair] ** 2);
      if (holdsSliding(pair)) for (const axis of AXES) resist(terms, axis, weight);
      else resist(terms, points.normal.subarray(point * 3, point * 3 + 3), weight);
    }
  }

  const displacements = unresisted(resistance, size).map((motion) => {
    const displacement = new Float64Array(coordinates.length);
    let largest = 0;
    for (let node = 0; node < partOf.length; node += 1) {
      const part = partOf[node];
      if (part < 0) continue;
      const { center, radius } = parts[part];
      for (let axis = 0; axis < 3; axis += 1) {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        const value = motion[part * 6 + axis]
          + (motion[part * 6 + 3 + next] * (coordinates[node * 3 + last] - center[last])
            - motion[part * 6 + 3 + last] * (coordinates[node * 3 + next] - center[next])) / radius;
        displacement[node * 3 + axis] = value;
        largest = Math.max(largest, Math.abs(value));
      }
    }
    for (let dof = 0; dof < displacement.length; dof += 1) displacement[dof] /= largest;
    return displacement;
  });

  // Hold each motion where it is largest, once the motions held before it are taken out.
  const left = displacements.map((displacement) => displacement.slice());
  return displacements.map((displacement, index) => {
    const motion = left[index];
    let heldDof = 0;
    for (let dof = 1; dof < motion.length; dof += 1) if (Math.abs(motion[dof]) > Math.abs(motion[heldDof])) heldDof = dof;
    for (const other of left.slice(index + 1)) subtractShare(other, other[heldDof] / motion[heldDof], motion);
    return { displacement, loadTolerance, heldDof };
  });
}

/**
 * Takes the free motions out of a displacement, so that a part free to move is
 * shown where it moved least. Holding it at one point leaves it turned by
 * whatever that point moved.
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

/** Whether the forces push a part along a motion that nothing resists. */
export function drivesFreeMotion(motions: readonly FreeMotion[], forces: Float64Array): boolean {
  return motions.some(({ displacement, loadTolerance }) => {
    let power = 0;
    let largest = 0;
    for (let dof = 0; dof < forces.length; dof += 3) {
      power += forces[dof] * displacement[dof] + forces[dof + 1] * displacement[dof + 1] + forces[dof + 2] * displacement[dof + 2];
      largest += Math.hypot(forces[dof], forces[dof + 1], forces[dof + 2]) * Math.hypot(displacement[dof], displacement[dof + 1], displacement[dof + 2]);
    }
    return Math.abs(power) > loadTolerance * largest;
  });
}

const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;

type Part = { center: number[]; radius: number };

/** Pieces of the mesh that share no node, with their middle and their typical distance from it. */
function findParts(model: NormalizedOpenFEAModel): { partOf: Int32Array; parts: Part[] } {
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
  const parts: Part[] = [];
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
function sidesOf(points: ContactPoints, point: number, partOf: Int32Array, coordinates: ArrayLike<number>): Term[] {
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

/** Vectors on which a positive semidefinite matrix stays below 1, by Cholesky with diagonal pivoting. */
function unresisted(matrix: Float64Array, size: number): Float64Array[] {
  const order = Array.from({ length: size }, (_, index) => index);
  const rows: Float64Array[] = [];
  const left = Float64Array.from(order, (index) => matrix[index * size + index]);
  let rank = 0;
  for (; rank < size; rank += 1) {
    let best = rank;
    for (let index = rank + 1; index < size; index += 1) if (left[order[index]] > left[order[best]]) best = index;
    if (left[order[best]] <= 1) break;
    [order[rank], order[best]] = [order[best], order[rank]];
    const pivot = order[rank];
    const scale = Math.sqrt(left[pivot]);
    const factor = new Float64Array(size);
    for (const index of order.slice(rank)) {
      let value = matrix[pivot * size + index];
      for (const earlier of rows) value -= earlier[pivot] * earlier[index];
      factor[index] = index === pivot ? scale : value / scale;
      left[index] -= factor[index] ** 2;
    }
    rows.push(factor);
  }
  return order.slice(rank).map((free) => {
    const vector = new Float64Array(size);
    vector[free] = 1;
    for (let step = rank - 1; step >= 0; step -= 1) {
      let value = -rows[step][free];
      for (let later = step + 1; later < rank; later += 1) value -= rows[step][order[later]] * vector[order[later]];
      vector[order[step]] = value / rows[step][order[step]];
    }
    return vector;
  });
}
