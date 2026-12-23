import { useState } from "react";
import type { SupportedStudyType } from "@openfea/schema";
import { AnalysisDrawing } from "./AnalysisDrawing";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";

interface StartQuestionsProps {
  /** The ticked ones, in the order of the list. */
  value: readonly SupportedStudyType[];
  /** A part is being read, which opens with the ones that were ticked when it was chosen. */
  disabled: boolean;
  onChange: (value: SupportedStudyType[]) => void;
}

/** What the part is asked. One question stays ticked, because a project is made of its studies. */
export function StartQuestions({ value, disabled, onChange }: StartQuestionsProps) {
  const [keptLast, setKeptLast] = useState(false);

  function toggle(type: SupportedStudyType) {
    const next = SAMPLE_ANALYSIS_OPTIONS.map(({ id }) => id).filter((id) => value.includes(id) !== (id === type));
    setKeptLast(!next.length);
    if (next.length) onChange(next);
  }

  return (
    <section className="start-questions" aria-labelledby="start-questions-title">
      <div className="start-heading">
        <h2 id="start-questions-title">2. Your questions</h2>
        <p id="start-questions-note">Pick one or more. Each becomes a study of this part.</p>
      </div>
      <div className="start-question-list" role="group" aria-labelledby="start-questions-title" aria-describedby="start-questions-note">
        {SAMPLE_ANALYSIS_OPTIONS.map(({ id, name, question }) => (
          <label key={id}>
            <input type="checkbox" checked={value.includes(id)} disabled={disabled} onChange={() => toggle(id)} />
            <AnalysisDrawing type={id} />
            <span>
              {question}
              {id === "static_stress" ? <small>also: parts that slide or lift off, material that yields</small> : null}
            </span>
            <small>{name}</small>
          </label>
        ))}
      </div>
      <p className="start-questions-kept" role="status">{keptLast ? "One question stays ticked. Tick another one first." : null}</p>
    </section>
  );
}
