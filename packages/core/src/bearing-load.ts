// Contact-free bearing pressure of a pin in a hole, or of a hub on a pin
// (plan 037 item D1). The pressure can only push, so it acts on the half of the
// cylinder that the load presses on: p = p0 cos θ, with θ measured from the
// load direction, or from a direction beside it when the wall is uneven around
// the load. On a complete cylinder p0 = 2F / (π r L).
import { facetQuadrature } from "./facet-integration";

type Vec3 = [number, number, number];

export const BEARING_LOAD_POLICY = Object.freeze({
  /**
   * Largest distance of a corner node from the fitted cylinder, relative to how
   * far the face bulges: its radius from half a circle on, and less for a
   * narrower face, which could be a piece of a dome or a cone.
   */
  cylinderRelativeTolerance: 0.01,
  /** A face whose normals vary less than this (mean square, 1 for a unit normal) is flat: an arc of about ±5°. */
  minimumNormalVariance: 0.0025,
  /**
   * The load may lean this far out of the plane across the axis, as on a typed
   * direction or a hole with a slight taper. Its small part along the axis is
   * spread over the face like the rest, so the resultant is still the load.
   */
  maximumAxialAngleDegrees: 1,
  /** Mean of cos²θ over the face, counting only the half that takes load. A complete cylinder has 1/4. */
  minimumLoadedShare: 0.01,
  /** Half of a symmetric part may reach this far past the plane through the axis and the load. */
  halfModelAngleDegrees: 1,
  /** And end this far short of it, relative to the radius, when the cut runs along the load, as the halves of a clamp do. */
  halfModelGap: 0.1,
  /** A pressure whose resultant is further from the load than this, relative to it, does not carry the load. */
  forceBalanceRelativeTolerance: 1e-9
});

export type BearingFacet = {
  nodes: ArrayLike<number>;
  /** +1 when the node winding points out of the material, −1 when it points in. */
  outwardSign: 1 | -1;
};

export type BearingCylinder = {
  /** Point on the axis, at the middle of the face's length. */
  center: Vec3;
  axis: Vec3;
  radius: number;
  /** True for a hole, false for a pin or boss. */
  interior: boolean;
};

export type BearingPressure = {
  cylinder: BearingCylinder;
  /** Force on each facet node, x, y, z per node, in the order of the facets given. */
  facetForces: Float64Array[];
  peakPressure: number;
  /** Area that takes pressure. */
  loadedArea: number;
  /** Resultant across the load direction, in half of a symmetric part. Its other half would balance it. */
  sidewaysForce?: Vec3;
};

export type BearingLoadProblem = {
  code:
    | "bearing-load-not-cylindrical"
    | "bearing-load-axial"
    | "bearing-load-faces-away"
    | "zero-bearing-load";
  message: string;
};

/** A piece of the wall: its area, and its push direction (into the material, across the axis) along and across the load. */
export type BearingWallPiece = { area: number; along: number; across: number };

type PressurePoint = BearingWallPiece & { shape: number[]; push: Vec3 };

