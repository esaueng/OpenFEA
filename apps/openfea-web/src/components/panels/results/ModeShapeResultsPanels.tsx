import type { CSSProperties } from "react";
import { AlertTriangle, FileDown, Pause, Play } from "lucide-react";
import type { BucklingResultSummary, ModalResultSummary } from "@openfea/schema";
import { MODAL_DIRECTIONS, PROJECTED_PARTICIPATION_NOTE, cumulativeParticipation, formatMassPercent, formatModalMass, formatModalMassTriple } from "../../../modalMassParticipation";
import { BUCKLING_LIMIT_NOTE, assessBuckling, formatLoadFactor, scaledLoads } from "../../../resultAssessment";
import { resultScaleCssGradient } from "../../../resultColorScale";
import { dynamicPlaybackFrames } from "../../../resultFields";
import { frameIndexForRoundedPlaybackOrdinal, playbackOrdinalForSolverFramePosition } from "../../../resultPlaybackTimeline";
import { solverMethodLabel } from "../../../resultProvenance";
import { assessResultQuality, conditionalAssessment, lowEffectiveMassDirections } from "../../../resultQuality";
import { formatDisplayNumber, formatResultMetric, formatResultNumber, solverMethodForResult, solverRunnerLabelForResult } from "../../../unitDisplay";
import { Collapsible, Headline, Info, Panel, SectionTitle } from "../PanelChrome";
import { ResultQualityCard } from "../ResultQualityCard";
import type { RightPanelProps } from "../RightPanelProps";
import { ElementEdgesToggle } from "./ModelDisplayControls";
import { ResultExportMenu, resultExportMenuItems } from "./ResultExportMenu";
import { AssessmentCard, REPORT_CAPTURE_BUSY_TITLE, ResultActionsSlot, ResultAnswer, ResultTierBadge, rangeProgressPercent, resultSourceLabelForPanel } from "./ResultPanelParts";
import { RunHistory } from "./RunHistory";

/** Mode shapes colour by normalized displacement, so the legend uses the motion ramp. */
const MODE_SHAPE_LEGEND_GRADIENT = resultScaleCssGradient({ type: "displacement", min: 0, max: 1, bands: "continuous" });

