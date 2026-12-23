import type { ThermalResultSummary } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { boundaryHeatReadout } from "../../../resultHeadlineLabels";
import { solverMethodLabel } from "../../../resultProvenance";
import { assessResultQuality } from "../../../resultQuality";
import { formatResultMetric, solverMethodForResult } from "../../../unitDisplay";
import { Collapsible, Info, Panel } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { PartialConvergenceWarnings, ResultActions, ResultPart, ResultTier, resultSourceLabelForPanel } from "./ResultPanelParts";
import { ResultTrust } from "./ResultTrust";

export function ThermalResultsPanelContent(props: RightPanelProps & { resultSummary: ThermalResultSummary }) {
  const { project, study, displayModel, resultSummary, resultsOutdated = false, onOpenSheet } = props;
  const quality = assessResultQuality({ summary: resultSummary, study, displayModel, unitSystem: project.unitSystem });
  const boundaryHeat = boundaryHeatReadout(resultSummary);
  return (
    <Panel title="Results" aside={<ResultTier summary={resultSummary} />}>
      <PartialConvergenceWarnings summary={resultSummary} />
      <ResultTrust quality={quality} onOpenSheet={onOpenSheet} />
      <ResultPart title="Figures" outdated={resultsOutdated}>
        <Info label="Min temperature" value={formatResultMetric(resultSummary.minTemperature, resultSummary.temperatureUnits)} />
        <Info label="Max temperature" value={formatResultMetric(resultSummary.maxTemperature, resultSummary.temperatureUnits)} />
        <Info label="Peak heat flux" value={formatResultMetric(resultSummary.maxHeatFlux, resultSummary.heatFluxUnits)} />
      </ResultPart>
      <ResultPart title="Heat balance">
        <Info label="Applied surface heat" value={formatResultMetric(resultSummary.appliedHeat, "W")} />
        <Info label="Generated heat" value={formatResultMetric(resultSummary.generatedHeat, "W")} />
        <Info label={boundaryHeat.label} value={formatResultMetric(boundaryHeat.value, "W")} />
        <Info label="Heat balance error" value={formatPercent(resultSummary.energyBalanceRelativeError)} />
        {project.unitSystem === "US" && <p className="muted">Heat rates are shown in W.</p>}
      </ResultPart>
      <div className="result-folds">
        <Collapsible title="Run details" subtitle={solverMethodLabel(solverMethodForResult(resultSummary, study))}>
          <Info label="Solver method" value={solverMethodLabel(solverMethodForResult(resultSummary, study))} />
          <Info label="Result source" value={resultSourceLabelForPanel(resultSummary)} />
        </Collapsible>
      </div>
      <ResultActions {...props} />
    </Panel>
  );
}
