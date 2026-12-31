import type { DisplayModel, Project, Study } from "@openfea/schema";
import { resolveMaterial } from "@openfea/materials";
import { convergenceRecordForCase } from "../meshConvergence";
import { formatSolveTimeRange, solveTimeEstimateForStudy } from "../lib/runTimeEstimate";
import { dimensionValuesForDisplayModel, sizeLabel, unusualSizeWarning } from "../modelDimensions";
import { lowerFirst } from "../textCase";
import type { UnitSystem } from "../unitDisplay";
import { outdatedSentence, type AnswerKind } from "./answer";
import type { AnswerButton, StripAction } from "./answerActions";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import type { Gap } from "./gaps";
import { liveStrip, type LiveStripInput } from "./liveAnswer";
import { goalOf, goalText, isStartingGoal } from "./goals";
import { USUAL_MATERIALS } from "./materialCommands";
import { checkStepText, withCheck } from "./checkSteps";
import { checkableCases } from "./meshCheck";
import { studyById } from "./projectDocument";
import type { ResultSession } from "./resultSession";
import type { CheckState, ImportState, MeshState, RunState, SetupState, StudyFailure, WorkspaceState } from "./workspaceState";

export type StripSign = "met" | "probable" | "undecided" | "missed" | "problem" | "outdated" | "question" | "holding" | "before";

/** What the answer strip says. */
export interface Strip {
  sign?: StripSign;
  /** Stands in front of the sentence. Absent where the sentence speaks for itself. */
  word?: string;
  sentence?: string;
  reason?: string;
  /** The sentence in a few words, for the card over the part. */
  brief?: string;
  /** The figures behind it, each with its name. */
  figures?: readonly { name: string; value: string }[];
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
  run: Pick<RunState, "active" | "progress" | "phase" | "timing" | "failure" | "stoppedStudyId">;
  mesh: MeshState;
  check?: CheckState | null;
  session: ResultSession | null;
  answer: StudyAnswer | null;
  /** While the rule for this result is not there yet. */
  awaitedRule: WorkspaceState["answerRule"] | null;
  /** What can be said while a load is not the one of the last run. */
  live?: Omit<LiveStripInput, "study" | "unitSystem" | "runs"> | null;
  /** Whether the part shows its result, and not only itself. */
  isOnResult: boolean;
}

const SIGNS: Partial<Record<AnswerKind, StripSign>> = { yes: "met", probably: "probable", undecided: "undecided", no: "missed", outdated: "outdated" };

const STOP: StripAction[] = [{ id: "stop" }];

/** The one line about the open study: what is going on, what is missing, or what the last run says. */
export function answerStrip(input: StripInput): Strip {
  const { session, gaps, study, run, awaitedRule } = input;
  const beforeAnswer = workInProgress(input) ?? failureStrip(input) ?? sizeStrip(input);
  if (beforeAnswer) return beforeAnswer;
  // Results that are not read yet say nothing any more once the study has changed.
  if (session && !session.data && !session.outdatedBy) {
    return session.readError === undefined
      ? OPENING
      : { sign: "problem", word: "The stored results could not be opened", reason: session.readError, actions: [{ id: "run_again" }] };
  }
  const isShown = Boolean(session?.data);
  if (gaps.length && (!isShown || session?.outdatedBy)) return gapStrip(input, isShown);
  if (input.live && (input.live.isPulled || !isShown || session?.outdatedBy)) {
    const said = liveStrip({ ...input.live, study, unitSystem: input.project.unitSystem, runs: { id: isShown ? "run_again" : "run" } });
    if (said) return said;
  }
  if (run.stoppedStudyId === study.id) return stoppedStrip(input);
  if (!isShown) return readyStrip(input);
  if (awaitedRule) return awaitedRule.failed ? RULE_MISSING : OPENING;
  const said = resultStatement(input);
  const statement = { ...said, actions: withCheck(said.actions, input.answer, study) };
  return session?.outdatedBy && !input.isOnResult ? { ...statement, sentence: session.outdatedBy } : statement;
}

const OPENING: Strip = { sentence: "Opening the stored results.", actions: [] };
const RULE_MISSING: Strip = { sign: "problem", word: "The answer could not be loaded", reason: "Reload the page to try again. The results are kept.", actions: [] };