export function ModalResultsPanelContent({
  project,
  study,
  displayModel,
  resultSummary,
  resultControlsBusy = false,
  resultsOutdated = false,
  selectedModeIndex = resultSummary.modes[0]?.modeIndex ?? 1,
  onSelectedModeIndexChange,
  ...shared
}: RightPanelProps & { resultSummary: ModalResultSummary }) {
  const activeMode = resultSummary.modes.find((mode) => mode.modeIndex === selectedModeIndex) ?? resultSummary.modes[0];
  const participation = resultSummary.massParticipation;
  const activeParticipation = participation?.modes.find((mode) => mode.modeIndex === activeMode?.modeIndex);
  const resultProvenance = resultSummary.provenance;
  const quality = assessResultQuality({ summary: resultSummary, project, study, displayModel, unitSystem: project.unitSystem });
  const lowMassDirections = participation?.modes.length ? lowEffectiveMassDirections(participation) : [];
  return (
    <Panel title="Results" helper="Inspect converged natural frequencies and normalized mode shapes.">
      {resultSummary.warning && <p className="panel-warning" role="status"><AlertTriangle size={16} />{resultSummary.warning}</p>}
      <ResultAnswer outdated={resultsOutdated}>
      <ResultTierBadge summary={resultSummary} />
      <Headline items={[
        ...(resultSummary.modes[0] ? [{ label: "First natural frequency", value: `${formatDisplayNumber(resultSummary.modes[0].frequencyHz)} Hz` }] : []),
        { label: "Converged modes", value: `${resultSummary.convergedModeCount} / ${resultSummary.requestedModeCount}` }
      ]} />
      <ResultQualityCard quality={quality} study={study} unitSystem={project.unitSystem} canRun={shared.canRunSimulation} onRemedy={resultsOutdated ? undefined : shared.onQualityRemedy} />
      </ResultAnswer>
      <SectionTitle helpId="modalModes">Modes</SectionTitle>
      <div className="modal-mode-table" role="group" aria-label="Converged modes" aria-busy={resultControlsBusy || undefined} title={resultControlsBusy ? REPORT_CAPTURE_BUSY_TITLE : undefined}>
        {resultSummary.modes.map((mode) => (
          <button
            key={mode.modeIndex}
            type="button"
            aria-pressed={mode.modeIndex === selectedModeIndex}
            aria-label={`Mode ${mode.modeIndex}, ${formatDisplayNumber(mode.frequencyHz)} Hz`}
            className="secondary mode-option"
            disabled={resultControlsBusy}
            onClick={() => onSelectedModeIndexChange?.(mode.modeIndex)}
          >
            <strong>{`Mode ${mode.modeIndex}`}</strong>
            <span>{`${formatDisplayNumber(mode.frequencyHz)} Hz`}</span>
          </button>
        ))}
      </div>
      <ModeShapePlayback {...shared} />
      {participation && participation.modes.length > 0 && (
        <Collapsible title="Effective mass" subtitle={lowMassDirections.length ? `Low in ${lowMassDirections.join(", ")}` : "How much of the part each mode moves"} helpId="modalMassParticipation">
          <table className="modal-participation-table" aria-label="Effective mass participation">
            <thead>
              <tr>
                <th scope="col">Mode</th>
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
          {lowMassDirections.length > 0 && (
            <p className="panel-warning" role="status">
              <AlertTriangle size={16} />
              {`These modes carry less than 90% of the mass free to move in ${lowMassDirections.join(", ")}. Request more modes before using them for a response in ${lowMassDirections.length === 1 ? "that direction" : "those directions"}.`}
            </p>
          )}
          <p className="modal-participation-note">
            {`Percent of total mass ${formatModalMass(participation.totalMass, participation.massUnits, project.unitSystem)}. Unconstrained mass X / Y / Z: ${formatModalMassTriple(participation.unconstrainedMass, participation.massUnits, project.unitSystem)}.`}
            {participation.computedOnProjectedModel ? ` ${PROJECTED_PARTICIPATION_NOTE}` : ""}
          </p>
        </Collapsible>
      )}
      <RunHistory key={study.id} project={project} study={study} />
      <Collapsible title="Run details" subtitle={solverMethodLabel(solverMethodForResult(resultSummary, study))}>
        <div className="summary-box">
          <Info label="Solver method" value={solverMethodLabel(solverMethodForResult(resultSummary, study))} />
          <Info label="Result source" value={resultSourceLabelForPanel(resultSummary)} />
          <Info label="Runner" value={solverRunnerLabelForResult(resultProvenance)} />
        </div>
        {activeMode && (
          <>
            <SectionTitle>{`Mode ${activeMode.modeIndex}`}</SectionTitle>
            <div className="summary-box">
              <Info label="Eigenvalue" value={activeMode.eigenvalue.toExponential(3)} />
              <Info label="Scaled residual" value={activeMode.scaledResidual.toExponential(2)} />
              {participation && activeParticipation && (
                <Info label="Effective mass X / Y / Z" value={formatModalMassTriple(activeParticipation.effectiveMass, participation.massUnits, project.unitSystem)} />
              )}
              <Info label="Shape units" value="normalized" />
            </div>
          </>
        )}
      </Collapsible>
      <ModeShapeActions {...shared} />
    </Panel>
  );
}

