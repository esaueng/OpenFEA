import { isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, type Study, type StudyGoal } from "@openfea/schema";
import { runName } from "../../runHistory";
import { goalOf } from "../../state/goals";
import { analysisTabsOf } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { sessionOf } from "../../state/workspaceState";
import { lowerFirst } from "../../textCase";
import { olderRunNote } from "../workspace/InspectorPane";
import { BucklingShapesTab } from "./BucklingShapesTab";
import { ContactsTab } from "./ContactsTab";
import { FrequenciesTab } from "./FrequenciesTab";
import { LoadStepsTab } from "./LoadStepsTab";
import { NaturalFrequenciesTab } from "./NaturalFrequenciesTab";
import { OverTimeTab } from "./OverTimeTab";

const NOTHING_ASKED: StudyGoal = {};

/** The table that an analysis has of its own: all that its last run found, with what the part shows marked in it. */
export function AnalysisTab({ study, tab }: { study: Study; tab: "analysis" | "load_steps" }) {
  const { label } = analysisTabsOf(study).find(({ id }) => id === tab)!;
  const { select } = useWorkspace();
  const summary = useWorkspaceState(select.resultSummaryForUi);
  const isUnreal = useWorkspaceState(select.figuresAreUnreal);
  const isOutdated = useWorkspaceState((state) => select.resultsOutdatedBy(state) !== null);
  // What was found is held against a goal only where the panel does.
  const isHeld = useWorkspaceState((state) => ![undefined, "outdated", "about"].includes(select.answer(state)?.kind));
  const goal = isHeld ? goalOf(study) : NOTHING_ASKED;
  const caseName = useWorkspaceState((state) => {
    const data = select.resultData(state);
    return data && data.variantRefs.length > 1 ? data.variantRefs.find(({ id }) => id === data.activeVariantId)?.name : undefined;
  });
  const note = useWorkspaceState((state) => [
    state.comparison && `These are the figures of ${[caseName, runName(state.document.project!, { studyId: study.id, runId: sessionOf(state)!.runId }, study.id)].filter(Boolean).join(", ")}.`,
    // The frequencies and the load steps have no picture to go to.
    state.comparison && study.type !== "harmonic_response" && tab !== "load_steps" && "Choosing a row closes the comparison.",
    olderRunNote(state, isOutdated)
  ].filter(Boolean).join(" "));
  if (!summary) return <p className="sheet-empty">{`Run the study. What it finds stands here under ${lowerFirst(label)}.`}</p>;
  if (isUnreal && tab !== "load_steps") return <p className="sheet-empty">The run did not carry the whole load, so there are no figures to show.</p>;
  return (
    <div className="analysis-tab">
      {note ? <p className="analysis-note">{note}</p> : null}
      {isBucklingResultSummary(summary) ? <BucklingShapesTab study={study} summary={summary} isOutdated={isOutdated} />
        : isModalResultSummary(summary) ? <NaturalFrequenciesTab goal={goal} summary={summary} />
          : !isStructuralResultSummary(summary) ? null
            : summary.frequencyResponse ? <FrequenciesTab goal={goal} response={summary.frequencyResponse} caseName={caseName} />
              : tab === "load_steps" ? <LoadStepsTab goal={goal} summary={summary} caseName={caseName} />
                : study.type === "dynamic_structural" ? <OverTimeTab goal={goal} isHeld={isHeld} summary={summary} caseName={caseName} />
                  : summary.nonlinear?.contacts ? <ContactsTab study={study} contacts={summary.nonlinear.contacts} />
                    : <p className="sheet-empty">This result does not say what happens at the contacts. Run it again.</p>}
    </div>
  );
}
