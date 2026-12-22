import { useEffect, useState } from "react";
import type { SampleAnalysisType, SampleModelId } from "../../lib/api";
import { SampleAnalysisPicker } from "../SampleAnalysisPicker";
import { SampleOptionCard } from "../SampleOptionCard";
import { sampleAnalysisOptionFor } from "../sampleAnalysisOptions";
import { sampleStudiesFor, sampleStudyFor } from "../sampleOptions";

interface SampleChooserProps {
  sampleModel: SampleModelId;
  analysisType: SampleAnalysisType;
  onLoadSample: (sample: SampleModelId, analysisType: SampleAnalysisType) => void;
}

/** The samples of the start screen inside a project: choose first, then open. */
export function SampleChooser({ sampleModel, analysisType, onLoadSample }: SampleChooserProps) {
  const [pendingModel, setPendingModel] = useState(sampleModel);
  const [pendingAnalysisType, setPendingAnalysisType] = useState(analysisType);
  useEffect(() => setPendingModel(sampleModel), [sampleModel]);
  useEffect(() => setPendingAnalysisType(analysisType), [analysisType]);
  // Not every part is offered for every analysis, so the choice falls back to one that is.
  const pending = sampleStudyFor(pendingModel, pendingAnalysisType);
  const { name, question } = sampleAnalysisOptionFor(pendingAnalysisType);

  return (
    <div className="sample-chooser">
      <SampleAnalysisPicker compact value={pendingAnalysisType} onSelect={setPendingAnalysisType} />
      <p className="panel-copy">{question}</p>
      <div className="sample-option-grid panel-sample-grid" role="group" aria-label={`${name} samples`}>
        {sampleStudiesFor(pendingAnalysisType).map((option) => (
          <SampleOptionCard
            key={option.id}
            option={option}
            selected={pending.id === option.id}
            compact
            onSelect={setPendingModel}
            onOpen={(sample) => onLoadSample(sample, pendingAnalysisType)}
          />
        ))}
      </div>
      <button className="secondary wide" type="button" onClick={() => onLoadSample(pending.id, pendingAnalysisType)}>
        {`Open ${pending.shortTitle.toLowerCase()} sample`}
      </button>
    </div>
  );
}
