import { solverSurfaceMeshFromModel } from "@openfea/core";
import { hasActualCoreVolumeMesh, isComplexGeometry } from "@openfea/core-adapter";
import { manufacturingProcessForId, normalizeManufacturingParameters, resolveMaterial } from "@openfea/materials";
import { isBucklingResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { Project, ResultField, Study } from "@openfea/schema";
import { columnOfResult, loadColumns, type LoadColumn } from "@openfea/study-core";
import { printLayerOrientationForViewer } from "../appShellState";
import { assignedFaceTintsForStudy } from "../assignedFaceTints";
import { workingSelectionFaceIds } from "../components/viewer/selection";
import { faceSelectionLookup, selectionFaceIds } from "../namedSelections";
import { isResultDisplayEligible } from "../resultDisplayState";
import { createPackedResultPlaybackCache, createResultFrameCache, synthesizeModalPhaseFields } from "../resultFields";
import { structuralHeadlineLabels } from "../resultHeadlineLabels";
import { matchesMedia, ONE_COLUMN_QUERY, PHONE_QUERY } from "../hooks/useMediaQuery";
import type { MovementNote } from "../setupFindings";
import type { SupportConflict } from "../supportConflicts";
import { playbackOrdinalForSolverFramePosition } from "../resultPlaybackTimeline";
import { automaticResultFieldRange, DEFAULT_RESULT_COLOR_SCALE_SETTING } from "../resultColorScale";
import { derivedStressFieldsForComponent, governingVariantIdForProbe, resolveResultProbe, selectActiveResultField, semanticResultFieldKey, type ResolvedResultProbe, type ResultProbePin } from "../resultSelection";
import { geometryProblems, studyDiagnostics } from "../runReadiness";
import { resolvedDeformation } from "../resultDeformation";
import { yieldsAnywhere } from "../resultAssessment";
import { shouldBlockPreviewResultsForDisplayModel } from "../resultProvenance";
import { rebaseSafetyFactorFields, rebaseSafetyFactorSummary, resolveSafetyFactorBasis, stressLimitOf } from "../safetyFactorBasis";
import { sectionContours as sectionContoursFor } from "../sectionContours";
import { displayModelForUnits, formatDisplayNumber, formatResultMetric, resultFieldForUnits, resultSummaryForUnits, type UnitSystem } from "../unitDisplay";
import { workspaceNoticeFor } from "../workspaceNotice";
import type { PrintLayerOrientation, ResultMode, ViewMode } from "../workspaceViewTypes";
import { answerFor, type LeftOutWithin } from "./answer";
import { answerButtons, type AnswerButton } from "./answerActions";
import { isAnalysisAnswer, judgedByRule, staticAnswerOf, type StudyAnswer } from "./answerRule";
import { answerStrip, phoneButtons, resultStatement, statementText, type Strip } from "./answerStrip";
import { resultColorScaleFor } from "./colorScale";
import { nextCheckStep, type CheckStep } from "./checkSteps";
import { trustOf } from "./trust";
import { gapsOf, meshGaps, missingText, type Gap } from "./gaps";
import { goalOf } from "./goals";
import { entryOf, pullableQuantity, quantityAtArrow, storedQuantity } from "./entryCommands";
import { answerAtSize, holdsToSentence, liveAnswerFor } from "./liveAnswer";
import { createLiveFigures } from "./liveFigures";
import { livePictureFor } from "./liveSurface";
import { hasSameMaterialAt, liveNeedsOf, liveSetupOf, missingLoads } from "./liveSetup";
import { meshCheckOf } from "./meshCheck";
import { knownNaturalFrequencies } from "./naturalFrequencies";
import { caseSummaries, type ResultData } from "./resultSession";
import { caseResultsFor, type CaseResultRow, type CaseResults } from "./caseResults";
import { positionsOf } from "./positions";
import { judgedCases, resultCases, resultQuantities, resultShapes, shapeQuantityLabel, type ResultCase, type ResultQuantity, type ResultShape } from "./resultView";
import { outlineRows, type OutlineRow } from "./outline";
import { columnForNewLoad, isOnePlainCase, loadTableRules } from "./loadTable";
import { runInputsSignature } from "./runInputs";
import { openTable } from "./sheetTabs";
import { createSelector } from "./store";
import { studyToTakeOver } from "./studyCommands";
import { loadMarkersFor, loadMarkersInCase, resultLoadMarkersFor, supportMarkersFor } from "./viewerMarkers";
import { isSheetFolded, isSolverRunning, isSolving, sessionOf, studyOf, type WorkspaceState } from "./workspaceState";

export type WorkspaceSelectors = ReturnType<typeof createWorkspaceSelectors>;

const EMPTY_FIELDS: ResultField[] = [];
const NO_ROWS: OutlineRow[] = [];
const NO_PROBLEMS: string[] = [];
const NO_GAPS: Gap[] = [];
const NO_QUANTITIES: ResultQuantity[] = [];
const NO_CASES: ResultCase[] = [];
const NO_SHAPES: ResultShape[] = [];
const NO_PROBES: ResolvedResultProbe[] = [];
const NO_BUTTONS: AnswerButton[] = [];
/** On a pin, where the name of the row would claim the highest or lowest of the whole part. */
const PIN_WORDS: Partial<Record<CaseResultRow["id"], string>> = { stress: "Judged", strain: "Judged", safety_factor: "Safety factor" };

type MeshArtifacts = { actualCoreModel?: { model?: Parameters<typeof solverSurfaceMeshFromModel>[0] } } | undefined;

/**
 * Values worked out from the workspace state. Each workspace owns one set, so
 * the viewer, the inspector and the exports share one copy of the expensive
 * ones (unit conversion, frame caches).
 */
export function createWorkspaceSelectors() {
  const project = (state: WorkspaceState) => state.document.project;
  const displayModel = (state: WorkspaceState) => state.document.displayModel;
  const study = studyOf;
  const unitSystem = (state: WorkspaceState): UnitSystem => state.document.project?.unitSystem ?? "SI";
  const resultData = (state: WorkspaceState): ResultData | null => sessionOf(state)?.data ?? null;
  const runId = (state: WorkspaceState) => sessionOf(state)?.runId ?? "";
  const resultFields = (state: WorkspaceState) => resultData(state)?.fields ?? EMPTY_FIELDS;
  const resultsOutdatedBy = (state: WorkspaceState) => (resultData(state)?.fields.length ? sessionOf(state)?.outdatedBy ?? null : null);

  const displayModelForUi = createSelector(
    (state: WorkspaceState) => [displayModel(state), unitSystem(state)],
    (model, units) => (model ? displayModelForUnits(model, units) : null)
  );
  const selectedFace = createSelector(
    (state: WorkspaceState) => [displayModel(state), state.selection.primaryFaceId],
    (model, faceId) => model?.faces.find((face) => face.id === faceId) ?? null
  );
  /** Every face the next Add acts on, primary first; a reused named selection counts all of its faces. */
  const workingFaceIds = createSelector(
    (state: WorkspaceState) => [study(state), state.selection.primaryFaceId, state.selection.extraRefs, state.selection.namedSelectionId],
    (current, primaryFaceId, extraRefs, namedSelectionId) => {
      if (!current) return primaryFaceId ? [primaryFaceId] : [];
      const faceIds = workingSelectionFaceIds({ primaryFaceId, extraRefs, namedSelectionId: null }, faceSelectionLookup(current));
      return namedSelectionId ? [...new Set([...faceIds, ...selectionFaceIds(current, namedSelectionId)])] : faceIds;
    }
  );
  const workingFaces = createSelector(
    (state: WorkspaceState) => [workingFaceIds(state), displayModel(state)],
    (faceIds, model) => faceIds.flatMap((id) => model?.faces.find((face) => face.id === id) ?? [])
  );
  const additionalFaceIds = createSelector(
    (state: WorkspaceState) => [workingFaceIds(state), state.selection.primaryFaceId],
    (faceIds, primaryFaceId) => faceIds.filter((faceId) => faceId !== primaryFaceId)
  );

  // The stored results stay on the solver's yield basis. Display, report and
  // export read them re-based to the study's choice, so changing it needs no solve.
  const safetyFactorBasis = createSelector(
    (state: WorkspaceState) => [study(state), project(state)?.customMaterials, displayModel(state), unitSystem(state)],
    (current, customMaterials, model, units) => resolveSafetyFactorBasis({ study: current, customMaterials, displayModel: model, unitSystem: units })
  );
  const basisSummary = createSelector(
    (state: WorkspaceState) => [resultData(state)?.summary ?? null, safetyFactorBasis(state).factor],
    (summary, factor) => (summary ? rebaseSafetyFactorSummary(summary, factor) : null)
  );
  const basisFields = createSelector(
    (state: WorkspaceState) => [resultFields(state), safetyFactorBasis(state).factor, safetyFactorBasis(state).strengthPascals],
    (fields, factor, strengthPascals) => rebaseSafetyFactorFields(fields, factor, strengthPascals)
  );
  const resultSummaryForUi = createSelector(
    (state: WorkspaceState) => [basisSummary(state), unitSystem(state)],
    (summary, units) => (summary ? resultSummaryForUnits(summary, units) : null)
  );
  const showsModes = (state: WorkspaceState) => {
    const summary = resultData(state)?.summary;
    return Boolean(summary && isModeShapeResultSummary(summary));
  };
  const resultFieldsForUi = createSelector(
    (state: WorkspaceState) => [basisFields(state), unitSystem(state), showsModes(state), showsModes(state) ? state.viewer.modeIndex : 0],
    (fields, units, modes, modeIndex) => {
      const converted = fields.map((field) => resultFieldForUnits(field, units));
      return modes ? synthesizeModalPhaseFields(converted, modeIndex) : converted;
    }
  );
  const shownVariantKind = (state: WorkspaceState) => {
    const data = resultData(state);
    return data?.variantRefs.find((reference) => reference.id === data.activeVariantId)?.kind;
  };
  /** The unaveraged element peaks, shown beside the legend's averaged surface maximum. The one of stress is von Mises. */
  const resultPeaks = createSelector(
    (state: WorkspaceState) => [resultSummaryForUi(state), shownVariantKind(state), state.viewer.stressComponent],
    (summary, variantKind, stressComponent): Partial<Record<ResultMode, string>> => {
      if (!summary || !isStructuralResultSummary(summary)) return {};
      const { peak } = structuralHeadlineLabels(summary, undefined, variantKind);
      return {
        ...(stressComponent === "von_mises" ? { stress: `${peak} ${formatResultMetric(summary.maxStress, summary.maxStressUnits)}` } : {}),
        displacement: `${peak} ${formatResultMetric(summary.maxDisplacement, summary.maxDisplacementUnits)}`
      };
    }
  );

  /** The name of the shown shape, or the frequency that a frequency response is drawn at. */
  const shownState = createSelector(
    (state: WorkspaceState) => [resultData(state)?.summary],
    (summary): { shape?: string; frequency?: string } => {
      if (!summary) return {};
      if (isModeShapeResultSummary(summary)) return { shape: shapeQuantityLabel(isBucklingResultSummary(summary)) };
      return isStructuralResultSummary(summary) && summary.frequencyResponse ? { frequency: `at ${formatDisplayNumber(summary.frequencyResponse.peakFrequencyHz)} Hz, where it moves most` } : {};
    }
  );

  const frameCache = createSelector((state: WorkspaceState) => [resultFieldsForUi(state)], (fields) => createResultFrameCache(fields));
  const packedFrameCache = createSelector((state: WorkspaceState) => [resultFieldsForUi(state)], (fields) => createPackedResultPlaybackCache(fields));
  const frameIndexes = createSelector(
    (state: WorkspaceState) => [packedFrameCache(state), frameCache(state)],
    (packed, cache) => (packed ? Array.from(packed.frameIndexes) : cache.frameIndexes)
  );
  const visualFramePosition = (state: WorkspaceState) => (state.playback.playing ? state.playback.framePosition : state.playback.frameIndex);
  const visualOrdinalPosition = (state: WorkspaceState) => (state.playback.playing
    ? state.playback.ordinalPosition
    : playbackOrdinalForSolverFramePosition(frameIndexes(state), state.playback.frameIndex));
  const visibleFields = createSelector(
    (state: WorkspaceState) => [packedFrameCache(state), frameCache(state), state.playback.playing, visualFramePosition(state)],
    (packed, cache, playing, position) => (playing
      ? packed?.fieldsForFramePosition(position) ?? cache.fieldsForFramePosition(position)
      : packed?.fieldsForFrame(position) ?? cache.fieldsForFrame(position))
  );
  const fieldsSignature = createSelector((state: WorkspaceState) => [resultFieldsForUi(state)], resultFieldsSignature);
  /** Identifies the prepared frames. How they are drawn (speed, deformation, color scale) does not change them. */
  const playbackCacheKey = createSelector(
    (state: WorkspaceState) => [
      runId(state),
      resultData(state)?.activeVariantId || "no-variant",
      resultData(state)?.surfaceMesh?.id ?? "no-surface",
      state.viewer.resultMode,
      state.viewer.stressComponent,
      state.viewer.modeIndex,
      unitSystem(state),
      fieldsSignature(state)
    ],
    (...parts) => parts.join("|")
  );

  const activeResultSelection = createSelector(
    (state: WorkspaceState) => [visibleFields(state), state.viewer.resultMode, state.viewer.stressComponent, resultData(state)?.surfaceMesh, state.playback.frameIndex, state.viewer.modeIndex],
    (fields, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex) => selectActiveResultField({ fields, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex })
  );
  /** Whether the study has results the current view can show. */
  const resultDisplayEligible = createSelector(
    (state: WorkspaceState) => [study(state)?.type, resultData(state)?.summary ?? null, visibleFields(state), runId(state), state.viewer.resultMode, state.viewer.stressComponent, resultData(state)?.surfaceMesh, state.playback.frameIndex, state.viewer.modeIndex],
    (studyType, summary, fields, completedRunId, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex) => (studyType
      ? isResultDisplayEligible({ studyType, summary, fields, completedRunId, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex })
      : false)
  );

  /** The shown field in the solver's units: color-scale settings are keyed and stored by it. */
  const canonicalField = createSelector(
    (state: WorkspaceState) => [resultFields(state), state.viewer.resultMode, state.viewer.stressComponent, resultData(state)?.surfaceMesh, state.playback.frameIndex, state.viewer.modeIndex],
    (fields, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex) => selectActiveResultField({ fields, resultMode, stressComponent, surfaceMesh, frameIndex, modeIndex }).scalarField ?? null
  );
  const colorScaleKey = (state: WorkspaceState) => {
    const field = canonicalField(state);
    return field ? semanticResultFieldKey(field) : null;
  };
  const colorScaleSetting = (state: WorkspaceState) => state.viewer.colorScaleSettings[colorScaleKey(state) ?? ""] ?? DEFAULT_RESULT_COLOR_SCALE_SETTING;
  const canonicalRange = createSelector(
    (state: WorkspaceState) => [resultFields(state), canonicalField(state), state.viewer.resultMode, state.viewer.stressComponent],
    (fields, field, resultMode, stressComponent) => (field
      ? automaticResultFieldRange(
        resultMode === "stress" && stressComponent !== "von_mises" ? [...fields, ...derivedStressFieldsForComponent(fields, stressComponent)] : fields,
        semanticResultFieldKey,
        field
      )
      : { min: 0, max: 1 })
  );
  const stressLimit = createSelector(
    (state: WorkspaceState) => {
      const current = study(state);
      return [basisSummary(state), safetyFactorBasis(state), current ? goalOf(current).safetyFactor : undefined];
    },
    stressLimitOf
  );
  const colorScale = createSelector(
    (state: WorkspaceState) => [canonicalField(state), canonicalRange(state), colorScaleSetting(state), stressLimit(state), state.viewer.scaleToLimit, activeResultSelection(state).scalarField?.units, unitSystem(state), state.viewer.resultMode, state.viewer.stressComponent, livePicture(state) !== null],
    (field, automaticRange, setting, limit, scaleToLimit, displayUnits, units, resultMode, stressComponent, isLive) => resultColorScaleFor({ field, automaticRange, setting, limit, scaleToLimit, displayUnits, unitSystem: units, resultMode, stressComponent, isLive })
  );

  /** The pins, each with the value it was set for while the part shows that one. */
  const pins = createSelector(
    (state: WorkspaceState) => [state.viewer.probes, livePicture(state) ? null : caseResults(state), resultData(state)?.activeVariantId, state.viewer.resultMode, state.viewer.stressComponent],
    (probes, results, variantId, resultMode, stressComponent): ResultProbePin[] => {
      const row = results?.rows.find(({ quantity }) => quantity?.resultMode === resultMode && (quantity.stressComponent ?? stressComponent) === stressComponent);
      const shown = [...(row?.figures.values() ?? [])].find(({ place }) => place && place.variantId === variantId);
      return probes.map((pin) => (row && shown?.text && pin.judgedAtMm && String(pin.judgedAtMm) === String(shown.place?.pointMm)
        ? { ...pin, judged: `${PIN_WORDS[row.id] ?? row.label} ${shown.text}${row.unit ? ` ${row.unit}` : ""}` }
        : pin));
    }
  );
  const resolvedProbes = createSelector(
    (state: WorkspaceState) => [pins(state), activeResultSelection(state).scalarField, resultData(state)?.surfaceMesh, resultData(state)?.variants, resultData(state)?.activeVariantId, resultData(state)?.variantRefs, state.viewer.resultMode, state.viewer.stressComponent],
    (probes, scalarField, surfaceMesh, variants, activeVariantId, variantRefs, resultMode, stressComponent): ResolvedResultProbe[] => {
      if (!probes.length) return NO_PROBES;
      const envelope = variants?.find((variant) => variant.id === activeVariantId && variant.kind === "envelope");
      // An envelope records which case governs the von Mises stress and the displacement, nothing else.
      const governingMode = resultMode === "displacement" || (resultMode === "stress" && stressComponent === "von_mises") ? resultMode : null;
      return probes.flatMap((probe) => {
        const resolved = resolveResultProbe(probe, scalarField, surfaceMesh);
        if (!resolved) return [];
        const governingId = governingMode ? governingVariantIdForProbe(probe, envelope?.governingVariantIndices, governingMode) : undefined;
        const governingVariantName = governingId ? variantRefs?.find((reference) => reference.id === governingId)?.name ?? governingId : undefined;
        return [{ ...resolved, ...(governingVariantName ? { governingVariantName } : {}) }];
      });
    }
  );

  /** Contours on the cut face, worked out only while a section is open. */
  const sectionContours = createSelector(
    (state: WorkspaceState) => [
      state.viewer.sectionPlane.enabled ? resultData(state) : null,
      state.viewer.resultMode,
      state.viewer.stressComponent,
      state.playback.frameIndex,
      state.viewer.modeIndex,
      state.playback.playing,
      unitSystem(state),
      safetyFactorBasis(state).strengthPascals
    ],
    (data, resultMode, stressComponent, frameIndex, modeIndex, playing, units, strengthPascals) => (data
      ? sectionContoursFor({ data, resultMode, stressComponent, frameIndex, modeIndex, playing, unitSystem: units, strengthPascals })
      : null)
  );

  /** What the automatic scale enlarges the shown deformed shape by. */
  const automaticDeformationFactor = createSelector(
    (state: WorkspaceState) => [
      state.viewer.showDeformed ? resultData(state)?.surfaceMesh : undefined,
      resultFieldsForUi(state),
      state.viewer.resultMode,
      state.viewer.stressExaggeration,
      liveMovementPeak(state)
    ],
    (surfaceMesh, resultFields, resultMode, deformationScale, livePeakMagnitude) => {
      const deformation = resolvedDeformation({ surfaceMesh, resultFields, resultMode, deformationScale, showDeformed: true, livePeakMagnitude });
      return deformation?.kind === "displacement" ? deformation.factor : null;
    }
  );

  /** Whether the figures are those of no state the part can be in, so that none is shown. */
  const figuresAreUnreal = (state: WorkspaceState) => {
    const said = answer(state);
    return said !== null && isAnalysisAnswer(said) && said.figuresAreUnreal;
  };
  /** Once a study has a result its part shows it in every section. A result without a surface has nothing to draw there: only Results says so. */
  const canDrawResult = (state: WorkspaceState) => resultFields(state).length > 0 && !figuresAreUnreal(state) && (state.navigation.activeStep === "results" || resultData(state)?.surfaceMesh !== undefined);
  const viewMode = (state: WorkspaceState): ViewMode => state.viewer.plainViews[state.document.activeStudyId ?? ""] ?? (canDrawResult(state) ? "results" : "model");
  /** What the view draws: for the pictures of an export the result or the set-up, whatever the user looks at. */
  const drawnView = (state: WorkspaceState): ViewMode => state.viewer.captureViewMode ?? viewMode(state);
  const quantities = createSelector(
    (state: WorkspaceState) => [figuresAreUnreal(state) ? null : resultData(state)?.summary ?? null, resultFields(state), state.viewer.stressComponent],
    (summary, fields, stressComponent) => (summary ? resultQuantities(summary, fields, stressComponent) : NO_QUANTITIES)
  );
  const cases = createSelector(
    (state: WorkspaceState) => [resultData(state), safetyFactorBasis(state).factor, answer(state)],
    (data, factor, said) => {
      if (!data) return NO_CASES;
      if (!said || !isAnalysisAnswer(said)) return resultCases(data, factor, said?.cases);
      return judgedCases(resultCases(data, factor), said, caseSummaries(data).some(({ summary }) => summary !== undefined && yieldsAnywhere(summary)));
    }
  );
  const shapes = createSelector(
    (state: WorkspaceState) => [resultData(state)?.summary, answer(state)],
    (summary, said) => {
      if (!summary || !isModeShapeResultSummary(summary)) return NO_SHAPES;
      const readings = said && isAnalysisAnswer(said) ? said.goals.flatMap((goal) => goal.readings) : [];
      return resultShapes(summary, new Set(readings.flatMap(({ state, shape }) => (state === "missed" && shape ? [shape] : []))));
    }
  );
  /** All that the last result can be shown at, also while something else is on the part. */
  const resultPositions = createSelector(
    (state: WorkspaceState) => [resultSummaryForUi(state), resultFieldsForUi(state)],
    (summary, fields) => (summary ? positionsOf(summary, fields) : null)
  );
  /** The load case the part shows; null for an envelope and for a study without load cases. */
  const shownCase = createSelector(
    (state: WorkspaceState) => [study(state), state.viewer.shownCaseId, resultData(state)?.variantRefs, resultData(state)?.activeVariantId],
    (current, chosenId, variants, shownId): LoadColumn | null => {
      if (!current || !loadTableRules(current).hasColumns) return null;
      const columns = loadColumns(current);
      const variant = variants?.find(({ id }) => id === shownId);
      const chosen = columns.find(({ id }) => id === chosenId);
      return chosen ?? (variant ? columnOfResult(columns, variant) : undefined) ?? (variant?.kind === "envelope" ? null : columnForNewLoad(current));
    }
  );
  const newLoadCase = createSelector(
    (state: WorkspaceState) => [study(state), shownCase(state)],
    (current, shown) => shown ?? (current && loadTableRules(current).hasColumns ? columnForNewLoad(current) : null)
  );
  /** The figures of each load case for the table. A result that is outdated keeps those of its run. */
  const caseResults = createSelector(
    (state: WorkspaceState) => [project(state), study(state), displayModel(state), sessionOf(state), answer(state), safetyFactorBasis(state).factor, cases(state)],
    (current, active, model, session, said, basisFactor, shownCases): CaseResults | null => (current && active && model && session?.data && loadTableRules(active).hasColumns
      ? caseResultsFor({ project: current, study: active, displayModel: model, data: session.data, outdatedBy: session.outdatedBy, answer: said, basisFactor, cases: shownCases })
      : null)
  );
  /** What the play row goes through; null where the view has one position or no result. A comparison has two still pictures. */
  const positions = (state: WorkspaceState) => (!state.comparison && resultPositions(state) && canDrawResult(state) ? resultPositions(state) : null);
  /** A shape says nothing unless it is drawn bent. */
  const drawnBent = (state: WorkspaceState) => state.viewer.showDeformed || showsModes(state);
  /** Whether the part can be drawn as it moves; null where nothing moves. A preview does not say how a complex part moves. */
  const bentShape = createSelector(
    (state: WorkspaceState) => [displayModel(state), resultData(state)?.summary ?? null, resultFields(state), study(state)],
    (model, summary, fields, current): "available" | "blocked" | null => {
      if (!model || !summary || isThermalResultSummary(summary)) return null;
      return isStructuralResultSummary(summary) && shouldBlockPreviewResultsForDisplayModel(model, summary, fields, current ?? undefined) ? "blocked" : "available";
    }
  );

  const modelBodyIds = createSelector(
    (state: WorkspaceState) => [state.viewer.modelBodies],
    (bodies) => (bodies.length > 1 ? bodies.map((body) => body.id) : undefined)
  );
  const partProblems = createSelector(
    (state: WorkspaceState) => [project(state), displayModel(state), study(state)],
    (current, model, active) => (current && model ? geometryProblems(current, model, active) : NO_PROBLEMS)
  );
  /** How the part can still move in each study, where that was looked at. Null when it cannot, and when a run of this setup showed that it is held. */
  const movements = createSelector(
    (state: WorkspaceState) => [project(state)?.studies, displayModel(state), state.setup.known, state.results],
    (studies, model, known, results): ReadonlyMap<string, MovementNote | null> => new Map(known.filter((item) => studies?.includes(item.study) && item.displayModel === model).map(({ study: { id }, movement: found }) => {
      const session = results[id];
      return [id, found?.isRefused && session && !session.outdatedBy ? null : found];
    }))
  );
  const conflicts = createSelector(
    (state: WorkspaceState) => [project(state)?.studies, displayModel(state), state.setup.known],
    (studies, model, known): ReadonlyMap<string, SupportConflict | null> => new Map(known.filter((item) => studies?.includes(item.study) && item.displayModel === model).map(({ study: { id }, conflict }) => [id, conflict]))
  );
  const conflict = (state: WorkspaceState) => conflicts(state).get(state.document.activeStudyId ?? "") ?? null;
  const movement = (state: WorkspaceState) => movements(state).get(state.document.activeStudyId ?? "") ?? null;
  /** All that keeps the open study from running, in the order the app asks for it. */
  const gaps = createSelector(
    (state: WorkspaceState) => [study(state), project(state)?.customMaterials, modelBodyIds(state), displayModel(state), partProblems(state), movement(state), conflict(state)],
    (current, customMaterials, bodyIds, model, problems, found, contradiction) => (current && model
      ? gapsOf({ study: current, displayModel: model, diagnostics: studyDiagnostics(current, customMaterials, { bodyIds, displayModel: model }), geometryProblems: problems, movement: found, conflict: contradiction })
      : NO_GAPS)
  );
  const takeOver = createSelector(
    (state: WorkspaceState) => [project(state), study(state)],
    (current, active) => (current && active ? studyToTakeOver(current, active) : null)
  );
  /** What the last run of each study says of its goal. It reads the results as stored, not re-based. */
  const answers = createSelector(
    (state: WorkspaceState) => [project(state), displayModel(state), state.results, state.answerRule.judge],
    (current, model, results, judge): ReadonlyMap<string, StudyAnswer> => {
      if (!current || !model) return new Map();
      return new Map(current.studies.flatMap((item) => {
        const { data, outdatedBy = null, runId: id = "" } = results[item.id] ?? {};
        const input = { project: current, study: item, displayModel: model, result: data ? { ...data, runId: id, outdatedBy } : null };
        if (judgedByRule(item, results[item.id]) && !judge) return [];
        const said = (data && judge?.(input)) || answerFor(input);
        return said ? [[item.id, said] as const] : [];
      }));
    }
  );
  /** That of the open study; null before its first run, and while the rule that judges it is loaded. */
  const answer = (state: WorkspaceState) => answers(state).get(state.document.activeStudyId ?? "") ?? null;
  const staticAnswer = (state: WorkspaceState) => staticAnswerOf(answer(state));
  /** What a shown answer rests on, for the card over the part. */
  const trust = createSelector(
    (state: WorkspaceState) => [resultSummaryForUi(state), study(state), displayModel(state), unitSystem(state), answer(state)],
    (summary, current, model, units, said) => (summary && current && said && said.kind !== "outdated" && said.kind !== "about" ? trustOf({ summary, study: current, displayModel: model, unitSystem: units, answer: said }) : null)
  );
  const awaitsRule = (state: WorkspaceState) => {
    const current = study(state);
    return current !== null && !state.answerRule.judge && judgedByRule(current, sessionOf(state));
  };
  const runningStudy = createSelector((state: WorkspaceState) => [state.run.active?.studyId], (studyId) => (studyId ? { studyId } : null));
  const meshingStudy = createSelector((state: WorkspaceState) => [state.mesh.active?.studyId], (studyId) => (studyId ? { studyId } : null));
  /** What finer meshes say of the load case the part shows; null for an analysis that cannot be checked. */
  const meshCheck = createSelector(
    (state: WorkspaceState) => [project(state), study(state), displayModel(state), resultData(state)?.variantRefs, resultData(state)?.activeVariantId],
    (current, active, model, variants, shownId) => (current && model && active?.type === "static_stress"
      ? meshCheckOf({ project: current, study: active, displayModel: model, shown: variants?.find(({ id }) => id === shownId) })
      : null)
  );
  /** Whether the mesh check reads what two runs on record say. Finer meshes are solved in a row for plain static stress, and what such a check found holds for the setup it was made for. */
  const comparesTwoMeshes = (state: WorkspaceState) => {
    const said = answer(state);
    return study(state)?.type !== "static_stress" || (said !== null && isAnalysisAnswer(said) && !meshCheck(state)?.current);
  };
  /** From how far on the stress is judged around each place it is left out of. It follows the line while that is dragged. */
  const leftOutWithin = createSelector(
    (state: WorkspaceState) => {
      const said = livePicture(state) ? liveAnswer(state) : null;
      return [said ? undefined : staticAnswer(state)?.openPoints, state.viewer.judgeLine, said?.figures.leftOut.join(" "), said ? state.live.fields?.part : undefined, said ? study(state) : null];
    },
    (openPoints, line, leftOut, part, current): LeftOutWithin => Object.fromEntries([
      ...(["corner", "held_edge"] as const).flatMap((id) => {
        const chosen = current?.type === "static_stress" ? current.judgedFromMm?.[id] : undefined;
        return part && leftOut?.split(" ").includes(id) ? [[id, chosen ?? part.distances[id]?.usualMm ?? 0]] : [];
      }),
      ...(openPoints ?? []).flatMap(({ id, leftOutWithin: within }) => (within ? [[id, within.mm]] : [])),
      ...(line ? [[line.place, line.mm]] : [])
    ])
  );
  /** The same for the part, which is hatched there where it shows the stress or the safety factor. */
  const notJudgedWithin = (state: WorkspaceState) => (state.viewer.resultMode === "stress" || state.viewer.resultMode === "safety_factor" ? leftOutWithin(state) : undefined);
  const outline = createSelector(
    (state: WorkspaceState) => [project(state), displayModel(state), state.document.activeStudyId, modelBodyIds(state), unitSystem(state), state.results, runningStudy(state), meshingStudy(state), state.run.failure, state.mesh.failure, answers(state), partProblems(state), movements(state), conflicts(state), state.comparison !== null],
    (current, model, activeStudyId, bodyIds, units, results, running, meshing, runFailure, meshFailure, currentAnswers, problems, found, contradictions, isComparing) => (current && model
      ? outlineRows({ project: current, displayModel: model, activeStudyId, bodyIds, geometryProblems: problems, movements: found, conflicts: contradictions, unitSystem: units, results, running, meshing, runFailure, meshFailure, answers: currentAnswers, isComparing })
      : NO_ROWS)
  );
  /** The support or load whose form is open. */
  const openRow = (state: WorkspaceState) => {
    const { openEntry } = state.navigation;
    return openEntry ? outline(state).find(({ target }) => target.kind === openEntry.kind && target.entryId === openEntry.id) : undefined;
  };
  /** Where the part resonates, for the settings that depend on it; null while no loaded result says. */
  const naturalFrequencies = createSelector(
    (state: WorkspaceState) => [state.results, project(state), study(state), displayModel(state)],
    (sessions, current, currentStudy, model) => (current && (currentStudy?.type === "dynamic_structural" || currentStudy?.type === "harmonic_response")
      ? knownNaturalFrequencies(sessions, current, currentStudy, model)
      : null)
  );
  /** Whether nothing is missing and nothing else is being solved. A check starts its own runs. */
  const canSolve = (state: WorkspaceState) => Boolean(study(state)) && gaps(state).length === 0 && !isSolverRunning(state) && !state.mesh.convergence;
  const canRun = (state: WorkspaceState) => canSolve(state) && !state.check;
  /** What a check of the answer solves next, after what it has done. */
  const checkStep = (state: WorkspaceState, done?: readonly CheckStep[]): CheckStep | null => {
    const current = study(state);
    const said = answer(state);
    if (!current || (!said && awaitsRule(state) && resultData(state))) return null;
    return nextCheckStep(said, current, done);
  };
  /** Why the part cannot be meshed yet. The mesher builds the whole solver model, so it needs the setup of a run. */
  const meshObstacle = (state: WorkspaceState) => {
    if (isSolverRunning(state)) return "Wait for the running simulation to finish before generating a mesh.";
    const missing = meshGaps(gaps(state));
    return missing.length ? `Missing before it can be meshed: ${missingText(missing)}` : null;
  };
  /** Whether the solver needs no mesh for the part, or has it. Looking takes milliseconds, and the store changes with every step of a load. */
  const isMeshed = createSelector(
    (state: WorkspaceState) => [study(state), displayModel(state)],
    (current, model) => Boolean(current && model && (!isComplexGeometry(model, current) || hasActualCoreVolumeMesh(current, model)))
  );
  /** Whether the answer can follow a load of the open study, also before its first run. */
  const canFollowLoad = (state: WorkspaceState) => study(state)?.type === "static_stress" && isMeshed(state) && gaps(state).length === 0;
  const canUndo = (state: WorkspaceState) => state.document.undo.length > 0 && !isSolving(state);
  const canRedo = (state: WorkspaceState) => state.document.redo.length > 0 && !isSolving(state);

  const failureFor = (state: WorkspaceState, failure: { studyId: string; message: string } | null) => (failure && failure.studyId === state.document.activeStudyId ? failure.message : null);
  const runError = (state: WorkspaceState) => failureFor(state, state.run.failure);
  const meshError = (state: WorkspaceState) => failureFor(state, state.mesh.failure);
  /** 0 to 100: the active run's progress, or 100 while the study shows finished results. */
  const runProgress = (state: WorkspaceState) => (isSolverRunning(state) ? state.run.progress : resultFields(state).length ? 100 : 0);

  const notice = createSelector(
    (state: WorkspaceState) => [state.notices, state.storage, runId(state)],
    (notices, storage, shownRunId) => workspaceNoticeFor({
      importError: notices.importError,
      failed: notices.failed,
      readyRunId: notices.readyRunId === shownRunId ? notices.readyRunId : null,
      storageWarning: storageWarningFor(storage),
      dismissedKey: notices.dismissedKey
    })
  );
  /** The open load as it is in the study, when its size can be changed by its arrow. */
  const openLoad = (state: WorkspaceState) => {
    const id = pulledLoadId(state);
    return id === null ? undefined : study(state)?.loads.find((load) => load.id === id);
  };
  const liveNeeds = createSelector(
    (state: WorkspaceState) => [project(state)?.customMaterials, project(state)?.geometryFiles, study(state), displayModel(state)],
    (customMaterials, geometryFiles, current, model) => (current?.type === "static_stress" && model && geometryFiles ? liveNeedsOf({ customMaterials, geometryFiles, studies: [current] }, current, model) : undefined)
  );
  const liveFigures = createSelector(
    (state: WorkspaceState) => [state.live.fields, state.live.fields ? liveNeeds(state) : undefined, project(state)?.customMaterials, unitSystem(state), study(state), displayModel(state), pulledLoadId(state)],
    (fields, needs, customMaterials, units, current, model, loadId) => (fields && needs && current?.type === "static_stress" && model && fields.stiffnessKey === needs.stiffnessKey && !missingLoads(needs, fields).length
      ? createLiveFigures(liveSetupOf({ customMaterials, unitSystem: units }, current, model, needs, fields, loadId ?? undefined))
      : null)
  );
  /** The size of the open load on screen, in the unit it is stored in. */
  const openSize = (state: WorkspaceState) => {
    const load = openLoad(state);
    if (!load) return 0;
    const { pulled } = state.viewer;
    return pulled?.ref.id === load.id ? pulled.stored : storedQuantity(load, "value") ?? 0;
  };
  /** What the loads on screen do to the part, once their unit loads are solved. */
  const liveAnswer = createSelector(
    (state: WorkspaceState) => [liveFigures(state), openSize(state), openLoad(state), unitSystem(state), project(state)?.customMaterials, study(state), displayModel(state), isBeyondRun(state) ? undefined : staticAnswer(state)?.settledPlaces],
    (figures, size, load, units, customMaterials, current, model, settled) => {
      if (!figures || !current || !model) return null;
      const isSameMaterial = (at: number) => !load || hasSameMaterialAt({ customMaterials }, current, model, load.id, at);
      if (!isSameMaterial(size)) return null;
      const limit = load && figures.holdsTo();
      return liveAnswerFor(figures.at(size), limit && isSameMaterial(limit.size) ? limit : undefined, size, load, units, settled);
    }
  );
  const holdsToText = (state: WorkspaceState) => {
    const said = liveAnswer(state);
    return said?.holdsTo ? holdsToSentence(said.holdsTo) : null;
  };
  /** Whether a load on screen is not the one of the last run, so that only a live answer is about it. */
  const isBeyondRun = (state: WorkspaceState) => state.viewer.pulled !== null || Boolean(resultsOutdatedBy(state)) || !resultData(state);
  const answerAtOpenSize = createSelector(
    (state: WorkspaceState) => [study(state), openLoad(state), answer(state), unitSystem(state)],
    (current, load, said, units) => (current && load && said && said.kind !== "outdated" && said.kind !== "not_run" ? answerAtSize(current, load, statementText(resultStatement({ answer: said })), units) : null)
  );
  /** All that a statement on the open load was made of but its size, as one comparable string. */
  const openSetup = createSelector(
    (state: WorkspaceState) => [project(state), study(state), displayModel(state), openLoad(state)?.id],
    (current, active, model, loadId) => {
      if (!current || !active || loadId === undefined) return null;
      const loads = active.loads.map((load) => (load.id === loadId ? { ...load, parameters: { ...load.parameters, value: undefined } } : load));
      return `${loadId} ${JSON.stringify([goalOf(active), active.type === "static_stress" ? active.judgedFromMm : undefined])} ${runInputsSignature(current, { ...active, loads } as Study, model)}`;
    }
  );
  /** The part as the loads on screen leave it, while one of them is open and where the view shows the stress or the movement of one load case. The pictures of an export are those of the run. */
  const livePicture = createSelector(
    (state: WorkspaceState) => {
      const { viewer: { resultMode, stressComponent, sectionPlane }, playback, exports, comparison } = state;
      const isDrawn = isBeyondRun(state) && liveAnswer(state) !== null && state.navigation.openEntry?.kind === "load" && !comparison && !playback.playing && !exports.capturing && !sectionPlane.enabled && viewMode(state) === "results" && (resultMode === "displacement" || (resultMode === "stress" && stressComponent === "von_mises"));
      return [isDrawn ? liveFigures(state) : null, resultData(state), resultFields(state), study(state), state.live.fields, unitSystem(state)];
    },
    (figures, data, fields, current, fieldsOfLoads, units) => (figures ? livePictureFor({ data, fields, study: current, live: fieldsOfLoads, figures, unitSystem: units }) : null)
  );
  /** How far the part moves under the loads on screen, in the unit of the shown movement. */
  const liveMovementPeak = (state: WorkspaceState) => {
    const picture = livePicture(state);
    return picture ? picture.perMm * liveAnswer(state)!.figures.movementMm.value : undefined;
  };
  /** Why the answer cannot follow a load of the open study, once that was tried. */
  const liveRefusal = (state: WorkspaceState) => (state.live.refused && state.live.refused.stiffnessKey === liveNeeds(state)?.stiffnessKey ? state.live.refused.refusal : null);
  const live = createSelector(
    (state: WorkspaceState) => [isBeyondRun(state) ? liveAnswer(state) : null, state.live.isSolving, liveRefusal(state), answerAtOpenSize(state) ?? (state.live.before?.setup === openSetup(state) ? state.live.before?.text : null) ?? null, state.viewer.pulled !== null, viewMode(state) === "results" && resultFields(state).length > 0 && !livePicture(state)],
    (said, isSolving, refusal, before, isPulled, showsLastRun) => ({ answer: said, isSolving, refusal, before, isPulled, showsLastRun })
  );
  /** What the strip over the view says of the open study, and what it offers. */
  const strip = createSelector(
    (state: WorkspaceState) => [project(state), study(state), displayModel(state), gaps(state), state.imports.sizeQuestion, state.setup, takeOver(state), state.run, state.mesh, state.check, sessionOf(state), answer(state), awaitsRule(state) ? state.answerRule : null, viewMode(state) === "results", live(state)],
    (current, active, model, found, sizeQuestion, setup, takesOver, run, mesh, check, session, currentAnswer, awaitedRule, isOnResult, currentLive) => (current && active && model
      ? answerStrip({ project: current, study: active, displayModel: model, gaps: found, sizeQuestion, setup, takeOver: takesOver, run, mesh, check, session, answer: currentAnswer, awaitedRule, isOnResult, live: currentLive })
      : null)
  );
  /** The open entry, when it has a number that is typed at its arrow. */
  const boxedEntry = (state: WorkspaceState) => {
    const { openEntry } = state.navigation;
    const current = study(state);
    const entry = openEntry && current && entryOf(current, openEntry);
    return entry && quantityAtArrow(entry) ? openEntry : null;
  };
  /** The section whose form is on screen. None is until it is asked for, a comparison hides it, and on a phone a table takes its place and the sheet can be folded away. */
  const shownStep = (state: WorkspaceState) => {
    const isHidden = !state.settings.showsForm || state.comparison !== null || (matchesMedia(ONE_COLUMN_QUERY) && (isSheetFolded(state) || openTable(state, study(state), { resultData }) !== undefined));
    return isHidden ? null : state.navigation.activeStep;
  };
  /** The open entry, when its form or its box says that it is open. A phone has no box. */
  const shownEntry = (state: WorkspaceState) => (shownStep(state) !== null ? state.navigation.openEntry : matchesMedia(PHONE_QUERY) ? null : boxedEntry(state));
  /** The section that a pick on the part is for. With no form and no box on screen nothing says which is open, and a result gives its values. */
  const pickedFor = (state: WorkspaceState) => {
    const { activeStep } = state.navigation;
    return shownStep(state) === null && activeStep !== "connections" && !state.drafts.nextType && !shownEntry(state) && viewMode(state) === "results" ? "results" : activeStep;
  };
  const reportDisabled = (state: WorkspaceState) => isSolverRunning(state) || state.mesh.convergence !== null || Boolean(resultsOutdatedBy(state));
  /** The strip shows the first two, or all when it asks for something. */
  const answerActions = createSelector(
    (state: WorkspaceState) => [strip(state)?.actions, study(state), shownStep(state), shownEntry(state), canRun(state), unitSystem(state), state.exports.report.busy, reportDisabled(state), resultFields(state).length > 0],
    (actions, active, activeStep, openEntry, runnable, units, busy, disabled, hasPictures) => (actions && active
      ? answerButtons(actions.filter(({ id }) => id !== "report" || hasPictures), { study: active, activeStep, openEntry, canRun: runnable, unitSystem: units, report: { busy, disabled } })
      : NO_BUTTONS)
  );
  /** The others, for the result panel, which has the open points and the report in places of their own. */
  const actionsLeftBy = (left: (current: Strip, buttons: readonly AnswerButton[]) => readonly AnswerButton[]) => createSelector(
    (state: WorkspaceState) => [strip(state), answerActions(state)],
    (current, buttons) => (current ? left(current, buttons) : []).filter(({ action }) => action.id !== "accept" && action.id !== "use_part_with_fillets" && action.id !== "report")
  );
  const panelActions = actionsLeftBy(({ sign }, buttons) => (sign === "question" ? [] : buttons.slice(2)));
  const phonePanelActions = actionsLeftBy((current, buttons) => phoneButtons(current, buttons).panel);

  const assignedFaceTints = createSelector((state: WorkspaceState) => [study(state)], (current) => assignedFaceTintsForStudy(current));
  const loadMarkers = createSelector(
    (state: WorkspaceState) => [study(state), displayModel(state), unitSystem(state), state.navigation.openEntry?.id, state.viewer.pulled, state.exports.capturing || state.viewer.captureViewMode !== null ? undefined : liveAnswer(state)?.holdsTo?.size],
    loadMarkersFor
  );
  /** The same for one load case, once there is more to say than that all loads act. */
  const caseLoadMarkers = createSelector(
    (state: WorkspaceState) => [loadMarkers(state), study(state), shownCase(state)],
    (markers, current, shown) => (current && shown && !isOnePlainCase(current) ? loadMarkersInCase(markers, shown) : markers)
  );
  const resultLoadMarkers = createSelector(
    (state: WorkspaceState) => [loadMarkers(state), study(state), resultData(state)?.variantRefs, resultData(state)?.activeVariantId],
    (markers, current, variants, shownId) => resultLoadMarkersFor(markers, current, variants?.find(({ id }) => id === shownId))
  );
  /** Whether a click on the rim of a hole picks its wall: for supports, and for a load that acts there. */
  const holeWallPicking = (state: WorkspaceState) => {
    const { activeStep, openEntry } = state.navigation;
    const type = (openEntry && study(state)?.loads.find(({ id }) => id === openEntry.id)?.type) ?? state.drafts.nextType;
    return activeStep === "supports" || (activeStep === "loads" && type === "bearing_load");
  };
  /** The open load, when its size can be changed by its arrow. */
  const pulledLoadId = (state: WorkspaceState) => {
    const { openEntry } = state.navigation;
    const current = study(state);
    const load = openEntry?.kind === "load" && current ? entryOf(current, openEntry) : undefined;
    return load && pullableQuantity(load) ? load.id : null;
  };
  const supportMarkers = createSelector((state: WorkspaceState) => [study(state)], supportMarkersFor);
  const printLayerOrientation = createSelector(
    (state: WorkspaceState) => [project(state)?.customMaterials, study(state)?.materialAssignments, state.drafts.printLayerOrientation],
    (customMaterials, assignments, preview) => printLayerOrientationForViewer(assignedLayerOrientation(assignments, customMaterials), preview)
  );
  /** The generated mesh's boundary, for the Mesh step. */
  const meshPreviewSurface = createSelector(
    (state: WorkspaceState) => [meshArtifacts(study(state))?.actualCoreModel?.model],
    (model) => {
      if (!model) return undefined;
      try {
        return solverSurfaceMeshFromModel(model, "mesh-preview");
      } catch {
        return undefined;
      }
    }
  );

  return {
    project, displayModel, study, unitSystem, resultData, runId, resultFields, resultsOutdatedBy,
    displayModelForUi, selectedFace, workingFaceIds, workingFaces, additionalFaceIds,
    safetyFactorBasis, basisSummary, basisFields, resultSummaryForUi, resultFieldsForUi, resultPeaks, shownState,
    frameIndexes, visualFramePosition, visualOrdinalPosition, visibleFields, playbackCacheKey,
    activeResultSelection, resultDisplayEligible, canonicalField, colorScaleKey, colorScale, pins, resolvedProbes, sectionContours, automaticDeformationFactor,
    viewMode, drawnView, quantities, cases, shownCase, newLoadCase, caseResults, shapes, positions, resultPositions, bentShape, drawnBent, showsModes,
    modelBodyIds, gaps, movement, takeOver, answer, staticAnswer, awaitsRule, figuresAreUnreal, meshCheck, comparesTwoMeshes, trust, notJudgedWithin, outline, openRow, naturalFrequencies, canSolve, canRun, isMeshed, canFollowLoad, liveRefusal, checkStep, canUndo, canRedo, runError, meshError, meshObstacle, runProgress, notice, liveNeeds, liveFigures, liveAnswer, holdsToText, livePicture, liveMovementPeak, openSetup, openSize, isBeyondRun, answerAtOpenSize, strip, answerActions, panelActions, phonePanelActions, reportDisabled,
    assignedFaceTints, loadMarkers, caseLoadMarkers, resultLoadMarkers, holeWallPicking, boxedEntry, shownStep, shownEntry, pickedFor, pulledLoadId, supportMarkers, printLayerOrientation, meshPreviewSurface
  };
}

function storageWarningFor({ saveFailed, recoveryNeeded, preference }: WorkspaceState["storage"]): string | null {
  if (saveFailed) return "Save the recent changes to a file before you close this page.";
  // The user already chose what happens to results this browser cannot keep.
  if (recoveryNeeded && preference === null) return "The latest results are too large. Save the project to a file to keep them.";
  return null;
}

export function meshArtifacts(study: Study | null): MeshArtifacts {
  return study?.meshSettings.summary?.artifacts as MeshArtifacts;
}

function assignedLayerOrientation(assignments: Study["materialAssignments"] | undefined, customMaterials: Project["customMaterials"]): PrintLayerOrientation | null {
  const assignment = assignments?.[0];
  if (!assignment) return null;
  let material;
  try {
    material = resolveMaterial(assignment.materialId, customMaterials);
  } catch {
    return null;
  }
  const parameters = normalizeManufacturingParameters(material, assignment.parameters ?? {});
  const process = parameters.manufacturingProcessId ? manufacturingProcessForId(parameters.manufacturingProcessId) : undefined;
  return process?.settingsKind === "fdm" || process?.settingsKind === "build_direction" ? parameters.layerOrientation ?? "z" : null;
}

/** Enough of every field to tell two result sets apart without hashing their values. */
function resultFieldsSignature(fields: readonly ResultField[]): string {
  const ends = (values: ArrayLike<number> | undefined) => [values?.[0], values?.[values.length - 1]].map(signatureValue);
  return fields.map((field) => [
    field.type,
    field.component ?? "von_mises",
    field.modeIndex ?? "no-mode",
    field.location,
    field.frameIndex ?? "static",
    field.timeSeconds ?? "no-time",
    field.min,
    field.max,
    field.values.length,
    field.tensorValues?.length ?? 0,
    field.samples?.length ?? 0,
    ...ends(field.values),
    ...ends(field.tensorValues),
    signatureValue(field.samples?.[0]?.value),
    signatureValue(field.samples?.at(-1)?.value)
  ].join(":")).join("|");
}

function signatureValue(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toPrecision(8) : "na";
}