/** Nodal forces of a bearing load of resultant `force` on facets that make up one cylinder. */
export function bearingPressure(
  coordinates: ArrayLike<number>,
  facets: readonly BearingFacet[],
  force: Vec3
): { ok: true; bearing: BearingPressure } | { ok: false; problem: BearingLoadProblem } {
  const magnitude = Math.hypot(...force);
  if (!(magnitude > 0) || !Number.isFinite(magnitude)) {
    return refuse("zero-bearing-load", "needs a force that is not zero");
  }
  const cylinder = fitCylinder(coordinates, facets);
  if (!cylinder) {
    return refuse("bearing-load-not-cylindrical", "must act on one round hole or one round pin. Pick faces of a single cylinder, and add a separate bearing load for each hole");
  }

  const axial = dot(force, cylinder.axis);
  if (Math.abs(axial) > magnitude * Math.sin(BEARING_LOAD_POLICY.maximumAxialAngleDegrees * Math.PI / 180)) {
    return refuse("bearing-load-axial", "must point across the axis of the hole or pin, because its pressure cannot push along the axis. Use a force for the part along the axis");
  }
  const target: Vec3 = [force[0] - axial * cylinder.axis[0], force[1] - axial * cylinder.axis[1], force[2] - axial * cylinder.axis[2]];
  const load = Math.hypot(...target);
  const along = scale(target, 1 / load);
  const across = cross(cylinder.axis, along);
  const lean = axial / load;
  const points = facets.map(({ nodes }) => pressurePoints(coordinates, nodes, cylinder, along, across));

  const found = bearingAmplitude(points.flat(), load, isHalfModel(coordinates, cylinder, along, across));
  if (found === "faces-away") {
    return refuse("bearing-load-faces-away", "points away from the face, so next to nothing presses on it. Reverse the direction, or pick the side of the hole that the load presses on");
  }
  if (found === "one-sided") {
    return refuse("bearing-load-faces-away", "presses on one side of its direction only, so it would push the part sideways as well. Select every face of the hole or pin, or turn the load towards the middle of the face");
  }
  const { amplitude, sideways } = found;

  let peakPressure = 0;
  let loadedArea = 0;
  const facetForces = facets.map(({ nodes }, index) => {
    const forces = new Float64Array(nodes.length * 3);
    for (const point of points[index]!) {
      const pressure = pressureAt(point, amplitude);
      if (!(pressure > 0)) continue;
      loadedArea += point.area;
      peakPressure = Math.max(peakPressure, pressure);
      for (let local = 0; local < nodes.length; local += 1) {
        const nodal = point.shape[local]! * pressure * point.area;
        for (let component = 0; component < 3; component += 1) forces[local * 3 + component]! += nodal * (point.push[component]! + lean * point.along * cylinder.axis[component]!);
      }
    }
    for (let local = 0; local < nodes.length; local += 1) {
      const push = pushDirection(nodePoint(coordinates, nodes[local]!), cylinder);
      peakPressure = Math.max(peakPressure, dot(push, along) * amplitude[0] + dot(push, across) * amplitude[1]);
    }
    return forces;
  });
  return {
    ok: true,
    bearing: { cylinder, facetForces, peakPressure, loadedArea, ...(sideways !== 0 ? { sidewaysForce: scale(across, sideways) } : {}) }
  };
}

/**
 * The pressure p = max(0, m·a) on a wall for the push direction m, so |a| is
 * its peak. This is how a stiff pin without friction presses that moves in the
 * direction a: towards the load on an even wall, and turned a little where
 * something is missing on one side, such as at a keyway, so that the resultant
 * is the load. In half of a symmetric part the pin moves with the load, and the
 * sideways resultant stays.
 */
export function bearingAmplitude(
  wall: readonly BearingWallPiece[],
  load: number,
  halfModel: boolean
): { amplitude: [number, number]; sideways: number } | "faces-away" | "one-sided" {
  let area = 0;
  let cosineSquare = 0;
  for (const piece of wall) {
    area += piece.area;
    if (piece.along > 0) cosineSquare += piece.along * piece.along * piece.area;
  }
  if (!(cosineSquare > BEARING_LOAD_POLICY.minimumLoadedShare * area)) return "faces-away";
  if (halfModel) {
    const amplitude: [number, number] = [load / cosineSquare, 0];
    return { amplitude, sideways: resultant(wall, amplitude).across };
  }
  const balanced = balancedAmplitude(wall, load);
  return balanced ? { amplitude: balanced, sideways: 0 } : "one-sided";
}

/**
 * Whether the mesh ends at the plane through the axis and the load, as half of
 * a symmetric part does. Where it ends short of the plane, the cut has to run
 * along the load. The edge of a seat that the load points past does not.
 */
