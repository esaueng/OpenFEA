/* The Results panel of every analysis: the goal, the checks, the figures that nothing beside it says, and how they were made. */
import { Fragment } from "react";
import { X } from "lucide-react";

import { isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { ResultSummary } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

import { legacyResultWarningForProvenance } from "../../unitDisplay";
import { yieldsAnywhere } from "../../resultAssessment";
import { PREVIEW_GEOMETRY_WARNING, shouldBlockPreviewResultsForDisplayModel } from "../../resultProvenance";
import { YIELD_SAFETY_FACTOR_BASIS } from "../../safetyFactorBasis";
import { isAnalysisAnswer } from "../../state/answerRule";
import { figuresBesides, hasMissingUnits, loadCapacity, resultFigures } from "../../state/resultFigures";
import { trustOf } from "../../state/trust";

import type { RightPanelProps } from "./RightPanelProps";
import { Collapsible, Info, Panel, PanelWarning, SectionTitle, formatProbeReading } from "./PanelChrome";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { BeforeRun } from "./results/BeforeRun";
import { GoalFindings } from "./results/GoalFindings";
import { ResultActions, ResultPart, ResultSource, RunDetails } from "./results/ResultPanelParts";
import { ResultTrust } from "./results/ResultTrust";

type ShownResultProps = RightPanelProps & { resultSummary: ResultSummary };

export function ResultsPanel(props: RightPanelProps) {
  const { resultSummary, study, project } = props;
  if (resultSummary) return <ShownResult {...props} resultSummary={resultSummary} />;
  return (
    <Panel step="results" title="Results">
      {props.resultsPending
        ? <p className="panel-copy">The simulation is running. Its results open here when it is done.</p>
        : <BeforeRun study={study} unitSystem={project.unitSystem} gaps={props.gaps ?? []} setup={props.setup ?? { isChecking: false, findings: null }} onAnswerAction={props.onAnswerAction} />}
    </Panel>
  );
}

function ShownResult(props: ShownResultProps) {
  const {
    resultSummary: summary,
    resultsNote,
    answer = null,
    study,
    displayModel,
    project,
    resultFields = [],
    resultVariants = [],
    activeResultVariantId = resultVariants[0]?.id,
    // Callers re-base the summary and fields to the study's basis before they get here;
    // without one (older embeddings, tests) the solver's yield basis is what they hold.
    safetyFactorBasis = YIELD_SAFETY_FACTOR_BASIS
  } = props;
  const isStatic = study.type === "static_stress";
  // What was found is held against a goal only while it is about the study as it is.
  const isHeld = answer !== null && answer.kind !== "outdated" && answer.kind !== "about";
  const areFiguresReal = !answer || !isAnalysisAnswer(answer) || !answer.figuresAreUnreal;
  const asksForSafety = STUDY_TYPES[study.type].goals.includes("safetyFactor");
  const variant = resultVariants.find(({ id }) => id === activeResultVariantId);
  const structural = areFiguresReal && isStructuralResultSummary(summary) ? summary : null;
  const input = { study, answer, unitSystem: project.unitSystem, safetyFactorBasis, variantKind: variant?.kind };
  const isStressAveraged = resultFields.some(({ type, location, surfaceMeshRef }) => type === "stress" && location === "node" && surfaceMeshRef);
  const parts = areFiguresReal ? figuresBesides(resultFigures({ ...input, summary }), isHeld ? answer : null) : [];
  const capacity = structural ? loadCapacity({ ...input, summary: structural, displayModel, fields: resultFields, caseCount: resultVariants.length }) : null;
  const capacityLines = capacity && <><Info label={capacity.label} value={capacity.value} /><p className="muted">{capacity.note}</p></>;
  return (
    <Panel step="results" title="Results" aside={<ResultSource summary={summary} isOutdated={Boolean(props.resultsOutdated)} />}>
      {resultsNote ? <p className="muted">{resultsNote}</p> : null}
      {isHeld && <GoalFindings {...props} answer={answer}>{isStatic ? capacityLines : null}</GoalFindings>}
      <ResultTrust trust={trustOf({ summary, study, displayModel, unitSystem: project.unitSystem, answer })} buttons={props.answerActions} onAction={props.onAnswerAction} onOpenSheet={props.onOpenSheet} />
      {parts.map(({ title, rows, note }) => (
        <ResultPart key={title} title={title === "Figures" && variant && resultVariants.length > 1 ? `Figures of ${variant.name}` : title} outdated={props.resultsOutdated}>
          {rows.map(({ label, value, isUnaveraged }) => (
            <Fragment key={label}>
              <Info label={label} value={value} />
              {isUnaveraged && isStressAveraged ? <p className="muted">This is the highest stress in one element, not averaged. The colors show averages at the nodes, so they can end lower.</p> : null}
            </Fragment>
          ))}
          {note ? <p className="muted">{note}</p> : null}
          {title === "Figures" && !isStatic ? capacityLines : null}
        </ResultPart>
      ))}
      {structural ? (
        <>
          {shouldBlockPreviewResultsForDisplayModel(displayModel, summary, resultFields, study) && <PanelWarning>{PREVIEW_GEOMETRY_WARNING}</PanelWarning>}
          {legacyResultWarningForProvenance(summary.provenance) && <PanelWarning>{legacyResultWarningForProvenance(summary.provenance)}</PanelWarning>}
          {hasMissingUnits(structural, resultFields) && <PanelWarning>Unit missing</PanelWarning>}
          <PinnedPoints {...props} hasMoments={(structural.transient?.frameCount ?? 0) > 1} />
        </>
      ) : null}
      {/* Beside the goal where a study can ask for one. */}
      {structural && !asksForSafety && (
        <Collapsible title="Safety factor" subtitle={safetyFactorBasis.shortLabel}>
          <SafetyFactorBasisControl basis={safetyFactorBasis} unitSystem={project.unitSystem} onChange={props.onSafetyFactorBasisChange} />
        </Collapsible>
      )}
      <RunDetails summary={summary} study={study} displayModel={displayModel} solverMeshSummary={props.solverMeshSummary}>
        {structural && asksForSafety && !yieldsAnywhere(structural) && <Info label="Safety factor" value={safetyFactorBasis.description} />}
        <ShapeDetails summary={summary} shownIndex={props.selectedModeIndex} />
      </RunDetails>
      <ResultActions {...props} scope={isModeShapeResultSummary(summary) ? "mode" : "state"} />
    </Panel>
  );
}

/** How exactly the shape on the part was solved. */
function ShapeDetails({ summary, shownIndex }: { summary: ResultSummary; shownIndex?: number }) {
  if (!isModalResultSummary(summary)) return null;
  const place = Math.max(0, summary.modes.findIndex(({ modeIndex }) => modeIndex === shownIndex));
  const shape = summary.modes[place];
  return shape ? (
    <>
      <SectionTitle>{`Shape ${place + 1}`}</SectionTitle>
      <Info label="Eigenvalue" value={shape.eigenvalue.toExponential(3)} />
      <Info label="Error left" value={shape.scaledResidual.toExponential(2)} />
      <Info label="Shape units" value="normalized" />
    </>
  ) : null;
}

function PinnedPoints({ resultProbes: pins = [], resultProbeLimitReached = false, hasMoments, onRemoveResultProbe, onClearResultProbes, onOpenSheet }: RightPanelProps & { hasMoments: boolean }) {
  // Those of a load over time stand in its table, with a value for every moment.
  if (hasMoments) return pins.length && onOpenSheet ? <button className="text-button" type="button" onClick={() => onOpenSheet("analysis")}>{`Show the ${pins.length === 1 ? "pinned point" : `${pins.length} pinned points`} over time`}</button> : null;
  if (!pins.length && !resultProbeLimitReached) return null;
  return (
    <section className="result-part" aria-label="Pinned points">
      <div className="result-part-heading">
        <SectionTitle helpId="pinnedProbes">Pinned points</SectionTitle>
        {pins.length > 0 && onClearResultProbes && <button className="text-button" type="button" onClick={onClearResultProbes}>Clear all</button>}
      </div>
      {resultProbeLimitReached && <PanelWarning role="status">No more points can be pinned. Remove one to pin another.</PanelWarning>}
      {pins.length > 0 && (
        <ul className="panel-rows">
          {pins.map((probe, index) => (
            <li key={probe.id}>
              <div className="row-main">
                <strong>{`P${index + 1}`}</strong>
                {probe.judged && <small>{probe.judged}</small>}
                <small>{probe.judged ? `${formatProbeReading(probe)} in the colors, averaged over the elements around it` : formatProbeReading(probe)}</small>
                {probe.governingVariantName && <small>{`Highest here in ${probe.governingVariantName}`}</small>}
              </div>
              {onRemoveResultProbe && <button className="remove-glyph" type="button" aria-label={`Remove point ${index + 1}`} onClick={() => onRemoveResultProbe(probe.id)}><X size={15} aria-hidden="true" /></button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
