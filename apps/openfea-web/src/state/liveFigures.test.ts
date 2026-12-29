import { describe, expect, test } from "vitest";
import type { LivePart, UnitField } from "../workers/liveProtocol";
import { createLiveFigures, type LiveColumn, type LiveSetup } from "./liveFigures";

/** One normal stress in MPa for each element corner, all of which move by 1 mm. */
const field = (...stresses: number[]): UnitField => ({
  displacement: Float64Array.of(1, 0, 0),
  cornerStress: Float64Array.from(stresses.flatMap((stress) => [stress, 0, 0, 0, 0])),
  surfaceStress: new Float64Array(6)
});

/** Elements of one corner each: the first at a sharp corner, the others in the rest, none as far as twice the usual distance. */
const part: LivePart = {
  surfaceMesh: { nodes: [[0, 0, 0]], nodeMap: [0] },
  unknowns: 3,
  elementOfCorner: Uint32Array.of(0, 1, 2),
  strengths: Float64Array.of(100, 100, 100),
  regions: Uint8Array.of(1, 0, 0),
  distances: { corner: { usualMm: 1, fromMm: Float64Array.of(1, 1.5, 2) as never, judgedSteps: Uint8Array.of(0, 1, 2) } }
};
const figuresOf = (columns: LiveColumn[], change: Partial<LiveSetup> = {}) => createLiveFigures({ part, columns, goal: { safetyFactor: 25 }, basisFactor: 1, largestMovementMm: 1000, ...change });
const pulled = (id: string, values: UnitField, loadIds = ["L1"]): LiveColumn => ({ id, name: id, loadIds, rest: [], slope: [{ field: values, factor: 1 }] });

describe("live figures of a small part", () => {
  test("read the last step of the curve where the chosen distance is past every element", () => {
    const at = (corner: number) => figuresOf([pulled("A", field(10, 5, 3))], { judgedFromMm: { corner } }).at(1);
    expect(at(1.5).safetyFactor!.value).toBeCloseTo(100 / 3, 9);
    expect(at(2)).toMatchObject({ state: "holds", safetyFactor: { value: expect.closeTo(100 / 3, 9) } });
  });

  test("judge a case that does nothing by the one where its load does something", () => {
    const still = { ...field(0, 0, 0), displacement: new Float64Array(3) };
    const goal = { safetyFactor: 2 };
    expect(figuresOf([pulled("A", still), pulled("B", field(10, 5, 3), ["L1", "L2"])], { goal }).at(1)).toMatchObject({ state: "holds", safetyFactor: { caseName: "B" } });
    expect(figuresOf([pulled("A", still, ["L2"]), pulled("B", field(10, 5, 3))], { goal }).at(1).state).toBe("open");
  });

  test("take what rounding leaves of two loads that cancel for nothing", () => {
    const [push, pull] = [field(10.1, 5.3, 3.7), field(10.1, 5.3, 3.7)];
    const figures = figuresOf([{ id: "A", loadIds: ["L1", "L2"], rest: [{ field: pull, factor: -1234.5 }], slope: [{ field: push, factor: 1 }] }], { goal: { safetyFactor: 0.0001 } });
    for (let step = -20; step <= 20; step += 1) expect(figures.at(1234.5 * (1 + step * 1e-13))).toMatchObject({ state: "open", movementMm: { value: 0 } });
    expect(figures.at(1235).state).toBe("holds");
  });
});
