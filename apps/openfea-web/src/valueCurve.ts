import type { FrequencyResponseSummary } from "@openfea/schema";
import { formatDisplayNumber } from "./formatDisplayNumber";

export interface CurveTick {
  /** Position along the axis, 0 at the low end and 1 at the high end. */
  at: number;
  label: string;
}

/** Values over a frequency or a time, laid out in the unit square for the table under the part and the report to draw. */
export interface ValueCurve {
  points: Array<{ x: number; y: number; /** Higher than the scale goes. */ isCut?: boolean }>;
  /** Index of the largest value in `points`. */
  peak: number;
  xTicks: CurveTick[];
  yTicks: CurveTick[];
  logarithmic: boolean;
  /** Where the asked value lies; absent where it is off the scale. */
  asked?: number;
  /** The asked value is one of what runs to the right. */
  isAskedAlong?: boolean;
  /** Where the scale ends, if values go past it. */
  cutAbove?: number;
}

/** Amplitudes spread wider than this need a logarithmic axis to stay readable away from the peaks. */
const LOG_AXIS_SPREAD = 30;
const TARGET_TICKS = 5;
/** An asked value farther over the largest one would press the curve flat. */
const ASKED_REACH = 3;

/** `top` is where the scale ends at the latest; higher values are marked as cut. `upTo` is where it ends unless a value goes past it. */
export function valueCurve(xs: readonly number[], values: readonly number[], { asked, askedAlong, top: limit = Infinity, upTo = -Infinity, mayBeLogarithmic = false }: { asked?: number; askedAlong?: number; top?: number; upTo?: number; mayBeLogarithmic?: boolean } = {}): ValueCurve {
  const [start, last] = [xs[0]!, xs.at(-1)!];
  const isAlongOnScale = askedAlong !== undefined && askedAlong <= last * ASKED_REACH;
  const end = isAlongOnScale ? Math.max(last, askedAlong * 1.08) : last;
  const span = end - start || 1;
  const drawn = values.map((value) => Math.min(value, limit));
  const [least, most] = [Math.min(...drawn), Math.max(...drawn)];
  const isOnScale = asked !== undefined && asked > 0 && asked <= Math.max(most, 0) * ASKED_REACH;
  const [lowest, highest] = isOnScale ? [Math.min(least, asked), Math.max(most, asked)] : [least, most];
  const logarithmic = mayBeLogarithmic && least > 0 && most / least > LOG_AXIS_SPREAD;
  const bottom = logarithmic ? Math.floor(Math.log10(lowest)) : Math.min(0, lowest * 1.08);
  const top = logarithmic ? Math.ceil(Math.log10(highest) + 0.02) : highest <= upTo ? upTo : Math.max(0, highest * 1.08) || (bottom < 0 ? 0 : 1);
  const height = (value: number) => ((logarithmic ? Math.log10(value) : value) - bottom) / (top - bottom);
  return {
    points: xs.map((x, index) => ({ x: (x - start) / span, y: height(drawn[index]!), ...(values[index]! > limit ? { isCut: true } : {}) })),
    peak: values.indexOf(Math.max(...values)),
    xTicks: linearTicks(start, end).map((x) => ({ at: (x - start) / span, label: formatDisplayNumber(x) })),
    yTicks: logarithmic
      ? decadeTicks(bottom, top).map((decade) => ({ at: (decade - bottom) / (top - bottom), label: decadeLabel(decade) }))
      : linearTicks(bottom, top).map((value) => ({ at: height(value), label: formatDisplayNumber(value) })),
    logarithmic,
    ...(isOnScale ? { asked: height(asked) } : isAlongOnScale ? { asked: (askedAlong - start) / span, isAskedAlong: true } : {}),
    ...(values.some((value) => value > limit) ? { cutAbove: limit } : {})
  };
}

/** The largest amplitude anywhere on the part over the swept frequencies. */
export const responseCurve = ({ frequenciesHz, displacementAmplitudes }: Pick<FrequencyResponseSummary, "frequenciesHz" | "displacementAmplitudes">, asked?: number): ValueCurve =>
  valueCurve(frequenciesHz, displacementAmplitudes, { asked, mayBeLogarithmic: true });