/** Load factors and shapes of a buckling study, over the static solution they multiply. */
export function BucklingResultsPanelContent({
  project,
  study,
  displayModel,
  resultSummary,
  resultControlsBusy = false,
  resultsOutdated = false,
  selectedModeIndex = resultSummary.modes[0]?.modeIndex ?? 1,
  onSelectedModeIndexChange,
  ...shared
}: RightPanelProps & { resultSummary: BucklingResultSummary }) {
  const { modes, reference } = resultSummary;
  const quality = assessResultQuality({ summary: resultSummary, project, study, displayModel, unitSystem: project.unitSystem });
  return (
    <Panel title="Results" helper="How many times the applied load the part takes before it buckles, and the shape it buckles into.">
      {resultSummary.warning && <p className="panel-warning" role="status"><AlertTriangle size={16} />{resultSummary.warning}</p>}
      <ResultAnswer outdated={resultsOutdated}>
      <ResultTierBadge summary={resultSummary} />
      <AssessmentCard assessment={conditionalAssessment(assessBuckling(resultSummary), quality)} />
      <Headline items={[
        ...(modes[0] ? [{ label: "Lowest buckling load factor", value: formatResultNumber(modes[0].loadFactor) }] : []),
        ...(reference.yieldLoadFactor !== undefined ? [{ label: "Load factor at yield", value: formatResultNumber(reference.yieldLoadFactor) }] : [])
      ]} />
      <ResultQualityCard quality={quality} study={study} unitSystem={project.unitSystem} canRun={shared.canRunSimulation} onRemedy={resultsOutdated ? undefined : shared.onQualityRemedy} />
      </ResultAnswer>
      <p className="panel-copy">{`A load factor multiplies ${scaledLoads(study)} at the same time. ${BUCKLING_LIMIT_NOTE}`}</p>
      <SectionTitle>Buckling modes</SectionTitle>
      <div className="modal-mode-table" role="group" aria-label="Buckling modes" aria-busy={resultControlsBusy || undefined} title={resultControlsBusy ? REPORT_CAPTURE_BUSY_TITLE : undefined}>
        {modes.map((mode) => (
          <button
            key={mode.modeIndex}
            type="button"
            aria-pressed={mode.modeIndex === selectedModeIndex}
            aria-label={`Mode ${mode.modeIndex}, load factor ${formatResultNumber(mode.loadFactor)}`}
            className="secondary mode-option"
            disabled={resultControlsBusy}
            onClick={() => onSelectedModeIndexChange?.(mode.modeIndex)}
          >
            <strong>{`Mode ${mode.modeIndex}`}</strong>
            <span>{formatLoadFactor(mode.loadFactor)}</span>
          </button>
        ))}
      </div>
      <ModeShapePlayback {...shared} />
      <SectionTitle>Under the applied load</SectionTitle>
      <div className="summary-box">
        <Info label="Max stress" value={formatResultMetric(reference.maxStress, reference.maxStressUnits)} />
        <Info label="Max displacement" value={formatResultMetric(reference.maxDisplacement, reference.maxDisplacementUnits)} />
      </div>
      <RunHistory key={study.id} project={project} study={study} />
      <Collapsible title="Run details" subtitle={solverMethodLabel(solverMethodForResult(resultSummary, study))}>
        <div className="summary-box">
          <Info label="Solver method" value={solverMethodLabel(solverMethodForResult(resultSummary, study))} />
          <Info label="Result source" value={resultSourceLabelForPanel(resultSummary)} />
        </div>
      </Collapsible>
      <ModeShapeActions {...shared} />
    </Panel>
  );
}

type ModeShapePlaybackProps = Pick<RightPanelProps, "resultFields" | "resultFrameIndex" | "resultFramePosition" | "resultFrameOrdinalPosition" | "resultPlaybackPlaying" | "resultPlaybackFps" | "resultPlaybackReverseLoop" | "resultPlaybackCacheLabel" | "showDeformed" | "stressExaggeration" | "onResultFrameChange" | "onResultPlaybackToggle" | "onResultPlaybackFpsChange" | "onResultPlaybackReverseLoopChange" | "onToggleDeformed" | "onStressExaggerationChange" | "showElementEdges" | "onShowElementEdgesChange">;

