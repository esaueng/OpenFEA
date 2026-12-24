import { isModeShapeResultSummary } from "@openfea/schema";
import { matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { dynamicPlaybackFrames } from "../resultFields";
import { resultModesForSummary } from "../resultModes";
import { runRecordsOf } from "../runHistory";
import type { ResultMode } from "../workspaceViewTypes";
import type { GoalMoment } from "./analysisDefinitions";
import type { AnswerPlace } from "./answer";
import { decidingPart, isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import type { GoalKey } from "./goals";
import { positionAt } from "./positions";
import { resultSessionReducer } from "./resultSession";
import type { WorkspaceRuntime } from "./runtime";
import { analysisTabsOf } from "./sheetTabs";
import { watch } from "./store";
import { patchSlice, sessionOf, studyOf, type WorkspaceState } from "./workspaceState";

/** What the colors show for a goal. The others are asked of analyses with one quantity. */
const QUANTITY_OF: Partial<Record<GoalKey, ResultMode>> = {
  safetyFactor: "stress",
  maxDisplacementMm: "displacement",
  maxPlasticStrain: "plastic_strain"
};

/** A new run first shows what decides its goal. The rule that knows can still be on its way when the run is done. */
export function watchOpeningView({ store, select }: WorkspaceRuntime, showVariant: (id: string) => Promise<void>): () => void {
  return watch(store, (state) => state.viewer.opensOnGoal && (!select.awaitsRule(state) || state.answerRule.failed), (isReady) => {
    if (!isReady) return;
    const answer = select.answer(store.getState());
    const data = sessionOf(store.getState())?.data;
    store.update((state) => withAnalysisTable(patchSlice(shownAtGoal(state, answer), "viewer", { opensOnGoal: false }), select.figuresAreUnreal(state)));
    // The cases of a run over time are read one at a time.
    const id = answer && decidingOf(answer)?.place.variantId;
    if (!data || !id || data.variants.some((variant) => variant.id === id)) return;
    void showVariant(id).then(() => store.update((state) => (sessionOf(state)?.data?.activeVariantId === id ? shownAtGoal(state, select.answer(state)) : state)));
  });
}

/** The table of an analysis opens by itself once, after the first run that fills it. In one column it would take the place of the panel. Of a run that stopped short only the load steps have numbers. */
function withAnalysisTable(state: WorkspaceState, isUnreal: boolean): WorkspaceState {
  const { sheet, document: { project } } = state;
  const study = studyOf(state);
  const tabs = study ? analysisTabsOf(study) : [];
  const opens = study && project && tabs.length > 0 && !sheet.isChosen && sheet.tab === null && runRecordsOf(project, study.id).length <= 1 && !matchesMedia(ONE_COLUMN_QUERY);
  return opens ? patchSlice(state, "sheet", { tab: (tabs.find(({ id }) => isUnreal && id === "load_steps") ?? tabs[0]!).id }) : state;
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
    const part = decidingPart(answer);
    return part ? { ...(part.key ? { quantity: QUANTITY_OF[part.key] } : {}), place: part.place, moment: part } : null;
  }
  return answer.decides ? { quantity: answer.decides.quantity === "movement" ? "displacement" : "stress", place: answer.decides.place, moment: {} } : null;
}
