import type { BucklingResultSummary, Load, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { scaledLoads } from "../../resultAssessment";
import { showShape } from "../../state/answerActions";
import { isAnalysisAnswer } from "../../state/answerRule";
import { entryName, quantityAtArrow, storedQuantity } from "../../state/entryCommands";
import { valueText } from "../../state/goals";
import { isOnePlainCase } from "../../state/loadTable";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultNumber, type UnitSystem } from "../../unitDisplay";
import { temperatureTimes } from "../panels/boundary/entryText";
import { GoalMark } from "../panels/results/GoalFindings";
import { ChoiceTable, type ChoiceRow } from "./ChoiceTable";

/** The shapes a part can buckle in, in the order in which more load would bring them, with where its material yields. */
export function BucklingShapesTab({ study, summary: { modes, reference: { yieldLoadFactor: yieldsAt } }, isOutdated }: { study: Study; summary: BucklingResultSummary; isOutdated: boolean }) {
  const workspace = useWorkspace();
  const unitSystem = useWorkspaceState(workspace.select.unitSystem);
  const shownId = useWorkspaceState((state) => (state.comparison ? null : state.viewer.modeIndex));
  // The loads of a changed study are not those of the run.
  const load = isOutdated ? undefined : onlyLoad(study);
  const answer = useWorkspaceState(workspace.select.answer);
  const goal = answer && isAnalysisAnswer(answer) && answer.kind !== "outdated" && answer.kind !== "about" ? answer.goals.find(({ key }) => key === "minLoadFactor") : undefined;
  const yieldsFirst = yieldsAt !== undefined && modes.every(({ loadFactor }) => yieldsAt < loadFactor);

  const cells = (factor: number, meaning: string, isJudged = false) => [
    `${formatResultNumber(factor)}×`,
    ...(goal ? [isJudged ? <span key="goal" className="asked" data-state={goal.state}><GoalMark state={goal.state} /></span> : "–"] : []),
    ...(load ? [timesLoad(load, factor, unitSystem)] : []),
    meaning
  ];
  const shapes = modes.map(({ modeIndex, loadFactor }, index): ChoiceRow & { factor: number } => ({
    id: modeIndex,
    name: `Shape ${index + 1}`,
    factor: loadFactor,
    cells: cells(loadFactor, yieldsAt !== undefined && loadFactor > yieldsAt ? "After the material yields" : index ? "Only if shape 1 is held back" : loadFactor < 1 ? "Buckles under this load" : "Comes first, so it counts", index === 0 && !yieldsFirst)
  }));
  const material = yieldsAt === undefined ? [] : [{ id: "yields", name: "Material yields", isFixed: true, factor: yieldsAt, cells: cells(yieldsAt, "Factors past this do not hold", yieldsFirst) }];
  const weight = study.loads.some(({ type }) => type === "gravity");
  const pull = study.loads.some(({ type }) => type === "bolt_preload");
  return (
    <div className="numbers-and-text">
      <div className="numbers">
        <ChoiceTable
          label="Buckling shapes"
          head="Shape"
          columns={[
            { head: "Buckles at" },
            ...(goal ? [{ head: `Asked ${goal.asked}` }] : []),
            ...(load ? [{ head: `${entryName(study, { kind: "load", id: load.id })} is then` }] : []),
            { head: "What it means", isText: true }
          ]}
          rows={[...shapes, ...material].sort((left, right) => left.factor - right.factor)}
          shownId={shownId}
          onShow={(id) => showShape(workspace, Number(id))}
        />
      </div>
      <div className="muted">
        <p>{`2× means ${scaledLoads(study)} twice as large at the same time${weight || pull ? `, the ${weight ? "weight" : ""}${weight && pull ? " and the " : ""}${pull ? "bolt pull" : ""} too` : ""}.`}</p>
        <p>Only the shape is known, not how far the part moves in it.</p>
      </div>
    </div>
  );
}

/** The one load that a factor can be said of as a number. */
function onlyLoad(study: Study): Load | undefined {
  const [load, ...others] = study.loads;
  return load && !others.length && isOnePlainCase(study) && !drivenByImposedMotion(study) && storedQuantity(load, quantityAtArrow(load)?.key ?? "") !== undefined ? load : undefined;
}

function timesLoad(load: Load, factor: number, unitSystem: UnitSystem): string {
  const quantity = quantityAtArrow(load)!;
  return temperatureTimes(load, factor, unitSystem)?.split(",")[0] ?? valueText(Number((storedQuantity(load, quantity.key)! * factor).toPrecision(4)), quantity.kind, unitSystem);
}
