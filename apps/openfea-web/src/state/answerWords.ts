import type { StressRegion } from "@openfea/schema";
import type { Answer, AnswerPlace, GoalResult, GoalState, OpenPoint, OpenPointId } from "./answer";

// The words for the parts of an answer. The result panel and the report share them.

export const GOAL_STATE_WORDS: Record<GoalState, string> = { met: "Met", missed: "Missed", open: "Open" };
export const POINT_TITLES: Record<OpenPointId, string> = { corner: "Sharp inside corner", held_edge: "Edge of the held face" };
const PLACES: Record<StressRegion, string> = { corner: "At the inside corner", held_edge: "At the edge of the held face", rest: "" };

/** One goal as a row names it. The number keeps its unit where the line breaks. */
export const askedText = ({ quantity, asked }: Pick<GoalResult, "quantity" | "asked">) => `${quantity === "safety_factor" ? "Safety factor, at least" : "Movement, at most"} ${asked.replace(" ", "\u00a0")}`;

export function placeText({ region }: AnswerPlace, openPoints: readonly OpenPoint[]): string {
  if (!region) return "";
  const leftOut = openPoints.map(({ id }) => POINT_TITLES[id].toLowerCase()).join(" and ");
  return region === "rest" && leftOut ? `Away from the ${leftOut}` : PLACES[region];
}

export const pointStateText = ({ acceptedReason, blocks }: OpenPoint, { goals }: Answer) => (acceptedReason ? "Accepted" : blocks ? "Open" : goals.length ? "Not in the way" : "Left out");

/** What there is to know of an open point beside its note. */
export const pointDetails = ({ leftOutWithin, lapsedReason }: OpenPoint): string[] => [
  ...(leftOutWithin ? [`Stress within ${leftOutWithin} of it is left out.`] : []),
  ...(lapsedReason ? [`It was accepted for a setup that has changed since: ${lapsedReason}`] : [])
];

/** The reasons that the open points do not repeat. */
export const reasonsOf = ({ reasons, openPoints }: Answer) => reasons.filter((reason) => !openPoints.some(({ note }) => note.startsWith(reason)));
