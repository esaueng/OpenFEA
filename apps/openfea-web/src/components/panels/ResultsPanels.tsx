/* The Results panel of static, dynamic and frequency-response studies, and the choice of
   panel for the others. Each analysis has its own file in ./results. */
import { useState, type CSSProperties } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, FileDown, Pause, Play, X } from "lucide-react";

import { estimateAllowableLoadForSafetyFactor, isBucklingResultSummary, isModalResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { ResultField, StructuralResultSummary, Study } from "@openfea/schema";
import type { NumberLimits } from "@openfea/study-core";

import { formatDisplayNumber, formatMeshSourceLabel, formatResultMetric, formatResultNumber, hasResultUnit, legacyResultWarningForProvenance, solverMethodForResult, solverRunnerLabelForResult } from "../../unitDisplay";
import { assessStructuralResult, reactionIsAppliedLoad, scaledLoads } from "../../resultAssessment";
import { dynamicPlaybackFrames } from "../../resultFields";
import { structuralHeadlineLabels } from "../../resultHeadlineLabels";
import { assessResultQuality, conditionalAssessment } from "../../resultQuality";
import { INVALID_REACTION_WARNING, PREVIEW_GEOMETRY_WARNING, canShowReverseLoadCapacity, hasInvalidReactionForce, hasUnavailableReactionDiagnostic, shouldBlockPreviewResultsForDisplayModel, solverMethodLabel } from "../../resultProvenance";
import {
  frameIndexForRoundedPlaybackOrdinal,
  playbackOrdinalForSolverFramePosition
} from "../../resultPlaybackTimeline";
import { YIELD_SAFETY_FACTOR_BASIS, safetyFactorLimitPhrase, type ResolvedSafetyFactorBasis } from "../../safetyFactorBasis";

import type { RightPanelProps } from "./RightPanelProps";
import { Callout, Collapsible, Headline, Info, Panel, SectionTitle, formatLoadCapacity, formatProbeReading, interpolatedFrameTimeSeconds, peakDisplacementFrame } from "./PanelChrome";
import { ResultQualityCard } from "./ResultQualityCard";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { FrequencyResponseChart } from "./results/FrequencyResponseChart";
import { BucklingResultsPanelContent, ModalResultsPanelContent } from "./results/ModeShapeResultsPanels";
import { NonlinearResultDetails } from "./results/NonlinearResultDetails";
import { ResultExportMenu, resultExportMenuItems } from "./results/ResultExportMenu";
import { AssessmentCard, PartialConvergenceWarnings, ResultActionsSlot, ResultAnswer, ResultCaseLine, ResultTierBadge, rangeProgressPercent, resultSourceLabelForPanel } from "./results/ResultPanelParts";
import { RunHistory } from "./results/RunHistory";
import { ThermalResultsPanelContent } from "./results/ThermalResultsPanel";
import { SettingNumberField } from "./solver/SettingNumberField";

const ABOVE_ZERO: NumberLimits = { lower: { value: 0, exclusive: true } };

export function ResultsPanel(props: RightPanelProps) {
  if (!props.resultSummary) {
    return (
      <Panel title="Results" helper="View stress and displacement directly on the 3D model.">
        {props.runError
          ? <p className="panel-warning" role="alert"><AlertTriangle size={16} aria-hidden="true" />The last run failed. {props.runError}</p>
          : <Callout>{props.resultsPending ? "The simulation is running. Its results open here when it is done." : "Run a simulation to see results."}</Callout>}
      </Panel>
    );
  }
  if (isModalResultSummary(props.resultSummary)) {
    return <ModalResultsPanelContent {...props} resultSummary={props.resultSummary} />;
  }
  if (isBucklingResultSummary(props.resultSummary)) {
    return <BucklingResultsPanelContent {...props} resultSummary={props.resultSummary} />;
  }
  if (isThermalResultSummary(props.resultSummary)) {
    return <ThermalResultsPanelContent {...props} resultSummary={props.resultSummary} />;
  }
  return <ResultsPanelContent {...props} resultSummary={props.resultSummary} />;
}

export function ResultsPanelContent({
  footerSlot,
  project,
  displayModel,
  safetyFactorBasis: safetyFactorBasisProp,
  onSafetyFactorBasisChange,
  resultsOutdated = false,
  resultSummary,
  resultFields = [],
  resultVariants = [],
  activeResultVariantId = resultVariants[0]?.id ?? "",
  resultCases = [],
  resultProbes = [],
  resultProbeLimitReached = false,
  study,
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
  onRemoveResultProbe,
  onClearResultProbes,
  onGenerateReport,
  onExportResultPng,
  onExportResultHtml,
  onExportResultData,
  onSaveProject,
  canRunSimulation,
  onQualityRemedy,
  reportBusy = false,
  reportError,
  reportDisabled = false,
  pngExportBusy = false,
  pngExportError,
  htmlExportBusy = false,
  htmlExportError,
  dataExportBusy = null,
  dataExportError
}: RightPanelProps & { resultSummary: StructuralResultSummary }) {
  const [targetSafetyFactor, setTargetSafetyFactor] = useState(1.5);
  // Callers re-base the summary and fields to the study's basis before they get here;
  // without one (older embeddings, tests) the solver's yield basis is what they hold.
  const safetyFactorBasis: ResolvedSafetyFactorBasis = safetyFactorBasisProp ?? YIELD_SAFETY_FACTOR_BASIS;
  const activeVariant = resultVariants.find((variant) => variant.id === activeResultVariantId);
  const quality = assessResultQuality({ summary: resultSummary, project, study, displayModel, variant: activeVariant, unitSystem: project.unitSystem });
  const assessment = conditionalAssessment(assessStructuralResult(resultSummary, safetyFactorBasis.strength), quality);
  const loadCapacity = estimateAllowableLoadForSafetyFactor(resultSummary, targetSafetyFactor);
  const loadCapacityAtOne = estimateAllowableLoadForSafetyFactor(resultSummary, 1);
  const blockPreviewResults = shouldBlockPreviewResultsForDisplayModel(displayModel, resultSummary, resultFields, study);
  const reactionForceInvalid = hasInvalidReactionForce(resultSummary, study) || hasUnavailableReactionDiagnostic(resultSummary);
  const resultContractInvalid = resultContractHasMissingUnits(resultSummary, resultFields);
  const unitMissingDiagnostic = resultContractInvalid ? "Unit missing" : null;
  const canEstimateLoad = !resultContractInvalid && loadCapacity.status === "available" && canShowReverseLoadCapacity(resultSummary, displayModel, resultFields, study);
  const frames = dynamicPlaybackFrames(resultFields);
  const hasPlayback = frames.length > 1;
  const activeFrame = frames.find((frame) => frame.frameIndex === resultFrameIndex) ?? frames[0];
  const activeFramePosition = resultPlaybackPlaying ? resultFramePosition : activeFrame?.frameIndex ?? resultFrameIndex;
  const activeTimeSeconds = interpolatedFrameTimeSeconds(frames, activeFramePosition);
  const frameIndexes = frames.map((frame) => frame.frameIndex);
  const sliderPosition = resultPlaybackPlaying && typeof resultFrameOrdinalPosition === "number"
    ? resultFrameOrdinalPosition
    : playbackOrdinalForSolverFramePosition(frameIndexes, activeFramePosition);
  const currentFrameNumber = frames.length ? Math.min(frames.length, Math.max(1, Math.floor(sliderPosition) + 1)) : 0;
  const peakDisplacement = peakDisplacementFrame(resultFields, resultSummary);
  // A dynamic summary holds peaks over time, not the frame being scrubbed.
  const headlineLabels = structuralHeadlineLabels(resultSummary, safetyFactorBasis.shortLabel, activeVariant?.kind);
  const peakMarkerPercent = peakDisplacement && hasPlayback ? playbackPeakMarkerPercent(frames, peakDisplacement.timeSeconds) : null;
  const peakMarkerLabel = peakDisplacement ? `Peak displacement at ${peakDisplacement.timeSeconds.toFixed(4)} s` : "";
  const resultProvenance = resultSummary.provenance;
  const legacyResultWarning = legacyResultWarningForProvenance(resultProvenance);

  const exportMenuItems = resultExportMenuItems({ onExportResultPng, onExportResultHtml, onExportResultData, onSaveProject, pngExportBusy, htmlExportBusy, dataExportBusy, reportDisabled }, "state");

  return (
    <Panel title="Results" helper="View stress and displacement directly on the 3D model.">
      <PartialConvergenceWarnings summary={resultSummary} />
      <ResultAnswer outdated={resultsOutdated}>
      {/* The verdict below reads the same for every tier; the chip says which tier it is. */}
      <ResultTierBadge summary={resultSummary} />
      <ResultCaseLine cases={resultCases} activeId={activeResultVariantId} />
      <AssessmentCard assessment={assessment} />
      <Headline items={[
        { label: headlineLabels.stress, value: formatResultMetric(resultSummary.maxStress, resultSummary.maxStressUnits) },
        { label: headlineLabels.displacement, value: formatResultMetric(resultSummary.maxDisplacement, resultSummary.maxDisplacementUnits) },
        { label: headlineLabels.safetyFactor, value: formatResultNumber(resultSummary.safetyFactor) },
        { label: headlineLabels.reactionForce, value: formatResultMetric(resultSummary.reactionForce, resultSummary.reactionForceUnits) }
      ]} />
      <ResultQualityCard quality={quality} study={study} unitSystem={project.unitSystem} canRun={canRunSimulation} onRemedy={resultsOutdated ? undefined : onQualityRemedy} />
      </ResultAnswer>
      {/* Where the numbers came from, one line under them. The full run details fold away
          below; preview, estimate and legacy results keep their warnings in view. */}
      <p className="result-provenance">{resultSourceLabelForPanel(resultSummary)} · {formatMeshSourceLabel(resultProvenance?.meshSource, displayModel)}</p>
      {blockPreviewResults && <p className="panel-warning">{PREVIEW_GEOMETRY_WARNING}</p>}
      {legacyResultWarning && <p className="panel-warning">{legacyResultWarning}</p>}
      {reactionForceInvalid && <p className="panel-warning">{INVALID_REACTION_WARNING}</p>}
      {unitMissingDiagnostic && <p className="panel-warning">{unitMissingDiagnostic}</p>}
      {resultSummary.frequencyResponse?.warning && <p className="panel-warning" role="status"><AlertTriangle size={16} />{resultSummary.frequencyResponse.warning}</p>}
      {resultSummary.frequencyResponse && (
        <>
          <SectionTitle>Frequency response</SectionTitle>
          <FrequencyResponseChart response={resultSummary.frequencyResponse} />
          <p className="panel-copy">{`The model shows the amplitudes at ${formatResultMetric(resultSummary.frequencyResponse.peakFrequencyHz, "Hz")}, where the part moves most. Stress from steady loads, and fatigue, are not included.`}</p>
        </>
      )}
      {hasPlayback && (
        <div className="dynamic-playback">
          <SectionTitle helpId="resultFrame">Frame</SectionTitle>
          <label className="field range-field">
            <span className="range-label"><span>Current time</span><strong>{`${activeTimeSeconds.toFixed(4)} s · Frame ${currentFrameNumber} / ${frames.length}`}</strong></span>
            <span
              className="playback-time-track"
              style={peakMarkerPercent !== null ? ({ "--playback-peak-position": `${peakMarkerPercent}%` } as CSSProperties) : undefined}
            >
              <input
                className="playback-time-range"
                type="range"
                aria-label="Playback time position"
                min="0"
                max={Math.max(frames.length - 1, 0)}
                step={resultPlaybackPlaying ? "0.01" : "1"}
                value={sliderPosition}
                onChange={(event) => onResultFrameChange?.(frameIndexForRoundedPlaybackOrdinal(frameIndexes, Number(event.currentTarget.value)))}
              />
              {peakMarkerPercent !== null && (
                <span
                  className="playback-peak-marker"
                  role="img"
                  aria-label={peakMarkerLabel}
                  title={peakMarkerLabel}
                />
              )}
            </span>
          </label>
          <label className="field range-field">
            <span className="range-label"><span>Animation speed</span><strong>{Math.round(resultPlaybackFps)} fps</strong></span>
            <input
              type="range"
              min="1"
              max="30"
              step="1"
              value={resultPlaybackFps}
              style={{ "--range-progress": `${rangeProgressPercent(resultPlaybackFps, 1, 30)}%` } as CSSProperties}
              onChange={(event) => onResultPlaybackFpsChange?.(Number(event.currentTarget.value))}
            />
          </label>
          <label className="toggle playback-loop-toggle">
            <input
              type="checkbox"
              aria-label="Reverse loop"
              checked={resultPlaybackReverseLoop}
              onChange={(event) => onResultPlaybackReverseLoopChange?.(event.currentTarget.checked)}
            />
            <span>Reverse loop</span>
          </label>
          {/* Frame stepping used to be keyboard-only on the range input (2026-09 review F11). */}
          <div className="playback-transport">
            <button className="secondary" type="button" aria-label="Previous frame" title="Previous frame" disabled={resultPlaybackPlaying || currentFrameNumber <= 1} onClick={() => onResultFrameChange?.(frameIndexes[currentFrameNumber - 2] ?? frameIndexes[0]!)}>
              <ChevronLeft size={16} />
            </button>
            <button className="secondary wide" type="button" onClick={() => {
              onResultPlaybackToggle?.();
            }}>{resultPlaybackPlaying ? <Pause size={16} /> : <Play size={16} />}{resultPlaybackPlaying ? "Pause" : "Play"}</button>
            <button className="secondary" type="button" aria-label="Next frame" title="Next frame" disabled={resultPlaybackPlaying || currentFrameNumber >= frames.length} onClick={() => onResultFrameChange?.(frameIndexes[currentFrameNumber] ?? frameIndexes[frameIndexes.length - 1]!)}>
              <ChevronRight size={16} />
            </button>
          </div>
          {resultPlaybackCacheLabel && <small className="playback-cache-status">{resultPlaybackCacheLabel}</small>}
          <Info label="Peak displacement" value={peakDisplacement ? `${formatDisplayNumber(peakDisplacement.value)} ${peakDisplacement.units} at ${peakDisplacement.timeSeconds.toFixed(4)} s` : "Unavailable"} />
        </div>
      )}
      {(resultProbes.length > 0 || resultProbeLimitReached) && (
        <section className="result-probe-list" aria-label="Pinned result probes">
          <div className="result-probe-list-header">
            <SectionTitle helpId="pinnedProbes">Pinned probes</SectionTitle>
            {resultProbes.length > 0 && onClearResultProbes && <button className="text-button" type="button" onClick={onClearResultProbes}>Clear all</button>}
          </div>
          {resultProbeLimitReached && <p className="panel-warning" role="status">Probe limit reached. Remove a pin to place another.</p>}
          {resultProbes.length > 0 && (
            <ol>
              {resultProbes.map((probe, index) => (
                <li key={probe.id}>
                  <span>
                    <strong>{`P${index + 1}`}</strong>
                    <small>{formatProbeReading(probe)}</small>
                    {probe.governingVariantName && <small>{`Governed near probe by ${probe.governingVariantName}`}</small>}
                  </span>
                  {onRemoveResultProbe && <button className="icon-button" type="button" aria-label={`Remove probe ${index + 1}`} onClick={() => onRemoveResultProbe(probe.id)}><X size={14} /></button>}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      {resultSummary.nonlinear && <NonlinearResultDetails nonlinear={resultSummary.nonlinear} unitSystem={project.unitSystem} surfaceName={(surface) => contactSurfaceName(study, surface)} />}
      <RunHistory key={study.id} project={project} study={study} />
      {(safetyFactorBasisProp || canEstimateLoad) && (
        <Collapsible title="Safety factor" subtitle={safetyFactorBasis.description} helpId="safetyFactorBasis">
          {safetyFactorBasisProp && <SafetyFactorBasisControl basis={safetyFactorBasisProp} unitSystem={project.unitSystem} onChange={onSafetyFactorBasisChange} />}
          {canEstimateLoad && (
            <>
              <SectionTitle helpId="targetSafetyFactor">Load for a target safety factor</SectionTitle>
              {/* The linearity caveat used to appear only in the PDF (2026-09 review F9). */}
              <p className="muted">{`Linear scaling of this result against ${safetyFactorLimitPhrase(safetyFactorBasis.strength)}. Verify with a run at the target load.`}</p>
              <div className="load-capacity-tool">
                <SettingNumberField label="Target factor of safety" unit="FoS" live viewOnly value={targetSafetyFactor} limits={ABOVE_ZERO} step={0.1} onCommit={(next = 1.5) => setTargetSafetyFactor(next)} />
                {!reactionIsAppliedLoad(resultSummary) ? (
                  <div className="capacity-readout">
                    <span>Load multiplier</span>
                    <strong>{`${formatLoadCapacity(loadCapacity.loadScale)}x`}</strong>
                    <small>{`Multiply ${scaledLoads(study)} by this factor to reach the target.`}</small>
                    <small>{`At 1.0 FoS · ${formatLoadCapacity(loadCapacityAtOne.loadScale)}x`}</small>
                  </div>
                ) : (
                  <div className="capacity-readout">
                    <span>Max total load</span>
                    <strong>{`${formatLoadCapacity(loadCapacity.allowableLoad)} ${loadCapacity.loadUnits}`}</strong>
                    <small>{`Current ${formatLoadCapacity(loadCapacity.currentLoad)} ${loadCapacity.loadUnits} · ${formatLoadCapacity(loadCapacity.loadScale)}x`}</small>
                    <small>{`Max force at 1.0 FoS · ${formatLoadCapacity(loadCapacityAtOne.allowableLoad)} ${loadCapacityAtOne.loadUnits}`}</small>
                  </div>
                )}
              </div>
            </>
          )}
        </Collapsible>
      )}
      <Collapsible title="Run details" subtitle={solverMethodLabel(solverMethodForResult(resultSummary, study))}>
      <div className="summary-box">
        <Info label="Result source" value={resultSourceLabelForPanel(resultSummary)} />
        <Info label="Mesh source" value={formatMeshSourceLabel(resultProvenance?.meshSource, displayModel)} />
        <Info label="Solver method" value={solverMethodLabel(solverMethodForResult(resultSummary, study))} />
        <Info label="Runner" value={solverRunnerLabelForResult(resultProvenance)} />
      </div>
      </Collapsible>
      <ResultActionsSlot slot={footerSlot}>
      {(onGenerateReport || exportMenuItems.length > 0) && (
        <div className="result-actions">
          {onGenerateReport && (
            <button className="primary wide" type="button" disabled={reportBusy || reportDisabled} onClick={() => void onGenerateReport({ targetSafetyFactor })}>
              <FileDown size={18} />{reportBusy ? "Generating…" : "Download report"}
            </button>
          )}
          <ResultExportMenu items={exportMenuItems} />
        </div>
      )}
      {reportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{reportError}</p>}
      {pngExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{pngExportError}</p>}
      {htmlExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{htmlExportError}</p>}
      {dataExportError && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{dataExportError}</p>}
      </ResultActionsSlot>
    </Panel>
  );
}

function resultContractHasMissingUnits(summary: StructuralResultSummary, fields: ResultField[]): boolean {
  return !hasResultUnit(summary.maxStressUnits) ||
    !hasResultUnit(summary.maxDisplacementUnits) ||
    !hasResultUnit(summary.reactionForceUnits) ||
    fields.some((field) => !hasResultUnit(field.units));
}

/** The name the study gives a contact surface. */
function contactSurfaceName(study: Study, surface: string): string {
  return study.namedSelections.find((selection) => selection.id === surface)?.name ?? surface;
}

export function playbackPeakMarkerPercent(frames: Array<{ frameIndex: number; timeSeconds: number }>, peakTimeSeconds: number) {
  const finiteFrames = frames.filter((frame) => Number.isFinite(frame.timeSeconds));
  if (!Number.isFinite(peakTimeSeconds) || finiteFrames.length < 2) return 0;
  const first = finiteFrames[0]!;
  const last = finiteFrames[finiteFrames.length - 1]!;
  if (peakTimeSeconds <= first.timeSeconds) return 0;
  if (peakTimeSeconds >= last.timeSeconds) return 100;
  for (let index = 0; index < finiteFrames.length - 1; index += 1) {
    const lower = finiteFrames[index]!;
    const upper = finiteFrames[index + 1]!;
    if (peakTimeSeconds < lower.timeSeconds || peakTimeSeconds > upper.timeSeconds) continue;
    const blend = upper.timeSeconds === lower.timeSeconds
      ? 0
      : (peakTimeSeconds - lower.timeSeconds) / (upper.timeSeconds - lower.timeSeconds);
    return rangeProgressPercent(index + Math.max(0, Math.min(1, blend)), 0, finiteFrames.length - 1);
  }
  return 0;
}

