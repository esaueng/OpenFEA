import type { BucklingResultSummary, ModalResultSummary } from "@openfea/schema";
import { scaledLoads } from "../../../resultAssessment";
import { formatDisplayNumber, formatResultMetric, formatResultNumber } from "../../../unitDisplay";
import { Info, SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { ResultPart, RunDetails } from "./ResultPanelParts";

export function ModalFigures({
  study,
  displayModel,
  resultSummary,
  resultsOutdated = false,
  selectedModeIndex = resultSummary.modes[0]?.modeIndex ?? 1
}: RightPanelProps & { resultSummary: ModalResultSummary }) {
  const activeMode = resultSummary.modes.find((mode) => mode.modeIndex === selectedModeIndex) ?? resultSummary.modes[0];
  return (
    <>
      <ResultPart title="Figures" outdated={resultsOutdated}>
        {resultSummary.modes[0] && <Info label="First natural frequency" value={`${formatDisplayNumber(resultSummary.modes[0].frequencyHz)} Hz`} />}
        <Info label="Shapes found" value={`${resultSummary.convergedModeCount} / ${resultSummary.requestedModeCount}`} />
      </ResultPart>
      <div className="result-folds">
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel}>
          {activeMode && (
            <>
              <SectionTitle>{`Shape ${activeMode.modeIndex}`}</SectionTitle>
              <Info label="Eigenvalue" value={activeMode.eigenvalue.toExponential(3)} />
              <Info label="Scaled residual" value={activeMode.scaledResidual.toExponential(2)} />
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
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} />
      </div>
    </>
  );
}
