import type { SampleAnalysisType } from "../lib/api";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";
import "../styles/samples.css";

interface SampleAnalysisPickerProps {
  value: SampleAnalysisType;
  onSelect: (analysisType: SampleAnalysisType) => void;
  /** Names only, for the inspector. The start screen also shows what each analysis answers. */
  compact?: boolean;
}

/** Every analysis there is a sample for, as one list of toggle buttons. */
export function SampleAnalysisPicker({ value, onSelect, compact = false }: SampleAnalysisPickerProps) {
  return (
    <div className={`sample-analysis-picker ${compact ? "compact" : ""}`.trim()} role="group" aria-label="Analysis type">
      {SAMPLE_ANALYSIS_OPTIONS.map((option) => (
        <button key={option.id} type="button" aria-pressed={value === option.id} title={compact ? option.question : undefined} onClick={() => onSelect(option.id)}>
          <strong>{option.name}</strong>
          {!compact && <small>{option.question}</small>}
        </button>
      ))}
    </div>
  );
}
