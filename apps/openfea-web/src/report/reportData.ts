import {
  classifyResultProvenance,
  isBucklingResultSummary,
  isModalResultSummary,
  isModeShapeResultSummary,
  isStructuralResultSummary,
  isThermalResultSummary,
  studyTypeOfResult
} from "@openfea/schema";
import type { BucklingResultSummary, DisplayModel, FrequencyResponseSummary, MeshConvergenceRung, ModalMassParticipation, ModalResultSummary, NonlinearSummary, Project, ResultField, ResultSummary, RunTimingEstimate, RunVariantRef, StructuralResultSummary, Study, ThermalResultSummary } from "@openfea/schema";
import { STUDY_TYPES, inferGlobalCriticalPrintAxis, loadProfileLabel } from "@openfea/study-core";
import { responseAtModes, responseCurve } from "../frequencyResponseCurve";
import { convergenceRecordForCase, runAsFinerMesh, solvedLoadCaseId } from "../meshConvergence";
import { EXTRAPOLATION_NOTE, analyzeConvergence, formatConvergenceValue, formatPercent, statedEstimate } from "../meshConvergenceAnalysis";
import { meshQualityElementLabel, meshQualityReportRows } from "../meshQualityDisplay";
import { MODAL_DIRECTIONS, PROJECTED_PARTICIPATION_NOTE, cumulativeParticipation, formatMassPercent, formatModalMass, formatModalMassTriple } from "../modalMassParticipation";
import { outOfRangeSide, resultColorForValue, type ResolvedResultColorScale } from "../resultColorScale";
import { formatDeformationFactor } from "../resultDeformation";
import { BUCKLING_LIMIT_NOTE, assessBuckling, assessStructuralResult, formatPlasticStrain, loadMultiplier, reactionIsAppliedLoad, scaledLoads } from "../resultAssessment";
import { boundaryHeatReadout, structuralHeadlineLabels } from "../resultHeadlineLabels";
import {
  INVALID_REACTION_WARNING,
  PREVIEW_GEOMETRY_WARNING,
  hasInvalidReactionForce,
  hasUnavailableReactionDiagnostic,
  shouldBlockPreviewResultsForDisplayModel,
  solverMethodLabel
} from "../resultProvenance";
import { QUALITY_STATUS_LABEL, assessResultQuality, conditionalAssessment, elementTypeLabel, openCheckNames, type ConditionalAssessment, type ResultQuality } from "../resultQuality";
import { moreLoaded } from "../peakStressSite";
import { fieldWithOwnValueRange, formatResultValue, type SolverMeshSummary } from "../resultFields";
import { TET4_BENDING_LOCKING_NOTE, tet4BendingLockingApplies } from "../runAdvisories";
import { YIELD_SAFETY_FACTOR_BASIS, safetyFactorLimitPhrase, type ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { STRESS_REGIONS, leftOutText, type Answer, type AnswerKind } from "../state/answer";
import { goalText } from "../state/outline";
import { capitalize, lowerFirst } from "../textCase";
import { boundingBoxAspectRatio, elementOrderForStudy, estimateAnalysisForStudy, type EstimateElementOrder } from "../lib/runTimeEstimate";
import {
  displayModelForUnits,
  forceForUnits,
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
import type { ResultMode } from "../workspaceViewTypes";
import type { CapturedResultView, ResultViewCaptures } from "./captureResultViews";
import {
  boundaryFigureData,
  coverContextLine,
  geometryFilesTable,
  geometryRows,
  humanize,
  loadTable,
  manufacturingTable,
  materialTable,
  supportTable,
  thermalMaterialTable
} from "./reportModelSections";
import { MISSING, type ReportAnalysisTable, type ReportChart, type ReportData, type ReportFigure, type ReportLegend, type ReportRow, type ReportTable } from "./reportTypes";

export interface BuildReportDataInput {
  project: Project;
  study: Study;
  displayModel: DisplayModel | null;
  resultSummary: ResultSummary;
  resultFields: ResultField[];
  /** The case, combination or envelope the summary and fields belong to. */
  variant?: Pick<RunVariantRef, "name" | "kind" | "caseId">;
  solverMeshSummary: SolverMeshSummary | null;
  /** Elapsed time of this session's run, for results whose own record does not hold it. */
  runTiming: RunTimingEstimate | null;
  unitSystem: UnitSystem;
  captures: ResultViewCaptures;
  generatedAt: Date;
  /** Body ids of a multi-body model; per-body studies then get one material row per body. */
  bodyIds?: readonly string[];
  /** What the run says of the goal; null for an analysis without one. */
  answer: Answer | null;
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
  const quality = assessResultQuality({
    summary: input.resultSummary,
    study: input.study,
    displayModel: input.displayModel,
    unitSystem: input.unitSystem,
    meshes: input.answer?.meshes
  });
  const shared = sharedReportData(input, summary, fields, quality);
  if (isModalResultSummary(summary)) return { ...shared, ...modalReportData(input, summary, fields, quality) };
  if (isThermalResultSummary(summary)) return { ...shared, ...thermalReportData(input, summary, fields, quality) };
  if (isBucklingResultSummary(summary)) return { ...shared, ...bucklingReportData(input, summary, fields, quality) };
  return { ...shared, ...structuralReportData(input, summary, fields, quality) };
}

type AnalysisReportData = Pick<ReportData, "title" | "keyResults" | "failureAssessment" | "figures" | "results">
  & Partial<Pick<ReportData, "loadCapacity" | "loadCapacityNote" | "transientResults" | "naturalFrequencies" | "massParticipation" | "charts" | "analysisTables" | "footerDisclaimer">>;

/** Everything a report states the same way for every analysis. */
function sharedReportData(input: BuildReportDataInput, summary: ResultSummary, fields: ResultField[], quality: ResultQuality): Omit<ReportData, keyof AnalysisReportData> & Pick<ReportData, "loadCapacity" | "transientResults" | "footerDisclaimer"> {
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
  return {
    pageFormat: unitSystem === "US" ? "letter" : "a4",
    filename: suggestedReportFilename(project.name, input.generatedAt),
    generatedAtIso: input.generatedAt.toISOString(),
    reportDate: localIsoDate(input.generatedAt),
    projectName: project.name,
    studyName: study.name,
    coverContext: coverContextLine(input),
    unitSystemLabel: unitSystem === "US" ? "US customary (in, lbf, ksi)" : "SI (mm, N, MPa)",
    provenanceTier: classifyResultProvenance(summary.provenance),
    provenanceLabel: formatResultProvenanceLabel(summary.provenance),
    coverMeta: [
      { label: "Solver", value: formatResultProvenanceLabel(summary.provenance) },
      { label: "Version", value: solverVersion(summary) },
      { label: "Method", value: solverMethodLabel(solverMethodForResult(summary, study)) }
    ],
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
    solver: solverRows(input, summary),
    resultQuality: resultQualityTable(quality),
    loadCapacity: [],
    transientResults: [],
    diagnostics: collectDiagnostics(input, summary, fields),
    footerDisclaimer: FOOTER_DISCLAIMER
  };
}

function structuralReportData(input: BuildReportDataInput, summary: StructuralResultSummary, fields: ResultField[], quality: ResultQuality): AnalysisReportData {
  const basis = input.safetyFactorBasis ?? YIELD_SAFETY_FACTOR_BASIS;
  const labels = structuralHeadlineLabels(summary, basis.shortLabel, input.variant?.kind);
  const { answer } = input;
  const assessment = answer ? answerAssessment(answer) : conditionalAssessment(assessStructuralResult(summary, basis.strength), quality);
  // The answer leaves these places out, the highest and lowest values do not.
  const everywhere = answer?.openPoints.length ? ", everywhere" : "";
  const [shownCase] = caseRow(input);
  const caseName = shownCase && input.variant?.name;
  const keyResults: ReportRow[] = [
    { label: `${labels.stress.replace("stress", "von Mises stress")}${everywhere}`, value: formatResultMetric(summary.maxStress, summary.maxStressUnits) },
    { label: labels.displacement, value: formatResultMetric(summary.maxDisplacement, summary.maxDisplacementUnits) },
    { label: `${labels.safetyFactor}${everywhere}`, value: formatResultNumber(summary.safetyFactor) },
    { label: labels.reactionForce, value: formatResultMetric(summary.reactionForce, summary.reactionForceUnits) }
  ];
  return {
    title: STRUCTURAL_REPORT_TITLES[studyTypeOfResult(summary) as keyof typeof STRUCTURAL_REPORT_TITLES] ?? "Structural Simulation Report",
    keyResults,
    ...(caseName ? { keyResultsOf: `Figures of ${caseName}` } : {}),
    failureAssessment: assessment,
    figures: [
      figureData("Von Mises stress", "stress", input.captures.stress, fields, {
        caseName,
        note: `Contours show nodal averages. The ${labels.stress.toLowerCase()} is the highest unaveraged element value, ${formatResultMetric(summary.maxStress, summary.maxStressUnits)}.`
      }),
      figureData("Displacement magnitude", "displacement", input.captures.displacement, fields, { caseName })
    ],
    ...(summary.frequencyResponse ? { charts: [frequencyResponseChart(summary.frequencyResponse)] } : {}),
    analysisTables: [
      ...(summary.frequencyResponse ? [frequencyResponseTable(summary.frequencyResponse)] : []),
      ...(summary.nonlinear ? nonlinearTables(summary.nonlinear, input.unitSystem) : [])
    ],
    results: [
      ...(shownCase ? [shownCase] : []),
      ...keyResults,
      ...(summary.frequencyResponse ? [
        { label: "Frequency of the largest response", value: formatFrequency(summary.frequencyResponse.peakFrequencyHz) },
        { label: "Not included", value: "Stress from steady loads, and fatigue" }
      ] : []),
      { label: "Safety factor basis", value: basis.description },
      ...(answer ? goalRows(answer, input.unitSystem) : [{ label: "Failure check", value: assessment.title }]),
      ...peakStressRows(input)
    ],
    loadCapacity: loadCapacityRows(input, summary, fields),
    loadCapacityNote: [
      `Estimated by linearly scaling the current result ${answer ? "to the goal" : `against ${safetyFactorLimitPhrase(basis.strength)}`}; verify with a run at that load.`,
      !answer && quality.status === "concern" ? "The safety factor behind this estimate is not reliable yet: see Result quality." : ""
    ].filter(Boolean).join(" "),
    transientResults: transientRows(summary)
  };
}

const STRUCTURAL_REPORT_TITLES = {
  dynamic_structural: "Dynamic Structural Simulation Report",
  harmonic_response: "Frequency Response Simulation Report"
};

function frequencyResponseChart(response: FrequencyResponseSummary): ReportChart {
  const curve = responseCurve(response);
  const amplitude = response.displacementAmplitudes[curve.peak]!;
  return {
    title: "Frequency response",
    curve,
    xLabel: "Frequency (Hz)",
    yLabel: `Displacement amplitude (${response.displacementUnits})`,
    peakLabel: `${formatResultMetric(amplitude, response.displacementUnits)} at ${formatFrequency(response.peakFrequencyHz)}`,
    caption: `Largest displacement amplitude anywhere on the part when every load varies as a sine wave at the same frequency${curve.logarithmic ? "; the vertical scale is logarithmic" : ""}.`
  };
}

function frequencyResponseTable(response: FrequencyResponseSummary): ReportAnalysisTable {
  return {
    title: "Response at natural frequencies",
    table: {
      headers: ["Natural frequency", "Displacement amplitude"],
      rows: responseAtModes(response).map(({ frequencyHz, amplitude }) => [
        formatFrequency(frequencyHz),
        amplitude === undefined ? "Outside the sweep" : formatResultMetric(amplitude, response.displacementUnits)
      ]),
      emptyMessage: "No natural frequency near the sweep."
    }
  };
}

/** Contact forces and yielding of a nonlinear static result, whose quantities are stored in N, mm and MPa. */
function nonlinearTables({ loadSteps, loadFraction, contacts, plasticity }: NonlinearSummary, unitSystem: UnitSystem): ReportAnalysisTable[] {
  const inUnits = ({ value, units }: { value: number; units: string }) => formatResultMetric(value, units);
  const tables: ReportAnalysisTable[] = [{
    title: "Nonlinear solution",
    table: {
      headers: ["Item", "Value"],
      rows: [
        ["Load carried", formatPercent(loadFraction)],
        ["Load steps", String(loadSteps)],
        ...(plasticity ? [
          ["Largest plastic strain", formatPlasticStrain(plasticity.maxPlasticStrain)],
          ["Yielded elements", `${plasticity.yieldedElements.toLocaleString()} of ${plasticity.elementCount.toLocaleString()}`]
        ] : [])
      ]
    }
  }];
  if (contacts?.length) {
    tables.push({
      title: "Contact",
      table: {
        headers: ["Pair", "Force", "Area touching", "Highest pressure", "Largest gap", "Sliding"],
        rows: contacts.map((contact) => [
          `${humanize(contact.source)} on ${humanize(contact.target)}`,
          inUnits(forceForUnits(Math.hypot(...contact.force), "N", unitSystem)),
          contact.totalArea > 0 ? formatPercent(contact.areaInContact / contact.totalArea) : MISSING,
          inUnits(stressForUnits(contact.maximumPressure, "MPa", unitSystem)),
          inUnits(lengthForUnits(contact.maximumGap, "mm", unitSystem)),
          contact.slidingFraction === undefined ? MISSING : formatPercent(contact.slidingFraction)
        ])
      }
    });
  }
  return tables;
}

function bucklingReportData(input: BuildReportDataInput, summary: BucklingResultSummary, fields: ResultField[], quality: ResultQuality): AnalysisReportData {
  const [first] = summary.modes;
  const { reference } = summary;
  const shown = fields.find((field) => field.id === input.captures.displacement?.fieldId) ?? fields.find((field) => field.type === "mode_shape");
  const shownMode = summary.modes.find((mode) => mode.modeIndex === shown?.modeIndex);
  const stressAtBuckling = first && reference.maxStress * first.loadFactor;
  return {
    title: "Linear Buckling Report",
    keyResults: [
      { label: "Lowest buckling load factor", value: first ? formatResultNumber(first.loadFactor) : MISSING },
      { label: "Load factor at yield", value: reference.yieldLoadFactor === undefined ? MISSING : formatResultNumber(reference.yieldLoadFactor) },
      { label: "Modes converged", value: `${summary.convergedModeCount} of ${summary.requestedModeCount}` }
    ],
    failureAssessment: conditionalAssessment(assessBuckling(summary), quality),
    figures: [
      figureData(shownMode ? `Buckling mode ${shownMode.modeIndex}, load factor ${formatResultNumber(shownMode.loadFactor)}` : "Buckling mode", "mode_shape", input.captures.displacement, fields, {
        note: "Colors show relative motion, scaled so the largest is 1. A buckling mode has no physical size or sign."
      })
    ],
    results: [
      { label: "Load factor", value: `Multiplies ${scaledLoads(input.study)} at the same time` },
      { label: "Max stress under the applied load", value: formatResultMetric(reference.maxStress, reference.maxStressUnits) },
      { label: "Max displacement under the applied load", value: formatResultMetric(reference.maxDisplacement, reference.maxDisplacementUnits) },
      ...(stressAtBuckling ? [{ label: "Max stress at the lowest buckling load", value: formatResultMetric(stressAtBuckling, reference.maxStressUnits) }] : []),
      { label: "Limitation", value: BUCKLING_LIMIT_NOTE }
    ],
    analysisTables: [{
      title: "Buckling modes",
      table: {
        headers: ["Mode", "Load factor", "Relative residual"],
        rows: summary.modes.map((mode) => [String(mode.modeIndex), formatResultNumber(mode.loadFactor), mode.scaledResidual.toExponential(1)]),
        emptyMessage: "No converged modes."
      }
    }],
    footerDisclaimer: `${FOOTER_DISCLAIMER} ${BUCKLING_LIMIT_NOTE}`
  };
}

function caseRow(input: BuildReportDataInput): ReportRow[] {
  const { study, variant } = input;
  const cases = study.type === "static_stress" || study.type === "dynamic_structural" ? study.loadCases ?? [] : [];
  if (!variant || (cases.length < 2 && variant.kind === "case")) return [];
  switch (variant.kind) {
    case "case": return [{ label: "Load case", value: variant.name }];
    case "combination": return [{ label: "Load combination", value: variant.name }];
    case "envelope": return [{ label: "Load cases", value: `${variant.name}: the highest value of any case at each point` }];
  }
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
    rows.push({ label: "Peak stress location (solver axes)", value: `X ${x}, Y ${y}, Z ${z} ${lengthForUnits(0, "mm", unitSystem).units}` });
  }
  return rows;
}

function modalReportData(input: BuildReportDataInput, summary: ModalResultSummary, fields: ResultField[], quality: ResultQuality): AnalysisReportData {
  const firstMode = summary.modes[0];
  const lastMode = summary.modes.at(-1);
  const precisionLimit = summary.diagnostics?.find((diagnostic) => diagnostic.id === "modal-precision-limit");
  const converged = `${summary.convergedModeCount} of ${summary.requestedModeCount} requested modes converged.`;
  const assessment: ConditionalAssessment = summary.convergedModeCount < summary.requestedModeCount
    ? { status: "warning", title: "Partial modal convergence", message: summary.warning ?? converged }
    : precisionLimit
      ? { status: "warning", title: "Modal precision limit", message: precisionLimit.message }
      : qualifiedAssessment("Requested modes converged", converged, quality);
  const shown = fields.find((field) => field.id === input.captures.displacement?.fieldId) ?? fields.find((field) => field.type === "mode_shape");
  const shownMode = summary.modes.find((mode) => mode.modeIndex === shown?.modeIndex);
  return {
    title: "Modal Analysis Report",
    keyResults: [
      { label: "First natural frequency", value: firstMode ? formatFrequency(firstMode.frequencyHz) : MISSING },
      { label: "Highest frequency found", value: lastMode ? formatFrequency(lastMode.frequencyHz) : MISSING },
      { label: "Modes converged", value: `${summary.convergedModeCount} of ${summary.requestedModeCount}` }
    ],
    failureAssessment: assessment,
    figures: [
      figureData(shownMode ? `Mode ${shownMode.modeIndex} shape, ${formatFrequency(shownMode.frequencyHz)}` : "Mode shape", "mode_shape", input.captures.displacement, fields, {
        note: "Colors show relative motion, scaled so the largest is 1. A mode shape has no physical size or sign."
      })
    ],
    results: [
      { label: "Modes converged", value: `${summary.convergedModeCount} of ${summary.requestedModeCount} requested` },
      { label: "Mode shape scaling", value: "Largest nodal motion = 1" }
    ],
    naturalFrequencies: {
      headers: ["Mode", "Natural frequency", "Relative residual"],
      rows: summary.modes.map((mode) => [String(mode.modeIndex), formatFrequency(mode.frequencyHz), mode.scaledResidual.toExponential(1)]),
      emptyMessage: "No converged modes."
    },
    ...(summary.massParticipation ? { massParticipation: massParticipationTable(summary, summary.massParticipation, input.unitSystem) } : {}),
    footerDisclaimer: `${FOOTER_DISCLAIMER} Mode-shape amplitude and phase are visualization-only.`
  };
}

function thermalReportData(input: BuildReportDataInput, summary: ThermalResultSummary, fields: ResultField[], quality: ResultQuality): AnalysisReportData {
  const boundary = boundaryHeatReadout(summary);
  const balance = { label: "Heat balance error", value: formatPercent(summary.energyBalanceRelativeError) };
  const imbalanced = quality.lines.some((line) => line.id === "equilibrium" && line.status === "concern");
  return {
    title: "Steady-State Thermal Simulation Report",
    keyResults: [
      { label: "Minimum temperature", value: formatResultMetric(summary.minTemperature, summary.temperatureUnits) },
      { label: "Maximum temperature", value: formatResultMetric(summary.maxTemperature, summary.temperatureUnits) },
      { label: "Maximum heat flux", value: formatResultMetric(summary.maxHeatFlux, summary.heatFluxUnits) },
      balance
    ],
    failureAssessment: imbalanced
      ? { status: "warning", title: "Heat balance does not close", message: `The heat in and out differ by ${balance.value}. Do not use these temperatures until the cause is found.` }
      : qualifiedAssessment("Steady temperatures solved", `Heat in and heat out differ by ${balance.value}.`, quality),
    figures: [
      figureData("Temperature", "temperature", input.captures.stress, fields, { undeformed: true }),
      figureData("Heat flux magnitude", "heat_flux", input.captures.displacement, fields, { undeformed: true, note: "Contours show nodal averages." })
    ],
    results: [
      { label: "Applied surface heat", value: formatResultMetric(summary.appliedHeat, summary.heatRateUnits) },
      { label: "Generated heat", value: formatResultMetric(summary.generatedHeat, summary.heatRateUnits) },
      { label: boundary.label, value: formatResultMetric(boundary.value, summary.heatRateUnits) },
      balance
    ]
  };
}

const ANSWER_STATUS: Partial<Record<AnswerKind, ConditionalAssessment["status"]>> = { yes: "pass", probably: "conditional", figures: "conditional", no: "fail" };

function answerAssessment({ kind, word, sentence, reasons }: Answer): ConditionalAssessment {
  return { status: ANSWER_STATUS[kind] ?? "warning", title: `${word}. ${sentence}`, message: reasons.join(" ") };
}

/** What was asked, what was found, and the places that stand between the two. */
function goalRows({ goal, isStartingGoal, goals, openPoints }: Answer, unitSystem: UnitSystem): ReportRow[] {
  return [
    { label: "Goal", value: `${goalText(goal, unitSystem) ?? "Nothing asked"}${isStartingGoal ? " (the starting goal)" : ""}` },
    ...goals.map(({ quantity, found, asked, state }) => ({
      label: `Against the goal: ${quantity === "movement" ? "movement" : `safety factor${openPoints.length ? ", open points left out" : ""}`}`,
      value: `${found}, asked ${quantity === "movement" ? "at most" : "at least"} ${asked}: ${state}`
    })),
    ...openPoints.map(({ note, acceptedReason }) => ({ label: acceptedReason ? "Accepted point" : "Open point", value: note }))
  ];
}

/** A verdict that stands only as far as the quality checks do. */
function qualifiedAssessment(title: string, message: string, quality: ResultQuality): ConditionalAssessment {
  switch (quality.status) {
    case "pass": return { status: "pass", title, message };
    case "check": return { status: "conditional", title, message: `${message} Still to check: ${openCheckNames(quality)}.` };
    case "concern": return { status: "warning", title: "Result not reliable yet", message: `${message} Resolve first: ${openCheckNames(quality)}.` };
  }
}

function resultQualityTable(quality: ResultQuality): ReportTable {
  return {
    headers: ["Check", "Value", "Status", "What it means"],
    rows: quality.lines.map((line) => [line.label, line.value, QUALITY_STATUS_LABEL[line.status], line.detail])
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
    { label: "Mesher warnings", value: warnings.length ? warnings.join("; ") : "None recorded" }
  ];
}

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
  return [{ label: "Elements checked", value: meshQualityElementLabel(quality) }, ...meshQualityReportRows(quality)];
}

