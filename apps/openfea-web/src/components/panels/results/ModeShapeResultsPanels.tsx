import type { BucklingResultSummary, ModalResultSummary } from "@openfea/schema";
import { MODAL_DIRECTIONS, PROJECTED_PARTICIPATION_NOTE, cumulativeParticipation, formatMassPercent, formatModalMass, formatModalMassTriple } from "../../../modalMassParticipation";
import { scaledLoads } from "../../../resultAssessment";
import { lowEffectiveMassDirections } from "../../../resultQuality";
import { formatDisplayNumber, formatResultMetric, formatResultNumber } from "../../../unitDisplay";
import { Collapsible, Info, SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { ResultPart, RunDetails } from "./ResultPanelParts";

export function ModalFigures({
  project,
  study,
  displayModel,
  resultSummary,
  solverMeshSummary,
  resultsOutdated = false,
  selectedModeIndex = resultSummary.modes[0]?.modeIndex ?? 1
}: RightPanelProps & { resultSummary: ModalResultSummary }) {
  const activeMode = resultSummary.modes.find((mode) => mode.modeIndex === selectedModeIndex) ?? resultSummary.modes[0];
  const participation = resultSummary.massParticipation;
  const activeParticipation = participation?.modes.find((mode) => mode.modeIndex === activeMode?.modeIndex);
  const lowMassDirections = participation?.modes.length ? lowEffectiveMassDirections(participation) : [];
  return (
    <>
      <ResultPart title="Figures" outdated={resultsOutdated}>
        {resultSummary.modes[0] && <Info label="First natural frequency" value={`${formatDisplayNumber(resultSummary.modes[0].frequencyHz)} Hz`} />}
        <Info label="Shapes found" value={`${resultSummary.convergedModeCount} / ${resultSummary.requestedModeCount}`} />
      </ResultPart>
      <div className="result-folds">
        {participation && participation.modes.length > 0 && (
          <Collapsible title="Effective mass" subtitle={lowMassDirections.length ? `Low in ${lowMassDirections.join(", ")}` : "How much of the part each shape moves"} helpId="modalMassParticipation">
            <table className="modal-participation-table" aria-label="Effective mass participation">
              <thead>
                <tr>
                  <th scope="col">Shape</th>
                  {MODAL_DIRECTIONS.map((direction) => <th key={direction} scope="col">{direction}</th>)}
                </tr>
              </thead>
              <tbody>
                {participation.modes.map((mode) => (
                  <tr key={mode.modeIndex} aria-current={mode.modeIndex === activeMode?.modeIndex ? "true" : undefined}>
                    <th scope="row">{mode.modeIndex}</th>
                    {mode.effectiveMassRatio.map((ratio, direction) => <td key={MODAL_DIRECTIONS[direction]}>{formatMassPercent(ratio)}</td>)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Cumulative</th>
                  {cumulativeParticipation(participation).map((ratio, direction) => <td key={MODAL_DIRECTIONS[direction]}>{formatMassPercent(ratio)}</td>)}
                </tr>
              </tfoot>
            </table>
            <p className="modal-participation-note">
              {`Percent of total mass ${formatModalMass(participation.totalMass, participation.massUnits, project.unitSystem)}. Unconstrained mass X / Y / Z: ${formatModalMassTriple(participation.unconstrainedMass, participation.massUnits, project.unitSystem)}.`}
              {participation.computedOnProjectedModel ? ` ${PROJECTED_PARTICIPATION_NOTE}` : ""}
            </p>
          </Collapsible>
        )}
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} solverMeshSummary={solverMeshSummary}>
          {activeMode && (
            <>
              <SectionTitle>{`Shape ${activeMode.modeIndex}`}</SectionTitle>
              <Info label="Eigenvalue" value={activeMode.eigenvalue.toExponential(3)} />
              <Info label="Scaled residual" value={activeMode.scaledResidual.toExponential(2)} />
              {participation && activeParticipation && (
                <Info label="Effective mass X / Y / Z" value={formatModalMassTriple(activeParticipation.effectiveMass, participation.massUnits, project.unitSystem)} />
              )}
              <Info label="Shape units" value="normalized" />
            </>
          )}
        </RunDetails>
      </div>
    </>
  );
}

/** Load factors and shapes of a buckling study, over the static solution they multiply. */
export function BucklingFigures({
  study,
  displayModel,
  resultSummary,
  solverMeshSummary,
  resultsOutdated = false
}: RightPanelProps & { resultSummary: BucklingResultSummary }) {
  const { modes, reference } = resultSummary;
  return (
    <>
      <ResultPart title="Figures" outdated={resultsOutdated}>
        {modes[0] && <Info label="Lowest buckling load factor" value={formatResultNumber(modes[0].loadFactor)} />}
        {reference.yieldLoadFactor !== undefined && <Info label="Load factor at yield" value={formatResultNumber(reference.yieldLoadFactor)} />}
        <Info label="Max stress under the applied load" value={formatResultMetric(reference.maxStress, reference.maxStressUnits)} />
        <Info label="Max displacement under the applied load" value={formatResultMetric(reference.maxDisplacement, reference.maxDisplacementUnits)} />
        <p className="muted">{`A load factor multiplies ${scaledLoads(study)} at the same time.`}</p>
      </ResultPart>
      <div className="result-folds">
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} solverMeshSummary={solverMeshSummary} />
      </div>
    </>
  );
}
