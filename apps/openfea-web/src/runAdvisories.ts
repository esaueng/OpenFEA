import type { DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, selectionRefsFor } from "@openfea/study-core";

import {
  type EstimateAnalysis,
  type EstimateElementOrder,
  type SolveTimeEstimate,
  LONG_RUN_WARNING_SECONDS,
  boundingBoxAspectRatio,
  elementOrderForStudy,
  estimateAnalysisForStudy,
  formatSolveTimeRange,
  isSlenderAspectRatio,
  solveTimeEstimateForStudy
} from "./lib/runTimeEstimate";
import { selectionFaceIds } from "./namedSelections";
import { isPartialFixedSupport } from "./supportDescriptions";
import { loadDisplayLabels } from "./supportLabels";

/**
 * Non-blocking Run-panel warnings (plan 036 Release A). Unlike readiness rows
 * (runReadiness.ts) these never gate Run: they tell the user what a run will
 * cost or where the element choice limits accuracy, before they wait for it.
 */
export interface RunAdvisory {
  id: "long-run" | "load-on-support" | "tet4-bending-locking";
  tone: "warning" | "note";
  title: string;
  text: string;
}

/**
 * Solve-ladder finding (docs/validation/solve-ladder.md): on the 50:1 slender
 * cantilever, Tet4 tip deflection was 10.8–11.9 mm against 12.504 mm from
 * Timoshenko beam theory (5–14% low, converging from below), while Tet10 was
 * within 0.21%. The same stiffening raised Tet4 natural frequencies.
 */
export const TET4_BENDING_LOCKING_NOTE =
  "Linear Tet4 elements are too stiff in bending: on a 50:1 benchmark cantilever they gave 5–14% less deflection than beam theory, where Tet10 was within 1%. " +
  "On a slender or thin part, Tet4 displacements are likely low and natural frequencies high; Tet10 is recommended for bending-dominated parts.";

/** What shortens a run most, by what its time goes into. */
const SHORTER_RUN: Record<EstimateAnalysis, string> = {
  static: "try a coarser mesh",
  modal: "try a coarser mesh or fewer modes",
  dynamic: "try a coarser mesh, an earlier end time or a longer output interval",
  thermal: "try a coarser mesh"
};

/** Whether the Tet4 bending-locking caveat applies: structural static or modal, Tet4, slender or thin by the bounding-box heuristic. */
export function tet4BendingLockingApplies(input: { analysis: EstimateAnalysis | null; elementOrder: EstimateElementOrder; aspectRatio: number | null }): boolean {
  return (input.analysis === "static" || input.analysis === "modal") && input.elementOrder === "Tet4" && isSlenderAspectRatio(input.aspectRatio);
}

export function runAdvisoriesForStudy(study: Study, displayModel: Pick<DisplayModel, "dimensions"> | null | undefined, estimate: SolveTimeEstimate | null = solveTimeEstimateForStudy(study, displayModel)): RunAdvisory[] {
  const advisories: RunAdvisory[] = [];
  const lost = loadsOnFixedFaces(study);
  if (lost.length) {
    const labels = loadDisplayLabels(study.loads);
    const names = lost.map((load) => labels.get(load.id)).join(", ");
    advisories.push({
      id: "load-on-support",
      tone: "warning",
      title: "Load on a fixed face",
      text: lost.length === 1
        ? `${names} acts on a face that is fixed, so the support takes it and the part does not feel it. Move the load or the support to another face.`
        : `${names} act on faces that are fixed, so the supports take them and the part does not feel them. Move the loads or the supports to other faces.`
    });
  }
  if (estimate && estimate.centralSeconds > LONG_RUN_WARNING_SECONDS) {
    advisories.push({
      id: "long-run",
      tone: "warning",
      title: "Long solve expected",
      text: `This run is estimated to take ${formatSolveTimeRange(estimate)}. For a first look, ${SHORTER_RUN[estimate.analysis]}.`
    });
  }
  if (tet4BendingLockingApplies({ analysis: estimateAnalysisForStudy(study), elementOrder: elementOrderForStudy(study), aspectRatio: boundingBoxAspectRatio(displayModel?.dimensions) })) {
    advisories.push({ id: "tet4-bending-locking", tone: "note", title: "Tet4 bending stiffness", text: TET4_BENDING_LOCKING_NOTE });
  }
  return advisories;
}

/** Loads whose faces are all held in every direction: they go straight into the support. */
function loadsOnFixedFaces(study: Study): Load[] {
  if (study.type !== "static_stress" && study.type !== "dynamic_structural") return [];
  const facesOf = (entry: Parameters<typeof selectionRefsFor>[0]) => selectionRefsFor(entry).flatMap((ref) => selectionFaceIds(study, ref));
  const fixed = new Set(study.constraints.filter((constraint) => constraint.type === "fixed" && !isPartialFixedSupport(constraint)).flatMap(facesOf));
  return study.loads.filter((load) => {
    const { selection, controls } = LOAD_DEFINITIONS[load.type];
    const faces = facesOf(load);
    // Loads on a body, and preload between two faces, strain the part all the same.
    return selection === "face" && !controls.includes("opposing_face") && faces.length > 0 && faces.every((face) => fixed.has(face));
  });
}
