import type { SampleAnalysisType, SampleModelId } from "../../lib/api";
import { gaugePosition } from "../../state/gaugePosition";
import { ACRYLIC, afterPush, ALUMINUM, bending, CANTILEVER, COLUMN, crushesAt, farthestAfterPush, foldsAt, HELD_AT_CELSIUS, SHAPE_COUNT, shakesFree, shaking, vibratesAt, vibrationShape, warmerBy } from "./barFormulas";
import type { Point, Pose } from "./partShapes";

/** What the figure beside the answer says at one place of the slider. */
export interface Reading {
  figure: string;
  caption: string;
  /** Only where something is asked of the part: from 0 to 1 on the gauge, with what is asked at one half. */
  verdict?: { isYes: boolean; position: number };
  words: string;
}

/** A line in a box from 0 to 1, up and to the right, and the place on it that the slider is at. */
export interface Plot { line: (across: number) => number; at?: number }

/** What acts on the free end, in mm. One that is pulled gets longer with the slider. */
export interface Arrow { kind: "pull" | "push" | "shake"; from: Point; length: number; longest?: number }

export interface Demo {
  /** The part in words. */
  part: string;
  type: SampleAnalysisType;
  sample: SampleModelId;
  slider: { name: string; min: number; max: number; step: number; start: number; text: (value: number) => string };
  read: (value: number) => Reading;
  /** `time` is in seconds, much slower than the part itself. */
  pose: (value: number, time: number) => Pose;
  /** It moves by itself: over and over, or once more each time the slider moves. */
  plays?: "on" | "anew";
  plot?: (value: number) => Plot;
  arrow: Arrow;
  /** The load of the sample for this place of the slider, in its own units. */
  load?: (value: number) => number;
  /** How the sample is set, where it cannot be set to this place of the slider. */
  sampleIs?: (value: number) => string | undefined;
}

/** A formula is no more exact than this. */
export const rounded = (value: number): string => value.toLocaleString("en-US", { minimumSignificantDigits: 2, maximumSignificantDigits: 2 });
const whole = (value: number): string => value.toLocaleString("en-US");

const ASKED = { safetyFactor: 2, timesTheLoad: 3 };
const UP: Point = [0, 0, 1];
/** Of a bar with a force across its free end. */
const bent = (at: number) => at * at * (3 - at) / 2;

const ALUMINUM_BAR = "Aluminum bar, 24 × 24 × 180 mm";
const MOST_FORCE = 4_000;
const holds: Demo = {
  type: "static_stress",
  sample: "cantilever",
  part: ALUMINUM_BAR,
  slider: { name: "Load on the free end", min: 100, max: MOST_FORCE, step: 50, start: 1_000, text: (force) => `${whole(force)}\u00a0N` },
  read: (force) => {
    const { safetyFactor, sag } = bending(CANTILEVER, ALUMINUM, force);
    const isYes = safetyFactor >= ASKED.safetyFactor;
    return {
      figure: rounded(safetyFactor),
      caption: `Safety factor, asked ${ASKED.safetyFactor}`,
      verdict: { isYes, position: gaugePosition(safetyFactor, ASKED.safetyFactor, "at_least") },
      words: isYes ? `It holds, and the free end goes down by ${rounded(sag * 1000)}\u00a0mm.`
        : safetyFactor >= 1 ? "It does not break yet, but it has less room than you asked for."
        : "The material gives way at the held end."
    };
  },
  pose: (force) => {
    const { stress } = bending(CANTILEVER, ALUMINUM, force);
    const heat = stress / (ALUMINUM.yieldsAt / ASKED.safetyFactor);
    return { aside: (at) => -0.2 * force / MOST_FORCE * bent(at), tint: (at, off) => heat * (1 - at) * Math.abs(off) };
  },
  arrow: { kind: "pull", from: UP, length: 30, longest: 112 },
  load: (force) => force
};

const FOLDS_AT = foldsAt(COLUMN, ALUMINUM);
const folds: Demo = {
  type: "linear_buckling",
  sample: "column",
  part: "Aluminum post, 15 × 30 × 360 mm",
  slider: { name: "Load on the top", min: 500, max: 15_000, step: 100, start: 3_000, text: (force) => `${whole(force)}\u00a0N` },
  read: (force) => {
    const factor = FOLDS_AT / force;
    const isYes = factor >= ASKED.timesTheLoad;
    return {
      figure: `${rounded(factor)}×`,
      caption: `Folds at, asked ${ASKED.timesTheLoad}×`,
      verdict: { isYes, position: gaugePosition(factor, ASKED.timesTheLoad, "at_least") },
      words: factor < 1 ? `It folds sideways. Its material alone would hold ${rounded(crushesAt(COLUMN, ALUMINUM))}\u00a0N.`
        : isYes ? `It stays straight up to about ${rounded(FOLDS_AT)}\u00a0N.`
        : `It is still straight, but it folds at about ${rounded(FOLDS_AT)}\u00a0N.`
    };
  },
  pose: (force) => {
    const past = Math.max(0, force / FOLDS_AT - 1);
    const aside = Math.min(0.24, 0.4 * Math.sqrt(past));
    return {
      aside: (at) => aside * (1 - Math.cos(Math.PI / 2 * at)),
      tint: (at, off) => 0.1 * Math.min(1, force / FOLDS_AT) + 4 * aside * Math.cos(Math.PI / 2 * at) * (0.35 + 0.65 * Math.abs(off))
    };
  },
  arrow: { kind: "pull", from: UP, length: 40, longest: 112 },
  load: (force) => force
};

