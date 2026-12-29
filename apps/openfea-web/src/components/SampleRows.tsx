import { useId } from "react";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { AnalysisDrawing } from "./AnalysisDrawing";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";
import { FIRST_SAMPLE, sampleStudiesFor } from "./sampleOptions";

interface SampleRowsProps {
  onOpen: (sample: SampleModelId, analysisType: SampleAnalysisType) => void;
  /** The one to try first stands out and says what to do with it. */
  showsFirst?: boolean;
}

/** Every sample part with every analysis it is set up for. Choosing one opens it. */
export function SampleRows({ onOpen, showsFirst = false }: SampleRowsProps) {
  const id = useId();
  return (
    <ul className="sample-rows">
      {SAMPLE_ANALYSIS_OPTIONS.flatMap(({ id: analysisType, name }) => sampleStudiesFor(analysisType).map((sample) => {
        const textId = `${id}-${analysisType}-${sample.id}`;
        const isFirst = showsFirst && sample.id === FIRST_SAMPLE.id && analysisType === FIRST_SAMPLE.analysisType;
        return (
          <li key={textId} className={isFirst ? "first-sample" : undefined}>
            <button type="button" aria-label={`${sample.shortTitle}, ${name}`} aria-describedby={isFirst ? `${textId}-first ${textId}` : textId} onClick={() => onOpen(sample.id, analysisType)}>
              {isFirst ? <PulledBracket /> : <AnalysisDrawing type={analysisType} />}
              <strong>{sample.shortTitle}{isFirst ? <em id={`${textId}-first`}>Start here</em> : null}</strong>
              <span id={textId}>{isFirst ? <b>Pull the arrow to change the load, then press Run. </b> : null}{sample.lesson} <small>{sample.support}, {sample.load}.</small></span>
              <small>{name}</small>
            </button>
          </li>
        );
      }))}
    </ul>
  );
}

/** The bracket as it opens: with the handle on its arrow. */
function PulledBracket() {
  return (
    <svg className="pulled-bracket" viewBox="0 12 124 132" width={124} height={132} aria-hidden="true">
      <path className="side" d="M8 93 85.9 138V66L72.1 58v61L8 82z" />
      <path className="top" d="M37.4 65l64.1 37-29.4 17L8 82zM101.5 41l13.9 8-29.5 17-13.8-8z" />
      <path className="end" d="M115.4 121l-29.5 17V66l29.5-17z" />
      <path className="arrow" d="M53.5 30.3 78 44.4" />
      <path className="head" d="m90 51.4-15.6-1.6 5.8-10z" />
      <circle className="arrow" cx="48.5" cy="27.4" r="5.5" />
    </svg>
  );
}
