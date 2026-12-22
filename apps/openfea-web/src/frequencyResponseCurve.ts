import type { FrequencyResponseSummary } from "@openfea/schema";
import { formatDisplayNumber } from "./formatDisplayNumber";

export interface CurveTick {
  /** Position along the axis, 0 at the low end and 1 at the high end. */
  at: number;
  label: string;
}

/** A frequency response laid out in the unit square, for the panel and the report to draw. */
export interface ResponseCurve {
  points: Array<{ x: number; y: number }>;
  /** Index of the largest amplitude in `points`. */
  peak: number;
  xTicks: CurveTick[];
  yTicks: CurveTick[];
  logarithmic: boolean;
}

/** Amplitudes spread wider than this need a logarithmic axis to stay readable away from the peaks. */
const LOG_AXIS_SPREAD = 30;
const TARGET_TICKS = 5;

export function responseCurve({ frequenciesHz, displacementAmplitudes: amplitudes }: Pick<FrequencyResponseSummary, "frequenciesHz" | "displacementAmplitudes">): ResponseCurve {
  const [start, end] = [frequenciesHz[0]!, frequenciesHz.at(-1)!];
  const span = end - start || 1;
  const highest = Math.max(...amplitudes);
  const lowest = Math.min(...amplitudes);
  const logarithmic = lowest > 0 && highest / lowest > LOG_AXIS_SPREAD;
  const bottom = logarithmic ? Math.floor(Math.log10(lowest)) : 0;
  const top = logarithmic ? Math.ceil(Math.log10(highest) + 0.02) : highest * 1.08 || 1;
  const height = (amplitude: number) => ((logarithmic ? Math.log10(amplitude) : amplitude) - bottom) / (top - bottom);
  return {
    points: frequenciesHz.map((frequency, index) => ({ x: (frequency - start) / span, y: height(amplitudes[index]!) })),
    peak: amplitudes.indexOf(highest),
    xTicks: linearTicks(start, end).map((frequency) => ({ at: (frequency - start) / span, label: formatDisplayNumber(frequency) })),
    yTicks: logarithmic
      ? decadeTicks(bottom, top).map((decade) => ({ at: (decade - bottom) / (top - bottom), label: decadeLabel(decade) }))
      : linearTicks(0, top).map((amplitude) => ({ at: height(amplitude), label: formatDisplayNumber(amplitude) })),
    logarithmic
  };
}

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

/** The point of the sweep nearest `x`, a fraction of its frequency range. */
export function nearestCurvePoint(curve: ResponseCurve, x: number): number {
  let nearest = 0;
  for (let index = 1; index < curve.points.length; index += 1) {
    if (Math.abs(curve.points[index]!.x - x) < Math.abs(curve.points[nearest]!.x - x)) nearest = index;
  }
  return nearest;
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
