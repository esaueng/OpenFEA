import { AlertTriangle, FileDown } from "lucide-react";
import type { ThermalResultSummary } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { boundaryHeatReadout } from "../../../resultHeadlineLabels";
import { solverMethodLabel } from "../../../resultProvenance";
import { assessResultQuality } from "../../../resultQuality";
import { formatResultMetric, solverMethodForResult } from "../../../unitDisplay";
import { Collapsible, Headline, Info, Panel, SectionTitle } from "../PanelChrome";
import { ResultQualityCard } from "../ResultQualityCard";
import type { RightPanelProps } from "../RightPanelProps";
import { ElementEdgesToggle } from "./ModelDisplayControls";
import { ResultExportMenu, resultExportMenuItems } from "./ResultExportMenu";
import { PartialConvergenceWarnings, REPORT_CAPTURE_BUSY_TITLE, ResultActionsSlot, ResultAnswer, ResultTierBadge, resultSourceLabelForPanel } from "./ResultPanelParts";
import { RunHistory } from "./RunHistory";

export function ThermalResultsPanelContent({
  footerSlot,
  project,
  study,
  resultSummary,
  resultMode,
  resultControlsBusy = false,
  resultsOutdated = false,
  showElementEdges,
  onResultModeChange,
  onShowElementEdgesChange,
  onGenerateReport,
  onExportResultPng,
  onExportResultHtml,
  onExportResultData,
  onSaveProject,
  canRunSimulation,
  onQualityRemedy,
  reportBusy = false,
  pngExportBusy = false,
  htmlExportBusy = false,
  dataExportBusy = null,
  reportError,
  pngExportError,
  htmlExportError,
  dataExportError,
  reportDisabled = false
}: RightPanelProps & { resultSummary: ThermalResultSummary }) {
  const quality = assessResultQuality({ summary: resultSummary, study, convergenceRecords: project.convergenceRecords, unitSystem: project.unitSystem });
  const boundaryHeat = boundaryHeatReadout(resultSummary);
  return (
    <Panel title="Thermal results" helper="Inspect steady temperature and conductive heat-flux fields on the solved mesh.">
      <PartialConvergenceWarnings summary={resultSummary} />
      <ResultAnswer outdated={resultsOutdated}>
      <ResultTierBadge summary={resultSummary} />
      <Headline items={[
        { label: "Min temperature", value: formatResultMetric(resultSummary.minTemperature, resultSummary.temperatureUnits) },
        { label: "Max temperature", value: formatResultMetric(resultSummary.maxTemperature, resultSummary.temperatureUnits) },
        { label: "Peak heat flux", value: formatResultMetric(resultSummary.maxHeatFlux, resultSummary.heatFluxUnits) }
      ]} />
      <ResultQualityCard quality={quality} study={study} unitSystem={project.unitSystem} canRun={canRunSimulation} onRemedy={resultsOutdated ? undefined : onQualityRemedy} />
      </ResultAnswer>
      {/* Answer first, then what to colour the model by (plan 035, increment 4). */}
      <SectionTitle>Show on model</SectionTitle>
      <div className="segmented" role="group" aria-label="Thermal result field" aria-busy={resultControlsBusy || undefined} title={resultControlsBusy ? REPORT_CAPTURE_BUSY_TITLE : undefined}>
        <button type="button" className={resultMode === "temperature" ? "active" : ""} aria-pressed={resultMode === "temperature"} disabled={resultControlsBusy} onClick={() => onResultModeChange("temperature")}>Temperature</button>
        <button type="button" className={resultMode === "heat_flux" ? "active" : ""} aria-pressed={resultMode === "heat_flux"} disabled={resultControlsBusy} onClick={() => onResultModeChange("heat_flux")}>Heat flux</button>
      </div>
      <ElementEdgesToggle showElementEdges={showElementEdges} onShowElementEdgesChange={onShowElementEdgesChange} />
      <SectionTitle>Heat balance</SectionTitle>
      <div className="summary-box">
        <Info label="Applied surface heat" value={formatResultMetric(resultSummary.appliedHeat, "W")} />
        <Info label="Generated heat" value={formatResultMetric(resultSummary.generatedHeat, "W")} />
        <Info label={boundaryHeat.label} value={formatResultMetric(boundaryHeat.value, "W")} />
        <Info label="Heat balance error" value={formatPercent(resultSummary.energyBalanceRelativeError)} />
      </div>
      {project.unitSystem === "US" && (
        <p className="muted">Heat rates are shown in W.</p>
      )}
      <RunHistory key={study.id} project={project} study={study} />
      <Collapsible title="Run details" subtitle={solverMethodLabel(solverMethodForResult(resultSummary, study))}>
        <div className="summary-box">
          <Info label="Solver method" value={solverMethodLabel(solverMethodForResult(resultSummary, study))} />
          <Info label="Result source" value={resultSourceLabelForPanel(resultSummary)} />
        </div>
      </Collapsible>
      <ResultActionsSlot slot={footerSlot}>
      <div className="result-actions">
        {onGenerateReport && (
          <button className="primary wide" type="button" disabled={reportBusy || reportDisabled} onClick={() => void onGenerateReport()}><FileDown size={18} />{reportBusy ? "Generating…" : "Download report"}</button>
        )}
        <ResultExportMenu items={resultExportMenuItems({ onExportResultPng, onExportResultHtml, onExportResultData, onSaveProject, pngExportBusy, htmlExportBusy, dataExportBusy, reportDisabled }, "state")} />
      </div>
      {reportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{reportError}</p>}
      {pngExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{pngExportError}</p>}
      {htmlExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{htmlExportError}</p>}
      {dataExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{dataExportError}</p>}
      </ResultActionsSlot>
    </Panel>
  );
}
