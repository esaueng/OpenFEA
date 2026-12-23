import { expect, test } from "vitest";
import { spreadLabels, ticksUpTo } from "./stressLines";

test("the scale has round numbers, the last not past its end", () => {
  expect(ticksUpTo(66, 4)).toEqual([0, 20, 40, 60]);
  expect(ticksUpTo(0.57, 7)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  expect(ticksUpTo(8.9, 4)).toEqual([0, 2.5, 5, 7.5]);
  expect(ticksUpTo(50, 5)).toEqual([0, 10, 20, 30, 40, 50]);
});

test("labels keep their order and their distance, and stay in the plot", () => {
  expect(spreadLabels([40, 10, 41], 15, 100)).toEqual([40, 10, 55]);
  expect(spreadLabels([95, 96, 97], 15, 100)).toEqual([70, 85, 100]);
});