function isHalfModel(coordinates: ArrayLike<number>, { center, radius }: BearingCylinder, along: Vec3, across: Vec3): boolean {
  const slope = Math.sin(BEARING_LOAD_POLICY.halfModelAngleDegrees * Math.PI / 180);
  const farthestGap = BEARING_LOAD_POLICY.halfModelGap * radius;
  return [1, -1].some((side) => {
    let [gap, nearest] = [Infinity, 0];
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      const offset = subtract(nodePoint(coordinates, node), center);
      const past = side * dot(offset, across);
      if (past > slope * Math.max(radius, Math.hypot(...offset))) return false;
      if (-past < gap) [gap, nearest] = [-past, dot(offset, along)];
    }
    if (gap > farthestGap) return false;
    if (gap <= slope * radius) return true;
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      const offset = subtract(nodePoint(coordinates, node), center);
      const apart = Math.abs(dot(offset, along) - nearest);
      if (apart > farthestGap && -side * dot(offset, across) - gap <= slope * apart) return true;
    }
    return false;
  });
}

function refuse(code: BearingLoadProblem["code"], message: string): { ok: false; problem: BearingLoadProblem } {
  return { ok: false, problem: { code, message } };
}

/** The pressure's own directions come from the cylinder, not from the flat facets, so it has no moment about the axis. */
function pressurePoints(coordinates: ArrayLike<number>, nodes: ArrayLike<number>, cylinder: BearingCylinder, along: Vec3, across: Vec3): PressurePoint[] {
  return positionedQuadrature(coordinates, nodes).map(({ shape, area, position }) => {
    const push = pushDirection(position, cylinder);
    return { shape, area, push, along: dot(push, along), across: dot(push, across) };
  });
}

function positionedQuadrature(coordinates: ArrayLike<number>, nodes: ArrayLike<number>) {
  return facetQuadrature(coordinates, nodes).map((point) => {
    const position: Vec3 = [0, 0, 0];
    for (let local = 0; local < nodes.length; local += 1) {
      const node = nodePoint(coordinates, nodes[local]!);
      for (let component = 0; component < 3; component += 1) position[component]! += point.shape[local]! * node[component]!;
    }
    return { ...point, position };
  });
}

/** Unit vector into the material: outwards from the axis in a hole, towards it on a pin. */
function pushDirection(position: Vec3, { center, axis, interior }: BearingCylinder): Vec3 {
  const radial = radialPart(subtract(position, center), axis);
  const length = Math.hypot(...radial);
  return length > 0 ? scale(radial, (interior ? 1 : -1) / length) : [0, 0, 0];
}

function pressureAt(point: BearingWallPiece, amplitude: [number, number]): number {
  return Math.max(0, point.along * amplitude[0] + point.across * amplitude[1]);
}

function resultant(wall: readonly BearingWallPiece[], amplitude: [number, number]): { along: number; across: number } {
  let along = 0;
  let across = 0;
  for (const piece of wall) {
    const force = pressureAt(piece, amplitude) * piece.area;
    along += force * piece.along;
    across += force * piece.across;
  }
  return { along, across };
}

/**
 * The amplitude whose resultant is exactly the load. It minimises the convex
 * function ½∫p² dA − a·F, so p is also the smallest pressure (in the mean
 * square) with that resultant. Turning the amplitude turns its resultant the
 * same way, so bisection finds the direction, and the size follows from it.
 * There is none when the load points out of the wall: a pin only pushes on it.
 */
function balancedAmplitude(wall: readonly BearingWallPiece[], load: number): [number, number] | undefined {
  let [low, high] = [-Math.PI / 2, Math.PI / 2];
  for (let step = 0; step < 60; step += 1) {
    const angle = (low + high) / 2;
    const { along, across } = resultant(wall, [Math.cos(angle), Math.sin(angle)]);
    // Turned so far that nothing is pressed any more, there is no resultant: turn back.
    if (across > 0 || (across === 0 && along === 0 && angle > 0)) high = angle;
    else low = angle;
  }
  const angle = (low + high) / 2;
  const size = load / resultant(wall, [Math.cos(angle), Math.sin(angle)]).along;
  const amplitude: [number, number] = [size * Math.cos(angle), size * Math.sin(angle)];
  const { along, across } = resultant(wall, amplitude);
  return Math.hypot(along - load, across) <= BEARING_LOAD_POLICY.forceBalanceRelativeTolerance * load ? amplitude : undefined;
}

