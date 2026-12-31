import type { Study } from "@openfea/schema";
import { gaugePosition } from "../gaugePosition";
import { formatDisplayNumber, formatLength, type UnitSystem } from "../unitDisplay";
import type { AnalysisAnswer } from "./analysisAnswers";
import { factorText, type Answer } from "./answer";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import type { StripSign } from "./answerStrip";
import { GOALS, goalOf, valueText, type GoalKey } from "./goals";
import type { LiveFigures } from "./liveFigures";

/** How the gauge beside the answer is colored. It follows the word of the answer and never says more than it. */
export type GaugeTone = "met" | "probable" | "undecided" | "missed" | "live" | "past" | "before" | "waiting";

/** One figure beside what is asked of it. */
export interface GaugeReading {
  /** The figure as the answer writes it. */
  found: string;
  caption: string;
  asked: string;
  /** From 0 to 1, with the goal at one half. More is always better, whichever way the goal is asked. Null where nothing is found yet. */
  position: number | null;
  tone: GaugeTone;
  /** Only an answer that is settled either way has a full mark. */
  isSettled: boolean;
}

type Asked = Omit<GaugeReading, "tone" | "isSettled"> & { position: number };
/** Of several goals the one with the least room. */
const tightest = (readings: readonly Asked[]) => readings.reduce<Asked | null>((least, reading) => (!least || reading.position < least.position ? reading : least), null);

const TONES: Partial<Record<StripSign, GaugeTone>> = { met: "met", probable: "probable", undecided: "undecided", missed: "missed" };

/** A figure that was read before the whole load was on has no place on a scale for all of it. The words say at what share it was read. */
const goalsAtFullLoad = (answer: StudyAnswer) => (isAnalysisAnswer(answer) ? answer.goals.filter(({ loadFraction }) => loadFraction === undefined) : []);
const staticGoalsAtFullLoad = ({ isOfPartLoad, goals }: Answer) => (isOfPartLoad ? [] : goals);

/**
 * What the last run found. A yes hangs on every goal, and the one with the least room is
 * shown. Any other word hangs on one: another figure beside it would speak against it, so
 * there is none where that one has no measure or no figure.
 */
export function gaugeOfAnswer(answer: StudyAnswer | null, study: Study, sign: StripSign | undefined): GaugeReading | null {
  const tone = sign && TONES[sign];
  if (!answer || !tone) return null;
  const isYes = tone === "met";
  const reading = tightest(isAnalysisAnswer(answer)
    ? analysisGoals(goalsAtFullLoad(answer).filter(({ decides }) => isYes || decides), study)
    : staticGoals(staticGoalsAtFullLoad(answer).filter(({ quantity }) => isYes || (answer.decides?.value !== undefined && answer.decides.quantity === quantity))));
  // A miss never stands beside a figure that is within what is allowed.
  if (!reading || (tone === "missed" && reading.position > 0.5)) return null;
  return { ...reading, tone, isSettled: isYes || tone === "missed" };
}

const staticGoals = (goals: Answer["goals"]): Asked[] => goals.map(({ quantity, value, limit, found, asked }) => (quantity === "safety_factor"
  ? { found, caption: "Safety factor", asked: `asked ${asked}`, position: gaugePosition(value, limit, "at_least") }
  : { found, caption: "Moves", asked: `allowed ${asked}`, position: gaugePosition(value, limit, "at_most") }));

/** A temperature has no true zero to measure from in °C, and a band has two limits. */
const HAS_MEASURE: ReadonlySet<GoalKey> = new Set(["safetyFactor", "maxDisplacementMm", "maxPlasticStrain", "minLoadFactor", "minFrequencyHz"]);
const CAPTIONS: Partial<Record<GoalKey, string>> = { maxDisplacementMm: "Moves", minLoadFactor: "Times the load", minFrequencyHz: "Lowest frequency" };

function analysisGoals(goals: AnalysisAnswer["goals"], study: Study): Asked[] {
  const limits = goalOf(study);
  return goals.flatMap(({ key, value, found, asked }) => {
    const limit = limits[key];
    const { sense, label } = GOALS[key];
    if (!HAS_MEASURE.has(key) || sense === "outside" || typeof limit !== "number" || value === undefined || !(value >= 0)) return [];
    return [{ found, caption: CAPTIONS[key] ?? label, asked: `${sense === "at_least" ? "asked" : "allowed"} ${asked}`, position: gaugePosition(value, limit, sense) }];
  });
}

