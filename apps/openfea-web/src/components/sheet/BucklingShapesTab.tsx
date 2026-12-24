import type { BucklingResultSummary, Study } from "@openfea/schema";
import { bucklingRows, twiceMeans } from "../../state/analysisTables";
import { showShape } from "../../state/answerActions";
import { isAnalysisAnswer } from "../../state/answerRule";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultNumber } from "../../unitDisplay";
import { GoalMark } from "../panels/results/GoalFindings";
import { ChoiceTable, type ChoiceRow } from "./ChoiceTable";

/** The shapes a part can buckle in, in the order in which more load would bring them, with where its material yields. */
export function BucklingShapesTab({ study, summary, isOutdated }: { study: Study; summary: BucklingResultSummary; isOutdated: boolean }) {
  const workspace = useWorkspace();
  const unitSystem = useWorkspaceState(workspace.select.unitSystem);
  const shownId = useWorkspaceState((state) => (state.comparison ? null : state.viewer.modeIndex));
  const answer = useWorkspaceState(workspace.select.answer);
  const goal = answer && isAnalysisAnswer(answer) && answer.kind !== "outdated" && answer.kind !== "about" ? answer.goals.find(({ key }) => key === "minLoadFactor") : undefined;
  // The loads of a changed study are not those of the run.
  const { rows, loadHead } = bucklingRows(isOutdated ? null : study, summary, unitSystem);
  return (
    <div className="numbers-and-text">
      <div className="numbers">
        <ChoiceTable
          label="Buckling shapes"
          head="Shape"
          columns={[
            { head: "Buckles at" },
            ...(goal ? [{ head: `Asked ${goal.asked}` }] : []),
            ...(loadHead ? [{ head: loadHead }] : []),
            { head: "What it means", isText: true }
          ]}
          rows={rows.map(({ modeIndex, name, factor, isJudged, load, meaning }): ChoiceRow => ({
            id: modeIndex ?? "yields",
            name,
            isFixed: modeIndex === null,
            cells: [
              `${formatResultNumber(factor)}×`,
              ...(goal ? [isJudged ? <span key="goal" className="asked" data-state={goal.state}><GoalMark state={goal.state} /></span> : "–"] : []),
              ...(load ? [load] : []),
              meaning
            ]
          }))}
          shownId={shownId}
          onShow={(id) => showShape(workspace, Number(id))}
        />
      </div>
      <div className="muted">
        <p>{twiceMeans(study)}</p>
        <p>Only the shape is known, not how far the part moves in it.</p>
      </div>
    </div>
  );
}