/** Phase, speed and amplitude of a mode shape that is drawn moving. */
function ModeShapePlayback({
  resultFields = [],
  showDeformed,
  stressExaggeration,
  resultFrameIndex = 0,
  resultFramePosition = resultFrameIndex,
  resultFrameOrdinalPosition,
  resultPlaybackPlaying = false,
  resultPlaybackFps = 12,
  resultPlaybackReverseLoop = false,
  resultPlaybackCacheLabel = "",
  onResultFrameChange,
  onResultPlaybackToggle,
  onResultPlaybackFpsChange,
  onResultPlaybackReverseLoopChange,
  onToggleDeformed,
  onStressExaggerationChange,
  showElementEdges,
  onShowElementEdgesChange
}: ModeShapePlaybackProps) {
  const frames = dynamicPlaybackFrames(resultFields);
  const frameIndexes = frames.map((frame) => frame.frameIndex);
  const activeFramePosition = resultPlaybackPlaying ? resultFramePosition : resultFrameIndex;
  const sliderPosition = resultPlaybackPlaying && typeof resultFrameOrdinalPosition === "number"
    ? resultFrameOrdinalPosition
    : playbackOrdinalForSolverFramePosition(frameIndexes, activeFramePosition);
  const phaseDegrees = frames.length ? ((activeFramePosition / frames.length) * 360 + 360) % 360 : 0;
  return (
    <>
      {frames.length > 1 && (
        <div className="dynamic-playback">
          <SectionTitle helpId="modePhase">Phase</SectionTitle>
          <label className="field range-field">
            <span className="range-label"><span>Phase</span><strong>{`${phaseDegrees.toFixed(0)}°`}</strong></span>
            <input
              className="playback-time-range"
              type="range"
              aria-label="Mode phase"
              min="0"
              max={Math.max(frames.length - 1, 0)}
              step={resultPlaybackPlaying ? "0.01" : "1"}
              value={sliderPosition}
              onChange={(event) => onResultFrameChange?.(frameIndexForRoundedPlaybackOrdinal(frameIndexes, Number(event.currentTarget.value)))}
            />
          </label>
          <label className="field range-field">
            <span className="range-label"><span>Animation speed</span><strong>{Math.round(resultPlaybackFps)} fps</strong></span>
            <input type="range" min="1" max="30" step="1" value={resultPlaybackFps} style={{ "--range-progress": `${rangeProgressPercent(resultPlaybackFps, 1, 30)}%` } as CSSProperties} onChange={(event) => onResultPlaybackFpsChange?.(Number(event.currentTarget.value))} />
          </label>
          <label className="toggle playback-loop-toggle">
            <input type="checkbox" checked={resultPlaybackReverseLoop} onChange={(event) => onResultPlaybackReverseLoopChange?.(event.currentTarget.checked)} />
            <span>Reverse loop</span>
          </label>
          <button className="secondary wide" type="button" onClick={onResultPlaybackToggle}>{resultPlaybackPlaying ? <Pause size={16} /> : <Play size={16} />}{resultPlaybackPlaying ? "Pause" : "Play"}</button>
          {resultPlaybackCacheLabel && <small className="playback-cache-status">{resultPlaybackCacheLabel}</small>}
        </div>
      )}
      <label className="toggle"><input type="checkbox" checked={showDeformed} onChange={onToggleDeformed} /> Animate mode shape</label>
      <label className="field range-field">
        <span className="range-label"><span>Visualization amplitude</span><strong>{stressExaggeration.toFixed(1)}x</strong></span>
        <input type="range" min="0.5" max="4" step="0.1" value={stressExaggeration} style={{ "--range-progress": `${rangeProgressPercent(stressExaggeration, 0.5, 4)}%` } as CSSProperties} onChange={(event) => onStressExaggerationChange(Number(event.currentTarget.value))} />
      </label>
      <ElementEdgesToggle showElementEdges={showElementEdges} onShowElementEdgesChange={onShowElementEdgesChange} />
      <ModeShapeLegend />
      <p className="panel-copy">Amplitude and phase are visualization-only. Normalized mode shapes are not physical displacements.</p>
    </>
  );
}

type ModeShapeActionsProps = Pick<RightPanelProps, "footerSlot" | "onGenerateReport" | "onExportResultData" | "onSaveProject" | "reportBusy" | "reportError" | "dataExportBusy" | "dataExportError" | "reportDisabled">;

function ModeShapeActions({ footerSlot, onGenerateReport, onExportResultData, onSaveProject, reportBusy = false, reportError, dataExportBusy = null, dataExportError, reportDisabled = false }: ModeShapeActionsProps) {
  return (
    <ResultActionsSlot slot={footerSlot}>
      <div className="result-actions">
        {onGenerateReport && (
          <button className="primary wide" type="button" disabled={reportBusy || reportDisabled} onClick={() => void onGenerateReport()}><FileDown size={18} />{reportBusy ? "Generating…" : "Download report"}</button>
        )}
        <ResultExportMenu items={resultExportMenuItems({ onExportResultData, onSaveProject, dataExportBusy, reportDisabled }, "mode")} />
      </div>
      {reportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{reportError}</p>}
      {dataExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{dataExportError}</p>}
      </ResultActionsSlot>
  );
}

function ModeShapeLegend() {
  return (
      <div className="legend"><small>Node</small><span style={{ background: MODE_SHAPE_LEGEND_GRADIENT }} /><small>Antinode</small></div>
  );
}
