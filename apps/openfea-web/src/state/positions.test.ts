import { describe, expect, test } from "vitest";
import type { ResultField, ResultSummary } from "@openfea/schema";
import { positionAt, positionsOf, swingName } from "./positions";
import { dynamicResults, staticResults } from "./testSupport";

const field = (type: ResultField["type"], frameIndex: number, timeSeconds: number, values: number[], max = Math.max(...values)): ResultField => ({ id: `${type}-${frameIndex}`, runId: "run-1", type, location: "node", values, min: 0, max, units: "mm", frameIndex, timeSeconds });
const { summary } = dynamicResults("run-1");

describe("the positions a result can be shown at", () => {
  test("a result with one state has none", () => {
    const { summary: still, fields } = staticResults("run-1");
    expect(positionsOf(still, fields)).toBeNull();
    expect(positionsOf(summary, [field("stress", 0, 0, [1])])).toBeNull();
  });

  test("are the saved moments in order, however the solver counted them", () => {
    const fields = [field("stress", 12, 0.015, [3]), field("stress", 0, 0, [1]), field("stress", 7, 0.005, [2])];
    expect(positionsOf(summary, fields)).toMatchObject({ kind: "moments", frameIndexes: [0, 7, 12], seconds: [0, 0.005, 0.015] });
  });

  test("the largest movement is read from the values, whatever range a field states and whichever way it goes", () => {
    const fields = [field("displacement", 0, 0, [0], 4.25), field("displacement", 1, 0.005, [-4.25], 4.25), field("displacement", 2, 0.01, [3], 4.25)];
    expect(positionsOf(summary, fields)).toMatchObject({ largest: 1 });
  });

  test("without movement in memory it is at the moment nearest to the one of the summary", () => {
    const timed = { ...summary, transient: { peakDisplacementTimeSeconds: 0.0052 } } as unknown as ResultSummary;
    expect(positionsOf(timed, [0, 1, 2].map((frame) => field("stress", frame, frame * 0.005, [1])))).toMatchObject({ largest: 1 });
    expect(positionAt([0, 0.005, 0.015], 0.012)).toBe(2);
  });

  test("a full swing of a shape names its ends and its middle", () => {
    const names = Array.from({ length: 24 }, (_, position) => swingName(position, 24));
    expect(names.flatMap((name, position) => (name === "On the way" ? [] : [[position, name]]))).toEqual([[0, "One end"], [6, "Middle"], [12, "Other end"], [18, "Middle"]]);
  });
});
