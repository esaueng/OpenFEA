import { useState } from "react";
import type { SupportedStudyType } from "@openfea/schema";
import type { SampleAnalysisType } from "../lib/api";
import { AnalysisDrawing } from "./AnalysisDrawing";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";

export interface PickedQuestions {
  /** The ticked ones, which the own part is asked, in the order of the list. */
  questions: readonly SupportedStudyType[];
  /** The one that is answered on the sample beside them. */
  shown: SampleAnalysisType;
}

interface StartQuestionsProps {
  value: PickedQuestions;
  /** A part is being read, which opens with the ones that were ticked when it was chosen. */
  disabled: boolean;
  onChange: (value: PickedQuestions) => void;
}

/** What can be asked of a part. A press on a question shows it on the sample, and as long as it is the only one, the own part is asked the same. */
export function StartQuestions({ value: { questions, shown }, disabled, onChange }: StartQuestionsProps) {
  const [keptLast, setKeptLast] = useState(false);

  function show(type: SampleAnalysisType) {
    setKeptLast(false);
    onChange({ questions: questions.length > 1 ? questions : [type], shown: type });
  }

  function tick(type: SampleAnalysisType) {
    const next = SAMPLE_ANALYSIS_OPTIONS.map(({ id }) => id).filter((id) => questions.includes(id) !== (id === type));
    // A project is made of its studies, so one stays.
    setKeptLast(!next.length);
    if (next.length) onChange({ questions: next, shown: next.includes(type) ? type : shown });
  }

  return (
    <section className="start-questions" aria-labelledby="start-questions-title">
      <div className="start-heading">
        <h2 id="start-questions-title">1. Pick a question</h2>
        <p id="start-questions-note" role="status">{keptLast ? "One question stays ticked. Tick another one first." : "Tick all that you want to ask your own part."}</p>
      </div>
      <div className="start-question-list" role="group" aria-labelledby="start-questions-title" aria-describedby="start-questions-note">
        {SAMPLE_ANALYSIS_OPTIONS.map(({ id, name, question }) => (
          <div key={id} className="start-question">
            <label>
              <input className="visually-hidden" type="radio" name="start-question" checked={id === shown} disabled={disabled} onChange={() => show(id)} />
              <AnalysisDrawing type={id} />
              <span>{question} <small>{name}</small></span>
            </label>
            <label className="start-question-tick" title="Ask your part this">
              <input type="checkbox" checked={questions.includes(id)} disabled={disabled} aria-label={`Ask your part: ${question}`} onChange={() => tick(id)} />
            </label>
          </div>
        ))}
      </div>
    </section>
  );
}