/** What the shown result says. The strip, the report and the offline viewer all state it from here. */
export function resultStatement({ answer }: Pick<StripInput, "answer">): Strip {
  if (!answer) return { sentence: "This result does not belong to this analysis.", actions: [{ id: "run_again" }] };
  const { kind, word, sentence } = answer;
  const isUnasked = kind === "figures";
  const said = { sign: SIGNS[kind], word: isUnasked ? undefined : word };
  if (!isAnalysisAnswer(answer)) return { ...said, sentence, reason: answer.reasons[0], actions: answer.next };
  const isOver = kind === "outdated" || kind === "about";
  return {
    ...said,
    sentence: kind === "outdated" ? outdatedSentence(sentence) : sentence,
    reason: (isUnasked ? [answer.line, "Nothing is asked of it yet."] : [answer.line]).filter(Boolean).join(" ") || undefined,
    actions: [...answer.buttons.map(({ action, label }) => ({ ...action, label })), ...(isOver ? [] : [{ id: "report" as const }])]
  };
}

/** Whether it is about a result on the part, and not about what is missing, running or gone wrong. */
export const saysResult = ({ sign, word }: Strip) => (sign ? sign !== "question" && sign !== "problem" : word === undefined);

/**
 * Where a phone has the buttons: the main one in the bar at its lower edge, or the list of what is missing,
 * and in the strip what is chosen between. The others of a result are in its panel.
 */
export function phoneButtons(strip: Strip, buttons: readonly AnswerButton[]): { bar?: AnswerButton; listsGaps: boolean; strip: readonly AnswerButton[]; panel: readonly AnswerButton[] } {
  const { sign, gaps } = strip;
  const asksToChoose = sign === "question" && (!gaps || gaps[0]!.missing === "material");
  if (asksToChoose) return { listsGaps: Boolean(gaps), strip: buttons, panel: [] };
  const [bar, ...others] = buttons;
  // One that closes a gap at once is worth more there than the list.
  const listsGaps = Boolean(gaps) && bar?.action.id !== "hold_too" && bar?.action.id !== "take_over";
  return { bar: listsGaps ? undefined : bar, listsGaps, ...(saysResult(strip) ? { strip: [], panel: others } : { strip: others, panel: [] }) };
}

/** The study keeps the results it had, so the stop says which those are. */
function stoppedStrip({ session, answer }: StripInput): Strip {
  const shown = !session?.data || !answer ? undefined
    : answer.kind === "outdated" ? "Still shown is the run before the last change." : `Still shown is the run before it: ${statementText(resultStatement({ answer }))}`;
  return { word: "Stopped", sentence: "Nothing of the stopped run was kept.", reason: shown, actions: [{ id: "run_again" }] };
}

/** Word and sentence in one line, where the two do not stand apart. */
export const statementText = ({ word, sentence }: Pick<Strip, "word" | "sentence">) => [word && `${word}.`, sentence].filter(Boolean).join(" ");

/** A check says which of its solves it is at, and what that one does. */
function workInProgress(input: StripInput): Strip | null {
  const { project, study, run, mesh, check } = input;
  if (!check) return solveInProgress(input);
  const elsewhere = check.studyId === study.id ? "" : `${studyById(project, check.studyId)?.name}: `;
  const doing = run.active ? phaseText(run.phase) : mesh.convergence?.progress;
  const { progress, reason } = solveInProgress(input) ?? {};
  // "Mesh 2 of 3: solving." is in the card over the part "mesh 2 of 3".
  const [briefly] = (mesh.convergence ? lowerFirst(mesh.convergence.progress) : progress?.text ?? "").split(":");
  return {
    word: "Checking this answer",
    sentence: [`${elsewhere}Step ${check.number}: ${checkStepText(check.step, project.unitSystem)}.`, doing].filter(Boolean).join(" "),
    brief: [`step ${check.number}`, briefly].filter(Boolean).join(", "),
    progress, reason,
    actions: STOP
  };
}

function solveInProgress({ project, study, displayModel, run, mesh }: StripInput): Strip | null {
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
  const columns = study?.type === "static_stress" ? checkableCases(study) : [];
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

function readyStrip({ study, displayModel, project, mesh, setup: { isChecking, findings } }: StripInput): Strip {
  const actions: StripAction[] = [{ id: "run" }];
  if (isChecking) return { sentence: "Checking what holds the part.", actions };
  const nodes = study.meshSettings.summary?.nodes;
  const estimate = solveTimeEstimateForStudy(study, displayModel);
  const movement = findings?.movement;
  return {
    word: "Ready to run",
    sentence: nodes && estimate ? `${nodes.toLocaleString()} nodes, ${formatSolveTimeRange(estimate)}.` : mesh.ahead?.studyId === study.id ? "The part is being meshed." : "The mesh is made first.",
    reason: movement ? `${movement.title} ${movement.detail}` : goalReason(study, project.unitSystem),
    actions
  };
}

function goalReason(study: Study, unitSystem: UnitSystem): string {
  const asked = goalText(goalOf(study), unitSystem);
  if (!asked) return "Nothing is asked of the part, so the results give figures only.";
  return `Goal: ${lowerFirst(asked)}${isStartingGoal(study) ? ", until you set your own" : ""}.`;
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
