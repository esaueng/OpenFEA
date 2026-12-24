import { describe, expect, test } from "vitest";
import { nearestCurvePoint, placeOfAsked, responseAtModes, responseCurve, valueCurve } from "./valueCurve";
import { frequencyResponse } from "./newAnalysisFixtures";

describe("frequency response curve", () => {
  test("keeps every point inside the plot and marks the largest amplitude", () => {
    const curve = responseCurve(frequencyResponse);
    expect(curve.points.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
    expect(frequencyResponse.frequenciesHz[curve.peak]).toBe(120);
    expect(curve.xTicks.map((tick) => tick.label)).toEqual(["0", "200", "400", "600"]);
  });

  test("uses a logarithmic scale only when the amplitudes spread too far for a linear one", () => {
    expect(responseCurve(frequencyResponse).logarithmic).toBe(true);
    const flat = responseCurve({ frequenciesHz: [0, 50, 100], displacementAmplitudes: [1, 1.5, 1.2] });
    expect(flat.logarithmic).toBe(false);
    expect(flat.yTicks[0]!.label).toBe("0");
    // A silent end of the sweep has no logarithm, so the scale stays linear.
    expect(responseCurve({ frequenciesHz: [0, 50, 100], displacementAmplitudes: [0, 1, 0.001] }).logarithmic).toBe(false);
  });

  test("survives a sweep that never moves the part", () => {
    const still = responseCurve({ frequenciesHz: [10, 20], displacementAmplitudes: [0, 0] });
    expect(still.points).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
  });

  test("reads the nearest solved frequency", () => {
    const curve = responseCurve(frequencyResponse);
    expect(frequencyResponse.frequenciesHz[nearestCurvePoint(curve, 0.5)]).toBe(300);
    expect(nearestCurvePoint(curve, -3)).toBe(0);
  });

  test("reads the resonance at each natural frequency and none outside the sweep", () => {
    const [first, second, beyond] = responseAtModes(frequencyResponse);
    expect(first!.amplitude).toBe(Math.max(...frequencyResponse.displacementAmplitudes));
    expect(second!.amplitude).toBeGreaterThan(0);
    expect(beyond).toEqual({ frequencyHz: 900 });
  });

  test("reads each of two close modes at its own frequency, not at the neighbour's peak", () => {
    // 102 Hz lies within three damping bandwidths of 100 Hz, and between two solved frequencies.
    const [weak, strong] = responseAtModes({ frequenciesHz: [98, 100, 101, 103, 104], displacementAmplitudes: [2, 4, 6, 10, 5], modeFrequenciesHz: [100, 102] });
    expect(weak).toEqual({ frequencyHz: 100, amplitude: 4 });
    expect(strong).toEqual({ frequencyHz: 102, amplitude: 8 });
  });
});

describe("a value over time", () => {
  const seconds = [0, 1, 2, 3];
  const asked = (value: number) => valueCurve(seconds, [0, 4, 2, 3], { asked: value });

  test("leaves room for what is asked, but not where that would press the curve flat", () => {
    expect(asked(6)).toMatchObject({ asked: expect.closeTo(6 / 6.48), points: { 1: { y: expect.closeTo(4 / 6.48) } } });
    expect(asked(2).asked).toBeCloseTo(2 / 4.32);
    expect(asked(40).asked).toBeUndefined();
    expect(asked(40).points).toEqual(asked(2).points);
  });

  test("starts below zero where the values do, and ends where they stop to matter", () => {
    const pressed = valueCurve(seconds, [0, -4, -2, -3]);
    expect(pressed.points.map(({ y }) => y)).toEqual([1, expect.closeTo(1 - 4 / 4.32), expect.closeTo(1 - 2 / 4.32), expect.closeTo(1 - 3 / 4.32)]);
    const factor = valueCurve(seconds, [Infinity, 8, 3, 6], { top: 12 });
    expect(factor.points.map(({ isCut }) => isCut ?? false)).toEqual([true, false, false, false]);
    expect(factor.cutAbove).toBe(12);
    expect(asked(6).cutAbove).toBeUndefined();
    expect(factor.logarithmic).toBe(false);
  });

  test("can have what is asked along the other axis, and a scale up to a whole", () => {
    const load = (askedAlong: number) => valueCurve([0, 1, 2], [0, 40, 80], { askedAlong, upTo: 100 });
    expect(load(1)).toMatchObject({ asked: 0.5, isAskedAlong: true, points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.4 }, { x: 1, y: 0.8 }] });
    expect(load(4).asked).toBeCloseTo(1 / 1.08);
    expect(load(40).asked).toBeUndefined();
    expect(load(40).points[2]!.x).toBe(1);
  });

  test("is read at the height that is pointed at where several values stand over one place", () => {
    const upright = valueCurve([0, 0, 0, 1], [0, 1, 2, 4]);
    expect([0, 0.3, 0.6].map((y) => nearestCurvePoint(upright, 0, y))).toEqual([0, 1, 2]);
  });

  test("puts the words of what is asked where they hide none of the curve", () => {
    const at = (values: number[], asked: number) => placeOfAsked(valueCurve(values.map((_, index) => index), values, { asked }), 0.3, 0.1);
    // Clear on every side: over the line, at its right end.
    expect(at([3, 3, 3, 3], 2)).toEqual({ startsHere: false, isAbove: true });
    // It ends just over what is asked, so the words go to the start, and under the line where it also starts there.
    expect(at([20, 9, 8, 7.4], 7)).toEqual({ startsHere: true, isAbove: true });
    expect(at([7.3, 20, 9, 7.4], 7)).toEqual({ startsHere: false, isAbove: false });
    // What is asked along the other axis has its words beside an upright line.
    const along = (values: number[]) => placeOfAsked(valueCurve([0, 1, 2], values, { askedAlong: 1 }), 0.3, 0.1);
    expect(along([0, 40, 80])).toEqual({ startsHere: false, isAbove: true });
    expect(along([80, 79, 0])).toEqual({ startsHere: false, isAbove: false });
    // Near an end of the axis only the side toward the middle has room for them.
    const startsAt = (askedAlong: number) => placeOfAsked(valueCurve([0, 1, 2], [40, 40, 40], { askedAlong }), 0.3, 0.1).startsHere;
    expect([startsAt(0.2), startsAt(1.9)]).toEqual([true, false]);
  });
});
