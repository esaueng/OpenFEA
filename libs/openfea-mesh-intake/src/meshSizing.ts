// Element size from the part itself: presets are relative to the part's length
// and wall thickness, so a 10 mm bracket and a 500 mm frame both get a usable
// mesh, and every preset stays inside its share of the DOF the solver can take
// for a part of this shape.
//
// Pure helpers, like localSizing.ts: the app calls them on the main thread to
// show the size before meshing, and nothing here imports gmsh. All lengths are
// in one consistent model unit (mm for STEP).
import { structuralDofBudget, type PartShape, type StudySolver } from "@openfea/solve-pipeline/limits";
import { bracketMeasure, DEFAULT_BORE_SEGMENTS, type BracketGeometryDescriptor } from "./bracketGeo";
import { estimateMeshSize, type LocalSizeEstimateFace, type MeshSizeEstimate } from "./localSizing";

export type MeshSizePreset = "coarse" | "medium" | "fine" | "ultra";

/** The one cap on what the mesher may produce: no more than the solver of the study should have memory for. */
export function meshNodeBudget(part: PartShape, solver: StudySolver): number {
  return Math.floor(structuralDofBudget(part, solver) / 3);
}

/**
 * With curvature sizing the size may drop to this fraction of the target
 * around tight radii. A hole too small for that keeps fewer segments, and a
 * local size refines it.
 */
export const CURVATURE_MIN_SIZE_RATIO = 0.2;

/** Gmsh uses no size above this fraction of the bounding-box diagonal, unless its least size is larger. Ours is not asked for more either. */
const LARGEST_MESHER_SIZE_RATIO = 0.1;

/** The largest size on a part, as the Mesh panel shows it and as our mesher gets it. */
export function largestMeshSize(diagonal: number): number {
  return roundSize(LARGEST_MESHER_SIZE_RATIO * diagonal);
}

/** Whether a size passes that limit. It is shown rounded, also in inches, so the number on screen has to pass. */
export function isWithinLargestSize(size: number, largest: number): boolean {
  return size <= 1.001 * largest;
}

type PresetRule = {
  /** Elements along the part's bounding-box diagonal. */
  elementsAlongDiagonal: number;
  /** Quadratic elements through the thinnest section. */
  elementsThroughSection: number;
  /** Elements around a full circle. */
  curvatureSegments: number;
  /** Share of the part's DOF budget the preset may use. */
  budgetShare: number;
  /** Keeps the quick presets quick on parts with a large budget. */
  maxDofs?: number;
  /** What makes a mesh by our own mesher as exact as one by Gmsh (docs/architecture/mesher.md). */
  own: {
    /** Its size as a share of the one for Gmsh. */
    sizeRatio: number;
    elementsThroughSection: number;
    /** No smaller elements than for Gmsh where the part needs more unknowns than this. */
    maxDofs: number;
  };
};

const PRESET_RULES: Record<MeshSizePreset, PresetRule> = {
  coarse: { elementsAlongDiagonal: 12, elementsThroughSection: 2 / 3, curvatureSegments: 8, budgetShare: 0.1, maxDofs: 15_000, own: { sizeRatio: 0.85, elementsThroughSection: 1.1, maxDofs: 30_000 } },
  medium: { elementsAlongDiagonal: 20, elementsThroughSection: 1, curvatureSegments: 10, budgetShare: 0.25, maxDofs: 37_500, own: { sizeRatio: 0.9, elementsThroughSection: 1.35, maxDofs: 75_000 } },
  fine: { elementsAlongDiagonal: 30, elementsThroughSection: 1.5, curvatureSegments: 12, budgetShare: 0.3, own: { sizeRatio: 1, elementsThroughSection: 2.1, maxDofs: 150_000 } },
  ultra: { elementsAlongDiagonal: 45, elementsThroughSection: 2, curvatureSegments: 16, budgetShare: 0.8, own: { sizeRatio: 1, elementsThroughSection: 2.5, maxDofs: 250_000 } }
};

export type PartMeasure = PartShape & {
  /** Wall thickness that 90% of the surface exceeds (an estimate from sampled rays). */
  thinnestSection: number;
};

export type CurvedFace = {
  area: number;
  /** Radius of curvature; the smaller one on a doubly curved face. */
  radius: number;
};

