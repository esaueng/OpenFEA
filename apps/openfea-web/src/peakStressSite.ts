import type { OpenFEAModelJson, SolverSurfaceMesh } from "@openfea/core";

/** Where the stress curve of a corner or held edge ends, in shares of the usual distance. Beyond, the place no longer matters. */
export const CURVE_REACH = 5;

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
  const nodes = nodesOfElement(model, peak.elementIndex);
  return nodes.length === 4 ? mostLoadedSurfaceNode(nodes, surfaceMesh, averaged) ?? peak.surfaceNodeIndex : peak.surfaceNodeIndex;
}

/** Of these nodes the one on the surface with the highest averaged value, as an index into the surface mesh. */
export function mostLoadedSurfaceNode(nodes: readonly number[], { nodeMap }: Pick<SolverSurfaceMesh, "nodeMap">, averaged: ArrayLike<number>): number | undefined {
  let best: number | undefined;
  nodeMap.forEach((node, index) => {
    if (nodes.includes(node) && (best === undefined || (averaged[index] ?? 0) > (averaged[best] ?? 0))) best = index;
  });
  return best;
}

/** The nodes of an element, counted over all blocks. */
export function nodesOfElement({ elementBlocks }: Pick<OpenFEAModelJson, "elementBlocks">, element: number): number[] {
  let first = 0;
  for (const { connectivity, type } of elementBlocks) {
    const size = nodesPerElement(type);
    const start = (element - first) * size;
    if (start < connectivity.length) return connectivity.slice(start, start + size);
    first += connectivity.length / size;
  }
  return [];
}

export function nodesPerElement(type: OpenFEAModelJson["elementBlocks"][number]["type"]): number {
  return type === "Tet4" ? 4 : 10;
}

/** The one of two regions' peaks that is closer to its limit. */
export function moreLoaded<Peak extends { stress: number; safetyFactor?: number }>(left: Peak | undefined, right: Peak | undefined): Peak | undefined {
  if (!left || !right) return left ?? right;
  const rightIsWorse = left.safetyFactor !== undefined && right.safetyFactor !== undefined ? right.safetyFactor < left.safetyFactor : right.stress > left.stress;
  return rightIsWorse ? right : left;
}
