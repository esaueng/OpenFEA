import type { BoundaryConditionJson, OpenFEAModelJson, SolverSurfaceMesh } from "@openfea/core";

type Vec3 = [number, number, number];

export type PeakStressSite = "support_edge" | "inside_corner" | "elsewhere";

export interface PeakStressLocation {
  /** Solver-frame position in millimetres. */
  pointMm: Vec3;
  site: PeakStressSite;
  /** Straight-line distance to the nearest clamped node; absent when nothing is clamped. */
  distanceToSupportMm?: number;
}

/**
 * Turn between adjacent facets that counts as a sharp inside corner. A drilled
 * hole or fillet meshed with eight or more facets turns 45 degrees or less per
 * edge, a modelled right-angle corner turns 90.
 */
const SHARP_TURN_DEGREES = 50;

export function solverLengthToMm(model: Pick<OpenFEAModelJson, "coordinateSystem">): number {
  return solverUnitsToMm(model.coordinateSystem?.solverUnits ?? "m-N-s-Pa");
}

export function solverUnitsToMm(units: "m-N-s-Pa" | "mm-N-s-MPa"): number {
  switch (units) {
    case "m-N-s-Pa": return 1000;
    case "mm-N-s-MPa": return 1;
  }
}

/**
 * A linear element holds one stress for all its nodes, so which of them the
 * solver names is only node order. The peak of the part's stress field is at
 * the one its neighbours load hardest.
 */
export function peakStressNode(
  model: OpenFEAModelJson,
  surfaceMesh: SolverSurfaceMesh | undefined,
  peak: { surfaceNodeIndex: number; elementIndex?: number } | undefined,
  averaged: ArrayLike<number> | undefined
): number | undefined {
  if (!peak || peak.elementIndex === undefined || !surfaceMesh || !averaged) return peak?.surfaceNodeIndex;
  let first = 0;
  for (const block of model.elementBlocks) {
    const nodesPerElement = block.type === "Tet4" ? 4 : 10;
    const local = peak.elementIndex - first;
    first += block.connectivity.length / nodesPerElement;
    if (peak.elementIndex >= first) continue;
    if (block.type !== "Tet4") return peak.surfaceNodeIndex;
    const nodes = new Set(block.connectivity.slice(local * 4, local * 4 + 4));
    return surfaceMesh.nodeMap.reduce(
      (best, node, index) => (nodes.has(node) && (averaged[index] ?? 0) > (averaged[best] ?? 0) ? index : best),
      peak.surfaceNodeIndex
    );
  }
  return peak.surfaceNodeIndex;
}

/**
 * Says whether a reported stress peak sits where linear elasticity has no finite
 * answer: beside a clamped region or on a sharp inside corner. There the peak
 * grows with every refinement, so it is a property of the mesh, not the part.
 */
export function locatePeakStress(
  model: OpenFEAModelJson,
  surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles" | "nodeMap">,
  surfaceNodeIndex: number
): PeakStressLocation | null {
  const peak = surfaceMesh.nodes[surfaceNodeIndex];
  if (!peak) return null;
  const toMm = solverLengthToMm(model);
  const ring = trianglesAround(surfaceMesh.triangles, new Set([surfaceNodeIndex]));
  const localEdge = meanEdgeLength(surfaceMesh, ring);
  const supportDistance = distanceToClampedNodes(model, peak);
  const onInsideCorner = touchesSharpInsideCorner(surfaceMesh, surfaceNodeIndex);
  // Two surface edges are one quadratic element or two linear ones: the band the
  // clamp's own stress concentration is resolved over.
  const site: PeakStressSite = supportDistance !== null && supportDistance <= 2 * localEdge
    ? "support_edge"
    : onInsideCorner
      ? "inside_corner"
      : "elsewhere";
  return {
    pointMm: [peak[0] * toMm, peak[1] * toMm, peak[2] * toMm],
    site,
    ...(supportDistance !== null ? { distanceToSupportMm: supportDistance * toMm } : {})
  };
}

/**
 * Nodes held in two or more directions. One held direction is a symmetry plane
 * or a roller, which meets a free face without a stress singularity.
 */