/** A square bar has each of them twice, one for each side, so the second shape is not the second frequency of a run. */
const SHAPE_CAPTIONS = ["Its lowest frequency", "In the second shape", "In the third shape"];
const rings: Demo = {
  type: "modal_analysis",
  sample: "cantilever",
  part: ALUMINUM_BAR,
  slider: { name: "Bending shape", min: 1, max: SHAPE_COUNT, step: 1, start: 1, text: (shape) => `${shape} of ${SHAPE_COUNT}` },
  read: (shape) => ({
    figure: `${rounded(vibratesAt(CANTILEVER, ALUMINUM, shape - 1))}\u00a0Hz`,
    caption: SHAPE_CAPTIONS[shape - 1]!,
    words: shape === 1 ? "Knock it, and it swings like this. A motor at this speed would shake it."
      : shape === 2 ? "Faster, it swings in an S, and one place on it stays still."
      : "Faster still, two places on it stay still."
  }),
  pose: (shape, time) => {
    const swing = Math.cos(2 * Math.PI * (0.35 + 0.35 * shape) * time);
    return { aside: (at) => 0.13 * swing * vibrationShape(shape - 1, at), tint: (at) => Math.abs(vibrationShape(shape - 1, at)) };
  },
  plays: "on",
  plot: (shape) => ({ line: (across) => 0.5 + 0.42 * vibrationShape(shape - 1, across) }),
  arrow: { kind: "shake", from: UP, length: 46 }
};

const SHAKEN_TO = 4_500;
/** Drawn on a scale of powers, or the peak would hide the rest. */
const heightOf = (share: number) => Math.min(1, Math.max(0, (Math.log10(share) + 2) / 3.6));
const shakes: Demo = {
  type: "harmonic_response",
  sample: "cantilever",
  part: ALUMINUM_BAR,
  slider: { name: "Shaken with", min: 0, max: SHAKEN_TO, step: 10, start: 450, text: (frequency) => `${whole(frequency)}\u00a0Hz` },
  read: (frequency) => {
    const share = shakesFree(shaking(CANTILEVER, ALUMINUM, frequency));
    const [lowest, second] = [0, 1].map((shape) => vibratesAt(CANTILEVER, ALUMINUM, shape)) as [number, number];
    const isAbove = frequency > lowest;
    return {
      figure: `${rounded(share)}×`,
      caption: "of a steady push",
      words: share > 5 ? "This is one of its own frequencies. Even a small push shakes it far."
        : share > 1.3 ? `${isAbove ? "Just past" : "Close to"} one of its own frequencies, it swings farther already.`
        : !isAbove ? "Shaking this slow bends it like a steady push."
        : Math.abs(frequency / second - 1) < 0.05 ? "Near the next of its own frequencies it moves more again, in an S."
        : share > 0.3 ? "Past its own frequency, it follows the push less and less."
        : "This is too fast for it to follow, so it hardly moves."
    };
  },
  pose: (frequency, time) => {
    const parts = shaking(CANTILEVER, ALUMINUM, frequency);
    const share = shakesFree(parts);
    // What is small stays visible, and the peak stays in the picture.
    const drawn = 0.17 / (share + 3);
    const turn = 2 * Math.PI * (0.5 + 1.3 * frequency / SHAKEN_TO) * time;
    return {
      aside: (at) => drawn * parts.reduce((sum, { share, late }, shape) => sum + share * vibrationShape(shape, at) * Math.cos(turn - late), 0),
      tint: (at) => drawn / 0.15 * Math.hypot(...[Math.cos, Math.sin].map((of) => parts.reduce((sum, { share, late }, shape) => sum + share * vibrationShape(shape, at) * of(late), 0)))
    };
  },
  plays: "on",
  plot: (frequency) => ({ line: (across) => heightOf(shakesFree(shaking(CANTILEVER, ALUMINUM, across * SHAKEN_TO))), at: frequency / SHAKEN_TO }),
  arrow: { kind: "shake", from: UP, length: 46 }
};

