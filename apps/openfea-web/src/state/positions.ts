import { finiteExtrema } from "@openfea/core";
import { isModeShapeResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { ResultField, ResultSummary } from "@openfea/schema";
import { dynamicPlaybackFrames, modalPhaseFactor } from "../resultFields";

/** All that the part can be shown at, in order: the saved moments of a load over time, or one full swing of a shape. */
export type Positions = {
  /** What the solver calls each position. */
  frameIndexes: readonly number[];
} & (
  | { kind: "moments"; seconds: readonly number[]; /** The position of the largest movement. */ largest: number | null }
  | { kind: "swing" }
);

/** Null where there is nothing to go through. */
export function positionsOf(summary: ResultSummary, fields: ResultField[]): Positions | null {
  const frames = dynamicPlaybackFrames(fields);
  if (frames.length < 2) return null;
  const frameIndexes = frames.map(({ frameIndex }) => frameIndex);
  if (isModeShapeResultSummary(summary)) return { kind: "swing", frameIndexes };
  const seconds = frames.map(({ timeSeconds }) => timeSeconds);
  return { kind: "moments", frameIndexes, seconds, largest: largestMovement(summary, fields, seconds) };
}

/** The position that is shown. While it plays that is the one passed last. */
export const positionShown = ({ frameIndexes }: Positions, ordinal: number) => Math.min(frameIndexes.length - 1, Math.floor(ordinal));

/** The position nearest to a time. */
export function positionAt(seconds: readonly number[], time: number): number {
  return seconds.reduce((nearest, moment, index) => (Math.abs(moment - time) < Math.abs(seconds[nearest]! - time) ? index : nearest), 0);
}

/** The ends of a swing are its largest amplitudes; the second one is the first turned round. */
export function swingName(position: number, count: number): string {
  const share = modalPhaseFactor(position, count);
  if (Math.abs(share) < 1e-9) return "Middle";
  if (Math.abs(share) < 1 - 1e-9) return "On the way";
  return share > 0 ? "One end" : "Other end";
}

/** Read from the values: a field's own range can be that of the whole run. */
function largestMovement(summary: ResultSummary, fields: readonly ResultField[], seconds: readonly number[]): number | null {
  let largest: { size: number; time: number } | null = null;
  for (const { type, timeSeconds, values } of fields) {
    if (type !== "displacement" || timeSeconds === undefined) continue;
    const size = finiteExtrema(values, Math.abs)?.max ?? 0;
    if (size > (largest?.size ?? 0)) largest = { size, time: timeSeconds };
  }
  const time = largest?.time ?? (isStructuralResultSummary(summary) ? summary.transient?.peakDisplacementTimeSeconds : undefined);
  return time === undefined ? null : positionAt(seconds, time);
}
