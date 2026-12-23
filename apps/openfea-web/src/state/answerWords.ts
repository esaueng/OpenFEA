import type { StressRegion } from "@openfea/schema";
import type { Answer, AnswerPlace, GoalResult, GoalState, OpenPoint, OpenPointId } from "./answer";

// The words for the parts of an answer. The result panel and the report share them.

export const GOAL_STATE_WORDS: Record<GoalState, string> = { met: "Met", missed: "Missed", open: "Open" };
export const POINT_TITLES: Record<OpenPointId, string> = { corner: "Sharp inside corner", held_edge: "Edge of the held face" };
const PLACES: Record<StressRegion, string> = { corner: "At the inside corner", held_edge: "At the edge of the held face", rest: "" };

export const goalText = ({ quantity, asked }: GoalResult) => `${quantity === "safety_factor" ? "Safety factor, at least" : "Movement, at most"} ${asked}`;

export function placeText({ region }: AnswerPlace, openPoints: readonly OpenPoint[]): string {
  if (!region) return "";
  const leftOut = openPoints.map(({ id }) => POINT_TITLES[id].toLowerCase()).join(" and ");
  return region === "rest" && leftOut ? `Away from the ${leftOut}` : PLACES[region];
}

export const pointStateText = ({ acceptedReason, blocks }: OpenPoint, { goals }: Answer) => (acceptedReason ? "Accepted" : blocks ? "Open" : goals.length ? "Not in the way" : "Left out");

/** What there is to know of an open point beside its note. */
export const pointDetails = ({ leftOutWithin, lapsedReason }: OpenPoint): string[] => [
  ...(leftOutWithin ? [`Stress within ${leftOutWithin} of it is left out.`] : []),
  ...(lapsedReason ? [`You accepted it for a setup that has changed since: ${lapsedReason}`] : [])
];

/** The reasons that neither the open points nor the checks of the result repeat. */
export const reasonsOf = ({ reasons, meshes, openPoints }: Answer) => reasons.filter((reason) => reason !== meshes?.detail && !openPoints.some(({ note }) => note.startsWith(reason)));