const SWING_MS = 1000 / vibratesAt(COLUMN, ACRYLIC, 0);
/** In the picture one swing takes this many seconds, and it is pushed again after so many swings. */
const SHOWN = { swing: 0.9, swings: 7 };
const swings: Demo = {
  type: "dynamic_structural",
  sample: "column",
  part: "Acrylic post, 15 × 30 × 360 mm",
  slider: { name: "The push builds up over", min: 0, max: 100, step: 1, start: 0, text: (rise) => (rise ? `${rise}\u00a0ms` : "At once") },
  read: (rise) => {
    const most = farthestAfterPush(rise / SWING_MS);
    return {
      figure: `${rounded(most)}×`,
      caption: "of a slow push",
      words: most > 1.7 ? "A sudden push swings it almost twice as far as the same push applied slowly."
        : most > 1.08 ? "The push is still quick enough to swing it farther than it comes to rest."
        : "Built up this slowly, the push acts like a steady one."
    };
  },
  pose: (rise, time) => {
    const swing = afterPush((time / SHOWN.swing) % SHOWN.swings, rise / SWING_MS);
    return { aside: (at) => 0.115 * swing * bent(at), tint: (at, off) => 0.5 * swing * (1 - at) * (0.3 + 0.7 * Math.abs(off)) };
  },
  plays: "anew",
  plot: (rise) => ({ line: (across) => afterPush(across * 5, rise / SWING_MS) / 2.1 }),
  arrow: { kind: "push", from: [-1, 0, 0], length: 80 },
  // A study has no time over which its load builds up and then stays.
  sampleIs: (rise) => (rise ? "pushed at once" : undefined)
};

const MOST_FLUX = 50;
const warms: Demo = {
  type: "steady_state_thermal",
  sample: "cantilever",
  part: ALUMINUM_BAR,
  slider: { name: "Heat into the free end", min: 1, max: MOST_FLUX, step: 1, start: 30, text: (flux) => `${flux}\u00a0kW/m²` },
  read: (flux) => ({
    figure: `${rounded(HELD_AT_CELSIUS + warmerBy(CANTILEVER, ALUMINUM, flux * 1000))}\u00a0°C`,
    caption: "At the hot end",
    words: `The held end stays at ${HELD_AT_CELSIUS}\u00a0°C, and in between the temperature falls in a straight line.`
  }),
  pose: (flux) => ({ aside: () => 0, tint: (at) => at * flux / MOST_FLUX }),
  plot: (flux) => ({ line: (across) => 0.08 + 0.84 * across * flux / MOST_FLUX, at: 1 }),
  arrow: { kind: "pull", from: [1, 0, 0], length: 20, longest: 58 },
  load: (flux) => flux * 1000
};

/** For each question a part that answers it at once. */
export const DEMOS: Record<SampleAnalysisType, Demo> = {
  static_stress: holds,
  linear_buckling: folds,
  modal_analysis: rings,
  harmonic_response: shakes,
  dynamic_structural: swings,
  steady_state_thermal: warms
};

/** How a sample is drawn on its card: as its demonstration, or on another part in the same way. */
export function cardPose(sample: SampleModelId, type: SampleAnalysisType, time: number): Pose {
  if (type === "static_stress") {
    // Between here and there and back, once the card is pointed at.
    const push = 0.72 + 0.28 * Math.cos(2 * Math.PI * 0.5 * time);
    const way = sample === "bracket" ? 0.17 : -0.17;
    return { aside: (at) => way * push * bent(at), tint: (at, off) => push * (1 - at) * (0.25 + 0.75 * Math.abs(off)) };
  }
  if (type === "linear_buckling") return DEMOS[type].pose(FOLDS_AT * (1.12 + 0.12 * Math.cos(2 * Math.PI * 0.4 * time)), 0);
  if (type === "modal_analysis") return DEMOS[type].pose(sample === "bracket" ? 1 : 2, time);
  if (type === "harmonic_response") return DEMOS[type].pose(vibratesAt(CANTILEVER, ALUMINUM, 0), time);
  if (type === "dynamic_structural") {
    const { aside, tint } = DEMOS[type].pose(sample === "column" ? 0 : 60, time);
    // The push on the bar comes from above.
    return sample === "column" ? { aside, tint } : { aside: (at) => -aside(at), tint };
  }
  return DEMOS[type].pose(MOST_FLUX, 0);
}

const MOMENTS = Array.from({ length: 80 }, (_, index) => index * 0.04);
/** When the free end is farthest out: how a picture that does not move shows it. */
export const farthestAt = (pose: (time: number) => Pose): number => MOMENTS.reduce((best, time) => (Math.abs(pose(time).aside(1)) > Math.abs(pose(best).aside(1)) + 1e-9 ? time : best), 0);

/** The arrow on the card of a sample, where the load of the sample has one place. */
export function cardArrow(sample: SampleModelId, type: SampleAnalysisType): Arrow | undefined {
  if (sample === "plate" || type === "modal_analysis") return undefined;
  if (type === "harmonic_response") return { kind: "shake", from: sample === "bracket" ? [-1, 0, 0] : UP, length: 46 };
  if (type === "steady_state_thermal") return { kind: "push", from: sample === "bracket" ? UP : [1, 0, 0], length: 44 };
  return { kind: sample === "bracket" ? "pull" : "push", from: sample === "bracket" || type === "dynamic_structural" && sample === "column" ? [-1, 0, 0] : UP, length: 60 };
}
