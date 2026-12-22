// Finds the OpenCASCADE volume of each STEP body the viewer shows. The two are
// read by different importers, so body order and tags do not carry over and
// only the geometry can tell which is which.

type Vec3 = [number, number, number];

export type StepBodyBounds = {
  min: Vec3;
  max: Vec3;
};

export type StepBodyShape = StepBodyBounds & {
  /** Enclosed volume and its centroid, in model units; absent when the body's surface is not closed. */
  volume?: number;
  centroid?: Vec3;
};

export class StepBodyMatchError extends Error {
  constructor(readonly reason: "missing" | "ambiguous", readonly targetIndex: number) {
    super(reason === "missing" ? "No imported volume matches the body." : "More than one imported volume matches the body.");
    this.name = "StepBodyMatchError";
  }
}

export const STEP_BODY_MATCH_POLICY = Object.freeze({
  /** Centroid offset over the body diagonal plus the relative size difference. Covers the chord error of a tessellated thin wall. */
  maximumShapeDifference: 0.02,
  /** Bounding-box centre and size difference over the diagonal, for a body without a volume. */
  maximumBoundsDifference: 0.1,
  /** Two candidates closer than this to each other cannot be told apart. */
  minimumLead: 0.002
});

/** The index of each target's volume. Every target gets its own volume, or this throws. */
export function matchStepBodies(targets: readonly StepBodyShape[], volumes: readonly StepBodyShape[]): number[] {
  const taken = new Map<number, number>();
  return targets.map((target, targetIndex) => {
    const [best, runnerUp] = volumes
      .flatMap((volume, index) => {
        const difference = bodyDifference(target, volume);
        return difference === undefined ? [] : [{ index, difference }];
      })
      .sort((left, right) => left.difference - right.difference);
    if (!best) throw new StepBodyMatchError("missing", targetIndex);
    if (runnerUp && runnerUp.difference - best.difference < STEP_BODY_MATCH_POLICY.minimumLead) throw new StepBodyMatchError("ambiguous", targetIndex);
    if (taken.has(best.index)) throw new StepBodyMatchError("ambiguous", targetIndex);
    taken.set(best.index, targetIndex);
    return best.index;
  });
}

/** Undefined when the two cannot be the same body. */
function bodyDifference(target: StepBodyShape, volume: StepBodyShape): number | undefined {
  const diagonal = Math.max(distance(target.min, target.max), 1e-9);
  const bounds = (distance(midpoint(target), midpoint(volume)) + distance(size(target), size(volume))) / diagonal;
  if (target.volume === undefined || target.centroid === undefined || volume.volume === undefined || volume.centroid === undefined) {
    return bounds <= STEP_BODY_MATCH_POLICY.maximumBoundsDifference ? bounds : undefined;
  }
  // OpenCASCADE bounds of free-form faces can be loose, so with a volume at
  // hand they only rank the candidates.
  const shape = distance(target.centroid, volume.centroid) / diagonal
    + Math.abs(Math.cbrt(volume.volume / target.volume) - 1);
  return shape <= STEP_BODY_MATCH_POLICY.maximumShapeDifference ? shape + bounds : undefined;
}

/**
 * Volume and centroid enclosed by a triangulated surface, by the divergence
 * theorem. Undefined for a surface that does not close.
 */
export function enclosedVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): { volume: number; centroid: Vec3 } | undefined {
  if (positions.length < 12 || indices.length < 12) return undefined;
  // Measured from a point on the surface: far from the origin the signed
  // tetrahedra would cancel to round-off.
  const origin: Vec3 = [positions[0]!, positions[1]!, positions[2]!];
  const corner = (index: number): Vec3 => {
    const vertex = indices[index]! * 3;
    return [positions[vertex]! - origin[0], positions[vertex + 1]! - origin[1], positions[vertex + 2]! - origin[2]];
  };
  const areaVector: Vec3 = [0, 0, 0];
  const moment: Vec3 = [0, 0, 0];
  let area = 0;
  let volume = 0;
  for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
    const a = corner(triangle);
    const b = corner(triangle + 1);
    const c = corner(triangle + 2);
    const normal = cross(subtract(b, a), subtract(c, a));
    const signed = (a[0] * normal[0] + a[1] * normal[1] + a[2] * normal[2]) / 6;
    area += Math.hypot(...normal);
    volume += signed;
    for (let axis = 0; axis < 3; axis += 1) {
      areaVector[axis]! += normal[axis]!;
      moment[axis]! += signed * (a[axis]! + b[axis]! + c[axis]!) / 4;
    }
  }
  if (!(area > 0) || Math.hypot(...areaVector) > CLOSED_SURFACE_TOLERANCE * area || !(Math.abs(volume) > 0)) return undefined;
  return {
    volume: Math.abs(volume),
    centroid: [origin[0] + moment[0] / volume, origin[1] + moment[1] / volume, origin[2] + moment[2] / volume]
  };
}

/** The outward areas of a closed surface sum to zero; what is left is single-precision round-off. */
const CLOSED_SURFACE_TOLERANCE = 1e-4;

function midpoint({ min, max }: StepBodyBounds): Vec3 {
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

function size({ min, max }: StepBodyBounds): Vec3 {
  return subtract(max, min);
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function distance(left: Vec3, right: Vec3): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}
