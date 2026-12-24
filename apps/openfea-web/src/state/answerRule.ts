import { isStructuralResultSummary } from "@openfea/schema";
import type { ResultSummary, StructuralResultSummary, Study } from "@openfea/schema";
import { restBehindPeak } from "../resultAssessment";
import type { AnalysisAnswer, analysisAnswerFor } from "./analysisAnswers";
import type { Answer, JudgedCase } from "./answer";
import type { WorkspaceRuntime } from "./runtime";
import { watch } from "./store";
import { patchSlice, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

export type AnswerRule = typeof analysisAnswerFor;

/** What the last run of a study says of its goal: of a static one as `answerFor` puts it, of the others and of yielding by the shared rule. */
export type StudyAnswer = Answer | AnalysisAnswer;

export const isAnalysisAnswer = (answer: StudyAnswer): answer is AnalysisAnswer => "figuresAreUnreal" in answer;

/** What the word of another analysis rests on: a limit of the part, or the goal that decides. */
export const decidingPart = ({ limit, goals }: AnalysisAnswer) => limit ?? goals.find(({ decides }) => decides);

/** The answer of a plain static study, with the points it leaves open. */
export const staticAnswerOf = (answer: StudyAnswer | null): Answer | null => (answer && !isAnalysisAnswer(answer) ? answer : null);

/** What follows the name of a highest or lowest value that counts the places the answer leaves out. */
export function wholePartText(answer: StudyAnswer | null, summary: StructuralResultSummary): string {
  // An outdated answer no longer lists what it left out.
  const leavesOut = answer && (isAnalysisAnswer(answer) || answer.kind === "outdated" ? restBehindPeak(summary) : answer.openPoints.length);
  return leavesOut ? ", whole part" : "";
}

/** What an answer says of each of several load cases: how safe it is, and whether the answer hangs on it. */
export type CaseVerdict = Pick<JudgedCase, "variantId" | "safetyFactor" | "decides">;

export function caseVerdicts(answer: StudyAnswer | null): readonly CaseVerdict[] {
  if (!answer || !isAnalysisAnswer(answer)) return answer?.cases ?? [];
  const decidingId = decidingPart(answer)?.place.variantId;
  const factors = answer.goals.find(({ key }) => key === "safetyFactor")?.cases ?? [];
  const ids = new Set(answer.goals.flatMap(({ cases }) => cases.map(({ variantId }) => variantId)));
  return [...ids].map((variantId) => {
    const safetyFactor = factors.find((item) => item.variantId === variantId)?.value;
    return { variantId, decides: variantId === decidingId, ...(safetyFactor !== undefined ? { safetyFactor } : {}) };
  });
}

/** Whether the rule of the other analyses judges this result, so that nothing can be said before it is there. */
export function judgedByRule(study: Study, session: { data: Solved | null } | null | undefined): boolean {
  if (study.type !== "static_stress") return study.type !== "unsupported";
  return Boolean(session?.data) && yieldingDecides(study, session!.data!);
}

interface Solved {
  summary: ResultSummary;
  variants?: ReadonlyArray<{ summary?: ResultSummary }> | null;
  variantRefs?: ReadonlyArray<{ summary?: ResultSummary }> | null;
}

/** While nothing yields in any load case, a run with yielding is the elastic one, whose strength `answerFor` judges with all its open places. */
function yieldingDecides(study: Study, { summary: shown, variants, variantRefs }: Solved): boolean {
  const asksForStrain = study.type === "static_stress" && study.goal?.maxPlasticStrain !== undefined;
  return [{ summary: shown }, ...(variants ?? []), ...(variantRefs ?? [])].some(({ summary }) => {
    const { loadFraction = 1, plasticity } = (summary && isStructuralResultSummary(summary) && summary.nonlinear) || {};
    return plasticity !== undefined && (plasticity.yieldedElements > 0 || loadFraction < 1 || asksForStrain);
  });
}

/** Loads the rule with the first run or result it is for, so that the first screen does not wait for it. The next run asks again for one that did not come. */
export function loadAnswerRule({ store }: WorkspaceRuntime): () => void {
  return watch(store, isNeeded, (needed) => {
    if (!needed) return;
    const settle = (answerRule: Partial<WorkspaceState["answerRule"]>) => store.update((state) => patchSlice(state, "answerRule", answerRule));
    loadModule(() => import("./analysisAnswers")).then(({ analysisAnswerFor: judge }) => settle({ judge, failed: false }), () => settle({ failed: true }));
  });
}

const isNeeded = ({ answerRule, document: { project }, results, run }: WorkspaceState): boolean => !answerRule.judge && !answerRule.failed && Boolean(project?.studies.some((study) => {
  const isRunning = run.active?.studyId === study.id;
  return (isRunning || results[study.id]) && (judgedByRule(study, results[study.id]) || (isRunning && study.type === "static_stress" && study.solverSettings.yielding));
}));
