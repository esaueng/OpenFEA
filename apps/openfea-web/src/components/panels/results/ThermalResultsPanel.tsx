import type { ThermalResultSummary } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { boundaryHeatReadout, convectedHeatReadouts } from "../../../resultHeadlineLabels";
import { formatResultMetric } from "../../../unitDisplay";
import { Info } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { ResultPart, RunDetails } from "./ResultPanelParts";

export function ThermalFigures({ project, study, displayModel, resultSummary, solverMeshSummary, resultsOutdated }: RightPanelProps & { resultSummary: ThermalResultSummary }) {
  const boundaryHeat = boundaryHeatReadout(resultSummary);
  return (
    <>
      <ResultPart title="Figures" outdated={resultsOutdated}>
        <Info label="Min temperature" value={formatResultMetric(resultSummary.minTemperature, resultSummary.temperatureUnits)} />
        <Info label="Max temperature" value={formatResultMetric(resultSummary.maxTemperature, resultSummary.temperatureUnits)} />
        <Info label="Peak heat flux" value={formatResultMetric(resultSummary.maxHeatFlux, resultSummary.heatFluxUnits)} />
      </ResultPart>
      <ResultPart title="Heat balance">
        <Info label="Applied surface heat" value={formatResultMetric(resultSummary.appliedHeat, "W")} />
        <Info label="Generated heat" value={formatResultMetric(resultSummary.generatedHeat, "W")} />
        <Info label={boundaryHeat.label} value={formatResultMetric(boundaryHeat.value, "W")} />
        {convectedHeatReadouts(resultSummary).map(({ label, value }) => <Info key={label} label={label} value={formatResultMetric(value, "W")} />)}
        <Info label="Heat balance error" value={formatPercent(resultSummary.energyBalanceRelativeError)} />
        {project.unitSystem === "US" && <p className="muted">Heat rates are shown in W.</p>}
      </ResultPart>
      <div className="result-folds">
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} solverMeshSummary={solverMeshSummary} />
      </div>
    </>
  );
}
