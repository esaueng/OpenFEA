import { isBucklingResultSummary, isModalResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultSummary, Study } from "@openfea/schema";
import { formatPercent } from "../meshConvergenceAnalysis";
import { formatSolveTimeRange, solveTimeEstimateForStudy } from "../lib/runTimeEstimate";
import { assessBuckling, assessStructuralResult } from "../resultAssessment";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality, conditionalAssessment } from "../resultQuality";
import type { ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { capitalize, lowerFirst } from "../textCase";
import { formatResultMetric, formatResultNumber, type UnitSystem } from "../unitDisplay";
import { outdatedSentence, type Answer, type AnswerKind } from "./answer";
import type { StripAction } from "./answerActions";
import { firstMissing, goalText, type OutlineRow } from "./outline";
import { studyById } from "./projectDocument";
import type { ResultSession } from "./resultSession";
import type { StepId } from "./steps";
import type { MeshState, RunState, StudyFailure } from "./workspaceState";

export type StripSign = "met" | "probable" | "undecided" | "missed" | "problem" | "missing" | "outdated";

/** What the answer strip says. */
export interface Strip {
  sign?: StripSign;
  /** Stands in front of the sentence. Absent where the sentence speaks for itself. */
  word?: string;
  sentence?: string;
  reason?: string;
  /** How far the work is. It changes too often to be read out. */
  progress?: { text: string; share?: number };
  actions: StripAction[];
}

export interface StripInput {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  rows: readonly OutlineRow[];
  /** What still blocks a run, in the words of the readiness list. */
  missing: readonly string[];
  run: Pick<RunState, "active" | "progress" | "phase" | "timing" | "failure">;
  mesh: MeshState;
  session: ResultSession | null;
  /** The shown summary in the project's units and on the study's safety factor basis. */
  summary: ResultSummary | null;
  basis: ResolvedSafetyFactorBasis;
  answer: Answer | null;
}

const SIGNS: Partial<Record<AnswerKind, StripSign>> = { yes: "met", probably: "probable", undecided: "undecided", no: "missed", outdated: "outdated" };

const STOP: StripAction[] = [{ id: "stop" }];

/** The one line about the open study: what is going on, what is missing, or what the last run says. */
export function answerStrip(input: StripInput): Strip {
  const { session, missing } = input;
  const beforeAnswer = workInProgress(input) ?? failureStrip(input);
  if (beforeAnswer) return beforeAnswer;
  // Results that are not read yet say nothing any more once the study has changed.
  if (session && !session.data && !session.outdatedBy) {
    return session.readError === undefined
      ? { sentence: "Opening the stored results.", actions: [] }
      : { sign: "problem", word: "The stored results could not be opened", reason: session.readError, actions: [{ id: "run_again" }] };
  }
  const isShown = Boolean(session?.data);
  if (missing.length && (!isShown || session?.outdatedBy)) return missingStrip(input, isShown);
  if (!isShown) return readyStrip(input);
  return resultStatement(input);
}

/** What the shown result says. The strip, the report and the offline viewer all state it from here. */
export function resultStatement(input: Omit<StripInput, "rows" | "missing" | "run" | "mesh">): Strip {
  if (!input.answer) return analysisStatement(input);
  const { kind, word, sentence, reasons, next } = input.answer;
  return { sign: SIGNS[kind], word: kind === "figures" ? undefined : word, sentence, reason: reasons[0], actions: next };
}

/** Word and sentence in one line, where the two do not stand apart. */
export const statementText = ({ word, sentence }: Pick<Strip, "word" | "sentence">) => [word && `${word}.`, sentence].filter(Boolean).join(" ");

function workInProgress({ project, study, run, mesh }: StripInput): Strip | null {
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
  if (mesh.convergence) return { word: "Checking with finer meshes", sentence: `${elsewhere}${mesh.convergence.progress}`, reason: "One load case is solved on a coarse, a medium and a fine mesh. The results stay as they are.", actions: STOP };
  if (mesh.active) {
    const { message, phaseIndex, phaseCount } = mesh.active.progress;
    return { word: "Meshing", sentence: `${elsewhere}${phaseText(message)}`, progress: { text: `Step ${phaseIndex + 1} of ${phaseCount}`, share: (phaseIndex + 1) / phaseCount }, actions: STOP };
  }
  return null;
}

function failureStrip({ study, run, mesh }: StripInput): Strip | null {
  const ofStudy = (failure: StudyFailure | null) => (failure?.studyId === study.id ? failure : null);
  const meshFailure = ofStudy(mesh.failure);
  if (meshFailure) return { sign: "problem", word: "Meshing failed", reason: meshFailure.message, actions: [{ id: "go_to", step: "mesh" }, { id: "run" }] };
  const runFailure = ofStudy(run.failure);
  if (!runFailure) return null;
  const { message, step } = runFailure;
  return { sign: "problem", word: "The run failed", reason: message, actions: [...(step ? [{ id: "go_to" as const, step }] : []), { id: "run_again" }] };
}

function missingStrip({ rows, study, missing }: StripInput, isShown: boolean): Strip {
  const first = firstMissing(rows, study);
  return {
    sign: "missing",
    word: "Not ready to run",
    sentence: first ? `${capitalize(first.phrase)}.` : `${missing.join(", ")}.`,
    reason: [first?.problem, first && first.others > 0 ? `${first.others} more to complete.` : "", isShown ? "The part still shows the last run." : ""].filter(Boolean).join(" "),
    actions: first ? [{ id: "go_to", step: first.step }] : []
  };
}

function readyStrip({ study, displayModel, project, answer }: StripInput): Strip {
  const nodes = study.meshSettings.summary?.nodes;
  const estimate = solveTimeEstimateForStudy(study, displayModel);
  return {
    word: "Ready to run",
    sentence: nodes && estimate ? `${nodes.toLocaleString()} nodes, ${formatSolveTimeRange(estimate)}.` : "The mesh is made first.",
    reason: answer ? goalReason(answer, project.unitSystem) : undefined,
    actions: [{ id: "run" }]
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
