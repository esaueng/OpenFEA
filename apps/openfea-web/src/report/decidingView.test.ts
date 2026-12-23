import { describe, expect, test } from "vitest";
import type { Answer, Deciding } from "../state/answer";
import type { ResultData } from "../state/resultSession";
import { computedResults } from "../state/testSupport";
import { decidingData, decidingMark } from "./decidingView";

const answerWith = (decides: Deciding | undefined, goals: unknown[] = [{}]) => ({ goals, decides }) as Answer;
const peakLocations = { stress: { surfaceMeshId: "surface", surfaceNodeIndex: 1 }, displacement: { surfaceMeshId: "surface", surfaceNodeIndex: 2 } };
const bundle = computedResults("run-1");
const run = { ...bundle, summary: { ...bundle.summary, peakLocations } } as unknown as ResultData;

describe("the picture of what decides", () => {
  test("is of the load case that decides, and else of the one that is open", () => {
    const side = { ...computedResults("run-1", 150), id: "side", name: "Side", kind: "case" };
    const two = { ...run, variants: [{ ...run, id: "down", name: "Down", kind: "case" }, side], variantRefs: [], activeVariantId: "down" } as unknown as ResultData;
    expect(decidingData(two, answerWith({ quantity: "safety_factor", place: { variantId: "side" } }))).toMatchObject({ activeVariantId: "side", summary: { maxStress: 150 } });
    expect(decidingData(two, answerWith({ quantity: "safety_factor", place: { variantId: "down" } }))).toBe(two);
    expect(decidingData(two, null)).toBe(two);
  });

  test("marks the highest value of the quantity that decides", () => {
    expect(decidingMark(run, answerWith({ quantity: "safety_factor", value: "60 MPa, safety factor 4.6", place: {} }))).toEqual({ resultMode: "stress", label: "Decides: 60 MPa, safety factor 4.6", location: peakLocations.stress });
    expect(decidingMark(run, answerWith({ quantity: "movement", value: "0.2 mm", place: {} }))).toMatchObject({ resultMode: "displacement", location: peakLocations.displacement });
    // Without a goal nothing is decided.
    expect(decidingMark(run, answerWith({ quantity: "movement", value: "0.2 mm", place: {} }, []))?.label).toBe("0.2 mm");
  });

  test("marks the place away from the open one at the node next to it", () => {
    // The surface is in metres, the place in millimetres.
    const pointMm: [number, number, number] = [900, 0, 0];
    expect(decidingMark(run, answerWith({ quantity: "safety_factor", value: "40 MPa", place: { pointMm } }))?.location).toEqual({ surfaceMeshId: "surface", surfaceNodeIndex: 1 });
  });

  test("marks nothing where the run cannot tell the value", () => {
    expect(decidingMark(run, answerWith({ quantity: "safety_factor", place: {} }))).toBeNull();
    expect(decidingMark(run, answerWith(undefined))).toBeNull();
  });
});
