import type { ResultField } from "@openfea/schema";
import { expect, test } from "vitest";
import { YIELD_SAFETY_FACTOR_BASIS } from "../safetyFactorBasis";
import type { ComparedRun } from "./compare";
import { comparePictures } from "./comparePictures";
import type { ResultData } from "./resultSession";

const data = (values: number[]) => ({
  surfaceMesh: { id: "surface", nodes: values.map((_, index) => [index, 0, 0]), triangles: [] },
  fields: [{ id: "stress", type: "stress", location: "node", values, min: Math.min(...values), max: Math.max(...values), units: "MPa" } as unknown as ResultField]
}) as unknown as ResultData;

/** A run judged at `judged` MPa, without its corner where it leaves one out. */
const side = (judged: number, values: number[], leavesCornerOut: boolean) => ({
  run: { runId: "run", name: "Run", judging: { basis: YIELD_SAFETY_FACTOR_BASIS }, cases: [{ id: "", name: "", figures: [{ id: "stress", value: judged, units: "MPa" }] }], answer: { openPoints: leavesCornerOut ? [{ id: "corner", leftOutWithin: { mm: 4 } }] : [] } } as unknown as ComparedRun,
  caseId: "",
  data: data(values)
});

test("the scale ends at the highest judged stress of the two, and what is beyond is marked", () => {
  // The highest stress of an element is a little above its average at the nodes.
  const { scale } = comparePictures("stress", side(60, [10, 55, 300], true), side(50, [5, 48, 200], true), "SI");
  expect(scale).toMatchObject({ max: 60, markOutOfRange: true });
});

test("nothing that is judged in one of them is marked", () => {
  const { scale } = comparePictures("stress", side(40, [10, 300], true), side(80, [5, 82], false), "SI");
  expect(scale).toMatchObject({ max: 82, markOutOfRange: true });
});

test("the scale is that of the pictures where nothing is left out", () => {
  const { scale } = comparePictures("stress", side(60, [10, 55], false), side(50, [5, 48], false), "SI");
  expect(scale).toMatchObject({ min: 5, max: 55 });
  expect(scale.markOutOfRange).toBeFalsy();
});
