import { describe, expect, test } from "vitest";
import type { MeshConvergenceRecord, StressCurve, StressRegions } from "@openfea/schema";
import { meshesAgreeFromMm, regionsBeyond, stressBeyond } from "./stressCurve";

type Values = Array<[fromMm: number, stress: number, safetyFactor?: number]>;

const pointMm: [number, number, number] = [1, 2, 3];
const curve = (values: Values, usualMm = 4): StressCurve => ({
  usualMm, meshMm: values[1]?.[0] ?? 0, steps: values.map(([fromMm, stress, safetyFactor]) => ({ fromMm, stress, pointMm, ...(safetyFactor ? { safetyFactor } : {}) }))
});
const place = (values: Values, usualMm?: number) => ({ stress: values[0]![1], pointMm, bandMm: 4, curve: curve(values, usualMm) });

describe("reading beyond a distance", () => {
  const steps = curve([[0, 100], [2, 60], [4, 40], [8, 30]]);

  test.each([[0, 100], [1.9, 100], [2, 60], [3.99, 60], [4, 40], [7.9, 40], [8, 30], [500, 30]])("%d mm reads %d: between two steps, and past the last, the value that judges more", (distance, stress) => {
    expect(stressBeyond(steps, distance).stress).toBe(stress);
  });

  test("the last digit of a distance does not matter", () => {
    expect(stressBeyond(curve([[0, 100], [4.800000000000001, 40]]), 4.8).stress).toBe(40);
  });
});

describe("the rest of the part beyond chosen distances", () => {
  const corner = place([[0, 100], [2, 70], [4, 40], [8, 25]]);
  const heldEdge = place([[0, 80], [2, 55], [4, 40], [8, 30]]);
  const regions: StressRegions = { corner, held_edge: heldEdge, rest: { stress: 40, pointMm } };
  const restAt = (judgedFromMm: Parameters<typeof regionsBeyond>[1], of = regions) => regionsBeyond(of, judgedFromMm)?.rest?.stress;

  test("nothing chosen leaves them as they are", () => {
    expect(regionsBeyond(regions, {})).toBe(regions);
    const { rest } = regions;
    expect(regionsBeyond<StressRegions>({ rest }, { corner: 1 })).toEqual({ rest });
  });

  test("one distance reads its own curve, in which the other place is left out as usual", () => {
    expect(restAt({ corner: 2 })).toBe(70);
    expect(restAt({ corner: 8 })).toBe(25);
    expect(restAt({ held_edge: 3 })).toBe(55);
  });

  test("two never judge less than what lies beyond both", () => {
    // Both nearer: what either lets in again counts.
    expect(restAt({ corner: 2, held_edge: 2 })).toBe(70);
    // One nearer: only its curve holds what it lets in.
    expect(restAt({ corner: 8, held_edge: 2 })).toBe(55);
    expect(restAt({ corner: 2, held_edge: 8 })).toBe(70);
    // Both farther out: neither curve holds less than what is left.
    expect(restAt({ corner: 8, held_edge: 8 })).toBe(25);
  });

  test("the highest stress of the rest counts at the place that leaves it out, not nowhere", () => {
    // A hole 6 mm from the corner carries more than the corner does, and is far from the held edge.
    const hole = { stress: 120, safetyFactor: 2, pointMm: [6, 0, 0] as [number, number, number] };
    const beside: StressRegions = { corner: { ...place([[0, 120], [8, 25]]), stress: 100 }, held_edge: { ...place([[0, 120], [8, 120]]), stress: 80 }, rest: hole };
    expect(regionsBeyond(beside, { corner: 8 })).toMatchObject({ corner: { ...hole, bandMm: 4, curve: beside.corner!.curve }, held_edge: { stress: 80 }, rest: { stress: 25 } });
    expect(regionsBeyond(beside, { corner: 8, held_edge: 8 })).toMatchObject({ corner: hole, held_edge: { stress: 80 }, rest: { stress: 25 } });
    // Still judged, it belongs to neither.
    expect(regionsBeyond(beside, { corner: 7, held_edge: 8 })).toMatchObject({ corner: { stress: 100 }, held_edge: { stress: 80 }, rest: { stress: 120 } });
    expect(regionsBeyond(beside, { corner: 2, held_edge: 8 })).toMatchObject({ corner: { stress: 100 }, rest: { stress: 120 } });
  });

  test("the lower safety factor counts, not the higher stress", () => {
    const strong = place([[0, 100, 2], [2, 90, 3]]);
    const weak = place([[0, 50, 1.5], [2, 20, 2.5]]);
    expect(restAt({ corner: 2, held_edge: 2 }, { corner: strong, held_edge: weak })).toBe(20);
  });

  test("where no element lies beyond the usual distance, none is judged farther out", () => {
    const small: StressRegions = { corner: place([[0, 100], [2, 70]]) };
    expect(regionsBeyond(small, { corner: 4 })).toBe(small);
    expect(restAt({ corner: 2 }, small)).toBe(70);
  });

  test("a result without the values cannot tell", () => {
    const older: StressRegions = { ...regions, corner: { ...corner, curve: undefined } };
    expect(regionsBeyond(older, { corner: 8 })).toBeUndefined();
    expect(restAt({ held_edge: 8 }, older)).toBe(30);
  });
});

describe("where the meshes agree", () => {
  const recordOf = (...meshes: Array<Values | null>): Pick<MeshConvergenceRecord, "rungs"> => ({
    rungs: meshes.map((values, mesh) => ({
      requestedPreset: (["coarse", "medium", "fine"] as const)[mesh]!, status: "complete", elementType: "Tet10", actualElementCount: 1000 * 3 ** mesh,
      regions: { ...(values ? { corner: place(values) } : {}), rest: { stress: 40, pointMm } }
    }))
  });

  test("is the smallest distance from which on the last two stay within 5 percent", () => {
    const record = recordOf([[0, 150], [6, 60]], [[0, 226], [2, 90], [5, 41], [8, 30]], [[0, 319], [1, 160], [2, 120], [5, 42], [8, 30.5]]);
    expect(meshesAgreeFromMm(record, "corner")).toBe(5);
    expect(meshesAgreeFromMm(record, "held_edge")).toBeUndefined();
  });

  test("a step that one mesh takes a little farther out does not part them, one it takes much farther out does", () => {
    const with40Until = (distance: number) => recordOf([[0, 150]], [[0, 226], [4, 40], [8, 30]], [[0, 319], [4, 41], [distance, 30]]);
    expect(meshesAgreeFromMm(with40Until(8.9), "corner")).toBe(4);
    expect(meshesAgreeFromMm(with40Until(9.9), "corner")).toBe(9.9);
  });

  test("is nowhere where they still differ about one wall away, and everywhere where they agree at the corner itself", () => {
    expect(meshesAgreeFromMm(recordOf([[0, 150]], [[0, 226], [2, 90]], [[0, 319], [2, 120]]), "corner")).toBeUndefined();
    expect(meshesAgreeFromMm(recordOf([[0, 90]], [[0, 99], [2, 50]], [[0, 100], [2, 51]]), "corner")).toBe(0);
  });

  test("is not told by meshes that cannot be compared or kept no values", () => {
    const agreeing: Values = [[0, 100], [4, 40]];
    expect(meshesAgreeFromMm(recordOf(agreeing, agreeing, null), "corner")).toBeUndefined();
    const { rungs } = recordOf(agreeing, agreeing, agreeing);
    expect(meshesAgreeFromMm({ rungs: rungs.map((rung) => ({ ...rung, actualElementCount: 1000 })) }, "corner")).toBeUndefined();
  });
});
