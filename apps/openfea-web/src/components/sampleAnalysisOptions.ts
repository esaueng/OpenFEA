import { STUDY_ANALYSIS_TYPES } from "@openfea/schema/analysisTypes";
import { STUDY_TYPE_LABELS } from "@openfea/study-core/studyTypeLabels";
import type { SampleAnalysisType } from "../lib/api";

export interface SampleAnalysisOption {
  id: SampleAnalysisType;
  /** The registry's label, spelled out where the short form says little on its own. */
  name: string;
  /** What the analysis answers, for someone who does not know its name. */
  question: string;
}

const QUESTIONS: Record<SampleAnalysisType, string> = {
  static_stress: "Does it hold, and how far does it bend?",
  linear_buckling: "Will a slender part fold under a push?",
  modal_analysis: "At which frequencies does it ring?",
  harmonic_response: "How far does it shake at each frequency?",
  dynamic_structural: "What does a sudden or changing load do?",
  steady_state_thermal: "How warm does it get, and where?"
};

export function sampleAnalysisOptionFor(id: SampleAnalysisType): SampleAnalysisOption {
  return { id, name: id === "static_stress" ? "Static stress" : STUDY_TYPE_LABELS[id].label, question: QUESTIONS[id] };
}

export const SAMPLE_ANALYSIS_OPTIONS: readonly SampleAnalysisOption[] = STUDY_ANALYSIS_TYPES.map(sampleAnalysisOptionFor);
