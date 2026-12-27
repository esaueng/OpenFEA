import { describe, expect, test } from "vitest";
import { pulledSize, pullStep, screenPull, steppedSize, stretchOf } from "./arrowPull";

describe("the size of a pulled load", () => {
  test("goes in round steps that fit the size, ten times finer when asked", () => {
    expect([3400, 1000, 500, 1, 0.3, 0.02].map((size) => pullStep(size, false))).toEqual([100, 20, 10, 0.02, 0.01, 0.0005]);
    expect(pullStep(3400, true)).toBe(10);
  });

  test("is twice as large at twice the length, and never zero", () => {
    expect(pulledSize(3400, 2, false)).toBe(6800);
    expect(pulledSize(3400, 1.51, false)).toBe(5100);
    expect(pulledSize(3400, 1.512, true)).toBe(5140);
    expect([pulledSize(3400, 0, false), pulledSize(3400, 0, true)]).toEqual([100, 10]);
    expect(pulledSize(0.3, 1.1, false)).toBe(0.33);
  });

  test("keeps a size that is not round until the pull has reached another", () => {
    expect(pulledSize(3412, 1, false)).toBe(3412);
    expect(pulledSize(3412, 1.01, false)).toBe(3412);
    expect(pulledSize(3412, 1.03, false)).toBe(3500);
  });

  test("steps with the keys to the next round size, up and down", () => {
    expect([steppedSize(3412, 3412, 1, false), steppedSize(3412, 3412, -1, false)]).toEqual([3500, 3400]);
    expect([steppedSize(3400, 3400, 1, false), steppedSize(3400, 3500, 1, false), steppedSize(3400, 3400, 10, false), steppedSize(3400, 3400, -1, true)]).toEqual([3500, 3600, 4400, 3390]);
    expect(steppedSize(3400, 200, -10, false)).toBe(100);
    expect(steppedSize(3400, 40, -1, false)).toBe(40);
    expect(steppedSize(0.3, 0.29, 1, false)).toBe(0.3);
  });
});

describe("a pull on the screen", () => {
  test("follows the arrow, whatever way it points", () => {
    const pull = screenPull({ x: 100, y: 200 }, { x: 100, y: 100 });
    expect([stretchOf(pull, { x: 0, y: -100 }), stretchOf(pull, { x: 80, y: 0 }), stretchOf(pull, { x: 0, y: 50 }), stretchOf(pull, { x: 0, y: 500 })]).toEqual([2, 1, 0.5, 0]);
    const slanted = screenPull({ x: 0, y: 0 }, { x: 60, y: 80 });
    expect(stretchOf(slanted, { x: 30, y: 40 })).toBeCloseTo(1.5);
  });

  test("up is more where the arrow is seen end on", () => {
    const pull = screenPull({ x: 100, y: 200 }, { x: 103, y: 202 });
    expect([stretchOf(pull, { x: 0, y: -120 }), stretchOf(pull, { x: 0, y: 60 })]).toEqual([2, 0.5]);
  });
});
