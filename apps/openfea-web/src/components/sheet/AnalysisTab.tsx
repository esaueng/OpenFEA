import { isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, type Study } from "@openfea/schema";
import { analysisTabOf } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { lowerFirst } from "../../textCase";
import { olderRunNote } from "../workspace/InspectorPane";
import { BucklingShapesTab } from "./BucklingShapesTab";
import { ContactsTab } from "./ContactsTab";
import { FrequenciesTab } from "./FrequenciesTab";
import { NaturalFrequenciesTab } from "./NaturalFrequenciesTab";
import { OverTimeTab } from "./OverTimeTab";

/** The table that an analysis has of its own: all that its last run found, with what the part shows marked in it. */
export function AnalysisTab({ study }: { study: Study }) {
  const { select } = useWorkspace();
  const summary = useWorkspaceState(select.resultSummaryForUi);
  const isUnreal = useWorkspaceState(select.figuresAreUnreal);
  const isOutdated = useWorkspaceState((state) => select.resultsOutdatedBy(state) !== null);
  const note = useWorkspaceState((state) => olderRunNote(state, isOutdated));
  if (!summary) return <p className="sheet-empty">{`Run the study. What it finds stands here under ${lowerFirst(analysisTabOf(study)!.label)}.`}</p>;
  if (isUnreal) return <p className="sheet-empty">The part gives way before the whole load, so there are no figures to show.</p>;
  return (
    <div className="analysis-tab">
      {note ? <p className="analysis-note">{note}</p> : null}
      {isBucklingResultSummary(summary) ? <BucklingShapesTab study={study} summary={summary} isOutdated={isOutdated} />
        : isModalResultSummary(summary) ? <NaturalFrequenciesTab study={study} summary={summary} isOutdated={isOutdated} />
          : !isStructuralResultSummary(summary) ? null
            : summary.frequencyResponse ? <FrequenciesTab study={study} response={summary.frequencyResponse} isOutdated={isOutdated} />
              : summary.nonlinear?.contacts ? <ContactsTab study={study} contacts={summary.nonlinear.contacts} />
                : study.type === "static_stress" ? <p className="sheet-empty">This result does not say what happens at the contacts. Run it again.</p>
                  : <OverTimeTab study={study} isOutdated={isOutdated} />}
    </div>
  );
}
