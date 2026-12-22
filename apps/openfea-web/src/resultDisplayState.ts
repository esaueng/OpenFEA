import { isModeShapeResultSummary, studyTypeOfResult } from "@openfea/schema";
import type { ResultField, ResultSummary, StressComponent, Study } from "@openfea/schema";
import type { SolverSurfaceMesh } from "./projectFile";
import { selectActiveResultField } from "./resultSelection";
import type { ResultMode } from "./workspaceViewTypes";

export interface ResultDisplayEligibilityInput {
  studyType: Study["type"];
  summary: ResultSummary | null;
  fields: ResultField[];
  completedRunId: string;
  resultMode: ResultMode;
  stressComponent?: StressComponent;
  surfaceMesh?: SolverSurfaceMesh;
  frameIndex?: number;
  modeIndex?: number;
}

export function resultSummaryMatchesStudy(summary: ResultSummary, studyType: Study["type"]): boolean {
  return studyTypeOfResult(summary) === studyType;
}

export function isResultDisplayEligible({
  studyType,
  summary,
  fields,
  completedRunId,
  resultMode,
  stressComponent,
  surfaceMesh,
  frameIndex,
  modeIndex
}: ResultDisplayEligibilityInput): boolean {
  if (!summary || !completedRunId || !resultSummaryMatchesStudy(summary, studyType)) return false;
  if (isModeShapeResultSummary(summary)) {
    if (resultMode !== "mode_shape") return false;
    // Mode shapes are produced as one immutable bundle and then expanded into
    // phase frames in memory. A stale upstream field runId must not hide an
    // otherwise valid completed modal result; the run start clears old fields
    // before this bundle is installed.
    return fields.some((field) => field.type === "mode_shape" && (modeIndex === undefined || field.modeIndex === modeIndex));
  }
  const currentRunFields = fields.filter((field) => field.runId === completedRunId);
  if (!currentRunFields.length) return false;
  return Boolean(selectActiveResultField({
    fields: currentRunFields,
    resultMode,
    stressComponent,
    surfaceMesh,
    frameIndex,
    modeIndex
  }).scalarField);
}
