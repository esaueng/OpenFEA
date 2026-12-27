import { useState, useSyncExternalStore } from "react";
import { handleRadioGroupKeyDown, radioTabIndex } from "./radioGroupKeyboard";
import { activeStepReader, onStepReaderReport, readStepReaderChoice, rememberStepReaderChoice, stepReaderReport, type StepReader } from "../stepReaderChoice";

const READERS: Array<[StepReader, string]> = [["opencascade", "OpenCASCADE"], ["remus", "Remus (trial)"]];

/** Which kernel reads STEP files, and what came of the trial on the last one. */
export function StepReaderRow() {
  const [chosen, setChosen] = useState(readStepReaderChoice);
  const [notKept, setNotKept] = useState(false);
  const report = useSyncExternalStore(onStepReaderReport, stepReaderReport);
  const choose = (reader: StepReader) => {
    rememberStepReaderChoice(reader);
    // A browser that blocks storage would forget it when the page is loaded again.
    const kept = readStepReaderChoice();
    setChosen(kept);
    setNotKept(kept !== reader);
  };
  return (
    <div className="project-menu-row">
      <span id="project-menu-step-reader">Read STEP files with</span>
      <div className="segmented" role="radiogroup" aria-labelledby="project-menu-step-reader" onKeyDown={handleRadioGroupKeyDown}>
        {READERS.map(([reader, name]) => (
          <button key={reader} type="button" role="radio" aria-checked={chosen === reader} tabIndex={radioTabIndex(chosen === reader)} className={chosen === reader ? "active" : ""} onClick={() => choose(reader)}>
            {name}
          </button>
        ))}
      </div>
      <p className="project-menu-note" role="status">{notKept ? "This browser does not let the app store the choice." : noteFor(chosen, report)}</p>
    </div>
  );
}

function noteFor(chosen: StepReader, report: ReturnType<typeof stepReaderReport>): string {
  if (chosen !== activeStepReader) return "Reload the page to change it.";
  if (chosen === "opencascade") return "";
  if (!report) return "Used where it finds the same faces as OpenCASCADE.";
  return report.reader === "remus" ? "The last part was read with Remus." : `The last part was read with OpenCASCADE. ${report.reason}.`;
}
