/* The Results panel of every analysis: the goal, the checks, then what each analysis has of its own. Those are in ./results. */
import type { CSSProperties } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";

import { isBucklingResultSummary, isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { ResultField, ResultSummary, StructuralResultSummary, Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

import { formatDisplayNumber, formatResultMetric, formatResultNumber, hasResultUnit, legacyResultWarningForProvenance } from "../../unitDisplay";
import { loadMultiplier, reactionIsAppliedLoad, scaledLoads } from "../../resultAssessment";
import { dynamicPlaybackFrames } from "../../resultFields";
import { structuralHeadlineLabels } from "../../resultHeadlineLabels";
import { PREVIEW_GEOMETRY_WARNING, shouldBlockPreviewResultsForDisplayModel } from "../../resultProvenance";
import {
  frameIndexForRoundedPlaybackOrdinal,
  playbackOrdinalForSolverFramePosition
} from "../../resultPlaybackTimeline";
import { YIELD_SAFETY_FACTOR_BASIS, safetyFactorLimitPhrase } from "../../safetyFactorBasis";
import { isAnalysisAnswer, staticAnswerOf } from "../../state/answerRule";
import { trustOf } from "../../state/trust";
import { capitalize } from "../../textCase";

import type { RightPanelProps } from "./RightPanelProps";
import { Callout, Collapsible, Info, Panel, SectionTitle, formatProbeReading, interpolatedFrameTimeSeconds, peakDisplacementFrame } from "./PanelChrome";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { BeforeRun } from "./results/BeforeRun";
import { GoalFindings } from "./results/GoalFindings";
import { FrequencyResponseChart } from "./results/FrequencyResponseChart";
import { BucklingFigures, ModalFigures } from "./results/ModeShapeResultsPanels";
import { NonlinearResultDetails } from "./results/NonlinearResultDetails";
import { ResultActions, ResultPart, ResultTier, RunDetails, rangeProgressPercent } from "./results/ResultPanelParts";
import { ResultTrust } from "./results/ResultTrust";
import { ThermalFigures } from "./results/ThermalResultsPanel";

export function ResultsPanel(props: RightPanelProps) {
  const { resultSummary, resultsNote, answer = null, answerActions, study, displayModel, project, onAnswerAction, onOpenSheet } = props;
  if (!resultSummary) {
    return (
      <Panel title="Results">
        {props.resultsPending
          ? <Callout>The simulation is running. Its results open here when it is done.</Callout>
          : <BeforeRun study={study} unitSystem={project.unitSystem} gaps={props.gaps ?? []} setup={props.setup ?? { isChecking: false, findings: null }} onAnswerAction={onAnswerAction} />}
      </Panel>
    );
  }
  const trust = trustOf({ summary: resultSummary, study, displayModel, unitSystem: project.unitSystem, answer });
  // What was found is held against a goal only while it is about the study as it is.
  const isHeld = answer !== null && answer.kind !== "outdated" && answer.kind !== "about";
  return (
    <Panel title="Results" aside={<ResultTier summary={resultSummary} />}>
      {resultsNote ? <p className="muted">{resultsNote}</p> : null}
      {isHeld && <GoalFindings {...props} answer={answer}>{study.type === "static_stress" && isStructuralResultSummary(resultSummary) ? <LoadCapacity {...props} resultSummary={resultSummary} /> : null}</GoalFindings>}
      <ResultTrust trust={trust} buttons={answerActions} onAction={onAnswerAction} onOpenSheet={onOpenSheet} />
      {answer && isAnalysisAnswer(answer) && answer.figuresAreUnreal
        ? <div className="result-folds"><RunDetails summary={resultSummary} study={study} displayModel={displayModel} /></div>
        : <Figures {...props} resultSummary={resultSummary} />}
      <ResultActions {...props} scope={isModeShapeResultSummary(resultSummary) ? "mode" : "state"} />
    </Panel>
  );
}

function Figures(props: RightPanelProps & { resultSummary: ResultSummary }) {
  const { resultSummary } = props;
  if (isModalResultSummary(resultSummary)) return <ModalFigures {...props} resultSummary={resultSummary} />;
  if (isBucklingResultSummary(resultSummary)) return <BucklingFigures {...props} resultSummary={resultSummary} />;
  if (isThermalResultSummary(resultSummary)) return <ThermalFigures {...props} resultSummary={resultSummary} />;
  return <StructuralFigures {...props} resultSummary={resultSummary} />;
}

type StructuralProps = RightPanelProps & { resultSummary: StructuralResultSummary };

/** How much larger the loads may be, where stress is in proportion to them. */
function LoadCapacity({ resultSummary, displayModel, resultFields = [], resultVariants = [], study, answer = null, safetyFactorBasis = YIELD_SAFETY_FACTOR_BASIS }: StructuralProps) {
  if (resultContractHasMissingUnits(resultSummary, resultFields)) return null;
  const multiplier = loadMultiplier({ summary: resultSummary, displayModel, fields: resultFields, study, answer: staticAnswerOf(answer) });
  if (multiplier === null) return null;
  const isStatic = study.type === "static_stress";
  return (
    <>
      <Info label={isStatic ? "Load multiplier to the goal" : "Load multiplier to the limit"} value={`${formatResultNumber(multiplier)}×${reactionIsAppliedLoad(resultSummary) && resultVariants.length < 2 ? `, ${formatResultMetric(multiplier * resultSummary.reactionForce, resultSummary.reactionForceUnits)}` : ""}`} />
      <p className="muted">{`${capitalize(scaledLoads(study))} times this just ${isStatic ? "meets the goal" : `reaches ${safetyFactorLimitPhrase(safetyFactorBasis.strength)}`}. It is scaled from this result, so confirm it with a run.`}</p>
    </>
  );
}

function StructuralFigures(props: StructuralProps) {
  const {
    project,
    displayModel,
    answer = null,
    // Callers re-base the summary and fields to the study's basis before they get here;
    // without one (older embeddings, tests) the solver's yield basis is what they hold.
    safetyFactorBasis = YIELD_SAFETY_FACTOR_BASIS,
    onSafetyFactorBasisChange,
    resultsOutdated = false,
    resultSummary,
    resultFields = [],
    resultVariants = [],
    activeResultVariantId = resultVariants[0]?.id ?? "",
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
    onClearResultProbes
  } = props;
  const activeVariant = resultVariants.find((variant) => variant.id === activeResultVariantId);
  const staticAnswer = staticAnswerOf(answer);
  const everywhere = staticAnswer?.openPoints.length ? ", everywhere" : "";
  const blockPreviewResults = shouldBlockPreviewResultsForDisplayModel(displayModel, resultSummary, resultFields, study);
  const unitsMissing = resultContractHasMissingUnits(resultSummary, resultFields);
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
  const legacyResultWarning = legacyResultWarningForProvenance(resultSummary.provenance);

  return (
    <>
      <ResultPart title={activeVariant && resultVariants.length > 1 ? `Figures of ${activeVariant.name}` : "Figures"} outdated={resultsOutdated}>
        <Info label={`${headlineLabels.stress}${everywhere}`} value={formatResultMetric(resultSummary.maxStress, resultSummary.maxStressUnits)} />
        <Info label={headlineLabels.displacement} value={formatResultMetric(resultSummary.maxDisplacement, resultSummary.maxDisplacementUnits)} />
        {/* A goal above has the one that leaves out what has no settled value. */}
        {!staticAnswer?.goals.some(({ quantity }) => quantity === "safety_factor") && <Info label={`${headlineLabels.safetyFactor}${everywhere}`} value={formatResultNumber(resultSummary.safetyFactor)} />}
        <Info label={headlineLabels.reactionForce} value={formatResultMetric(resultSummary.reactionForce, resultSummary.reactionForceUnits)} />
        {study.type !== "static_stress" && <LoadCapacity {...props} />}
      </ResultPart>
      {blockPreviewResults && <p className="panel-warning">{PREVIEW_GEOMETRY_WARNING}</p>}
      {legacyResultWarning && <p className="panel-warning">{legacyResultWarning}</p>}
      {unitsMissing && <p className="panel-warning">Unit missing</p>}
      {resultSummary.frequencyResponse && (
        <ResultPart title="Frequency response">
          <FrequencyResponseChart response={resultSummary.frequencyResponse} />
          <p className="panel-copy">{`The model shows the amplitudes at ${formatResultMetric(resultSummary.frequencyResponse.peakFrequencyHz, "Hz")}, where the part moves most. Stress from steady loads, and fatigue, are not included.`}</p>
        </ResultPart>
      )}
      {hasPlayback && (
        <ResultPart title="Frame" helpId="resultFrame">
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
        </ResultPart>
      )}
      {(resultProbes.length > 0 || resultProbeLimitReached) && (
        <section className="result-part result-probe-list" aria-label="Pinned result probes">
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
      <div className="result-folds">
        {/* Beside the goal where a study can ask for one. */}
        {!STUDY_TYPES[study.type].goals.includes("safetyFactor") && (
          <Collapsible title="Safety factor" subtitle={safetyFactorBasis.shortLabel}>
            <SafetyFactorBasisControl basis={safetyFactorBasis} unitSystem={project.unitSystem} onChange={onSafetyFactorBasisChange} />
          </Collapsible>
        )}
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} />
      </div>
    </>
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