function distanceToClampedNodes(model: OpenFEAModelJson, point: Vec3): number | null {
  const heldDirections = new Map<number, Set<string>>();
  const hold = (nodes: Iterable<number>, components: readonly string[]) => {
    for (const node of nodes) {
      const held = heldDirections.get(node) ?? new Set<string>();
      components.forEach((component) => held.add(component));
      heldDirections.set(node, held);
    }
  };
  for (const condition of model.boundaryConditions) {
    if (condition.type === "fixed") hold(nodesOfCondition(model, condition), condition.components);
    else if (condition.type === "prescribedDisplacement") hold(nodesOfCondition(model, condition), [condition.component]);
  }
  let nearest = Number.POSITIVE_INFINITY;
  const coordinates = model.nodes.coordinates;
  for (const [node, held] of heldDirections) {
    if (held.size < 2) continue;
    nearest = Math.min(nearest, Math.hypot(
      coordinates[node * 3]! - point[0],
      coordinates[node * 3 + 1]! - point[1],
      coordinates[node * 3 + 2]! - point[2]
    ));
  }
  return Number.isFinite(nearest) ? nearest : null;
}

function nodesOfCondition(model: OpenFEAModelJson, condition: BoundaryConditionJson): Iterable<number> {
  if ("nodeSet" in condition && condition.nodeSet) {
    return model.nodeSets.find((set) => set.name === condition.nodeSet)?.nodes ?? [];
  }
  if (!("surfaceSet" in condition) || !condition.surfaceSet) return [];
  const facetIds = new Set(model.surfaceSets?.find((set) => set.name === condition.surfaceSet)?.facets ?? []);
  const nodes = new Set<number>();
  for (const facet of model.surfaceFacets ?? []) {
    if (facetIds.has(facet.id)) facet.nodes.forEach((node) => nodes.add(node));
  }
  return nodes;
}

function touchesSharpInsideCorner(surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles">, surfaceNodeIndex: number): boolean {
  const { nodes, triangles } = surfaceMesh;
  const outward = Math.sign(signedVolume(nodes, triangles));
  if (outward === 0) return false;
  const nearNodes = new Set(trianglesAround(triangles, new Set([surfaceNodeIndex])).flatMap((index) => triangles[index]!));
  const edgeOwners = new Map<string, number[]>();
  for (const index of trianglesAround(triangles, nearNodes)) {
    const triangle = triangles[index]!;
    for (let side = 0; side < 3; side += 1) {
      const from = triangle[side]!;
      const to = triangle[(side + 1) % 3]!;
      if (!nearNodes.has(from) || !nearNodes.has(to)) continue;
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      edgeOwners.set(key, [...(edgeOwners.get(key) ?? []), index]);
    }
  }
  const minimumTurn = Math.cos((SHARP_TURN_DEGREES * Math.PI) / 180);
  for (const [key, owners] of edgeOwners) {
    if (owners.length !== 2) continue;
    const left = triangles[owners[0]!]!;
    const right = triangles[owners[1]!]!;
    const leftNormal = unitNormal(nodes, left, outward);
    const rightNormal = unitNormal(nodes, right, outward);
    if (!leftNormal || !rightNormal || dot(leftNormal, rightNormal) > minimumTurn) continue;
    const edge = key.split(":").map(Number);
    const opposite = right.find((node) => !edge.includes(node));
    if (opposite === undefined) continue;
    // Material folds towards the other facet's outward side only at a re-entrant edge.
    if (dot(leftNormal, subtract(nodes[opposite]!, nodes[edge[0]!]!)) > 0) return true;
  }
  return false;
}

function trianglesAround(triangles: readonly Vec3[], nodes: ReadonlySet<number>): number[] {
  const indices: number[] = [];
  for (let index = 0; index < triangles.length; index += 1) {
    if (triangles[index]!.some((node) => nodes.has(node))) indices.push(index);
  }
  return indices;
}

function meanEdgeLength(surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles">, triangleIndices: readonly number[]): number {
  let total = 0;
  for (const index of triangleIndices) {
    const triangle = surfaceMesh.triangles[index]!;
    for (let side = 0; side < 3; side += 1) {
      total += Math.hypot(...subtract(surfaceMesh.nodes[triangle[side]!]!, surfaceMesh.nodes[triangle[(side + 1) % 3]!]!));
    }
  }
  return triangleIndices.length ? total / (triangleIndices.length * 3) : 0;
}

function signedVolume(nodes: readonly Vec3[], triangles: readonly Vec3[]): number {
  let volume = 0;
  for (const [a, b, c] of triangles) volume += dot(nodes[a]!, cross(nodes[b]!, nodes[c]!)) / 6;
  return volume;
}

function unitNormal(nodes: readonly Vec3[], triangle: Vec3, outward: number): Vec3 | null {
  const normal = cross(subtract(nodes[triangle[1]]!, nodes[triangle[0]]!), subtract(nodes[triangle[2]]!, nodes[triangle[0]]!));
  const length = Math.hypot(...normal) * outward;
  return length === 0 ? null : [normal[0] / length, normal[1] / length, normal[2] / length];
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