/**
 * The cylinder through the corner nodes of the facets, or undefined when they
 * are not on one. Mesh generators put corner nodes on the CAD surface; midside
 * nodes can lie on a straight edge instead, and flat facets have normals that
 * are off by up to half their arc, so neither decides.
 */
export function fitCylinder(coordinates: ArrayLike<number>, facets: readonly BearingFacet[]): BearingCylinder | undefined {
  const normals = normalMoments(coordinates, facets);
  if (!(normals.area > 0)) return undefined;
  const { values, vectors } = symmetricEigen(normals.matrix);
  if (!(values[1]! > BEARING_LOAD_POLICY.minimumNormalVariance * normals.area)) return undefined;

  const corners = new Set<number>();
  for (const { nodes } of facets) for (let local = 0; local < 3; local += 1) corners.add(nodes[local]!);
  const points = [...corners].map((node) => nodePoint(coordinates, node));
  // The corners of a single curved facet are in one plane, which many cylinders pass through.
  if (inOnePlane(points)) return undefined;
  // The normals of a coarse mesh are rough, so the next direction gets a try too.
  // The few corners of such a mesh can lie on two cylinders, but only one of them runs along the faces.
  const cylinders = [vectors[0]!, vectors[1]!].flatMap((start) => {
    const fit = refineCylinder(points, start);
    if (!fit || !(fit.deviation <= BEARING_LOAD_POLICY.cylinderRelativeTolerance * arcDepth(points, fit))) return [];
    let outward = 0;
    for (const { nodes, outwardSign } of facets) {
      for (const { position, normal, area } of positionedQuadrature(coordinates, nodes)) {
        const radial = radialPart(subtract(position, fit.center), fit.axis);
        const length = Math.hypot(...radial);
        if (length > 0) outward += outwardSign * dot(normal, radial) / length * area;
      }
    }
    // Flat faces whose corners happen to lie on a circle, such as the end of a pin, do not face the axis.
    return Math.abs(outward) < 0.8 * normals.area ? [] : [{ ...fit, interior: outward < 0 }];
  });
  const best = cylinders.sort((left, right) => left.deviation - right.deviation)[0];
  return best && { center: best.center, axis: best.axis, radius: best.radius, interior: best.interior };
}

/** How far the face bulges out of its chord, r(1 − cos h) for an arc of ±h; no more than the radius. */
function arcDepth(points: readonly Vec3[], { center, axis, radius }: CylinderFit): number {
  const radials = points.map((point) => radialPart(subtract(point, center), axis));
  const sum = radials.reduce(add, [0, 0, 0]);
  const length = Math.hypot(...sum);
  return length > 0 ? Math.min(radius, radius + largest(radials, (radial) => -dot(radial, sum) / length)) : radius;
}

function inOnePlane(points: readonly Vec3[]): boolean {
  const middle = scale(points.reduce(add, [0, 0, 0]), 1 / points.length);
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of points) {
    const offset = subtract(point, middle);
    for (let row = 0; row < 3; row += 1) for (let column = 0; column < 3; column += 1) matrix[row]![column]! += offset[row]! * offset[column]!;
  }
  const { values } = symmetricEigen(matrix);
  return !(values[0]! > 1e-12 * values[2]!);
}

/** ∫ n nᵀ dA: its smallest eigenvector is the direction that every normal is square to. */
function normalMoments(coordinates: ArrayLike<number>, facets: readonly BearingFacet[]): { area: number; matrix: number[][] } {
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let area = 0;
  for (const { nodes } of facets) {
    for (const point of facetQuadrature(coordinates, nodes)) {
      area += point.area;
      for (let row = 0; row < 3; row += 1) {
        for (let column = 0; column < 3; column += 1) matrix[row]![column]! += point.normal[row]! * point.normal[column]! * point.area;
      }
    }
  }
  return { area, matrix };
}

type CylinderFit = { center: Vec3; axis: Vec3; radius: number; deviation: number };

