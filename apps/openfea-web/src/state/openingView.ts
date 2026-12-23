import { isModeShapeResultSummary } from "@openfea/schema";
import { dynamicPlaybackFrames } from "../resultFields";
import { resultModesForSummary } from "../resultModes";
import type { ResultMode } from "../workspaceViewTypes";
import type { GoalMoment } from "./analysisDefinitions";
import type { AnswerPlace } from "./answer";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import type { GoalKey } from "./goals";
import { positionAt } from "./positions";
import { resultSessionReducer } from "./resultSession";
import type { WorkspaceRuntime } from "./runtime";
import { watch } from "./store";
import { patchSlice, sessionOf, type WorkspaceState } from "./workspaceState";

/** What the colors show for a goal. The others are asked of analyses with one quantity. */
const QUANTITY_OF: Partial<Record<GoalKey, ResultMode>> = {
  safetyFactor: "stress",
  maxDisplacementMm: "displacement",
  maxPlasticStrain: "plastic_strain"
};

/** A new run first shows what decides its goal. The rule that knows can still be on its way when the run is done. */
export function watchOpeningView({ store, select }: WorkspaceRuntime): () => void {
  return watch(store, (state) => state.viewer.opensOnGoal && (!select.awaitsRule(state) || state.answerRule.failed), (isReady) => {
    if (isReady) store.update((state) => patchSlice(shownAtGoal(state, select.answer(state)), "viewer", { opensOnGoal: false }));
  });
}

/** The load case, quantity, shape and moment that decide the goal; what is shown already where no goal decides. */
export function shownAtGoal(state: WorkspaceState, answer: StudyAnswer | null): WorkspaceState {
  const session = sessionOf(state);
  const studyId = state.document.activeStudyId;
  const deciding = answer && decidingOf(answer);
  if (!deciding || !session?.data || !studyId) return state;
  const { quantity, place, moment } = deciding;
  const variant = session.data.activeVariantId === place.variantId ? undefined : session.data.variants.find(({ id }) => id === place.variantId);
  if (variant) state = patchSlice({ ...state, results: resultSessionReducer(state.results, { type: "variantShown", studyId, runId: session.runId, variant }) }, "playback", { frameIndex: 0, framePosition: 0, ordinalPosition: 0 });
  const { summary, fields } = sessionOf(state)!.data!;
  if (quantity && resultModesForSummary(summary).includes(quantity)) state = patchSlice(state, "viewer", { resultMode: quantity });
  if (moment.shape && isModeShapeResultSummary(summary)) return patchSlice(state, "viewer", { modeIndex: summary.modes[moment.shape - 1]?.modeIndex ?? state.viewer.modeIndex });
  if (moment.timeSeconds === undefined) return state;
  const frames = dynamicPlaybackFrames(fields);
  const frameIndex = frames[positionAt(frames.map(({ timeSeconds }) => timeSeconds), moment.timeSeconds)]?.frameIndex;
  return frameIndex === undefined ? state : patchSlice(state, "playback", { frameIndex, framePosition: frameIndex });
}

function decidingOf(answer: StudyAnswer): { quantity?: ResultMode; place: AnswerPlace; moment: GoalMoment } | null {
  if (isAnalysisAnswer(answer)) {
    const goal = answer.goals.find(({ decides }) => decides);
    return goal ? { quantity: QUANTITY_OF[goal.key], place: goal.place, moment: goal } : null;
  }
  return answer.decides ? { quantity: answer.decides.quantity === "movement" ? "displacement" : "stress", place: answer.decides.place, moment: {} } : null;
}