export type MeshSizing = {
  /** The size as asked for. */
  size: number;
  /** The size the mesher works with: a size above the largest one becomes that. */
  usedSize: number;
  /** The least size around tight radii. */
  minSize: number;
  curvatureSegments: number;
  /** What set the size: the part's length, its thinnest section, the preset's DOF share, or the user. */
  basis: "length" | "section" | "dof_budget" | "requested";
  /** Approximate counts for this size, without local sizes. */
  estimate: MeshSizeEstimate;
};

export function meshSizingForPart(input: {
  part: PartMeasure;
  solver: StudySolver;
  preset: MeshSizePreset;
  /** A size the user typed; it replaces the preset's, and the preset still sets the elements around curves. */
  requestedSize?: number;
  curvedFaces?: readonly CurvedFace[];
  /** Who makes the mesh. The presets were chosen with Gmsh, and ours needs a smaller size to be as exact. */
  mesher?: "gmsh" | "openfea";
}): MeshSizing {
  const { part, requestedSize } = input;
  const rule = PRESET_RULES[input.preset];
  const largest = largestMeshSize(part.diagonal);
  const usedSizeFor = (size: number) => {
    // Its least size wins over its largest one.
    if (input.mesher !== "openfea") return Math.max(Math.min(size, LARGEST_MESHER_SIZE_RATIO * part.diagonal), CURVATURE_MIN_SIZE_RATIO * size);
    return isWithinLargestSize(size, largest) ? size : largest;
  };
  const estimateAt = (size: number, minSize?: number) => estimateMeshSize({
    volume: part.volume,
    surfaceArea: part.surfaceArea,
    globalSize: usedSizeFor(size),
    faces: (input.curvedFaces ?? []).map((face) => curvatureSizedFace(face, size, rule.curvatureSegments, minSize))
  });
  const sizing = (size: number, basis: MeshSizing["basis"], minSize = CURVATURE_MIN_SIZE_RATIO * size): MeshSizing => {
    const usedSize = usedSizeFor(size);
    const least = input.mesher === "openfea" && usedSize < size ? Math.min(minSize, CURVATURE_MIN_SIZE_RATIO * usedSize) : minSize;
    return { size, usedSize, minSize: least, curvatureSegments: rule.curvatureSegments, basis, estimate: estimateAt(size, least) };
  };
  if (requestedSize !== undefined) return sizing(requestedSize, "requested");

  const byLength = part.diagonal / rule.elementsAlongDiagonal;
  const bySection = part.thinnestSection / rule.elementsThroughSection;
  const wanted = Math.min(byLength, bySection);
  const affordable = sizeForCount((size) => estimateAt(size).tet10Dofs, presetDofs(rule, structuralDofBudget(part, input.solver)), wanted);
  const basis = affordable > wanted ? "dof_budget" : bySection < byLength ? "section" : "length";
  const size = roundSize(affordable);
  if (input.mesher !== "openfea") return sizing(size, basis);

  const { sizeRatio, elementsThroughSection, maxDofs } = rule.own;
  const byOwnSection = part.thinnestSection / elementsThroughSection;
  const ownWanted = Math.min(sizeRatio * size, byOwnSection);
  // The least size around tight radii stays as it was.
  const minSizeAt = (at: number) => Math.min(CURVATURE_MIN_SIZE_RATIO * size, at);
  const ownDofs = presetDofs({ ...rule, maxDofs }, structuralDofBudget(part, input.solver));
  const ownSize = roundSize(Math.min(size, sizeForCount((at) => estimateAt(at, minSizeAt(at)).tet10Dofs, ownDofs, ownWanted)));
  const ownBasis = ownSize === size ? basis : ownSize > roundSize(ownWanted) ? "dof_budget" : byOwnSection < sizeRatio * size ? "section" : basis;
  return sizing(ownSize, ownBasis, minSizeAt(ownSize));
}

function presetDofs({ budgetShare, maxDofs = Infinity }: Pick<PresetRule, "budgetShare" | "maxDofs">, budget: number): number {
  return Math.min(budgetShare * budget, maxDofs);
}