/** Least-squares cylinder by damped Gauss-Newton steps on axis tilt, axis position and radius. */
function refineCylinder(points: readonly Vec3[], startAxis: Vec3): CylinderFit | undefined {
  if (points.length < 3) return undefined;
  const middle: Vec3 = [0, 0, 0];
  for (const point of points) for (let component = 0; component < 3; component += 1) middle[component]! += point[component]! / points.length;
  const size = largest(points, (point) => Math.hypot(...subtract(point, middle)));
  if (!(size > 0)) return undefined;
  const scaled = points.map((point) => scale(subtract(point, middle), 1 / size));

  let axis = startAxis;
  let [u, v] = planeBasis(axis);
  const circle = fitCircle(scaled.map((point) => [dot(point, u), dot(point, v)]));
  if (!circle) return undefined;
  let center = add(scale(u, circle.x), scale(v, circle.y));
  let radius = circle.radius;
  const squares = (at: Vec3, along: Vec3, r: number) => scaled.reduce((sum, point) => sum + (Math.hypot(...radialPart(subtract(point, at), along)) - r) ** 2, 0);
  let error = squares(center, axis, radius);
  let damping = 1e-6;
  for (let iteration = 0; iteration < 100 && damping < 1e8; iteration += 1) {
    const normal = Array.from({ length: 5 }, () => new Array<number>(5).fill(0));
    const right = new Array<number>(5).fill(0);
    for (const point of scaled) {
      const offset = subtract(point, center);
      const radial = radialPart(offset, axis);
      const distance = Math.hypot(...radial);
      if (!(distance > 0)) continue;
      const alongU = dot(radial, u) / distance;
      const alongV = dot(radial, v) / distance;
      const height = dot(offset, axis);
      const row = [-alongU, -alongV, -height * alongU, -height * alongV, -1];
      const residual = distance - radius;
      for (let i = 0; i < 5; i += 1) {
        right[i]! -= row[i]! * residual;
        for (let j = 0; j < 5; j += 1) normal[i]![j]! += row[i]! * row[j]!;
      }
    }
    for (let i = 0; i < 5; i += 1) normal[i]![i]! += damping * (normal[i]![i]! + 1e-12 * points.length);
    const step = solveLinear(normal, right);
    if (!step) return undefined;
    const nextAxis = unit(add(axis, add(scale(u, step[2]!), scale(v, step[3]!))));
    const nextCenter = add(center, add(scale(u, step[0]!), scale(v, step[1]!)));
    const nextRadius = radius + step[4]!;
    const nextError = squares(nextCenter, nextAxis, nextRadius);
    if (!(nextError <= error)) {
      damping *= 10;
      continue;
    }
    axis = nextAxis;
    center = nextCenter;
    radius = nextRadius;
    error = nextError;
    [u, v] = planeBasis(axis);
    damping = Math.max(damping / 10, 1e-12);
    if (Math.max(...step.map(Math.abs)) < 1e-14) break;
  }

  const height = (point: Vec3) => dot(subtract(point, center), axis);
  const halfway = (largest(scaled, height) - largest(scaled, (point) => -height(point))) / 2;
  const deviation = largest(scaled, (point) => Math.abs(Math.hypot(...radialPart(subtract(point, center), axis)) - radius));
  if (!(radius > 0) || !Number.isFinite(deviation)) return undefined;
  return {
    axis,
    center: add(middle, scale(add(center, scale(axis, halfway)), size)),
    radius: radius * size,
    deviation: deviation * size
  };
}

/** Circle through points by linear least squares on x² + y² = 2 x₀ x + 2 y₀ y + c. */
function fitCircle(points: ReadonlyArray<[number, number]>): { x: number; y: number; radius: number } | undefined {
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const right = [0, 0, 0];
  for (const [x, y] of points) {
    const row = [2 * x, 2 * y, 1];
    for (let i = 0; i < 3; i += 1) {
      right[i]! += row[i]! * (x * x + y * y);
      for (let j = 0; j < 3; j += 1) matrix[i]![j]! += row[i]! * row[j]!;
    }
  }
  const solution = solveLinear(matrix, right);
  if (!solution) return undefined;
  const [x, y, constant] = solution as [number, number, number];
  const square = constant + x * x + y * y;
  return square > 0 ? { x, y, radius: Math.sqrt(square) } : undefined;
}

