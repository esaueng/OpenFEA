import { isStructuralResultSummary } from "@openfea/schema";
import type { Study } from "@openfea/schema";
import type { AnalysisAnswer, analysisAnswerFor } from "./analysisAnswers";
import type { Answer } from "./answer";
import type { ResultSession } from "./resultSession";
import type { WorkspaceRuntime } from "./runtime";
import { watch } from "./store";
import { patchSlice, type WorkspaceState } from "./workspaceState";

export type AnswerRule = typeof analysisAnswerFor;

/** What the last run of a study says of its goal: of a static one as `answerFor` puts it, of the others and of yielding by the shared rule. */
export type StudyAnswer = Answer | AnalysisAnswer;

export const isAnalysisAnswer = (answer: StudyAnswer): answer is AnalysisAnswer => "figuresAreUnreal" in answer;

/** What the word of another analysis rests on: a limit of the part, or the goal that decides. */
export const decidingPart = ({ limit, goals }: AnalysisAnswer) => limit ?? goals.find(({ decides }) => decides);

/** The answer of a plain static study, with the points it leaves open. */
export const staticAnswerOf = (answer: StudyAnswer | null): Answer | null => (answer && !isAnalysisAnswer(answer) ? answer : null);

/** Whether the rule of the other analyses judges this result, so that nothing can be said before it is there. */
export function judgedByRule(study: Study, session: ResultSession | null | undefined): boolean {
  if (study.type !== "static_stress") return study.type !== "unsupported";
  const summary = session?.data?.summary;
  return summary !== undefined && isStructuralResultSummary(summary) && summary.nonlinear?.plasticity !== undefined;
}

/** Loads the rule with the first run or result it is for, so that the first screen does not wait for it. */
export function loadAnswerRule({ store }: WorkspaceRuntime): () => void {
  return watch(store, isNeeded, (needed) => {
    if (!needed) return;
    const settle = (answerRule: Partial<WorkspaceState["answerRule"]>) => store.update((state) => patchSlice(state, "answerRule", answerRule));
    import("./analysisAnswers").then(({ analysisAnswerFor: judge }) => settle({ judge, failed: false }), () => settle({ failed: true }));
  });
}

const isNeeded = ({ answerRule, document: { project }, results, run }: WorkspaceState): boolean => !answerRule.judge && Boolean(project?.studies.some((study) => {
  const isRunning = run.active?.studyId === study.id;
  return (isRunning || results[study.id]) && (judgedByRule(study, results[study.id]) || (isRunning && study.type === "static_stress" && study.solverSettings.yielding));
}));
