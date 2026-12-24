import type { RunHistoryRecord, Study } from "@openfea/schema";
import { formatPlasticStrain } from "../../resultAssessment";
import { definitionOf, figureChange, figureForUnits, isUnreal, runName, runRecordsOf, type RunFigure } from "../../runHistory";
import type { AnalysisAnswer } from "../../state/analysisAnswers";
import { answerButtons, doAnswerAction } from "../../state/answerActions";
import { isAnalysisAnswer, type StudyAnswer } from "../../state/answerRule";
import { secondMesh } from "../../state/meshRoom";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { sessionOf } from "../../state/workspaceState";
import { formatResultNumber, type UnitSystem } from "../../unitDisplay";
import { headIn } from "./ChoiceTable";

/** What the last run and one of the same setup on another mesh say of each other, in the words of the answer. */
export function TwoMeshesTab({ study, answer }: { study: Study; answer: StudyAnswer | null }) {
  const workspace = useWorkspace();
  const project = useWorkspaceState((state) => state.document.project)!;
  const runId = useWorkspaceState((state) => sessionOf(state)?.runId);
  const activeStep = useWorkspaceState((state) => state.navigation.activeStep);
  const canRun = useWorkspaceState(workspace.select.canRun);
  const check = answer && isAnalysisAnswer(answer) ? answer.checks.find(({ id }) => id === "meshes") : undefined;
  if (!check) return <p className="sheet-empty">One mesh cannot tell how close its result is. Run the study, then run it again with a finer mesh: the two are compared here.</p>;
  const records = runRecordsOf(project, study.id);
  const own = records.find((record) => record.runId === runId);
  const other = own && !isUnreal(own) ? secondMesh(own.mesh, own.setupFingerprint, records).record : undefined;
  const [coarse, fine] = [own, other].flatMap((record) => record ?? []).sort((left, right) => left.mesh!.elements - right.mesh!.elements);
  const { button } = check;
  const [offered] = button ? answerButtons([{ ...button.action, label: button.label }], { study, activeStep, canRun, unitSystem: project.unitSystem, report: { busy: false, disabled: false } }) : [];
  return (
    <div className="numbers">
      <p><strong>{(answer as AnalysisAnswer).kind === "outdated" ? `Before the change: ${check.value}` : check.value}</strong></p>
      <p className="muted">{check.detail}</p>
      {offered ? <p><button className="secondary" type="button" disabled={offered.disabled} onClick={() => doAnswerAction(workspace, offered.action)}>{offered.label}</button></p> : null}
      {coarse && fine ? (
        <>
          <table className="sheet-table" aria-label="The same setup on two meshes">
            <thead>
              <tr>
                <th scope="col">{coarse.figures.some(({ id }) => id.startsWith("rest_")) ? "Figure" : "Of the whole part"}</th>
                {[coarse, fine].map((record) => <th key={record.runId} scope="col" className="is-number">{headIn(runName(project, record, study.id), `${record.mesh!.nodes.toLocaleString()} nodes`)}</th>)}
                <th scope="col" className="is-number">{headIn("Change", `of ${runName(project, own!, study.id)}`)}</th>
              </tr>
            </thead>
            <tbody>{figuresOf(coarse, fine, own === coarse, project.unitSystem).map(({ label, before, after, change }) => <tr key={label}><th scope="row">{label}</th><td className="is-number">{before}</td><td className="is-number">{after}</td><td className="is-number">{change ?? "–"}</td></tr>)}</tbody>
          </table>
          {coarse.figures.some(({ id }) => id === "stress" || id === "yield_load_factor") ? <p className="muted">Right at a sharp corner or the edge of a support the stress grows with every finer mesh, and the material yields earlier.</p> : null}
        </>
      ) : null}
    </div>
  );
}

/** Every figure that both runs have. Of a vibration that is each natural frequency. A change is a share of the run that is judged, as in the answer. */
function figuresOf(coarse: RunHistoryRecord, fine: RunHistoryRecord, isCoarseJudged: boolean, unitSystem: UnitSystem) {
  const listed = ({ figures, frequenciesHz }: RunHistoryRecord): Array<RunFigure & { label: string }> => (frequenciesHz
    ? frequenciesHz.map((value, index) => ({ id: "frequency", value, units: "Hz", label: `Shape ${index + 1}` }))
    : figures.map((figure) => ({ ...figure, label: `${definitionOf(figure.id).label}${figures.some(({ id }) => id === `rest_${figure.id}`) ? ", whole part" : ""}` })));
  const text = (figure: RunFigure) => {
    if (figure.id.endsWith("plastic_strain")) return formatPlasticStrain(figure.value);
    const { value, units } = figureForUnits(figure, unitSystem);
    return `${formatResultNumber(value)}${units ? ` ${units}` : ""}`;
  };
  const before = new Map(listed(coarse).map((figure) => [figure.label, figure]));
  return listed(fine).flatMap((after) => {
    const same = before.get(after.label);
    if (!same) return [];
    const [from, to] = [same, after].map((figure) => figureForUnits(figure, unitSystem).value) as [number, number];
    return [{ label: after.label, before: text(same), after: text(after), change: figureChange(from, to, definitionOf(after.id).change, isCoarseJudged ? from : to) }];
  });
}