function linearTicks(start: number, end: number): number[] {
  const rough = (end - start) / TARGET_TICKS;
  if (!(rough > 0)) return [start];
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= rough)!;
  const ticks: number[] = [];
  for (let index = Math.ceil(start / step - 1e-9); index * step <= end + step * 1e-9; index += 1) ticks.push(index * step);
  return ticks;
}

function decadeTicks(bottom: number, top: number): number[] {
  const stride = Math.max(1, Math.ceil((top - bottom) / TARGET_TICKS));
  return Array.from({ length: Math.floor((top - bottom) / stride) + 1 }, (_, index) => bottom + index * stride);
}

function decadeLabel(decade: number): string {
  return decade >= -3 && decade <= 4 ? String(Number((10 ** decade).toPrecision(1))) : `1e${decade}`;
}

/** The point of the curve nearest `x`, a fraction of its range; of several there the one nearest `y`. */
export function nearestCurvePoint(curve: Pick<ValueCurve, "points">, x: number, y = 0): number {
  const away = (index: number) => [Math.abs(curve.points[index]!.x - x), Math.abs(curve.points[index]!.y - y)] as const;
  let nearest = 0;
  for (let index = 1; index < curve.points.length; index += 1) {
    const [[along, up], [leastAlong, leastUp]] = [away(index), away(nearest)];
    if (along < leastAlong || (along === leastAlong && up < leastUp)) nearest = index;
  }
  return nearest;
}

/** How finely the curve is followed under the words, as a share of the axes. */
const FOLLOWED = 0.01;

/**
 * Where the words beside the line of what is asked keep clear of the curve, or hide the least of it.
 * They are `wide` and `high` as shares of the axes, start at the left end or end at the right one,
 * and stand over the line or under it. Beside an upright line they stand at its right or left, at the top or at the bottom.
 * `taken` is a line through other words.
 */
export function placeOfAsked({ points, asked = 0, isAskedAlong }: ValueCurve, wide: number, high: number, taken: ValueCurve["points"] = []): { startsHere: boolean; isAbove: boolean } {
  const drawn = [points, taken].flatMap((line) => line.flatMap((to, index) => {
    const from = line[index - 1];
    if (!from || from.isCut || to.isCut) return [];
    const count = Math.ceil(Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) / FOLLOWED);
    return Array.from({ length: count + 1 }, (_, step) => ({ x: from.x + (to.x - from.x) * (step / (count || 1)), y: from.y + (to.y - from.y) * (step / (count || 1)) }));
  }));
  const places = [[false, true], [true, true], [false, false], [true, false]].map(([startsHere, isAbove]) => {
    const left = isAskedAlong ? (startsHere ? asked : asked - wide) : startsHere ? 0 : 1 - wide;
    const bottom = isAskedAlong ? (isAbove ? 1 - high : 0) : isAbove ? asked : asked - high;
    const isInside = left >= 0 && left + wide <= 1 && bottom >= 0 && bottom + high <= 1;
    return { startsHere: startsHere!, isAbove: isAbove!, hides: isInside ? drawn.filter(({ x, y }) => x >= left && x <= left + wide && y >= bottom && y <= bottom + high).length : Infinity };
  });
  const { startsHere, isAbove } = places.reduce((best, place) => (place.hides < best.hides ? place : best));
  return { startsHere, isAbove };
}

export interface ResponseModeReading {
  frequencyHz: number;
  /** Amplitude at the mode's own frequency; absent for a mode outside the sweep. */
  amplitude?: number;
}

/** What the sweep reaches at each natural frequency: the table view of the curve. */
export function responseAtModes({ frequenciesHz, displacementAmplitudes: amplitudes, modeFrequenciesHz }: Pick<FrequencyResponseSummary, "frequenciesHz" | "displacementAmplitudes" | "modeFrequenciesHz">): ResponseModeReading[] {
  return modeFrequenciesHz.map((frequencyHz) => {
    // The sweep solves the peak of every mode, so the solved frequencies on either side are close.
    const above = frequenciesHz.findIndex((solved) => solved >= frequencyHz);
    if (above < 0 || frequencyHz < frequenciesHz[0]!) return { frequencyHz };
    const below = Math.max(above - 1, 0);
    const gap = frequenciesHz[above]! - frequenciesHz[below]!;
    const share = gap > 0 ? (frequencyHz - frequenciesHz[below]!) / gap : 1;
    return { frequencyHz, amplitude: amplitudes[below]! + share * (amplitudes[above]! - amplitudes[below]!) };
  });
}
