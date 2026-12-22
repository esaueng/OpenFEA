import { STUDY_ANALYSIS_TYPES } from "@openfea/schema/analysisTypes";
import { STUDY_TYPE_LABELS } from "@openfea/study-core/studyTypeLabels";
import type { SampleAnalysisType } from "../lib/api";

export interface SampleAnalysisOption {
  id: SampleAnalysisType;
  label: string;
  fullLabel: string;
}

export function sampleAnalysisOptionFor(id: SampleAnalysisType): SampleAnalysisOption {
  const { label, fullLabel } = STUDY_TYPE_LABELS[id];
  return { id, label, fullLabel };
}

export const SAMPLE_ANALYSIS_OPTIONS: readonly SampleAnalysisOption[] = STUDY_ANALYSIS_TYPES.map(sampleAnalysisOptionFor);
