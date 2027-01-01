import {
  classifyResultProvenance,
  isBucklingResultSummary,
  isModalResultSummary,
  isModeShapeResultSummary,
  isStructuralResultSummary,
  isThermalResultSummary,
  studyTypeOfResult
} from "@openfea/schema";
import type { BucklingResultSummary, DisplayModel, MeshConvergenceRung, MeshMaker, ModalResultSummary, Project, ResultField, ResultSummary, RunTimingEstimate, RunVariantRef, StructuralResultSummary, Study } from "@openfea/schema";
import { columnOfResult, STUDY_TYPES, inferGlobalCriticalPrintAxis, loadColumns, loadProfileLabel } from "@openfea/study-core";
import { IMPORTED_RESULT_DIAGNOSTIC_ID } from "../appPersistence";
import { convergenceRecordForCase, runAsFinerMesh, solvedLoadCaseId } from "../meshConvergence";
import { EXTRAPOLATION_NOTE, analyzeConvergence, formatConvergenceValue, formatPercent, statedEstimate } from "../meshConvergenceAnalysis";
import { meshQualityReportRows } from "../meshQualityDisplay";
import { outOfRangeSide, resultColorForValue, type ResolvedResultColorScale } from "../resultColorScale";
import { formatDeformationFactor } from "../resultDeformation";
import { carriedShare, givesWayAt, yieldsAnywhere } from "../resultAssessment";
import { structuralHeadlineLabels } from "../resultHeadlineLabels";
import {
  INVALID_REACTION_WARNING,
  PREVIEW_GEOMETRY_WARNING,
  hasInvalidReactionForce,
  hasUnavailableReactionDiagnostic,
  shouldBlockPreviewResultsForDisplayModel,
  solverMethodLabel
} from "../resultProvenance";
import { elementTypeLabel } from "../resultQuality";
import type { SolverSurfaceMesh } from "../projectFile";
import { loadsInColumn } from "../runSetup";
import { fieldWithOwnValueRange, formatResultValue, type SolverMeshSummary } from "../resultFields";
import { TET4_BENDING_LOCKING_NOTE, tet4BendingLockingApplies } from "../runAdvisories";
import { YIELD_SAFETY_FACTOR_BASIS, rebaseSafetyFactorSummary, type ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { factorText, judgedPeakOf, judgedPlaceText, type Answer, type GoalState } from "../state/answer";
import type { AnalysisAnswer } from "../state/analysisAnswers";
import { wholePartText, isAnalysisAnswer, staticAnswerOf, type StudyAnswer } from "../state/answerRule";
import type { Strip } from "../state/answerStrip";
import { GOAL_STATE_WORDS, POINT_TITLES, askedText, goalLinesOf, pointDetails, pointStateText, reasonsOf, type GoalLine } from "../state/answerWords";
import { gaugeOfAnswer } from "../state/goalGauge";
import { hasMissingUnits, loadCapacity, resultFigures, type ResultFigure } from "../state/resultFigures";
import { shapeQuantityLabel } from "../state/resultView";
import { TRUST_LABELS, TRUST_ORDER, trustOf, type Trust } from "../state/trust";
import { capitalize, lowerFirst } from "../textCase";
import { boundingBoxAspectRatio, elementOrderForStudy, estimateAnalysisForStudy, type EstimateElementOrder } from "../lib/runTimeEstimate";
import {
  displayModelForUnits,
  formatDisplayNumber,
  formatMeshSourceLabel,
  formatResultMetric,
  formatResultNumber,
  formatResultProvenanceLabel,
  hasResultUnit,
  legacyResultWarningForProvenance,
  lengthForUnits,
  resultFieldForUnits,
  resultSummaryForUnits,
  solverMethodForResult,
  stressForUnits,
  type UnitSystem
} from "../unitDisplay";
import type { ResultMark, ResultMode } from "../workspaceViewTypes";
import type { CapturedResultView, ResultViewCaptures } from "./captureResultViews";
import {
  boundaryFigureData,
  geometryFilesTable,
  geometryRows,
  humanize,
  loadTable,
  manufacturingTable,
  materialTable,
  supportTable,
  thermalMaterialTable
} from "./reportModelSections";
import { analysisSections } from "./analysisSections";
import { decidingOf } from "./decidingView";
import { MISSING, type ReportData, type ReportFigure, type ReportLegend, type ReportPoint, type ReportRow, type ReportStatement, type ReportTable } from "./reportTypes";

export interface BuildReportDataInput {
  project: Project;
  study: Study;
  displayModel: DisplayModel | null;
  resultSummary: ResultSummary;
  resultFields: ResultField[];
  /** The case, combination or envelope the summary and fields belong to. */
  variant?: RunVariantRef;
  /** Every load case, combination and envelope of the run, with its values as far as the project still has them. */
  cases?: ReadonlyArray<RunVariantRef & { summary?: ResultSummary }>;
  /** The one that is open in the app. */
  openCase?: RunVariantRef;
  /** The mode shape that is open in the app. */
  openMode?: number;
  solverMeshSummary: SolverMeshSummary | null;
  /** What the fields lie on. */
  surfaceMesh?: SolverSurfaceMesh;
  /** Elapsed time of this session's run, for results whose own record does not hold it. */
  runTiming: RunTimingEstimate | null;
  unitSystem: UnitSystem;
  captures: ResultViewCaptures;
  generatedAt: Date;
  /** Body ids of a multi-body model; per-body studies then get one material row per body. */
  bodyIds?: readonly string[];
  /** What the run says of the goal; null for a result that is not one of this analysis. */
  answer: StudyAnswer | null;
  /** What the strip above the part says. */
  statement: Strip;
  /** What the figures mark. */
  marks?: readonly ResultMark[];
  /**
   * What `resultSummary.safetyFactor` divides by (plan 036 R3.4). The caller
   * passes the summary already re-based to it; absent means the solver's yield basis.
   */
  safetyFactorBasis?: ResolvedSafetyFactorBasis;
}

const FOOTER_DISCLAIMER = "Development-grade analysis. Not a substitute for professional engineering review.";

export function buildReportData(input: BuildReportDataInput): ReportData {
  const summary = resultSummaryForUnits(input.resultSummary, input.unitSystem);
  const fields = input.resultFields.map((field) => resultFieldForUnits(field, input.unitSystem));
  const trust = trustOf({ summary: input.resultSummary, study: input.study, displayModel: input.displayModel, unitSystem: input.unitSystem, answer: input.answer });
  const { figures: [first, ...others], ...analysis } = analysisReportData(input, summary, fields, trust);
  return {
    ...sharedReportData(input, summary, fields, trust),
    ...analysis,
    figures: [...(first ? [{ ...first, caption: `${first.caption} ${BLACK_AND_WHITE_NOTE}` }] : []), ...others]
  };
}

const BLACK_AND_WHITE_NOTE = "Printed in black and white, high and low values look alike, so go by the numbers.";

type AnalysisReportData = Pick<ReportData, "keyResults" | "keyResultsOf" | "figures" | "results" | "resultParts" | "charts" | "analysisTables">;

/** What was found: the figures of the panel, with the curves and tables that stand under the part. */
function analysisReportData(input: BuildReportDataInput, summary: ResultSummary, fields: ResultField[], trust: Trust): AnalysisReportData {
  const { study, answer, unitSystem, safetyFactorBasis: basis = YIELD_SAFETY_FACTOR_BASIS, variant, displayModel, cases = [] } = input;
  const isAbout = answer && answer.kind !== "outdated" && answer.kind !== "about" ? answer : null;
  const [shownCase] = caseRow(input);
  const caseName = shownCase && variant?.name;
  const isOneOfSeveral = cases.length > 1;
  const structural = isStructuralResultSummary(summary) ? summary : null;
  const nonlinear = structural?.nonlinear;
  const sections = analysisSections({ study, summary, fields, surfaceMesh: input.surfaceMesh, answer: isAbout, unitSystem, caseName }, hasUnrealFigures(answer));
  const about = { ...sections, ...(caseName ? { keyResultsOf: `Figures of ${caseName}` } : {}) };
  if (hasUnrealFigures(answer)) {
    // Past the load it carries the other numbers are those of no state the part can be in.
    const carried = answer.checks.filter(({ id }) => id === "load_carried").map(({ label, value }) => ({ label, value }));
    return { ...about, keyResults: carried, figures: [], results: [...(shownCase ? [shownCase] : []), ...carried], resultParts: [] };
  }
  const figureInput = { study, answer, unitSystem, safetyFactorBasis: basis, variantKind: variant?.kind };
  const rowsOf = (rows: readonly ResultFigure[]) => rows.map(({ label, value }) => ({ label, value }));
  const parts = resultFigures({ ...figureInput, summary });
  const [main, ...others] = parts;
  const capacity = structural && displayModel ? loadCapacity({ ...figureInput, summary: structural, displayModel, fields, caseCount: input.cases?.length ?? 1 }) : null;
  return {
    ...about,
    keyResults: rowsOf(parts.flatMap(({ rows }) => rows)),
    figures: isModeShapeResultSummary(summary) ? [shapeFigure(input, summary, fields)]
      : isThermalResultSummary(summary) ? [
        figureData("Temperature", "temperature", input.captures.stress, fields, { undeformed: true }),
        figureData("Heat flux", "heat_flux", input.captures.displacement, fields, { undeformed: true, note: "The colors show averages at the nodes." })
      ] : structuralPictures(input, summary, fields, caseName),
    results: [
      ...(shownCase ? [shownCase] : []),
      ...(nonlinear ? [{ label: "Load carried", value: `${formatPercent(nonlinear.loadFraction)}${nonlinear.loadFraction < 1 ? ", the last state that held" : ""}` }, { label: "Load steps", value: String(nonlinear.loadSteps) }] : []),
      ...rowsOf(main!.rows.filter(({ isInTable, isInCases }) => !isInTable && !(isOneOfSeveral && isInCases))),
      ...(structural?.transient ? [{ label: "Saved moments", value: String(structural.transient.frameCount) }] : []),
      ...(structural && !yieldsAnywhere(structural) ? [{ label: "Safety factor basis", value: basis.description }] : []),
      ...peakStressRows(input)
    ],
    resultParts: [
      ...others.map(({ title, rows, note }) => ({ title, rows: rowsOf(rows), note })),
      ...(capacity ? [{ title: "Load capacity", rows: rowsOf([capacity]), note: study.type !== "static_stress" && trust.status === "concern" ? `${capacity.note} The safety factor behind it is not reliable yet, see "Can it be trusted?".` : capacity.note }] : [])
    ]
  };
}

/** Everything a report states the same way for every analysis. */
function sharedReportData(input: BuildReportDataInput, summary: ResultSummary, fields: ResultField[], trust: Trust): Omit<ReportData, keyof AnalysisReportData> {
  const { project, study, displayModel, unitSystem } = input;
  // Same governing-axis inference the solver adapter uses, so the as-analyzed
  // material row reproduces the properties the solve actually ran with.
  const criticalLayerAxis = displayModel
    ? inferGlobalCriticalPrintAxis(study, displayModel.faces.map((face) => ({
        entityId: face.id,
        center: face.center,
        ...(face.area ? { areaM2: face.area * 1e-6 } : {})
      })), displayModel)
    : undefined;
  const mesh = meshRows(input, summary);
  const solver = solverRows(input, summary);
  return {
    pageFormat: unitSystem === "US" ? "letter" : "a4",
    title: `${STUDY_TYPES[studyTypeOfResult(summary)].label} report`,
    filename: suggestedReportFilename(project.name, input.generatedAt),
    reportDate: localIsoDate(input.generatedAt),
    projectName: project.name,
    studyName: study.name,
    provenanceTier: classifyResultProvenance(summary.provenance),
    provenanceLabel: formatResultProvenanceLabel(summary.provenance),
    statement: reportStatement(input),
    goals: input.answer ? goalsTable(input, input.answer) : null,
    points: pointsOf(staticAnswerOf(input.answer)),
    computed: computedLine(mesh, solver, summary),
    cases: casesTable(input),
    geometry: geometryRows(project, displayModel ? displayModelForUnits(displayModel, unitSystem) : null, input.bodyIds),
    geometryFiles: geometryFilesTable(project),
    materials: isThermalResultSummary(summary)
      ? thermalMaterialTable(study, unitSystem, project.customMaterials, input.bodyIds)
      : materialTable(study, unitSystem, criticalLayerAxis, project.customMaterials, input.bodyIds),
    manufacturing: manufacturingTable(study, project.customMaterials, input.bodyIds),
    supports: supportTable(study, displayModel, unitSystem),
    loads: isModalResultSummary(summary) ? { ...loadTable(project, study, displayModel, unitSystem), rows: [] } : loadTable(project, study, displayModel, unitSystem),
    boundaryFigure: boundaryFigureData(study, input.captures.boundary?.png),
    mesh,
    meshConvergence: meshConvergenceTable(input),
    meshQuality: meshQualityRowsForReport(study),
    solver,
    trust: trust.headline,
    ...(input.variant && (input.cases?.length ?? 0) > 1 ? { trustOf: `The values are those of ${input.variant.name}.` } : {}),
    resultQuality: trustTable(trust),
    diagnostics: collectDiagnostics(input, summary, fields),
    footerDisclaimer: FOOTER_DISCLAIMER
  };
}

function structuralPictures(input: BuildReportDataInput, summary: StructuralResultSummary, fields: ResultField[], caseName: string | undefined): ReportFigure[] {
  const { answer, captures, variant, openCase, cases = [], safetyFactorBasis: basis = YIELD_SAFETY_FACTOR_BASIS } = input;
  const about = {
    caseName,
    state: shownStateText(summary),
    role: cases.length > 1 && isJudged(answer) && decidingOf(answer)?.place.variantId === variant?.id ? `the load case that ${answer.kind === "undecided" ? "keeps the answer open" : "decides"}` : undefined,
    openInApp: openCase && openCase.id !== variant?.id ? openCase.name : undefined
  };
  const stress = figureData("Von Mises stress", "stress", captures.stress, fields, {
    ...about,
    note: `The colors show averages at the nodes. The ${lowerFirst(structuralHeadlineLabels(summary, basis.shortLabel, variant?.kind).stress)} is the largest value in one element, not averaged, ${formatResultMetric(summary.maxStress, summary.maxStressUnits)}.`
  });
  const displacement = figureData("Movement", "displacement", captures.displacement, fields, about);
  return decidingOf(answer)?.quantity === "movement" ? [displacement, stress] : [stress, displacement];
}

const hasUnrealFigures = (answer: StudyAnswer | null): answer is AnalysisAnswer => answer !== null && isAnalysisAnswer(answer) && answer.figuresAreUnreal;

/** What a figure shows of a run that has more than one state. */
function shownStateText(summary: StructuralResultSummary): string {
  if (carriedShare(summary) < 1) return ` at ${formatPercent(carriedShare(summary))} of the load`;
  return summary.frequencyResponse ? `, amplitudes at ${formatResultMetric(summary.frequencyResponse.peakFrequencyHz, "Hz")}` : "";
}

function caseRow(input: BuildReportDataInput): ReportRow[] {
  const { study, variant } = input;
  if (!variant || (loadColumns(study).length < 2 && variant.kind !== "envelope")) return [];
  return [variant.kind === "envelope" ? { label: "Load cases", value: `${variant.name}: the highest value of any case at each point` } : { label: "Load case", value: variant.name }];
}

/** What the solve recorded about the peak, in the solver's own axes. */
function peakStressRows({ resultSummary, unitSystem }: BuildReportDataInput): ReportRow[] {
  const stress = resultSummary.solveRecord?.stress;
  if (!stress || !isStructuralResultSummary(resultSummary)) return [];
  const rows: ReportRow[] = [];
  if (stress.nodalAverageAtPeak !== undefined) {
    const average = stressForUnits(stress.nodalAverageAtPeak, resultSummary.maxStressUnits, unitSystem);
    rows.push({ label: "Averaged stress at the same node", value: formatResultMetric(average.value, average.units) });
  }
  if (stress.peakPointMm) {
    const [x, y, z] = stress.peakPointMm.map((coordinate) => formatDisplayNumber(lengthForUnits(coordinate, "mm", unitSystem).value));
    rows.push({ label: "Place of the highest stress", value: `X ${x}, Y ${y}, Z ${z} ${lengthForUnits(0, "mm", unitSystem).units}` });
  }
  return rows;
}

/** The shape the answer is about, or that is lowest. */
function shapeFigure({ captures, openMode }: BuildReportDataInput, summary: BucklingResultSummary | ModalResultSummary, fields: ResultField[]): ReportFigure {
  const shown = fields.find(({ id }) => id === captures.displacement?.fieldId) ?? fields.find(({ type }) => type === "mode_shape");
  const place = summary.modes.findIndex(({ modeIndex }) => modeIndex === shown?.modeIndex);
  const open = summary.modes.findIndex(({ modeIndex }) => modeIndex === openMode);
  const isBuckling = isBucklingResultSummary(summary);
  const at = isBuckling ? `buckles at ${formatResultNumber(summary.modes[place]?.loadFactor)}×` : `${formatResultMetric(summary.modes[place]?.frequencyHz ?? Number.NaN, "Hz")}`;
  return figureData(place < 0 ? shapeQuantityLabel(isBuckling) : `${shapeQuantityLabel(isBuckling)} ${place + 1}, ${at}`, "mode_shape", captures.displacement, fields, {
    openInApp: open >= 0 && place >= 0 && open !== place ? `shape ${open + 1}` : undefined,
    note: "Colors show relative motion, scaled so the largest is 1. A shape has no physical size or sign."
  });
}

function reportStatement({ statement: { sign, word, sentence, reason }, answer, study }: BuildReportDataInput): ReportStatement {
  const reasons = answer ? reasonsOf(answer) : [];
  // The strip says the first of them, and at times something of its own.
  const [first] = answer && isAnalysisAnswer(answer) && reason ? [reason] : [];
  const reading = gaugeOfAnswer(answer, study, sign);
  return {
    sign, word, sentence, reasons: [...(first ? [first] : []), ...reasons.filter((item) => !first?.includes(item))],
    ...(reading?.position != null ? { gauge: { found: reading.found, caption: reading.caption, asked: reading.asked, isSettled: reading.isSettled, position: reading.position } } : {})
  };
}

/** Whether something is held against a goal. */
const isJudged = (answer: StudyAnswer | null): answer is StudyAnswer => Boolean(answer && answer.kind !== "figures" && answer.kind !== "about");

/** What each load case gives, the worst of its goals; empty where the run has only one. */
function casesOf(answer: StudyAnswer | null): Array<{ variantId?: string; state: GoalState; safetyFactor?: number; stress?: string }> {
  if (!answer || !isAnalysisAnswer(answer)) return answer?.cases ?? [];
  const states = new Map<string, GoalState>();
  for (const { variantId, state } of answer.goals.flatMap(({ cases }) => cases)) {
    if (state === "missed" || !states.has(variantId) || (state === "open" && states.get(variantId) === "met")) states.set(variantId, state);
  }
  const factors = answer.goals.find(({ key }) => key === "safetyFactor")?.cases;
  return [...states].map(([variantId, state]) => {
    const safetyFactor = factors?.find((item) => item.variantId === variantId)?.value;
    return { variantId, state, ...(safetyFactor === undefined ? {} : { safetyFactor }) };
  });
}

function goalsTable({ marks = [], captures, resultSummary }: BuildReportDataInput, answer: StudyAnswer): ReportTable | null {
  if (!isJudged(answer)) return null;
  const decides = decidingOf(answer);
  const hasCases = casesOf(answer).length > 1;
  const figureWith = ({ key, place }: GoalLine) => {
    const mode = key === "maxDisplacementMm" ? "displacement" : "stress";
    const isMarked = marks.some(({ resultMode }) => resultMode === mode)
      || (mode === "displacement" && captures.displacement && isStructuralResultSummary(resultSummary) && resultSummary.peakLocations?.displacement);
    return isMarked && !hasUnrealFigures(answer) && place.variantId === decides?.place.variantId ? `Marked in figure ${(key === "maxDisplacementMm") === (decides?.quantity === "movement") ? 1 : 2}` : "";
  };
  const lines = goalLinesOf(answer);
  const isFactorUnknown = !isAnalysisAnswer(answer) && answer.goal.safetyFactor !== undefined && lines.every(({ key }) => key !== "safetyFactor");
  const rows = [
    ...(isFactorUnknown ? [[askedText({ quantity: "safety_factor", asked: factorText(answer.goal.safetyFactor!) }), MISSING, ...(hasCases ? [MISSING] : []), MISSING, GOAL_STATE_WORDS.open]] : []),
    ...lines.map((line) => [
      line.asked,
      line.found,
      ...(hasCases ? [line.place.caseName ?? MISSING] : []),
      [line.where, figureWith(line)].filter(Boolean).join(". ") || MISSING,
      GOAL_STATE_WORDS[line.state]
    ])
  ];
  return rows.length ? { headers: ["Asked", "Found", ...(hasCases ? ["Load case"] : []), "Where", "Result"], rows, ...(answer.isStartingGoal ? { footnote: "This is the starting goal. The study has none of its own." } : {}) } : null;
}

function pointsOf(answer: Answer | null): ReportPoint[] {
  return (answer?.openPoints ?? []).map((point) => ({ title: POINT_TITLES[point.id], state: pointStateText(point, answer!), notes: [point.acceptedReason ? `Reason: ${point.acceptedReason}` : point.note, ...pointDetails(point)] }));
}

function computedLine(mesh: readonly ReportRow[], solver: readonly ReportRow[], summary: ResultSummary): string {
  const valueOf = (rows: readonly ReportRow[], label: string) => rows.find((row) => row.label === label && row.value !== MISSING)?.value;
  const [nodes, elements, elementType] = ["Nodes", "Elements", "Element type"].map((label) => valueOf(mesh, label));
  const solvedOn = valueOf(solver, "Solved on");
  return [
    nodes && `${nodes} nodes`,
    elements && `${elements} elements`,
    elementType && lowerFirst(elementType),
    // The label of any other result stands under the sentence.
    classifyResultProvenance(summary.provenance) === "production_fea" ? valueOf(solver, "Solver")?.replace(" (in-browser)", "") : solverVersion(summary) !== MISSING && `solver version ${solverVersion(summary)}`,
    solvedOn && `computed on ${solvedOn.replace(" ", "\u00a0")}`
  ].filter(Boolean).join(" · ");
}

/** Every load case with the values that are held against the goal. An envelope only repeats them. */
function casesTable(input: BuildReportDataInput): ReportTable | null {
  const { study, answer, variant, unitSystem } = input;
  const cases = input.cases?.filter(({ kind }) => kind !== "envelope") ?? [];
  if (cases.length < 2 || (study.type !== "static_stress" && study.type !== "dynamic_structural")) return null;
  const columns = loadColumns(study);
  const contentOf = (reference: RunVariantRef) => {
    const column = columnOfResult(columns, reference);
    return column ? loadsInColumn(study, column) : MISSING;
  };
  const basis = input.safetyFactorBasis ?? YIELD_SAFETY_FACTOR_BASIS;
  const leftOut = judgedPlaceText(staticAnswerOf(answer)?.openPoints ?? []);
  const judgedCases = casesOf(answer);
  const hasGoal = isJudged(answer) && judgedCases.length > 0;
  const unread = cases.filter(({ summary }) => !summary).map(({ name }) => name);
  const labels = isStructuralResultSummary(input.resultSummary) ? structuralHeadlineLabels(input.resultSummary) : null;
  if (!labels) return null;
  // Highest and lowest values count the places that the answer of another analysis leaves out.
  const wholePart = cases.some(({ summary }) => summary && isStructuralResultSummary(summary) && wholePartText(answer, summary)) && !leftOut ? ", whole part" : "";
  const isFactorJudged = judgedCases.some(({ safetyFactor }) => safetyFactor !== undefined);
  const main = cases.findIndex(({ id }) => id === variant?.id);
  const weakest = hasGoal ? undefined : weakestCase(input);
  const roleOf = (id: string) => {
    if (hasGoal) return id === variant?.id ? answer.kind === "undecided" ? "Keeps the answer open" : "Decides the answer" : "";
    return capitalize([id === weakest?.id ? weakest.role : "", id === variant?.id ? "shown in the figures" : ""].filter(Boolean).join(", "));
  };
  return {
    headers: ["Load case", "What acts", `Safety factor${leftOut ? ` ${leftOut}` : isFactorJudged ? "" : wholePart}`, leftOut ? `Stress ${leftOut}` : `${labels.stress}${wholePart}`, labels.displacement, ...(hasGoal ? ["Goal"] : [])],
    rows: cases.map(({ summary, ...reference }) => {
      const name = [reference.name, roleOf(reference.id)].filter(Boolean).join("\n");
      if (!summary || !isStructuralResultSummary(summary)) return [name, contentOf(reference), MISSING, MISSING, MISSING, ...(hasGoal ? [MISSING] : [])];
      const { maxStress, maxStressUnits, maxDisplacement, maxDisplacementUnits, safetyFactor } = resultSummaryForUnits(rebaseSafetyFactorSummary(summary, basis.factor), unitSystem) as StructuralResultSummary;
      const judged = judgedCases.find(({ variantId }) => variantId === reference.id);
      if (hasUnrealFigures(answer) && carriedShare(summary) < 1) return [name, contentOf(reference), MISSING, MISSING, MISSING, ...(hasGoal ? [judged ? GOAL_STATE_WORDS[judged.state] : MISSING] : [])];
      const factor = judged && "safetyFactor" in judged ? judged.safetyFactor : safetyFactor > 0 && !yieldsAnywhere(summary) ? safetyFactor : undefined;
      return [
        name,
        contentOf(reference),
        factor === undefined ? MISSING : factorText(factor),
        leftOut ? judged?.stress ?? MISSING : formatResultMetric(maxStress, maxStressUnits),
        formatResultMetric(maxDisplacement, maxDisplacementUnits),
        ...(hasGoal ? [judged ? GOAL_STATE_WORDS[judged.state] : MISSING] : [])
      ];
    }),
    ...(main >= 0 ? { mainRow: main } : {}),
    ...(unread.length ? { footnote: `The project no longer has the results of ${unread.join(" and ")}, so nothing is said of ${unread.length === 1 ? "it" : "them"}.` } : {})
  };
}

/** The load case that comes nearest to its strength, or stretches the most where the material yields and has no safety factor. */
function weakestCase({ cases = [] }: BuildReportDataInput): { id: string; role: string } | undefined {
  const solved = cases.flatMap(({ id, kind, summary }) => (kind !== "envelope" && summary && isStructuralResultSummary(summary) ? [{ id, summary }] : []));
  const strainOf = ({ summary }: (typeof solved)[number]) => summary.nonlinear?.plasticity?.maxPlasticStrain ?? 0;
  const yielding = solved.filter(({ summary }) => yieldsAnywhere(summary)).sort((left, right) => strainOf(right) - strainOf(left));
  const [most] = yielding;
  if (most) return { id: most.id, role: givesWayAt(most.summary) ? "gives way" : yielding.length > 1 ? "largest permanent strain" : "yields" };
  const [weakest] = solved.filter(({ summary }) => summary.safetyFactor > 0).sort((left, right) => left.summary.safetyFactor - right.summary.safetyFactor);
  return weakest && { id: weakest.id, role: "lowest safety factor" };
}

function trustTable({ lines }: Trust): ReportTable {
  return {
    headers: ["Check", "Value", "Status", "What it means"],
    rows: TRUST_ORDER.flatMap((status) => lines.filter((line) => line.status === status)).map(({ label, value, status, detail }) => [label, value, TRUST_LABELS[status], detail])
  };
}

export function suggestedReportFilename(projectName: string, generatedAt: Date): string {
  const slug = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `OpenFEA-Report_${slug || "openfea-project"}_${localIsoDate(generatedAt)}.pdf`;
}

function localIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function localIsoDateTime(date: Date): string {
  return `${localIsoDate(date)} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function solverVersion({ provenance }: ResultSummary): string {
  return provenance?.solverCpuVersion ?? provenance?.solverVersion ?? provenance?.coreVersion ?? MISSING;
}

/** The mesh the result was solved on, from the solve's own record when it has one. */
function meshRows(input: BuildReportDataInput, summary: ResultSummary): ReportRow[] {
  const { study, unitSystem } = input;
  const record = summary.solveRecord?.mesh;
  const saved = input.solverMeshSummary ?? study.meshSettings.summary ?? null;
  const solverCounted = input.solverMeshSummary?.source === "core_solver" || study.meshSettings.summary?.source === "core_solver";
  const count = (recorded: number | undefined, savedCount: number | undefined) => recorded !== undefined
    ? recorded.toLocaleString()
    : Number.isFinite(savedCount) ? `${Math.round(savedCount!).toLocaleString()}${solverCounted ? "" : " (est.)"}` : MISSING;
  const size = record?.elementSizeMm === undefined ? undefined : lengthForUnits(record.elementSizeMm, "mm", unitSystem);
  const warnings = (study.meshSettings.summary?.warnings ?? []).filter((warning) => !SEEDED_SAMPLE_WARNINGS.has(warning));
  return [
    { label: "Preset", value: humanize(record?.preset ?? study.meshSettings.preset) },
    { label: "Nodes", value: count(record?.nodes, saved?.nodes) },
    { label: "Elements", value: count(record?.elements, saved?.elements) },
    { label: "Element type", value: record ? capitalize(elementTypeLabel(record.elementType)) : savedElementType(study, summary) },
    ...(record ? [{ label: "Degrees of freedom", value: `${record.totalDofs.toLocaleString()} (${record.freeDofs.toLocaleString()} free)` }] : []),
    ...(size ? [{ label: "Element size", value: formatResultMetric(size.value, size.units) }] : []),
    { label: "Source", value: formatMeshSourceLabel(summary.provenance?.meshSource, input.displayModel ?? undefined) },
    ...(record?.mesher ? [{ label: "Mesher", value: mesherText(record.mesher) }] : []),
    { label: "Mesher warnings", value: warnings.length ? warnings.join("; ") : "None recorded" }
  ];
}

const mesherText = ({ name, reason }: MeshMaker) => name === "openfea" ? "OpenFEA" : `Gmsh${reason ? `, because ${reason.message}` : ""}`;

/** Placeholder text in sample projects saved before they were meshed; no solve simplified anything. */
const SEEDED_SAMPLE_WARNINGS: ReadonlySet<string> = new Set([
  "Small feature simplified for the mock mesh.",
  "Small features simplified in the demo mesh preview."
]);

/** For results without a record: only what the saved mesh or its source states, never a default. */
function savedElementType(study: Study, summary: ResultSummary): string {
  const meshSource = summary.provenance?.meshSource;
  if (meshSource === "opencae_core_tet4") return capitalize(elementTypeLabel("Tet4"));
  if (meshSource === "structured_block_core") return capitalize(elementTypeLabel("Tet10"));
  if (meshSource !== "actual_volume_mesh" || study.meshSettings.summary?.density === undefined) return MISSING;
  return capitalize(elementTypeLabel(elementOrderForStudy(study)));
}

function meshQualityRowsForReport(study: Study): ReportRow[] | null {
  const quality = study.meshSettings.summary?.qualityMetrics;
  if (!quality) return null;
  return meshQualityReportRows(quality);
}

function solverRows(input: BuildReportDataInput, summary: ResultSummary): ReportRow[] {
  const { study } = input;
  const { provenance, solveRecord } = summary;
  const solveMs = solveRecord?.solveMs ?? input.runTiming?.elapsedMs;
  const rows: ReportRow[] = [
    { label: "Analysis type", value: `${STUDY_TYPES[study.type].label} (${lowerFirst(STUDY_TYPES[study.type].term)})` },
    { label: "Assumptions", value: analysisAssumptions(study.type, summary) },
    { label: "Solver", value: [formatResultProvenanceLabel(provenance), solverVersion(summary)].filter((part) => part !== MISSING).join(", version ") },
    { label: "Solver method", value: solverMethodLabel(solverMethodForResult(summary, study)) },
    ...(solveRecord?.solvedAt ? [{ label: "Solved on", value: localIsoDateTime(new Date(solveRecord.solvedAt)) }] : []),
    { label: "Solve time", value: solveMs !== undefined && Number.isFinite(solveMs) ? formatDuration(solveMs) : "Not recorded" }
  ];
  if (isStructuralResultSummary(summary) && study.type === "dynamic_structural") {
    const settings = { ...study.solverSettings, ...summary.transient };
    rows.push(
      { label: "Load profile", value: loadProfileLabel(provenance?.loadProfile ?? study.solverSettings.loadProfile) },
      { label: "Time step", value: formatSeconds(settings.timeStep) },
      { label: "End time", value: formatSeconds(settings.endTime) },
      { label: "Output interval", value: formatSeconds(settings.outputInterval) },
      { label: "Damping ratio", value: String(settings.dampingRatio) }
    );
    if (solveRecord?.fundamentalFrequencyHz) rows.push({ label: "Lowest natural frequency", value: formatResultMetric(solveRecord.fundamentalFrequencyHz, "Hz") });
  }
  const response = isStructuralResultSummary(summary) ? summary.frequencyResponse : undefined;
  if (response) {
    rows.push(
      { label: "Frequency range", value: `${formatResultNumber(response.minimumHz)} to ${formatResultMetric(response.maximumHz, "Hz")}` },
      { label: "Frequencies solved", value: String(response.frequenciesHz.length) },
      { label: "Damping ratio", value: String(response.dampingRatio) }
    );
  }
  return rows;
}

function analysisAssumptions(type: Study["type"], summary: ResultSummary): string {
  switch (type) {
    case "static_stress": {
      const nonlinear = isStructuralResultSummary(summary) ? summary.nonlinear : undefined;
      return [
        nonlinear?.plasticity ? "Elastic, perfectly plastic material" : "Linear elastic material",
        "small displacements",
        ...(nonlinear?.contacts ? ["contact that can open and slide"] : [])
      ].join(", ");
    }
    case "linear_buckling": return "Linear elastic, perfectly shaped part, small displacements before it buckles";
    case "harmonic_response": return "Linear elastic material, small displacements, every load in phase at one frequency";
    case "unsupported": return MISSING;
    case "dynamic_structural": return "Linear elastic material, small displacements";
    case "modal_analysis": return "Linear elastic material, no damping, loads not used";
    case "steady_state_thermal": return "Settled temperatures, constant conductivity, no radiation, no heat through faces without a temperature or a heat load";
  }
}

function figureData(
  title: string,
  type: ResultMode,
  capture: CapturedResultView | undefined,
  fields: ResultField[],
  options: { caseName?: string; state?: string; role?: string; openInApp?: string; undeformed?: boolean; note?: string } = {}
): ReportFigure {
  const field = fieldForReport(fields, type, capture);
  const frameCaption = capture?.selection === "peak" && capture.frameIndex !== undefined
    ? `The moment of the highest ${lowerFirst(title)} (${framePositionLabel(fields, capture.frameIndex)}${capture.timeSeconds === undefined ? "" : `, ${formatSeconds(capture.timeSeconds)}`}).`
    : "";
  const scale = capture?.view?.colorScale;
  const limitName = capture?.view?.limitName;
  return {
    title,
    ...(capture?.png ? { png: capture.png } : {}),
    unavailableLabel: "The 3D view did not provide this image.",
    legend: legendData(type, field, scale, limitName),
    caption: [
      `${title}${field?.units && type !== "mode_shape" ? ` (${field.units})` : ""}${options.state ?? ""}${options.caseName ? ` for ${options.caseName}` : ""}${options.role ? `, ${options.role}` : ""}.${options.openInApp ? ` The app showed ${options.openInApp} when this report was made.` : ""}`,
      frameCaption,
      options.undeformed ? "Shape as drawn." : capture ? deformationCaption(capture) : "",
      field && scale ? outOfRangeCaption(field, scale, limitName) : "",
      options.note ?? ""
    ].filter(Boolean).join(" ")
  };
}

const LEGEND_STEPS = 32;

function legendData(type: ResultMode, field: ResultField | undefined, scale: ResolvedResultColorScale | undefined, limitName: string | undefined): ReportLegend {
  if (!field) return { min: MISSING, max: MISSING, colors: [] };
  const range = scale ?? { type, min: field.min, max: field.max, bands: "continuous" as const };
  // A shape is only a share of its largest motion.
  const valueText = (value: number) => (type === "mode_shape" ? formatResultNumber(value) : legendValueWithUnits(value, field.units));
  const steps = range.bands === "bands8" ? 8 : LEGEND_STEPS;
  return {
    min: valueText(range.min),
    max: valueText(range.max),
    ...(limitName ? { maxName: limitName } : scale?.markOutOfRange ? {} : { minName: "Lowest", maxName: "Highest" }),
    colors: Array.from({ length: steps }, (_, step) => resultColorForValue(range.min + (range.max - range.min) * (step + 0.5) / steps, range))
  };
}

/** What the figure paints where the field leaves the scale, or nothing where it does not. */
function outOfRangeCaption(field: ResultField, scale: ResolvedResultColorScale, limitName: string | undefined): string {
  const { min, max } = scale;
  if (limitName) {
    const limit = `${lowerFirst(limitName)}, ${legendValueWithUnits(max, field.units)}`;
    return outOfRangeSide(field.max, scale) === "above" ? `Magenta is over the ${limit}.` : `The colors end at the ${limit}. No averaged value is over it.`;
  }
  if (scale.markOutOfRange) {
    const sides = [
      ...(outOfRangeSide(field.min, scale) === "below" ? [`grey is below ${legendValueWithUnits(min, field.units)}`] : []),
      ...(outOfRangeSide(field.max, scale) === "above" ? [`magenta is above ${legendValueWithUnits(max, field.units)}`] : [])
    ];
    return sides.length ? `${capitalize(sides.join(", "))}.` : "";
  }
  const tolerance = 1e-6 * Math.max(Math.abs(min), Math.abs(max));
  return field.min < min - tolerance || field.max > max + tolerance ? "Values outside the color range take the end colors." : "";
}

function legendValueWithUnits(value: number, units: string): string {
  return hasResultUnit(units) ? formatResultMetric(value, units) : formatResultValue(value);
}

/** How the shape in the image was drawn, from the settings recorded with it. */
function deformationCaption({ view }: CapturedResultView): string {
  if (!view) return "";
  if (!view.showDeformed) return "Shape as drawn.";
  if (!view.deformation) return "Bent shape (display only).";
  return view.deformation.kind === "mode_shape"
    ? `Drawn ×${formatDeformationFactor(view.deformation.factor)} visual emphasis (display only).`
    : deformedShapeCaption(view.deformation.factor);
}

function deformedShapeCaption(factor: number): string {
  if (factor === 1) return "Bent shape at true scale.";
  return `Bent shape, ×${formatDeformationFactor(factor)} ${factor > 1 ? "exaggeration" : "reduction"} (display only).`;
}

function fieldForReport(fields: ResultField[], type: ResultField["type"], capture?: CapturedResultView): ResultField | undefined {
  const candidates = fields.filter((field) => field.type === type);
  if (capture) {
    const capturedField = candidates.find((field) => field.id === capture.fieldId);
    if (capturedField) return fieldWithOwnValueRange(capturedField);
    if (capture.frameIndex !== undefined) {
      const active = candidates.find((field) => field.frameIndex === capture.frameIndex && field.location === "node")
        ?? candidates.find((field) => field.frameIndex === capture.frameIndex);
      if (active) return fieldWithOwnValueRange(active);
    }
  }
  const fallback = candidates.find((field) => field.location === "node")
    ?? candidates.find((field) => field.location === "face")
    ?? candidates[0];
  return fallback ? fieldWithOwnValueRange(fallback) : undefined;
}

function framePositionLabel(fields: ResultField[], frameIndex: number): string {
  const frameIndexes = [...new Set(fields
    .map((field) => field.frameIndex)
    .filter((candidate): candidate is number => typeof candidate === "number" && Number.isFinite(candidate)))]
    .sort((left, right) => left - right);
  const ordinal = frameIndexes.indexOf(frameIndex);
  return ordinal >= 0 ? `moment ${ordinal + 1} of ${frameIndexes.length}` : `moment ${frameIndex}`;
}

/**
 * Adds each solver diagnostic's message plus the structured payloads behind
 * it. Solver-confessed approximations (modal Tet10→Tet4 projection, partial
 * convergence, precision limits) are computed but historically never displayed, so surface the
 * payloads, not just the free-text message. Reads the summary as stored
 * (before unit conversion), like solvedElementOrderForReport, and serves both
 * the structural and the modal report: the projection is a modal-only path.
 */
function addSolverDiagnosticEntries(entries: Set<string>, storedSummary: ResultSummary): void {
  for (const diagnostic of storedSummary.diagnostics ?? []) {
    // The list of what can be trusted says it.
    if (diagnostic.id === IMPORTED_RESULT_DIAGNOSTIC_ID) continue;
    entries.add(diagnostic.message);
    const detail = diagnostic as { approximationWarning?: unknown; meshProjection?: unknown; partialConvergenceWarning?: unknown; precisionLimitWarning?: unknown };
    if (typeof detail.approximationWarning === "string" && detail.approximationWarning) entries.add(detail.approximationWarning);
    if (typeof detail.partialConvergenceWarning === "string" && detail.partialConvergenceWarning) entries.add(detail.partialConvergenceWarning);
    if (typeof detail.precisionLimitWarning === "string" && detail.precisionLimitWarning) entries.add(detail.precisionLimitWarning);
    if (detail.meshProjection && typeof detail.meshProjection === "object") {
      const projection = detail.meshProjection as { sourceElementOrder?: unknown; solveElementOrder?: unknown; reason?: unknown };
      entries.add(`Mesh projection for solve: ${String(projection.sourceElementOrder ?? "?")} → ${String(projection.solveElementOrder ?? "?")}${projection.reason ? ` (${String(projection.reason)})` : ""}. Results are computed on the projected mesh.`);
    }
  }
}

function collectDiagnostics(input: BuildReportDataInput, summary: ResultSummary, fields: ResultField[]): string[] {
  const entries = new Set<string>();
  addSolverDiagnosticEntries(entries, input.resultSummary);
  for (const warning of [
    // The answer says itself how far a run came that stopped short.
    isStructuralResultSummary(summary) ? summary.frequencyResponse?.warning ?? (hasUnrealFigures(input.answer) ? undefined : summary.nonlinear?.warning) : undefined,
    isModeShapeResultSummary(summary) ? summary.warning : undefined
  ]) if (warning) entries.add(warning);
  if (input.displayModel && shouldBlockPreviewResultsForDisplayModel(input.displayModel, summary, fields, input.study)) entries.add(PREVIEW_GEOMETRY_WARNING);
  const legacyWarning = legacyResultWarningForProvenance(summary.provenance);
  if (legacyWarning) entries.add(legacyWarning);
  if (hasInvalidReactionForce(summary, input.study) || hasUnavailableReactionDiagnostic(summary)) entries.add(INVALID_REACTION_WARNING);
  if (isStructuralResultSummary(summary) && hasMissingUnits(summary, fields)) entries.add("Unit missing");
  for (const warning of input.solverMeshSummary?.warnings ?? []) entries.add(warning);
  addElementFormulationNotes(entries, input);
  return [...entries];
}

/**
 * Element-formulation approximation (plan 036 Release A): linear tets lock in
 * bending. Same rule and wording as the Run panel's non-blocking note.
 */
function addElementFormulationNotes(entries: Set<string>, input: BuildReportDataInput): void {
  if (tet4BendingLockingApplies({
    analysis: estimateAnalysisForStudy(input.study),
    elementOrder: solvedElementOrderForReport(input.study, input.resultSummary),
    aspectRatio: boundingBoxAspectRatio(input.displayModel?.dimensions)
  })) entries.add(TET4_BENDING_LOCKING_NOTE);
}

/**
 * The element order the result was solved with. Results without a record fall
 * back on a stored modal Tet4 projection or a Core Tet4 mesh source, which win
 * over what the study's mesh recorded. Reads the summary as stored (before unit
 * conversion), whose diagnostics keep the solver's structured payloads.
 */
function solvedElementOrderForReport(study: Study, summary: ResultSummary): EstimateElementOrder {
  const recorded = summary.solveRecord?.mesh.elementType;
  if (recorded) return recorded === "Tet10" ? "Tet10" : "Tet4";
  const projected = (isModalResultSummary(summary) && summary.massParticipation?.computedOnProjectedModel === true)
    || (summary.diagnostics ?? []).some((diagnostic) => {
      const projection = (diagnostic as { meshProjection?: { solveElementOrder?: unknown } }).meshProjection;
      return projection?.solveElementOrder === "Tet4";
    });
  if (projected || summary.provenance?.meshSource === "opencae_core_tet4") return "Tet4";
  return elementOrderForStudy(study);
}

/** The meshes of every load case that has been checked, with what they show. */
function meshConvergenceTable(input: BuildReportDataInput): ReportTable | null {
  const { project, displayModel, unitSystem, study, variant, cases = [], resultSummary } = input;
  const answer = staticAnswerOf(input.answer);
  if (study.type !== "static_stress") return null;
  const isSeveral = cases.length > 1;
  const shownId = solvedLoadCaseId(study, variant);
  const caseIds = isSeveral ? cases.flatMap((reference) => solvedLoadCaseId(study, reference) ?? []) : shownId === undefined ? [] : [shownId];
  const checks = caseIds.flatMap((caseId) => {
    const found = convergenceRecordForCase({ project, study, caseId, displayModel });
    if (!found) return [];
    const solved = caseId === shownId ? resultSummary : cases.find((candidate) => solvedLoadCaseId(study, candidate) === caseId)?.summary;
    // The answer goes on from a run that is finer than the check.
    const run = found.current && solved && isStructuralResultSummary(solved) ? runAsFinerMesh(found.record, solved) : undefined;
    return [{ ...found, run, name: loadColumns(study).find(({ id }) => id === caseId)?.name ?? caseId }];
  });
  if (!checks.length) return null;
  // Four digits: the meshes often differ by less than a readout elsewhere would show.
  const value = (stored: number | undefined, units: string | undefined, convert: typeof lengthForUnits) => {
    if (stored === undefined || units === undefined) return MISSING;
    const converted = convert(stored, units, unitSystem);
    return `${Number(converted.value.toPrecision(4))} ${converted.units}`;
  };
  // It goes by the stress outside what it leaves out as well.
  const openPoints = answer?.openPoints ?? [];
  const judgedStress = ({ regions = {} }: MeshConvergenceRung) => judgedPeakOf(regions, openPoints)?.peak.stress;
  const leftOut = checks.some(({ current, record }) => current && record.rungs.some(({ regions }) => regions)) ? judgedPlaceText(openPoints) : "";
  const { displacement, peak_stress: stress } = analyzeConvergence(checks[0]!.record);
  const estimates = checks.flatMap(({ name, record }) => {
    const analyses = analyzeConvergence(record);
    return [analyses.displacement, analyses.peak_stress].flatMap((analysis) => {
      const estimate = statedEstimate(analysis);
      return estimate === undefined ? [] : [`${isSeveral ? `${name}: ` : ""}${analysis.label} is heading to ${formatConvergenceValue(analysis, estimate, unitSystem)}.`];
    });
  });
  const outdated = checks.filter(({ current }) => !current).map(({ name }) => name);
  const meshes = checks.map(({ record, run }) => [...record.rungs, ...(run ? [run] : [])]);
  return {
    headers: [...(isSeveral ? ["Load case"] : []), "Mesh", "Elements", "Nodes", displacement.label, stress.label, ...(leftOut ? [`Stress ${leftOut}`] : []), "Status"],
    groups: meshes.map(({ length }) => length),
    rows: checks.flatMap(({ name, run, current }, check) => meshes[check]!.map((rung, index) => [
      ...(isSeveral ? [index === 0 ? name : ""] : []),
      rung === run ? "This run" : humanize(rung.requestedPreset),
      rung.actualElementCount?.toLocaleString() ?? MISSING,
      rung.actualNodeCount?.toLocaleString() ?? MISSING,
      value(rung.maxDisplacement ?? rung.probeDisplacement, rung.displacementUnits, lengthForUnits),
      value(rung.rawElementPeakVonMises, rung.stressUnits, stressForUnits),
      ...(leftOut ? [current ? value(judgedStress(rung), rung.stressUnits, stressForUnits) : MISSING] : []),
      rung.status === "complete" ? "Solved" : `${humanize(rung.status)}${rung.skipReason ? `: ${rung.skipReason}` : ""}`
    ])),
    footnote: [
      outdated.length < checks.length ? answer?.meshes?.detail : "",
      outdated.length ? `${isSeveral ? `The check of ${outdated.join(" and ")}` : "This check"} was made for another setup or by an earlier version, so it does not cover this result.` : "",
      ...estimates,
      estimates.length ? EXTRAPOLATION_NOTE : ""
    ].filter(Boolean).join(" ")
  };
}

function formatSeconds(seconds: number): string {
  return `${Number(seconds.toPrecision(6))} s`;
}

function formatDuration(elapsedMs: number): string {
  if (elapsedMs < 1000) return `${Math.round(elapsedMs)} ms`;
  if (elapsedMs < 60_000) return `${(elapsedMs / 1000).toFixed(1)} s`;
  const minutes = Math.floor(elapsedMs / 60_000);
  const seconds = Math.round((elapsedMs % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

