import { AWAY_FROM_OPEN_PLACES, formatLoadReached } from "../resultAssessment";
import { capitalize } from "../textCase";
import { formatResultMetric } from "../unitDisplay";
import type { AnalysisGoal } from "./analysisAnswers";
import { judgedPlaceText, type Answer, type AnswerPlace, type GoalResult, type GoalState, type OpenPoint, type OpenPointId } from "./answer";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import { askedLabel, type GoalKey } from "./goals";

// The words for the parts of an answer. The result panel and the report share them.

export const GOAL_STATE_WORDS: Record<GoalState, string> = { met: "Met", missed: "Missed", open: "Open" };
export const POINT_TITLES: Record<OpenPointId, string> = { corner: "Sharp inside corner", held_edge: "Edge of the held face" };
export const NAMES_IN_TEXT: Record<OpenPointId, string> = { corner: "the sharp inside corner", held_edge: "the edge of the held face" };
/** One goal against what was found, as the panel, the goal form and the report show it. */
export interface GoalLine {
  key: GoalKey;
  asked: string;
  found: string;
  state: GoalState;
  place: AnswerPlace;
  /** Where on the part, and at which moment, frequency or shape. */
  where: string;
}

const PLACES: Record<OpenPointId, string> = { corner: "At the inside corner", held_edge: "At the edge of the held face" };

/** One goal as a row names it. The number keeps its unit where the line breaks. */
export const askedText = ({ quantity, asked }: Pick<GoalResult, "quantity" | "asked">) => `${quantity === "safety_factor" ? "Safety factor, at least" : "Movement, at most"} ${asked.replace(" ", "\u00a0")}`;

export function goalLinesOf(answer: StudyAnswer): GoalLine[] {
  if (!isAnalysisAnswer(answer)) return answer.goals.map((goal) => ({ key: goal.quantity === "safety_factor" ? "safetyFactor" : "maxDisplacementMm", asked: askedText(goal), found: goal.found, state: goal.state, place: goal.place, where: placeText(goal.place, answer.openPoints) }));
  return answer.goals.map((goal) => ({
    key: goal.key,
    asked: `${askedLabel(goal.key)} ${goal.asked}`,
    found: goal.found,
    state: goal.state,
    place: goal.place,
    where: capitalize([goal.place.region === "rest" ? AWAY_FROM_OPEN_PLACES : placeText(goal.place, []), momentText(goal)].filter(Boolean).join(", "))
  }));
}

function momentText({ timeSeconds, frequencyHz, shape, loadFraction }: AnalysisGoal): string {
  if (timeSeconds !== undefined) return `at ${formatResultMetric(timeSeconds, "s")}`;
  if (frequencyHz !== undefined) return `at ${formatResultMetric(frequencyHz, "Hz")}`;
  if (loadFraction !== undefined) return `at ${formatLoadReached(loadFraction)} of the load`;
  return shape === undefined ? "" : `shape ${shape}`;
}

export function placeText({ region }: AnswerPlace, openPoints: readonly OpenPoint[]): string {
  if (!region) return "";
  return region === "rest" ? capitalize(judgedPlaceText(openPoints, NAMES_IN_TEXT)) : PLACES[region];
}

export const pointStateText = ({ acceptedReason, blocks }: OpenPoint, { goals }: Answer) => (acceptedReason ? "Accepted" : blocks ? "Open" : goals.length ? "Not in the way" : "Left out");

/** What there is to know of an open point beside its note. */
export const pointDetails = ({ leftOutWithin, lapsedReason, lapsedFrom }: OpenPoint): string[] => [
  ...(leftOutWithin ? [`Stress within ${leftOutWithin.text} of it is left out.`] : []),
  ...(lapsedReason ? [lapsedFrom ? `It was accepted with less left out, only within ${lapsedFrom} of it: ${lapsedReason}` : `It was accepted for a setup that has changed since: ${lapsedReason}`] : [])
];

/** The reasons that nothing beside them repeats. */
export function reasonsOf(answer: StudyAnswer): string[] {
  if (isAnalysisAnswer(answer)) return answer.reasons.length || !answer.line ? answer.reasons : [answer.line];
  return answer.reasons.filter((reason) => !answer.openPoints.some(({ note }) => note.startsWith(reason)));
}