function solverRows(input: BuildReportDataInput, summary: ResultSummary): ReportRow[] {
  const { study } = input;
  const { provenance, solveRecord } = summary;
  const solveMs = solveRecord?.solveMs ?? input.runTiming?.elapsedMs;
  const equations = solveRecord?.equations;
  const rows: ReportRow[] = [
    { label: "Analysis type", value: sentenceCase(STUDY_TYPES[study.type].fullLabel) },
    { label: "Assumptions", value: analysisAssumptions(study.type, summary) },
    { label: "Solver", value: [formatResultProvenanceLabel(provenance), solverVersion(summary)].filter((part) => part !== MISSING).join(", version ") },
    { label: "Solver method", value: solverMethodLabel(solverMethodForResult(summary, study)) },
    ...(solveRecord?.solvedAt ? [{ label: "Solved on", value: localIsoDateTime(new Date(solveRecord.solvedAt)) }] : []),
    { label: "Solve time", value: solveMs !== undefined && Number.isFinite(solveMs) ? formatDuration(solveMs) : "Not recorded" }
  ];
  if (equations?.residual !== undefined) {
    rows.push({ label: equations.residualKind === "backward_error" ? "Backward error" : "Relative residual", value: equations.residual.toExponential(1) });
  }
  if (isStructuralResultSummary(summary) && study.type === "dynamic_structural") {
    const settings = { ...study.solverSettings, ...summary.transient };
    rows.push(
      { label: "Load profile", value: loadProfileLabel(provenance?.loadProfile ?? study.solverSettings.loadProfile) },
      { label: "Time step", value: formatSeconds(settings.timeStep) },
      { label: "End time", value: formatSeconds(settings.endTime) },
      { label: "Output interval", value: formatSeconds(settings.outputInterval) },
      { label: "Damping ratio", value: String(settings.dampingRatio) }
    );
    if (solveRecord?.fundamentalFrequencyHz) rows.push({ label: "First natural frequency", value: formatFrequency(solveRecord.fundamentalFrequencyHz) });
  }
  const response = isStructuralResultSummary(summary) ? summary.frequencyResponse : undefined;
  if (response) {
    rows.push(
      { label: "Frequency range", value: `${formatResultNumber(response.minimumHz)} to ${formatFrequency(response.maximumHz)}` },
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
    case "steady_state_thermal": return "Settled temperatures, constant conductivity, no radiation, no heat through faces without a thermal boundary";
  }
}

// Mirrors the results panel's Reverse Check gating: only report a load
// capacity when the reaction force is trustworthy and units are intact.
function loadCapacityRows(input: BuildReportDataInput, summary: StructuralResultSummary, fields: ResultField[]): ReportRow[] {
  const { answer, displayModel, study } = input;
  if (hasMissingUnits(summary, fields) || !displayModel) return [];
  const multiplier = loadMultiplier({ summary, displayModel, fields, study, answer });
  if (multiplier === null) return [];
  const limit = answer ? "to the goal" : `to FoS 1.0, ${(input.safetyFactorBasis ?? YIELD_SAFETY_FACTOR_BASIS).shortLabel}`;
  // The goal is held against the worst case, whose load is not always the shown one.
  const isShownLoad = reactionIsAppliedLoad(summary) && !answer?.cases.length;
  return [
    { label: `Load multiplier ${limit}`, value: `${formatResultNumber(multiplier)}x ${scaledLoads(study)}` },
    ...(isShownLoad ? [
      { label: "Current applied load", value: formatResultMetric(summary.reactionForce, summary.reactionForceUnits) },
      { label: "Applied load at that multiplier", value: formatResultMetric(roundedEstimate(multiplier * summary.reactionForce), summary.reactionForceUnits) }
    ] : [])
  ];
}

/** A scaled estimate carries no more than three meaningful digits. */
function roundedEstimate(value: number): number {
  return Number(value.toPrecision(3));
}

function transientRows(summary: StructuralResultSummary): ReportRow[] {
  const transient = summary.transient;
  if (!transient) return [];
  return [
    { label: "Frames", value: String(transient.frameCount) },
    // Already converted with maxDisplacementUnits by resultSummaryForUnits (it has no unit of its own).
    { label: "Peak displacement", value: `${formatResultMetric(transient.peakDisplacement, summary.maxDisplacementUnits)} at ${formatSeconds(transient.peakDisplacementTimeSeconds)}` }
  ];
}

function figureData(
  title: string,
  type: ResultMode,
  capture: CapturedResultView | undefined,
  fields: ResultField[],
  options: { caseName?: string; undeformed?: boolean; note?: string } = {}
): ReportFigure {
  const field = fieldForReport(fields, type, capture);
  const frameCaption = capture?.selection === "peak" && capture.frameIndex !== undefined
    ? `Automatically selected peak ${lowerFirst(title)} frame (${framePositionLabel(fields, capture.frameIndex)}${capture.timeSeconds === undefined ? "" : `, ${capture.timeSeconds.toFixed(4)} s`}).`
    : "";
  const scale = capture?.view?.colorScale;
  const limitName = capture?.view?.limitName;
  return {
    title,
    ...(capture?.png ? { png: capture.png } : {}),
    unavailableLabel: "The 3D view did not provide this image.",
    legend: legendData(type, field, scale, limitName),
    caption: [
      `${title}${field?.units ? ` (${field.units})` : ""}${options.caseName ? ` for ${options.caseName}` : ""}.`,
      frameCaption,
      options.undeformed ? "Undeformed geometry." : capture ? deformationCaption(capture) : "",
      field && scale ? outOfRangeCaption(field, scale, limitName) : "",
      options.note ?? ""
    ].filter(Boolean).join(" ")
  };
}

const LEGEND_STEPS = 32;

function legendData(type: ResultMode, field: ResultField | undefined, scale: ResolvedResultColorScale | undefined, limitName: string | undefined): ReportLegend {
  if (!field) return { min: MISSING, max: MISSING, colors: [] };
  const range = scale ?? { type, min: field.min, max: field.max, bands: "continuous" as const };
  const steps = range.bands === "bands8" ? 8 : LEGEND_STEPS;
  return {
    min: legendValueWithUnits(range.min, field.units),
    max: legendValueWithUnits(range.max, field.units),
    ...(limitName ? { maxName: limitName } : scale?.markOutOfRange ? {} : { minName: "Min", maxName: "Max" }),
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
  // The legend sits in a narrow margin; a tiny minimum would run off the page as a plain decimal.
  const formatted = value !== 0 && Math.abs(value) < 1e-3 ? value.toExponential(1) : formatResultValue(value);
  return hasResultUnit(units) ? `${formatted} ${units}` : formatted;
}

/** How the shape in the image was drawn, from the settings recorded with it. */
function deformationCaption({ view }: CapturedResultView): string {
  if (!view) return "";
  if (!view.showDeformed) return "Undeformed shape.";
  if (!view.deformation) return "Deformed shape (display only).";
  return view.deformation.kind === "mode_shape"
    ? `Mode shape, ×${formatDeformationFactor(view.deformation.factor)} visual emphasis (display only).`
    : deformedShapeCaption(view.deformation.factor);
}

function deformedShapeCaption(factor: number): string {
  if (factor === 1) return "Deformed shape at true scale.";
  return `Deformed shape, ×${formatDeformationFactor(factor)} ${factor > 1 ? "exaggeration" : "reduction"} (display only).`;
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
  return ordinal >= 0 ? `frame ${ordinal + 1} of ${frameIndexes.length}` : `solver frame ${frameIndex}`;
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
    isStructuralResultSummary(summary) ? summary.frequencyResponse?.warning ?? summary.nonlinear?.warning : undefined,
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

function hasMissingUnits(summary: StructuralResultSummary, fields: ResultField[]): boolean {
  return !hasResultUnit(summary.maxStressUnits) || !hasResultUnit(summary.maxDisplacementUnits) || !hasResultUnit(summary.reactionForceUnits) || fields.some((field) => !hasResultUnit(field.units));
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

function massParticipationTable(summary: ModalResultSummary, participation: ModalMassParticipation, unitSystem: UnitSystem): ReportTable {
  const units = participation.massUnits;
  const frequencyByMode = new Map(summary.modes.map((mode) => [mode.modeIndex, mode.frequencyHz]));
  const directionCells = (masses: readonly number[], ratios: readonly number[]) =>
    MODAL_DIRECTIONS.flatMap((_direction, index) => [formatModalMass(masses[index]!, units, unitSystem), formatMassPercent(ratios[index]!)]);
  const cumulativeRatio = cumulativeParticipation(participation);
  const cumulativeMass = cumulativeRatio.map((ratio) => ratio * participation.totalMass);
  const frequency = (modeIndex: number) => {
    const value = frequencyByMode.get(modeIndex);
    return value === undefined ? MISSING : `${Number(value.toPrecision(6))} Hz`;
  };
  return {
    headers: ["Mode", "Frequency", ...MODAL_DIRECTIONS.flatMap((direction) => [`${direction} mass`, `${direction} %`])],
    rows: [
      ...participation.modes.map((mode) => [String(mode.modeIndex), frequency(mode.modeIndex), ...directionCells(mode.effectiveMass, mode.effectiveMassRatio)]),
      ["Cumulative", "", ...directionCells(cumulativeMass, cumulativeRatio)]
    ],
    emptyMessage: "No converged modes.",
    footnote: [
      `Effective mass per global direction as a percent of the total model mass ${formatModalMass(participation.totalMass, units, unitSystem)}, from the lumped mass matrix used by the eigen solve.`,
      `Mass at supported DOFs does not participate: the sum over all modes reaches the unconstrained mass X / Y / Z ${formatModalMassTriple(participation.unconstrainedMass, units, unitSystem)}.`,
      participation.computedOnProjectedModel ? PROJECTED_PARTICIPATION_NOTE : ""
    ].filter(Boolean).join(" ")
  };
}

/** The convergence ladder that covers the solved case, or else its newest one, with what it shows. Null when none has run, and for a combination or envelope, which no ladder covers. */
function meshConvergenceTable({ project, study, displayModel, variant, unitSystem, answer, resultSummary }: BuildReportDataInput): ReportTable | null {
  if (study.type !== "static_stress") return null;
  const caseId = solvedLoadCaseId(study, variant);
  const found = caseId === undefined ? null : convergenceRecordForCase({ project, study, caseId, displayModel });
  if (!found) return null;
  const { record, current } = found;
  const { displacement, peak_stress: stress } = analyzeConvergence(record);
  const estimates = [displacement, stress].flatMap((analysis) => {
    const estimate = statedEstimate(analysis);
    return estimate === undefined ? [] : [`${analysis.label} is heading to ${formatConvergenceValue(analysis, estimate, unitSystem)}.`];
  });
  // Four digits: the meshes often differ by less than a readout elsewhere would show.
  const value = (stored: number | undefined, units: string | undefined, convert: typeof lengthForUnits) => {
    if (stored === undefined || units === undefined) return MISSING;
    const converted = convert(stored, units, unitSystem);
    return `${Number(converted.value.toPrecision(4))} ${converted.units}`;
  };
  // The answer goes on from a run that is finer than the check, and by the stress outside what it leaves out.
  const run = current && isStructuralResultSummary(resultSummary) ? runAsFinerMesh(record, resultSummary) : undefined;
  const openPoints = current ? answer?.openPoints ?? [] : [];
  const judgedStress = ({ regions = {} }: MeshConvergenceRung) => STRESS_REGIONS.filter((region) => openPoints.every(({ id }) => id !== region)).map((region) => regions[region]).reduce(moreLoaded, undefined)?.stress;
  const leftOut = record.rungs.some(({ regions }) => regions) ? leftOutText(openPoints) : "";
  return {
    headers: ["Mesh", "Elements", "DOFs", displacement.label, stress.label, ...(leftOut ? [`Stress away from ${leftOut}`] : []), "Status"],
    rows: [...record.rungs, ...(run ? [run] : [])].map((rung) => [
      rung === run ? "This run" : humanize(rung.requestedPreset),
      rung.actualElementCount?.toLocaleString() ?? MISSING,
      rung.totalDofs?.toLocaleString() ?? MISSING,
      value(rung.maxDisplacement ?? rung.probeDisplacement, rung.displacementUnits, lengthForUnits),
      value(rung.rawElementPeakVonMises, rung.stressUnits, stressForUnits),
      ...(leftOut ? [value(judgedStress(rung), rung.stressUnits, stressForUnits)] : []),
      rung.status === "complete" ? "Solved" : `${humanize(rung.status)}${rung.skipReason ? `: ${rung.skipReason}` : ""}`
    ]),
    footnote: [
      current ? answer?.meshes?.detail : "This check was made for another setup or by an earlier version, so it does not cover this result.",
      ...estimates,
      estimates.length ? EXTRAPOLATION_NOTE : ""
    ].filter(Boolean).join(" ")
  };
}

function formatFrequency(frequencyHz: number): string {
  return `${Number(frequencyHz.toPrecision(6)).toLocaleString()} Hz`;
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

/** "Steady-State Thermal" as running text: "Steady-state thermal". */
function sentenceCase(value: string): string {
  return capitalize(value.toLowerCase());
}
