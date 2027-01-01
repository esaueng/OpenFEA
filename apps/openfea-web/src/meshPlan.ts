// What meshing a study would give, worked out before meshing, for the Mesh panel.
import type { DisplayModel, Study } from "@openfea/schema";
import { geometrySourceForStudy, isComplexGeometry, structuredBlockGrid } from "@openfea/core-adapter";
import { largestMeshSize, meshNodeBudget, sizeWithinNodeBudget } from "@openfea/mesh-intake/meshSizing";
import { isSampleBracket } from "./bracketGeometryMigration";
import { planBracketMesh } from "./bracketMeshPlan";
import { studyRequestedElementOrder } from "./meshLocalSizing";
import { mesherOf } from "./meshMaker";
import type { StepMeshPlan } from "./stepMeshPlan";

export type MeshPlan = {
  /** The element size in mm that the mesh settings ask for, or the largest one where they ask for more on a STEP part. */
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
    if (!isSampleBracket(geometry, displayModel)) return null;
    const plan = planForStepPart(study, planBracketMesh(study));
    // Gmsh used to mesh this sample at other sizes, and a saved project can hold such a mesh.
    const { summary } = study.meshSettings;
    const storedMm = mesherOf(summary) === "gmsh" ? summary?.density?.requestedMeshSizeMm : undefined;
    return typeof storedMm === "number" ? { sizeMm: storedMm, nodes: summary!.nodes, exact: false, largestSizeMm: plan.largestSizeMm } : plan;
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
    sizeMm: sizing.usedSize,
    nodes,
    exact: false,
    // The local sizing section has its own words for local sizes that do not fit.
    ...(nodes > maxNodes && !localSizing?.preflight.message
      ? { coarser: { sizeMm: sizeWithinNodeBudget(part, sizing.usedSize, elementOrder, nodes, maxNodes), maxNodes } }
      : {}),
    largestSizeMm: largestMeshSize(part.diagonal)
  };
}
