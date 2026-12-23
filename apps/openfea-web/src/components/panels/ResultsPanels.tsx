/* The Results panel of every analysis: the goal, the checks, then what each analysis has of its own. Those are in ./results. */
import { X } from "lucide-react";

import { isBucklingResultSummary, isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { ResultField, ResultSummary, StructuralResultSummary, Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

import { formatResultMetric, formatResultNumber, hasResultUnit, legacyResultWarningForProvenance } from "../../unitDisplay";
import { loadMultiplier, reactionIsAppliedLoad, scaledLoads, yieldsAnywhere } from "../../resultAssessment";
import { structuralHeadlineLabels } from "../../resultHeadlineLabels";
import { PREVIEW_GEOMETRY_WARNING, shouldBlockPreviewResultsForDisplayModel } from "../../resultProvenance";
import { YIELD_SAFETY_FACTOR_BASIS, safetyFactorLimitPhrase } from "../../safetyFactorBasis";
import { isAnalysisAnswer, staticAnswerOf } from "../../state/answerRule";
import { trustOf } from "../../state/trust";
import { capitalize } from "../../textCase";

import type { RightPanelProps } from "./RightPanelProps";
import { Callout, Collapsible, Info, Panel, SectionTitle, formatProbeReading, formatSeconds } from "./PanelChrome";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { BeforeRun } from "./results/BeforeRun";
import { GoalFindings } from "./results/GoalFindings";
import { FrequencyResponseChart } from "./results/FrequencyResponseChart";
import { BucklingFigures, ModalFigures } from "./results/ModeShapeResultsPanels";
import { NonlinearResultDetails } from "./results/NonlinearResultDetails";
import { ResultActions, ResultPart, ResultTier, RunDetails } from "./results/ResultPanelParts";
import { ResultTrust } from "./results/ResultTrust";
import { ThermalFigures } from "./results/ThermalResultsPanel";

export function ResultsPanel(props: RightPanelProps) {
  const { resultSummary, solverMeshSummary, resultsNote, answer = null, answerActions, study, displayModel, project, onAnswerAction, onOpenSheet } = props;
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
        ? <div className="result-folds"><RunDetails summary={resultSummary} study={study} displayModel={displayModel} solverMeshSummary={solverMeshSummary} /></div>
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
    solverMeshSummary,
    study,
    onRemoveResultProbe,
    onClearResultProbes
  } = props;
  const activeVariant = resultVariants.find((variant) => variant.id === activeResultVariantId);
  const staticAnswer = staticAnswerOf(answer);
  const everywhere = staticAnswer?.openPoints.length ? ", everywhere" : "";
  const blockPreviewResults = shouldBlockPreviewResultsForDisplayModel(displayModel, resultSummary, resultFields, study);
  const unitsMissing = resultContractHasMissingUnits(resultSummary, resultFields);
  const isStressAveraged = resultFields.some(({ type, location, surfaceMeshRef }) => type === "stress" && location === "node" && surfaceMeshRef);
  // A dynamic summary holds peaks over time, not the frame being scrubbed.
  const headlineLabels = structuralHeadlineLabels(resultSummary, safetyFactorBasis.shortLabel, activeVariant?.kind);
  const legacyResultWarning = legacyResultWarningForProvenance(resultSummary.provenance);

  return (
    <>
      <ResultPart title={activeVariant && resultVariants.length > 1 ? `Figures of ${activeVariant.name}` : "Figures"} outdated={resultsOutdated}>
        <Info label={`${headlineLabels.stress}${everywhere}`} value={formatResultMetric(resultSummary.maxStress, resultSummary.maxStressUnits)} />
        {isStressAveraged && <p className="muted">This is the highest stress in one element, not averaged. The colors show averages at the nodes, so they can end lower.</p>}
        <Info label={headlineLabels.displacement} value={formatResultMetric(resultSummary.maxDisplacement, resultSummary.maxDisplacementUnits)} />
        {resultSummary.transient && <Info label="Time of the peak displacement" value={formatSeconds(resultSummary.transient.peakDisplacementTimeSeconds)} />}
        {/* A goal above has the one that leaves out what has no settled value. */}
        {!staticAnswer?.goals.some(({ quantity }) => quantity === "safety_factor") && !yieldsAnywhere(resultSummary) && <Info label={`${headlineLabels.safetyFactor}${everywhere}`} value={formatResultNumber(resultSummary.safetyFactor)} />}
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
                    {probe.judged && <small>{probe.judged}</small>}
                    <small>{probe.judged ? `${formatProbeReading(probe)} in the colors, averaged over the elements around it` : formatProbeReading(probe)}</small>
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
        <RunDetails summary={resultSummary} study={study} displayModel={displayModel} solverMeshSummary={solverMeshSummary} />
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
