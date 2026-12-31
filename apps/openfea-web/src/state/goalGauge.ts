import type { Study } from "@openfea/schema";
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

/** Where a value stands to its limit. At the limit it is one half, at twice as good two thirds, and it never leaves the scale. */
export function gaugePosition(value: number, limit: number, sense: "at_least" | "at_most"): number {
  if (value === Number.POSITIVE_INFINITY) return sense === "at_least" ? 1 : 0;
  const [good, needed] = sense === "at_least" ? [value, limit] : [limit, value];
  return good + needed > 0 ? good / (good + needed) : 0.5;
}

type Asked = Omit<GaugeReading, "tone" | "isSettled"> & { position: number };
/** Of several goals the one with the least room. */
const tightest = (readings: readonly Asked[]) => readings.reduce<Asked | null>((least, reading) => (!least || reading.position < least.position ? reading : least), null);

const TONES: Partial<Record<StripSign, GaugeTone>> = { met: "met", probable: "probable", undecided: "undecided", missed: "missed" };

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
    ? analysisGoals(answer.goals.filter(({ decides }) => isYes || decides), study)
    : staticGoals(answer.goals.filter(({ quantity }) => isYes || (answer.decides?.value !== undefined && answer.decides.quantity === quantity))));
  // A part that gave way before its full load can still be within what is allowed.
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
