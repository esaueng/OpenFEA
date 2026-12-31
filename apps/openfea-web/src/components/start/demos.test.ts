import { describe, expect, test } from "vitest";
import type { SampleAnalysisType } from "../../lib/api";
import { BLOCK_SAMPLE_DIMENSIONS } from "../../blockSampleGeometry";
import { sampleStudySetup } from "../../sampleStudies";
import { SAMPLE_ANALYSIS_OPTIONS } from "../sampleAnalysisOptions";
import { sampleStudiesFor } from "../sampleOptions";
import { cardArrow, cardPose, DEMOS, farthestAt } from "./demos";
import { arrowTo, COARSE, cornersOf, drawPart, partShape, viewOn, type Pose, type ScreenPoint } from "./partShapes";

const TYPES = SAMPLE_ANALYSIS_OPTIONS.map(({ id }) => id);
const placesOf = (type: SampleAnalysisType) => {
  const { slider: { min, max } } = DEMOS[type];
  return Array.from({ length: 21 }, (_, index) => min + (max - min) * index / 20);
};
const cornersIn = (drawings: ReturnType<typeof drawPart>) => drawings.flatMap(({ faces }) => faces.flatMap(({ points }) => points));
const read = (type: SampleAnalysisType, value: number) => DEMOS[type].read(value);

describe.each(TYPES)("the demonstration of %s", (type) => {
  const demo = DEMOS[type];

  test("is one of the samples, and says its material and its sizes", () => {
    expect(sampleStudiesFor(type).map(({ id }) => id)).toContain(demo.sample);
    const sizes = Object.values(BLOCK_SAMPLE_DIMENSIONS[demo.sample as "cantilever" | "column"]).filter((size) => typeof size === "number");
    for (const size of sizes) expect(demo.part).toMatch(new RegExp(`\\b${size}\\b`));
    const { materialId } = sampleStudySetup(demo.sample, type);
    expect(demo.part.startsWith(materialId === "mat-acrylic" ? "Acrylic" : "Aluminum")).toBe(true);
  });

  test("has a figure and words at every place of its slider, and a gauge that agrees with them", () => {
    expect(demo.slider.start).toBeGreaterThanOrEqual(demo.slider.min);
    expect((demo.slider.start - demo.slider.min) % demo.slider.step).toBe(0);
    for (const value of placesOf(type)) {
      const { figure, caption, verdict, words } = read(type, type === "modal_analysis" ? Math.round(value) : value);
      expect(figure).toMatch(/^[\d,.]+/);
      expect(caption && words).toBeTruthy();
      if (verdict) expect(verdict.position >= 0.5).toBe(verdict.isYes);
      const line = demo.plot?.(Math.max(1, Math.round(value))).line;
      if (line) for (const across of [0, 0.13, 0.5, 1]) expect(Math.abs(line(across) - 0.5)).toBeLessThanOrEqual(0.5);
    }
  });

  test("stays in its picture, and so does its arrow", () => {
    const shape = partShape(demo.sample);
    const view = viewOn(cornersOf(shape), 700, 440);
    const isIn = ([x, y]: ScreenPoint) => x > -14 && x < 714 && y > -14 && y < 454;
    for (const value of placesOf(type)) {
      const at = type === "modal_analysis" ? Math.round(value) : value;
      const share = (value - demo.slider.min) / (demo.slider.max - demo.slider.min);
      for (const time of [0, 0.21, 0.43, 0.9, 1.7]) {
        const pose = demo.pose(at, time);
        for (const corner of cornersIn(drawPart(shape, view, pose, COARSE))) expect(isIn(corner), `${value} at ${time}: ${corner}`).toBe(true);
        const { length, longest = length, from } = demo.arrow;
        const { head } = arrowTo(shape, view, pose, { from, length: length + (longest - length) * share });
        expect(isIn(head)).toBe(true);
      }
    }
  });
});