/** Gaussian elimination with row pivoting; undefined for a singular matrix. */
function solveLinear(matrix: number[][], right: number[]): number[] | undefined {
  const size = right.length;
  const rows = matrix.map((row, index) => [...row, right[index]!]);
  const largest = Math.max(...matrix.flat().map(Math.abs));
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) if (Math.abs(rows[row]![column]!) > Math.abs(rows[pivot]![column]!)) pivot = row;
    if (!(Math.abs(rows[pivot]![column]!) > 1e-15 * largest)) return undefined;
    [rows[column], rows[pivot]] = [rows[pivot]!, rows[column]!];
    for (let row = column + 1; row < size; row += 1) {
      const factor = rows[row]![column]! / rows[column]![column]!;
      for (let entry = column; entry <= size; entry += 1) rows[row]![entry]! -= factor * rows[column]![entry]!;
    }
  }
  const solution = new Array<number>(size).fill(0);
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = rows[row]![size]!;
    for (let column = row + 1; column < size; column += 1) value -= rows[row]![column]! * solution[column]!;
    solution[row] = value / rows[row]![row]!;
  }
  return solution.every(Number.isFinite) ? solution : undefined;
}

/** Eigenvalues of a symmetric 3×3 matrix in rising order, with their unit vectors (Jacobi rotations). */
function symmetricEigen(matrix: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = matrix.map((row) => [...row]);
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const total = Math.max(...a.flat().map(Math.abs));
  for (let sweep = 0; sweep < 60; sweep += 1) {
    const [p, q] = ([[0, 1], [0, 2], [1, 2]] as const).reduce((largest, pair) => Math.abs(a[pair[0]]![pair[1]]!) > Math.abs(a[largest[0]]![largest[1]]!) ? pair : largest);
    if (!(Math.abs(a[p]![q]!) > 1e-16 * total)) break;
    const angle = 0.5 * Math.atan2(2 * a[p]![q]!, a[q]![q]! - a[p]![p]!);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let k = 0; k < 3; k += 1) [a[k]![p], a[k]![q]] = [c * a[k]![p]! - s * a[k]![q]!, s * a[k]![p]! + c * a[k]![q]!];
    for (let k = 0; k < 3; k += 1) [a[p]![k], a[q]![k]] = [c * a[p]![k]! - s * a[q]![k]!, s * a[p]![k]! + c * a[q]![k]!];
    for (const row of vectors) [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
  }
  const order = [0, 1, 2].sort((left, right) => a[left]![left]! - a[right]![right]!);
  return {
    values: order.map((index) => a[index]![index]!),
    vectors: order.map((index) => [vectors[0]![index]!, vectors[1]![index]!, vectors[2]![index]!])
  };
}

function planeBasis(axis: Vec3): [Vec3, Vec3] {
  const smallest = [0, 1, 2].reduce((least, index) => Math.abs(axis[index]!) < Math.abs(axis[least]!) ? index : least);
  const helper: Vec3 = [0, 0, 0];
  helper[smallest] = 1;
  const u = unit(cross(axis, helper));
  return [u, cross(axis, u)];
}

function radialPart(offset: Vec3, axis: Vec3): Vec3 {
  return subtract(offset, scale(axis, dot(offset, axis)));
}

function largest(points: readonly Vec3[], measure: (point: Vec3) => number): number {
  return points.reduce((most, point) => Math.max(most, measure(point)), -Infinity);
}

function nodePoint(coordinates: ArrayLike<number>, node: number): Vec3 {
  return [coordinates[node * 3]!, coordinates[node * 3 + 1]!, coordinates[node * 3 + 2]!];
}

function add(left: Vec3, right: Vec3): Vec3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function scale(vector: Vec3, factor: number): Vec3 {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

function unit(vector: Vec3): Vec3 {
  return scale(vector, 1 / Math.hypot(...vector));
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0]
  ];
}
