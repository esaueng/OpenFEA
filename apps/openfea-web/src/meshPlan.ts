// What meshing a study would give, worked out before meshing, for the Mesh panel.
import type { DisplayModel, Study } from "@openfea/schema";
import { geometrySourceForStudy, isComplexGeometry, structuredBlockGrid } from "@openfea/core-adapter";
import { bracketSizeWithinNodeBudget, LARGEST_MESHER_SIZE_RATIO, meshNodeBudget, sizeWithinNodeBudget } from "@openfea/mesh-intake/meshSizing";
import { studySolver } from "@openfea/study-core";
import { bracketDescriptorForMesh } from "./lib/meshEstimates";
import { studyRequestedElementOrder } from "./meshLocalSizing";
import type { StepMeshPlan } from "./stepMeshPlan";

export type MeshPlan = {
  /** The element size in mm that the mesh settings ask for. */
  sizeMm: number;
  /** Nodes at that size. */
  nodes: number;
  /** The block grid is counted; a free mesh is estimated. */
  exact: boolean;
  /** Set when that is more than the browser solves: the mesh then uses about `sizeMm`. */
  coarser?: { sizeMm: number; maxNodes: number };
  /** The mesher never makes larger elements than this. */
  largestSizeMm?: number;
};

/** Null for geometry that cannot be meshed, and for a STEP part until its faces are read. */
export function meshPlanForStudy(study: Study, displayModel: DisplayModel, stepPlan: StepMeshPlan | null | undefined): MeshPlan | null {
  if (displayModel.nativeCad?.format === "step") return stepPlan ? planForStepPart(study, stepPlan) : null;
  const geometry = geometrySourceForStudy(study, displayModel);
  if (geometry?.kind === "sample_procedural" && geometry.sampleId === "bracket") {
    const descriptor = bracketDescriptorForMesh(geometry.descriptor ?? {}, study.meshSettings);
    const sizeMm = descriptor.meshSize;
    const { size: fitting, requestedNodes, maxNodes } = bracketSizeWithinNodeBudget(descriptor, sizeMm, studyRequestedElementOrder(study.solverSettings as Record<string, unknown> | undefined), studySolver(study));
    const { x, y, z } = displayModel.dimensions ?? { x: Number.NaN, y: 0, z: 0 };
    return {
      sizeMm,
      nodes: requestedNodes,
      exact: false,
      ...(fitting > sizeMm ? { coarser: { sizeMm: fitting, maxNodes } } : {}),
      ...(Number.isFinite(x) ? { largestSizeMm: largestMesherSizeMm(Math.hypot(x, y, z)) } : {})
    };
  }
  if (geometry?.kind !== "structured_block" || isComplexGeometry(displayModel, study)) return null;
  const { cellSizeMm, nodes, coarsened } = structuredBlockGrid(displayModel, study);
  return coarsened
    ? { sizeMm: coarsened.requestedSizeMm, nodes: coarsened.requestedNodes, exact: true, coarser: { sizeMm: cellSizeMm, maxNodes: coarsened.maxNodes } }
    : { sizeMm: cellSizeMm, nodes, exact: true };
}

/**
 * The estimate was fitted to meshes by Gmsh. In the median of the one-body STEP
 * parts of this repository, at three presets, our mesher makes 1.4 times as many nodes.
 */
const OWN_NODES_OVER_ESTIMATE = 1.4;

function planForStepPart(study: Study, { part, mesher, solver, sizing, localSizing }: StepMeshPlan): MeshPlan {
  const elementOrder = studyRequestedElementOrder(study.solverSettings as Record<string, unknown> | undefined);
  const estimate = localSizing?.estimate ?? sizing.estimate;
  const nodes = Math.round((elementOrder === 2 ? estimate.tet10Nodes : estimate.tet4Nodes) * (mesher === "openfea" ? OWN_NODES_OVER_ESTIMATE : 1));
  const maxNodes = meshNodeBudget(part, solver);
  return {
    sizeMm: sizing.size,
    nodes,
    exact: false,
    // The local sizing section has its own words for local sizes that do not fit.
    ...(nodes > maxNodes && !localSizing?.preflight.message
      ? { coarser: { sizeMm: sizeWithinNodeBudget(part, sizing.size, elementOrder, nodes, maxNodes), maxNodes } }
      : {}),
    largestSizeMm: largestMesherSizeMm(part.diagonal)
  };
}

function largestMesherSizeMm(diagonalMm: number): number {
  return Number((LARGEST_MESHER_SIZE_RATIO * diagonalMm).toPrecision(3));
}
