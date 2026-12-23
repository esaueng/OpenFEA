import { isBucklingResultSummary, isModalResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultSummary, Study } from "@openfea/schema";
import { resolveMaterial } from "@openfea/materials";
import { solvedColumns } from "@openfea/study-core";
import { convergenceRecordForCase } from "../meshConvergence";
import { formatPercent } from "../meshConvergenceAnalysis";
import { formatSolveTimeRange, solveTimeEstimateForStudy } from "../lib/runTimeEstimate";
import { assessBuckling, assessStructuralResult } from "../resultAssessment";
import { dimensionValuesForDisplayModel, sizeLabel, unusualSizeWarning } from "../modelDimensions";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality, conditionalAssessment } from "../resultQuality";
import type { ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { lowerFirst } from "../textCase";
import { formatResultMetric, formatResultNumber, type UnitSystem } from "../unitDisplay";
import { outdatedSentence, type Answer, type AnswerKind } from "./answer";
import type { StripAction } from "./answerActions";
import type { Gap } from "./gaps";
import { goalText } from "./outline";
import { USUAL_MATERIALS } from "./materialCommands";
import { studyById } from "./projectDocument";
import type { ResultSession } from "./resultSession";
import type { StepId } from "./steps";
import type { ImportState, MeshState, RunState, SetupState, StudyFailure } from "./workspaceState";

export type StripSign = "met" | "probable" | "undecided" | "missed" | "problem" | "outdated" | "question";

/** What the answer strip says. */
export interface Strip {
  sign?: StripSign;
  /** Stands in front of the sentence. Absent where the sentence speaks for itself. */
  word?: string;
  sentence?: string;
  reason?: string;
  /** How far the work is. It changes too often to be read out. */
  progress?: { text: string; share?: number };
  /** The first is the main one. A question shows them all, anything else the first two. */
  actions: StripAction[];
  /** All that keeps the study from running, beside the question about the first. */
  gaps?: readonly Gap[];
}

export interface StripInput {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  gaps: readonly Gap[];
  sizeQuestion: ImportState["sizeQuestion"];
  setup: SetupState;
  /** Whose supports and loads this study could use. */
  takeOver: Study | null;
  run: Pick<RunState, "active" | "progress" | "phase" | "timing" | "failure">;
  mesh: MeshState;
  session: ResultSession | null;
  /** The shown summary in the project's units and on the study's safety factor basis. */
  summary: ResultSummary | null;
  basis: ResolvedSafetyFactorBasis;
  answer: Answer | null;
  /** Whether the part shows its result, and not only itself. */
  isOnResult: boolean;
}

const SIGNS: Partial<Record<AnswerKind, StripSign>> = { yes: "met", probably: "probable", undecided: "undecided", no: "missed", outdated: "outdated" };

const STOP: StripAction[] = [{ id: "stop" }];

/** The one line about the open study: what is going on, what is missing, or what the last run says. */
export function answerStrip(input: StripInput): Strip {
  const { session, gaps } = input;
  const beforeAnswer = workInProgress(input) ?? failureStrip(input) ?? sizeStrip(input);
  if (beforeAnswer) return beforeAnswer;
  // Results that are not read yet say nothing any more once the study has changed.
  if (session && !session.data && !session.outdatedBy) {
    return session.readError === undefined
      ? { sentence: "Opening the stored results.", actions: [] }
      : { sign: "problem", word: "The stored results could not be opened", reason: session.readError, actions: [{ id: "run_again" }] };
  }
  const isShown = Boolean(session?.data);
  if (gaps.length && (!isShown || session?.outdatedBy)) return gapStrip(input, isShown);
  if (!isShown) return readyStrip(input);
  const statement = resultStatement(input);
  return session?.outdatedBy && !input.isOnResult ? { ...statement, sentence: session.outdatedBy } : statement;
}

/** What the shown result says. The strip, the report and the offline viewer all state it from here. */
export function resultStatement(input: Pick<StripInput, "project" | "study" | "displayModel" | "session" | "summary" | "basis" | "answer">): Strip {
  if (!input.answer) return analysisStatement(input);
  const { kind, word, sentence, reasons, next } = input.answer;
  return { sign: SIGNS[kind], word: kind === "figures" ? undefined : word, sentence, reason: reasons[0], actions: next };
}

/** Word and sentence in one line, where the two do not stand apart. */
export const statementText = ({ word, sentence }: Pick<Strip, "word" | "sentence">) => [word && `${word}.`, sentence].filter(Boolean).join(" ");

function workInProgress({ project, study, displayModel, run, mesh }: StripInput): Strip | null {
  const { studyId } = run.active ?? mesh.convergence ?? mesh.active ?? {};
  const elsewhere = studyId === undefined || studyId === study.id ? "" : `${studyById(project, studyId)?.name}: `;
  if (run.active) {
    const percent = Math.max(0, Math.min(100, Math.round(run.progress)));
    return {
      word: "Running",
      sentence: `${elsewhere}${phaseText(run.phase)}`,
      progress: { text: [`${percent}%`, remainingTime(run.timing?.estimatedRemainingMs)].filter(Boolean).join(", "), share: percent / 100 },
      actions: STOP
    };
  }
  if (mesh.convergence) return { word: "Checking with finer meshes", sentence: `${elsewhere}${mesh.convergence.progress}`, reason: checkedCaseText(project, displayModel, mesh.convergence), actions: STOP };
  if (mesh.active) {
    const { message, phaseIndex, phaseCount } = mesh.active.progress;
    return { word: "Meshing", sentence: `${elsewhere}${phaseText(message)}`, progress: { text: `Step ${phaseIndex + 1} of ${phaseCount}`, share: (phaseIndex + 1) / phaseCount }, actions: STOP };
  }
  return null;
}

/** Which load case is checked, and how many the check leaves open. */
function checkedCaseText(project: Project, displayModel: DisplayModel, { studyId, caseId }: NonNullable<MeshState["convergence"]>): string {
  const study = studyById(project, studyId);
  const columns = study?.type === "static_stress" ? solvedColumns(study) : [];
  const checked = columns.length > 1 ? columns.find(({ id }) => id === caseId) : undefined;
  const open = checked && study?.type === "static_stress" ? columns.filter(({ id }) => id !== caseId && !convergenceRecordForCase({ project, study, caseId: id, displayModel })?.current).length : 0;
  return [
    `${checked?.name ?? "The part"} is solved on a coarse, a medium and a fine mesh. The results stay as they are.`,
    ...(open ? [open > 1 ? `${open} more load cases are not checked yet.` : "1 more load case is not checked yet."] : [])
  ].join(" ");
}

function failureStrip({ study, run, mesh, gaps }: StripInput): Strip | null {
  const ofStudy = (failure: StudyFailure | null) => (failure?.studyId === study.id ? failure : null);
  const meshFailure = ofStudy(mesh.failure);
  if (meshFailure) return { sign: "problem", word: "Meshing failed", reason: meshFailure.message, actions: [{ id: "go_to", step: "mesh" }, { id: "run" }] };
  const runFailure = ofStudy(run.failure);
  // What is free to move and how is worth more than the words of the solver.
  if (!runFailure || (runFailure.isFreeToMove && gaps.length)) return null;
  const { message, step } = runFailure;
  return { sign: "problem", word: "The run failed", reason: message, actions: [...(step ? [{ id: "go_to" as const, step }] : []), { id: "run_again" }] };
}

function sizeStrip({ sizeQuestion, displayModel, project }: StripInput): Strip | null {
  const dimensions = sizeQuestion && dimensionValuesForDisplayModel(displayModel);
  if (!dimensions) return null;
  if (sizeQuestion === "wrong") {
    return { sign: "question", sentence: "Export the part again in the right unit, then replace it here.", reason: "The file is used as it is, so its size cannot be changed here.", actions: [{ id: "go_to", step: "model" }, { id: "size_is_right", label: "The size is right" }] };
  }
  return {
    sign: "question",
    // The size stays in one piece where the line breaks.
    sentence: `Is this its real size? ${sizeLabel(dimensions, project.unitSystem).replaceAll(" ", "\u00a0")}`,
    reason: unusualSizeWarning(dimensions, project.unitSystem) ?? "A file drawn in inches and read as millimeters comes out 25 times too small.",
    actions: [{ id: "size_is_right", label: "Yes" }, { id: "size_is_wrong" }]
  };
}

function gapStrip(input: StripInput, isShown: boolean): Strip {
  const { gaps } = input;
  const { question, detail } = gaps[0]!;
  return { sign: "question", sentence: question, reason: isShown && input.isOnResult ? `${detail} The part still shows the last run.` : detail, actions: closingActions(gaps[0]!, input), gaps };
}

function closingActions(gap: Gap, { study, project, takeOver, setup }: StripInput): StripAction[] {
  const { missing } = gap;
  if (missing === "material") return materialActions(study, project);
  if (takeOver && (missing === "support" || missing === "load")) return [{ id: "take_over", study: takeOver }, closingAction(gap, setup)];
  return [closingAction(gap, setup)];
}

/** Another study of the part may know what it is made of. */
function materialActions(study: Study, { studies, customMaterials }: Project): StripAction[] {
  const source = study.materialAssignments.length ? undefined : studies.find(({ materialAssignments }) => materialAssignments.length);
  const [first, ...others] = new Set(source?.materialAssignments.map(({ materialId }) => materialId));
  const usual = USUAL_MATERIALS.filter((materialId) => others.length || materialId !== first);
  return [
    ...(source ? [{ id: "take_material" as const, study: source, label: `${others.length ? "Materials" : `${resolveMaterial(first!, customMaterials).name},`} as in ${source.name}` }] : []),
    ...usual.map((materialId) => ({ id: "give_material" as const, materialId })),
    { id: "all_materials" }
  ];
}

/** The one click that closes a gap, or leads to where it is closed. */
export function closingAction({ missing, entry, caseId, step }: Gap, { findings }: Pick<SetupState, "findings">): StripAction {
  const hold = missing === "hold" && findings?.movement?.hold;
  if (hold) return { id: "hold_too", does: hold.does };
  if (caseId !== undefined) return { id: "show_case", caseId };
  return entry ? { id: "open_entry", entry, lacksFace: missing === "face" } : { id: "go_to", step };
}

function readyStrip({ study, displayModel, project, answer, setup: { isChecking, findings } }: StripInput): Strip {
  const actions: StripAction[] = [{ id: "run" }];
  if (isChecking) return { sentence: "Checking what holds the part.", actions };
  const nodes = study.meshSettings.summary?.nodes;
  const estimate = solveTimeEstimateForStudy(study, displayModel);
  const movement = findings?.movement;
  return {
    word: "Ready to run",
    sentence: nodes && estimate ? `${nodes.toLocaleString()} nodes, ${formatSolveTimeRange(estimate)}.` : "The mesh is made first.",
    reason: movement ? `${movement.title} ${movement.detail}` : answer ? goalReason(answer, project.unitSystem) : undefined,
    actions
  };
}

function goalReason({ goal, isStartingGoal }: Answer, unitSystem: UnitSystem): string {
  const asked = goalText(goal, unitSystem);
  if (!asked) return "Nothing is asked of the part, so the results give figures only.";
  return `Goal: ${lowerFirst(asked)}${isStartingGoal ? ", until you set your own" : ""}.`;
}

/** What the analyses without a goal say. */
function analysisStatement(input: Parameters<typeof resultStatement>[0]): Strip {
  const { summary, session } = input;
  if (session?.outdatedBy) return { sign: "outdated", word: "Outdated", sentence: outdatedSentence(session.outdatedBy), actions: [{ id: "run_again" }] };
  if (!summary) return { sentence: "This result has no figures.", actions: [{ id: "run_again" }] };
  const { variantRefs = [], activeVariantId } = session?.data ?? {};
  const variant = variantRefs.length > 1 ? variantRefs.find(({ id }) => id === activeVariantId) : undefined;
  const chip = resultTierChip(summary.provenance);
  const { title, message } = analysisAnswer(input, summary);
  return {
    word: chip.tone === "computed" ? undefined : chip.label,
    sentence: `${variant ? `${variant.name}: ` : ""}${title}.`,
    reason: message,
    actions: chip.tone === "approximation" ? [{ id: "run" }] : [{ id: "report" }, { id: "use_finer_mesh" }]
  };
}

function analysisAnswer({ project, study, displayModel, basis }: Parameters<typeof resultStatement>[0], summary: ResultSummary): { title: string; message: string } {
  if (isModalResultSummary(summary)) {
    const { modes: [first], convergedModeCount, requestedModeCount } = summary;
    return { title: first ? `First natural frequency ${formatResultMetric(first.frequencyHz, "Hz")}` : "No natural frequency found", message: `${convergedModeCount} of ${requestedModeCount} requested modes converged.` };
  }
  if (isThermalResultSummary(summary)) {
    const { minTemperature, maxTemperature, temperatureUnits, maxHeatFlux, heatFluxUnits, energyBalanceRelativeError } = summary;
    return {
      title: `Temperature from ${formatResultMetric(minTemperature, temperatureUnits)} to ${formatResultMetric(maxTemperature, temperatureUnits)}`,
      message: `Heat flux up to ${formatResultMetric(maxHeatFlux, heatFluxUnits)}. Heat in and heat out differ by ${formatPercent(energyBalanceRelativeError)}.`
    };
  }
  const quality = assessResultQuality({ summary, study, displayModel, unitSystem: project.unitSystem });
  if (isBucklingResultSummary(summary)) return conditionalAssessment(assessBuckling(summary), quality);
  const { title } = conditionalAssessment(assessStructuralResult(summary, basis.strength), quality);
  const { maxStress, maxStressUnits, maxDisplacement, maxDisplacementUnits, safetyFactor } = summary;
  const figures = [`Stress up to ${formatResultMetric(maxStress, maxStressUnits)}`, `movement up to ${formatResultMetric(maxDisplacement, maxDisplacementUnits)}`, ...(safetyFactor > 0 ? [`safety factor ${formatResultNumber(safetyFactor)}`] : [])];
  return { title, message: `${figures.join(", ")}.` };
}

/**
 * The phase alone, without iteration counts, attempts, "n / m" counters or the
 * time left, so that a screen reader hears each phase once.
 */
export function phaseText(message: string): string {
  const phase = message
    .replace(/\s*(?:About .* remaining|Almost done)\.?$/u, "")
    .replace(/\s*\([^)]*\)/gu, "")
    .replace(/\s+\d[\d,]*(?:\.\d+)?\s*\/\s*\d[\d,]*(?:\.\d+)?/gu, "")
    .replace(/\s+\./gu, ".")
    .trim();
  return phase || "Starting simulation.";
}

function remainingTime(remainingMs: number | undefined): string {
  if (remainingMs === undefined || !Number.isFinite(remainingMs)) return "";
  if (remainingMs <= 1500) return "almost done";
  const seconds = Math.round(remainingMs / 1000);
  return `about ${seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`} left`;
}
