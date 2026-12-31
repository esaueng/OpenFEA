import { useId } from "react";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { AnalysisDrawing } from "./AnalysisDrawing";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";
import { sampleStudiesFor } from "./sampleOptions";

interface SampleRowsProps {
  onOpen: (sample: SampleModelId, analysisType: SampleAnalysisType) => void;
}

/** Every sample part with every analysis it is set up for. Choosing one opens it. */
export function SampleRows({ onOpen }: SampleRowsProps) {
  const id = useId();
  return (
    <ul className="sample-rows">
      {SAMPLE_ANALYSIS_OPTIONS.flatMap(({ id: analysisType, name }) => sampleStudiesFor(analysisType).map((sample) => {
        const textId = `${id}-${analysisType}-${sample.id}`;
        return (
          <li key={textId}>
            <button type="button" aria-label={`${sample.shortTitle}, ${name}`} aria-describedby={textId} onClick={() => onOpen(sample.id, analysisType)}>
              <AnalysisDrawing type={analysisType} />
              <strong>{sample.shortTitle}</strong>
              <span id={textId}>{sample.lesson} <small>{sample.support}, {sample.load}.</small></span>
              <small>{name}</small>
            </button>
          </li>
        );
      }))}
    </ul>
  );
}
