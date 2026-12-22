import type { BucklingResultSummary, ModalResultSummary, ResultSummary, StructuralResultSummary, SupportedStudyType, ThermalResultSummary } from "./index";

export function isModalResultSummary(summary: ResultSummary): summary is ModalResultSummary {
  return "analysisType" in summary && summary.analysisType === "modal_analysis";
}

export function isBucklingResultSummary(summary: ResultSummary): summary is BucklingResultSummary {
  return "analysisType" in summary && summary.analysisType === "linear_buckling";
}

/** Results that are a set of mode shapes, whose size and sign have no meaning. */
export function isModeShapeResultSummary(summary: ResultSummary): summary is ModalResultSummary | BucklingResultSummary {
  return isModalResultSummary(summary) || isBucklingResultSummary(summary);
}

export function isThermalResultSummary(summary: ResultSummary): summary is ThermalResultSummary {
  return "analysisType" in summary && summary.analysisType === "steady_state_thermal";
}

export function isStructuralResultSummary(summary: ResultSummary): summary is StructuralResultSummary {
  return !("analysisType" in summary);
}

/** The analysis that produced a result, read from the result itself. */
export function studyTypeOfResult(summary: ResultSummary): SupportedStudyType {
  if (!isStructuralResultSummary(summary)) return summary.analysisType;
  if (summary.transient) return "dynamic_structural";
  return summary.frequencyResponse ? "harmonic_response" : "static_stress";
}