test("the words change where the answer does", () => {
  expect(read("static_stress", 1_000).words).toMatch(/^It holds/);
  expect(read("static_stress", 2_500).words).toMatch(/less room than you asked for/);
  expect(read("static_stress", 4_000).words).toMatch(/gives way/);
  expect(read("linear_buckling", 3_000).words).toMatch(/^It stays straight/);
  expect(read("linear_buckling", 5_000).words).toMatch(/^It is still straight/);
  expect(read("linear_buckling", 13_000).words).toMatch(/^It folds sideways\. Its material alone would hold 120,000/);
  expect([10, 450, 700, 800].map((frequency) => read("harmonic_response", frequency).words.split(/[ ,.]/)[0])).toEqual(["Shaking", "Close", "Just", "Past"]);
  expect(read("harmonic_response", 600).words).toMatch(/one of its own frequencies/);
  expect(read("harmonic_response", 3_550).words).toMatch(/next of its own frequencies/);
  expect(read("dynamic_structural", 0).figure).toBe("1.9×");
  expect(read("dynamic_structural", 100).words).toMatch(/acts like a steady one/);
  expect(read("steady_state_thermal", 10).figure).toMatch(/^31\s°C$/);
});

test("the bar is only said to hardly move where it does", () => {
  const { min, max, step } = DEMOS.harmonic_response.slider;
  for (let frequency = min; frequency <= max; frequency += step) {
    const { figure, words } = read("harmonic_response", frequency);
    if (words.includes("hardly moves")) expect(parseFloat(figure), `${frequency} Hz`).toBeLessThanOrEqual(0.3);
    if (words.includes("like a steady push")) expect(Math.abs(parseFloat(figure) - 1), `${frequency} Hz`).toBeLessThan(0.31);
  }
});

test("a square bar bends in each shape to both sides, so no shape but the first is called by the number of its frequency", () => {
  expect([1, 2, 3].map((shape) => read("modal_analysis", shape).caption)).toEqual(["Its lowest frequency", "In the second shape", "In the third shape"]);
});

test("a push that builds up is said to be no setting of the sample, which is pushed at once", () => {
  const { sample, sampleIs, slider: { max } } = DEMOS.dynamic_structural;
  expect(sampleStudySetup(sample, "dynamic_structural").solverSettings).toMatchObject({ loadProfile: "step" });
  expect(sampleIs!(0)).toBeUndefined();
  expect(sampleIs!(max)).toBe("pushed at once");
});

test("a load goes to the sample in the unit the sample has", () => {
  for (const type of ["static_stress", "linear_buckling", "steady_state_thermal"] as const) {
    const { sample, load, slider: { min, max } } = DEMOS[type];
    const own = sampleStudySetup(sample, type).loads[0]!.parameters.value as number;
    // What the sample has is on the slider as well.
    expect(own).toBeGreaterThanOrEqual(load!(min));
    expect(own).toBeLessThanOrEqual(load!(max));
  }
  for (const type of ["modal_analysis", "harmonic_response", "dynamic_structural"] as const) expect(DEMOS[type].load).toBeUndefined();
});

describe("the pictures of the samples", () => {
  const all = TYPES.flatMap((type) => sampleStudiesFor(type).map(({ id }) => [id, type] as const));

  test.each(all)("%s, %s: shows it moved or warm, inside the card", (sample, type) => {
    const pose = (time: number): Pose => cardPose(sample, type, time);
    const still = pose(farthestAt(pose));
    expect(type === "steady_state_thermal" ? still.tint(1, 0) : Math.abs(still.aside(1))).toBeGreaterThan(0.03);
    const shape = partShape(sample);
    const view = viewOn(cornersOf(shape), 212, 104);
    for (const [x, y] of cornersIn(drawPart(shape, view, still, COARSE))) expect(x > -14 && x < 226 && y > -14 && y < 118, `${x}, ${y}`).toBe(true);
    if (type === "modal_analysis" || sample === "plate") expect(cardArrow(sample, type)).toBeUndefined();
    else expect(cardArrow(sample, type)).toBeDefined();
  });
});