/** What meshing the bracket sample at `size` gives; nodes within about 25% of gmsh's from 18 mm down to 1.4 mm. */
export function bracketMeshEstimate(descriptor: BracketGeometryDescriptor, size: number): MeshSizeEstimate {
  const { volume, surfaceArea, bores } = bracketMeasure(descriptor);
  return estimateMeshSize({
    volume,
    surfaceArea,
    globalSize: size,
    faces: bores.map(({ area, radius }) => ({ area, size: 2 * Math.PI * radius / (descriptor.boreSegments ?? DEFAULT_BORE_SEGMENTS), growthRate: 0.5 }))
  });
}

/** The size nearest to `size` whose bracket mesh stays inside the node budget of the part. */
export function bracketSizeWithinNodeBudget(descriptor: BracketGeometryDescriptor, size: number, elementOrder: 1 | 2, solver: StudySolver): { size: number; requestedNodes: number; maxNodes: number } {
  const part = bracketMeasure(descriptor);
  const maxNodes = meshNodeBudget(part, solver);
  const estimate = bracketMeshEstimate(descriptor, size);
  const requestedNodes = elementOrder === 2 ? estimate.tet10Nodes : estimate.tet4Nodes;
  return { requestedNodes, maxNodes, size: requestedNodes > maxNodes ? sizeWithinNodeBudget(part, size, elementOrder, requestedNodes, maxNodes) : size };
}

/** The size curvature sizing gives a curved face. */
export function curvatureSizedFace({ area, radius }: CurvedFace, globalSize: number, segments: number, minSize = CURVATURE_MIN_SIZE_RATIO * globalSize): LocalSizeEstimateFace {
  return { area, size: Math.max(2 * Math.PI * radius / segments, minSize), growthRate: CURVATURE_GROWTH_RATE };
}

/** Gmsh only sizes the curved face itself; the mesh coarsens over about this rate behind it. Fitted on filleted and drilled parts. */
const CURVATURE_GROWTH_RATE = 1;

/** The smallest size at or above `from` whose `count` is at most `limit`; `count` falls as the size grows. */
function sizeForCount(count: (size: number) => number, limit: number, from: number): number {
  if (count(from) <= limit) return from;
  let low = from;
  let high = from;
  for (let step = 0; step < 60 && count(high) > limit; step += 1) {
    low = high;
    high *= 2;
  }
  for (let step = 0; step < 40; step += 1) {
    const middle = Math.sqrt(low * high);
    if (count(middle) > limit) low = middle;
    else high = middle;
  }
  return high;
}

/**
 * The size to retry with after `size` gave `nodeCount` nodes: the estimate,
 * calibrated by what the mesher actually produced, inverted for `maxNodes`.
 */
export function sizeWithinNodeBudget(part: PartShape, size: number, elementOrder: 1 | 2, nodeCount: number, maxNodes: number): number {
  const estimateAt = (globalSize: number) => {
    const estimate = estimateMeshSize({ volume: part.volume, surfaceArea: part.surfaceArea, globalSize });
    return elementOrder === 2 ? estimate.tet10Nodes : estimate.tet4Nodes;
  };
  const target = estimateAt(size) * NODE_BUDGET_MARGIN * maxNodes / nodeCount;
  return roundSize(sizeForCount(estimateAt, target, size * MINIMUM_COARSENING_STEP));
}

/** Aim below the cap, so the retry does not miss it by the estimate's error. */
const NODE_BUDGET_MARGIN = 0.9;
/** Every retry must make progress even where the size no longer drives the count. */
const MINIMUM_COARSENING_STEP = 1.05;

function roundSize(size: number): number {
  return Number(size.toPrecision(3));
}

export type SurfaceTriangles = { positions: ArrayLike<number>; indices: ArrayLike<number> };

/** Measure a part from its display tessellation, one closed surface per body. */
export function measurePart(bodies: readonly SurfaceTriangles[]): PartMeasure {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let surfaceArea = 0;
  const thicknesses: Array<{ thickness: number; area: number }> = [];
  for (const { positions, indices } of bodies) {
    const triangles = trianglesOf(positions, indices);
    volume += Math.abs(triangles.signedVolume);
    surfaceArea += triangles.area;
    for (let index = 0; index < indices.length; index += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[indices[index]! * 3 + axis]!;
        if (value < min[axis]!) min[axis] = value;
        if (value > max[axis]!) max[axis] = value;
      }
    }
    thicknesses.push(...sampleThickness(triangles));
  }
  const diagonal = Number.isFinite(min[0]) ? Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) : 0;
  return { volume, surfaceArea, diagonal, thinnestSection: thicknessPercentile(thicknesses) ?? diagonal };
}

