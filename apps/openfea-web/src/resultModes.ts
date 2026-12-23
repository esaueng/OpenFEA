import type { ResultSummary } from "@openfea/schema";
import { isStructuralResultSummary, studyTypeOfResult } from "@openfea/schema/resultKinds";
import { STUDY_TYPES } from "@openfea/study-core";
import type { ResultMode } from "./workspaceViewTypes";

export function compatibleResultModeForSummary(summary: ResultSummary | null | undefined, currentMode: ResultMode): ResultMode {
  if (!summary) return currentMode;
  const modes = resultModesForSummary(summary);
  return modes.includes(currentMode) ? currentMode : modes[0]!;
}

/** The plots a result has, the one a finished run opens on first. */
export function resultModesForSummary(summary: ResultSummary): readonly ResultMode[] {
  const modes: readonly ResultMode[] = STUDY_TYPES[studyTypeOfResult(summary)].resultFields;
  if (!isStructuralResultSummary(summary)) return modes;
  return modes.filter((mode) => {
    if (mode === "contact_pressure") return Boolean(summary.nonlinear?.contacts?.length);
    if (mode === "plastic_strain") return Boolean(summary.nonlinear?.plasticity);
    return true;
  });
}