/** Exactly met, a figure that the solver rounded is still at the goal. */
const AT_GOAL = 1e-6;

/** Where the figures stand to what is asked of them, for rows that say in words whether each holds. None that would speak against its word. */
export function goalPositions(answer: StudyAnswer): Partial<Record<GoalKey, number>> {
  const goals = isAnalysisAnswer(answer)
    ? goalsAtFullLoad(answer).map(({ key, value, state }) => ({ key, value, limit: answer.goal[key], state }))
    : staticGoalsAtFullLoad(answer).map(({ quantity, value, limit, state }) => ({ key: quantity === "safety_factor" ? "safetyFactor" as const : "maxDisplacementMm" as const, value, limit, state }));
  return Object.fromEntries(goals.flatMap(({ key, value, limit, state }) => {
    const { sense } = GOALS[key];
    if (!HAS_MEASURE.has(key) || sense === "outside" || typeof limit !== "number" || value === undefined || !(value >= 0)) return [];
    const position = gaugePosition(value, limit, sense);
    return (state === "met" && position < 0.5 - AT_GOAL) || (state === "missed" && position > 0.5 + AT_GOAL) ? [] : [[key, position]];
  }));
}

/** Which goal asks for a figure that each run leaves in the history. */
const RUN_GOALS: Partial<Record<string, GoalKey>> = { safety_factor: "safetyFactor", displacement: "maxDisplacementMm", frequency: "minFrequencyHz", load_factor: "minLoadFactor" };

/** Where a figure of an earlier run stands to what the study asks for today. */
export function runPosition(study: Study, figure: { id: string; value: number }): number | undefined {
  const key = RUN_GOALS[figure.id];
  const limit = key && goalOf(study)[key];
  if (!key || typeof limit !== "number" || !(figure.value >= 0)) return undefined;
  return gaugePosition(figure.value, limit, GOALS[key].sense === "at_least" ? "at_least" : "at_most");
}

/** The factor that the last run found for a goal that asks for one. */
export function foundFactor(answer: StudyAnswer, key: GoalKey): number | undefined {
  const value = isAnalysisAnswer(answer)
    ? goalsAtFullLoad(answer).find((goal) => goal.key === key)?.value
    : key === "safetyFactor" ? staticGoalsAtFullLoad(answer).find(({ quantity }) => quantity === "safety_factor")?.value : undefined;
  return Number.isFinite(value) ? value : undefined;
}

/** Before there is anything to say: what is asked, and no figure. */
export function gaugeOfGoal(study: Study, unitSystem: UnitSystem): GaugeReading | null {
  const limits = goalOf(study);
  const key = (Object.keys(GOALS) as GoalKey[]).find((item) => HAS_MEASURE.has(item) && typeof limits[item] === "number");
  if (!key) return null;
  const { sense, kind, label } = GOALS[key];
  return { found: "?", caption: CAPTIONS[key] ?? label, asked: `${sense === "at_least" ? "asked" : "allowed"} ${valueText(limits[key] as number, kind, unitSystem)}`, position: null, tone: "waiting", isSettled: false };
}

/** The same while a load is not the one of the last run. It has a color of its own, as it is no answer. */
export function gaugeOfLive({ safetyFactor, movementMm, state }: LiveFigures, study: Study, unitSystem: UnitSystem): GaugeReading | null {
  const { safetyFactor: asked, maxDisplacementMm: limitMm } = goalOf(study);
  const length = (value: number) => formatLength(value, "mm", unitSystem);
  const reading = tightest([
    ...(asked !== undefined && safetyFactor ? [{ found: factorText(safetyFactor.value), caption: "Safety factor", asked: `asked ${formatDisplayNumber(asked)}`, position: gaugePosition(safetyFactor.value, asked, "at_least") }] : []),
    ...(limitMm !== undefined ? [{ found: length(movementMm.value), caption: "Moves", asked: `allowed ${length(limitMm)}`, position: gaugePosition(movementMm.value, limitMm, "at_most") }] : [])
  ]);
  return reading && { ...reading, tone: state === "misses" ? "past" : "live", isSettled: false };
}
