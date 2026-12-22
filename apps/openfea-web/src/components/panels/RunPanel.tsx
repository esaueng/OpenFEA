import { AlertTriangle } from "lucide-react";
import { isNonlinearStudy, solverSettingsDefinition } from "@openfea/study-core";
import "../../styles/solver-settings.css";
import { formatSolveTimeRange, isShortRun, solveTimeEstimateForStudy } from "../../lib/runTimeEstimate";
import { solverMethodLabel } from "../../resultProvenance";
import { runAdvisoriesForStudy } from "../../runAdvisories";
import { geometryBlockers } from "../../runReadiness";
import { defaultSolverMethodForStudy } from "../../unitDisplay";
import { Info, Panel, SectionTitle } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { RunBlockers } from "./solver/RunBlockers";
import { SolverSettingsForm } from "./solver/SolverSettingsForm";

export { acceptedNumber as editableNumberCommitValue, limitsMessage as dynamicSettingConstraintMessage } from "./solver/numberSetting";

/** What a run of the study calculates, how it is set up, and what still keeps it from starting. The Run button is in the top bar. */
export function RunPanel({ project, study, displayModel, runProgress, runError, solveElapsedMs, canCancelSimulation, onUpdateSolverSettings, onChangeStudyType, runReadiness, naturalFrequencies, onStepSelect }: RightPanelProps) {
  const running = canCancelSimulation ?? (runProgress > 0 && runProgress < 100);
  const nonlinear = isNonlinearStudy(study);
  // From the unknowns, the shape of the part and the threads; see lib/runTimeEstimate.ts.
  const estimate = solveTimeEstimateForStudy(study, displayModel);
  return (
    <Panel title="Solver settings" helper={solverSettingsDefinition(study).purpose}>
      {runError && !running && <p className="panel-warning" role="alert"><AlertTriangle size={16} aria-hidden="true" />The last run failed. {runError}</p>}
      <RunBlockers study={study} items={[...runReadiness, ...geometryBlockers(project, displayModel, study)]} running={running} onStepSelect={onStepSelect} />
      <SolverSettingsForm
        key={study.id}
        study={study}
        project={project}
        displayModel={displayModel}
        naturalFrequencies={naturalFrequencies}
        onChange={onUpdateSolverSettings}
        onStepSelect={onStepSelect}
        onOpenStudyOfType={onChangeStudyType}
      />
      {runAdvisoriesForStudy(study, displayModel, estimate).map((advisory) => (
        <p key={advisory.id} className={`${advisory.tone === "warning" ? "panel-warning" : "callout"} run-advisory`} data-advisory={advisory.id}>
          {advisory.tone === "warning" && <AlertTriangle size={16} aria-hidden="true" />}
          <strong>{advisory.title}.</strong> {advisory.text}
        </p>
      ))}
      <SectionTitle>Solver</SectionTitle>
      <div className="summary-box">
        <Info label="Method" value={solverMethodLabel(nonlinear ? "nonlinear_static" : defaultSolverMethodForStudy(study))} />
        {typeof solveElapsedMs === "number" && !running && <Info label="Last solved in" value={formatDurationSeconds(solveElapsedMs)} />}
        {!running && <Info label="Estimated solve time" value={estimate ? formatSolveTimeRange(estimate) : nonlinear ? "Not known in advance" : "After meshing"} />}
      </div>
      {!running && estimate && (
        <p className="panel-copy run-time-estimate-note">
          Approximate, for {estimate.dofs.toLocaleString()} unknowns, the shape of this part and {estimate.threads === 1 ? "1 solver thread" : `${estimate.threads} solver threads`}. Your browser and device change it a lot. Meshing is not included.
          {estimate.uncertainties.length > 0 && !isShortRun(estimate) && ` The range is wider here: ${estimate.uncertainties.join(" ")}`}
        </p>
      )}
    </Panel>
  );
}

export function formatSimulationEta(remainingMs: number | undefined, isRunning = true): string {
  if (!isRunning) return "Complete";
  if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs)) return "Estimating...";
  if (remainingMs <= 1500) return "Almost done";
  return `About ${formatDurationSeconds(remainingMs)} remaining`;
}

function formatDurationSeconds(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}
