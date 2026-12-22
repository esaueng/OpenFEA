import type { BucklingResultSummary, ModalResultSummary, ResultSummary, StructuralResultSummary, ThermalResultSummary } from "./index";

export function isModalResultSummary(summary: ResultSummary): summary is ModalResultSummary {
  return "analysisType" in summary && summary.analysisType === "modal_analysis";
}

export function isBucklingResultSummary(summary: ResultSummary): summary is BucklingResultSummary {
  return "analysisType" in summary && summary.analysisType === "linear_buckling";
}

export function isThermalResultSummary(summary: ResultSummary): summary is ThermalResultSummary {
  return "analysisType" in summary && summary.analysisType === "steady_state_thermal";
}

export function isStructuralResultSummary(summary: ResultSummary): summary is StructuralResultSummary {
  return !("analysisType" in summary);
}
