import { IMPORTED_PROJECT_SOLVER, classifyResultProvenance, isPreviewResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, ResultField, ResultProvenance, ResultSummary, Study } from "@openfea/schema";
import { isComplexGeometry } from "@openfea/core-adapter";

export const PREVIEW_GEOMETRY_WARNING = "This rough preview was not solved on the real shape of the part, so its bent shape is not shown.";
export const INVALID_REACTION_WARNING = "The force at the supports is not known for this result.";

export interface ResultTierChip {
  label: string;
  /** computed: production FEA; approximation: preview/estimate; reference: closed-form benchmark. */
  tone: "computed" | "approximation" | "reference" | "historical" | "unknown";
  description: string;
}

/**
 * The visible tier chip shown beside a result's verdict and headline. It is a pure
 * presentation of `classifyResultProvenance`: it never promotes or merges tiers, so
 * a preview or estimate can never read as computed FEA (and vice versa).
 */
export function resultTierChip(provenance: ResultProvenance | undefined): ResultTierChip {
  const tier = classifyResultProvenance(provenance);
  if (tier === "production_fea") {
    return {
      label: "Computed FEA",
      tone: "computed",
      description: provenance?.meshSource === "structured_block_core"
        ? "Solved by the finite-element solver on a structured tetrahedral mesh of the block."
        : "Solved by the finite-element solver on the generated volume mesh."
    };
  }
  if (tier === "core_preview") return { label: "Preview (coarse proxy)", tone: "approximation", description: "Solved on a coarse block proxy of the geometry, not on a volume mesh of the real part. Use it for orientation only." };
  if (tier === "local_estimate") return { label: "Estimate, not FEA", tone: "approximation", description: "Approximate estimate, not a finite-element solve. Do not use it for design decisions." };
  if (tier === "analytical_benchmark") return { label: "Analytical benchmark", tone: "reference", description: "Closed-form reference solution used to check the solver, not a solve of this part." };
  if (tier === "imported_file") {
    const origin = provenance?.solver === IMPORTED_PROJECT_SOLVER ? "and how they were computed is not recorded" : "which says that the finite-element solver computed them";
    return { label: "From project file", tone: "unknown", description: `These results came with a project file, ${origin}. Run the study again to confirm them.` };
  }
  if (tier === "imported_legacy") return { label: "Legacy result", tone: "historical", description: "Historical result from a retired backend. Re-run to get a current result." };
  return { label: "Unverified source", tone: "unknown", description: "The result does not state how it was produced." };
}

export function hasPreviewResultProvenance(summary: ResultSummary | undefined, fields: ResultField[] = []): boolean {
  return isPreviewResultProvenance(summary?.provenance) || fields.some((field) => isPreviewResultProvenance(field.provenance));
}

export function shouldBlockPreviewResultsForDisplayModel(displayModel: DisplayModel, summary: ResultSummary | undefined, fields: ResultField[] = [], study?: Study): boolean {
  return isComplexGeometry(displayModel, study) && hasPreviewResultProvenance(summary, fields);
}

export function hasNonzeroAppliedLoads(study: Study): boolean {
  return study.loads.some((load) => {
    const value = Number(load.parameters.value);
    return Number.isFinite(value) && value > 0;
  });
}

export function hasInvalidReactionForce(summary: ResultSummary | undefined, study?: Study): boolean {
  if (!summary || !isStructuralResultSummary(summary)) return false;
  const reaction = Number(summary?.reactionForce);
  return Boolean(study && hasNonzeroAppliedLoads(study) && (!Number.isFinite(reaction) || reaction <= 0));
}

export function hasUnavailableReactionDiagnostic(summary: ResultSummary | undefined): boolean {
  return Boolean(summary?.diagnostics?.some((diagnostic) => /reaction force unavailable/i.test(diagnostic.message)));
}

export function canShowReverseLoadCapacity(summary: ResultSummary, displayModel: DisplayModel, fields: ResultField[], study: Study): boolean {
  // Stress grows in proportion to the load only while nothing opens, slides or yields.
  if (!isStructuralResultSummary(summary) || summary.nonlinear) return false;
  if (summary.provenance?.kind !== "opencae_core_fea" || summary.provenance.resultSource !== "computed") return false;
  if (shouldBlockPreviewResultsForDisplayModel(displayModel, summary, fields, study)) return false;
  if (hasInvalidReactionForce(summary, study)) return false;
  if (hasUnavailableReactionDiagnostic(summary)) return false;
  return true;
}

/** Readable name for a solver method id; an id this build does not know keeps its own words. */
export function solverMethodLabel(method: string): string {
  switch (method) {
    case "sparse_static": return "Linear static";
    case "nonlinear_static": return "Nonlinear static, load applied in steps";
    case "shift_invert_buckling": return "Linear buckling eigensolver";
    case "modal_superposition": return "Superposition of vibration shapes";
    case "mdof_dynamic": return "Linear transient, Newmark average acceleration";
    case "block_shift_invert_modal": return "Block shift-invert eigensolver";
    case "sparse_steady_thermal": return "Steady heat conduction";
    default: return method.replaceAll("_", " ");
  }
}