/** A thin rib or flange counts once it covers this share of the surface; the tip of a wedge does not. */
const THIN_SECTION_AREA_SHARE = 0.1;
const MAX_THICKNESS_RAYS = 400;
const MIN_THICKNESS_RAYS = 100;
/** Ray-triangle tests allowed per body, which keeps the measurement under about 0.1 s on the main thread. */
const MAX_THICKNESS_TESTS = 10_000_000;

type Triangles = {
  /** Corner a and the edges a-b and a-c of each triangle, nine numbers per triangle. */
  data: Float64Array;
  /** Running total of the triangle areas. */
  cumulativeArea: Float64Array;
  area: number;
  signedVolume: number;
};

function trianglesOf(positions: ArrayLike<number>, indices: ArrayLike<number>): Triangles {
  const count = Math.floor(indices.length / 3);
  const data = new Float64Array(count * 9);
  const cumulativeArea = new Float64Array(count);
  let area = 0;
  let signedVolume = 0;
  const [ox, oy, oz] = [positions[0] ?? 0, positions[1] ?? 0, positions[2] ?? 0];
  for (let triangle = 0; triangle < count; triangle += 1) {
    const [a, b, c] = [indices[triangle * 3]! * 3, indices[triangle * 3 + 1]! * 3, indices[triangle * 3 + 2]! * 3];
    const at = triangle * 9;
    for (let axis = 0; axis < 3; axis += 1) {
      data[at + axis] = positions[a + axis]!;
      data[at + 3 + axis] = positions[b + axis]! - positions[a + axis]!;
      data[at + 6 + axis] = positions[c + axis]! - positions[a + axis]!;
    }
    const nx = data[at + 4]! * data[at + 8]! - data[at + 5]! * data[at + 7]!;
    const ny = data[at + 5]! * data[at + 6]! - data[at + 3]! * data[at + 8]!;
    const nz = data[at + 3]! * data[at + 7]! - data[at + 4]! * data[at + 6]!;
    area += Math.hypot(nx, ny, nz) / 2;
    cumulativeArea[triangle] = area;
    signedVolume += ((data[at]! - ox) * nx + (data[at + 1]! - oy) * ny + (data[at + 2]! - oz) * nz) / 6;
  }
  return { data, cumulativeArea, area, signedVolume };
}

/** Distance through the material behind points spread evenly over the surface area. */
function sampleThickness(triangles: Triangles): Array<{ thickness: number; area: number }> {
  const { data, cumulativeArea, area } = triangles;
  const count = cumulativeArea.length;
  if (!(area > 0)) return [];
  const rays = Math.max(MIN_THICKNESS_RAYS, Math.min(MAX_THICKNESS_RAYS, Math.floor(MAX_THICKNESS_TESTS / count)));
  // Into the material: against the outward normal, whichever way the body is wound.
  const inward = triangles.signedVolume < 0 ? 1 : -1;
  const samples: Array<{ thickness: number; area: number }> = [];
  let source = 0;
  for (let ray = 0; ray < rays; ray += 1) {
    const at = (ray + 0.5) / rays * area;
    while (source < count - 1 && cumulativeArea[source]! < at) source += 1;
    // A low-discrepancy sequence, folded into the triangle.
    let u = (0.5 + ray * 0.7548776662466927) % 1;
    let v = (0.5 + ray * 0.5698402909980532) % 1;
    if (u + v > 1) [u, v] = [1 - u, 1 - v];
    const s = source * 9;
    const origin = [0, 1, 2].map((axis) => data[s + axis]! + u * data[s + 3 + axis]! + v * data[s + 6 + axis]!) as [number, number, number];
    const normal = [
      data[s + 4]! * data[s + 8]! - data[s + 5]! * data[s + 7]!,
      data[s + 5]! * data[s + 6]! - data[s + 3]! * data[s + 8]!,
      data[s + 3]! * data[s + 7]! - data[s + 4]! * data[s + 6]!
    ];
    const length = Math.hypot(...normal);
    if (!(length > 0)) continue;
    const thickness = firstHit(data, count, source, origin, normal.map((value) => inward * value / length) as [number, number, number]);
    if (thickness !== undefined) samples.push({ thickness, area: area / rays });
  }
  return samples;
}

/** Möller-Trumbore over every triangle but the one the ray starts on. */
function firstHit(data: Float64Array, count: number, source: number, [ox, oy, oz]: [number, number, number], [dx, dy, dz]: [number, number, number]): number | undefined {
  let nearest = Infinity;
  for (let triangle = 0; triangle < count; triangle += 1) {
    if (triangle === source) continue;
    const at = triangle * 9;
    const e1x = data[at + 3]!, e1y = data[at + 4]!, e1z = data[at + 5]!;
    const e2x = data[at + 6]!, e2y = data[at + 7]!, e2z = data[at + 8]!;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const determinant = e1x * px + e1y * py + e1z * pz;
    if (determinant === 0) continue;
    const tx = ox - data[at]!, ty = oy - data[at + 1]!, tz = oz - data[at + 2]!;
    const u = (tx * px + ty * py + tz * pz) / determinant;
    if (!(u >= 0 && u <= 1)) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) / determinant;
    if (!(v >= 0 && u + v <= 1)) continue;
    const distance = (e2x * qx + e2y * qy + e2z * qz) / determinant;
    if (distance > 0 && distance < nearest) nearest = distance;
  }
  return Number.isFinite(nearest) ? nearest : undefined;
}

/**
 * Radius of curvature of one tessellated face, from the angle between
 * neighbouring triangles. Undefined for a flat face.
 */
export function curvatureRadius({ positions, indices }: SurfaceTriangles, [first, last]: readonly [number, number]): number | undefined {
  const edges = new Map<number, number>();
  const vertexCount = positions.length / 3;
  const bends: Array<{ radius: number; area: number }> = [];
  let bentArea = 0;
  const point = (corner: number) => [0, 1, 2].map((axis) => positions[indices[corner]! * 3 + axis]!) as [number, number, number];
  const shapeOf = (triangle: number) => {
    const [a, b, c] = [point(triangle * 3), point(triangle * 3 + 1), point(triangle * 3 + 2)];
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const twiceArea = Math.hypot(...normal);
    return { normal: normal.map((value) => value / (twiceArea || 1)), twiceArea };
  };
  for (let triangle = first; triangle <= last; triangle += 1) {
    for (let side = 0; side < 3; side += 1) {
      const [start, end] = [triangle * 3 + side, triangle * 3 + (side + 1) % 3];
      const [low, high] = [indices[start]!, indices[end]!].sort((left, right) => left - right);
      const edge = low! * vertexCount + high!;
      const neighbour = edges.get(edge);
      if (neighbour === undefined) {
        edges.set(edge, triangle);
        continue;
      }
      const [left, right] = [shapeOf(triangle), shapeOf(neighbour)];
      const cosine = left.normal.reduce((sum, value, axis) => sum + value * right.normal[axis]!, 0);
      const angle = Math.acos(Math.max(-1, Math.min(1, cosine)));
      const [from, to] = [point(start), point(end)];
      const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
      // Edges along the axis of a cylinder carry the bend; the diagonals between them are flat.
      if (!(angle > MINIMUM_BEND) || !(length > 0)) continue;
      const chord = (left.twiceArea + right.twiceArea) / (2 * length);
      const area = left.twiceArea + right.twiceArea;
      bends.push({ radius: chord / (2 * Math.sin(angle / 2)), area });
      bentArea += area;
    }
  }
  let covered = 0;
  for (const bend of bends.sort((left, right) => left.radius - right.radius)) {
    covered += bend.area;
    if (covered >= bentArea / 2) return bend.radius;
  }
  return undefined;
}

const MINIMUM_BEND = Math.PI / 180;

function thicknessPercentile(samples: Array<{ thickness: number; area: number }>): number | undefined {
  const sorted = [...samples].sort((left, right) => left.thickness - right.thickness);
  const total = sorted.reduce((sum, sample) => sum + sample.area, 0);
  let covered = 0;
  for (const sample of sorted) {
    covered += sample.area;
    if (covered >= THIN_SECTION_AREA_SHARE * total) return sample.thickness;
  }
  return undefined;
}
