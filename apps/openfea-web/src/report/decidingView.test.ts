import { describe, expect, test } from "vitest";
import type { RunVariantResult } from "@openfea/schema";
import type { AnalysisAnswer } from "../state/analysisAnswers";
import { askRun, summaryOf } from "../state/analysisAnswers.testSupport";
import type { Answer, Deciding } from "../state/answer";
import type { ResultData } from "../state/resultSession";
import { computedResults } from "../state/testSupport";
import { decidingData, decidingMarks, decidingMode } from "./decidingView";

const answerWith = (decides: Deciding | undefined, rest: Partial<Answer> = {}) => ({ kind: "yes", decides, ...rest }) as Answer;
const peakLocations = { stress: { surfaceMeshId: "surface", surfaceNodeIndex: 1 }, displacement: { surfaceMeshId: "surface", surfaceNodeIndex: 2 } };
const bundle = computedResults("run-1");
const run = { ...bundle, summary: { ...bundle.summary, peakLocations } } as unknown as ResultData;
const withRegions = (regions: Record<string, number>) => ({
  ...run,
  summary: { ...run.summary, maxStress: Math.max(...Object.values(regions)), solveRecord: { stress: { regions: Object.fromEntries(Object.entries(regions).map(([region, stress]) => [region, { stress, pointMm: [0, 0, 0] }])) } } }
}) as unknown as ResultData;

describe("the picture of what decides", () => {
  test("is of the load case that decides, and else of the one that is open", async () => {
    const side = { ...computedResults("run-1", 150), id: "side", name: "Side", kind: "case" };
    const two = { ...run, variants: [{ ...run, id: "down", name: "Down", kind: "case" }, side], variantRefs: [], activeVariantId: "down" } as unknown as ResultData;
    const read = async (id: string) => (id === "side" ? side : Promise.reject(new Error("gone"))) as RunVariantResult;
    expect(await decidingData(two, answerWith({ quantity: "safety_factor", place: { variantId: "side" } }), read)).toMatchObject({ activeVariantId: "side", summary: { maxStress: 150 } });
    expect(await decidingData(two, answerWith({ quantity: "safety_factor", place: { variantId: "down" } }), read)).toBe(two);
    expect(await decidingData(two, null, read)).toBe(two);
    // Of a run over time one case is in memory. The limit that a case passes decides like a goal.
    const one = { ...two, variants: two.variants.slice(0, 1), variantRefs: [{ id: "down", name: "Down", kind: "case", persistedSeparately: true }, { id: "side", name: "Side", kind: "case", persistedSeparately: true }] } as ResultData;
    const stopped = (variantId: string) => ({ kind: "no", goals: [], figuresAreUnreal: false, limit: { found: "0.8", place: { variantId } } }) as unknown as AnalysisAnswer;
    expect(await decidingData(one, stopped("side"), read)).toMatchObject({ activeVariantId: "side", variants: [{ id: "side" }] });
    expect(await decidingData(one, stopped("lost"), read)).toBe(one);
  });

  test("marks the highest value of the quantity that decides", () => {
    expect(decidingMarks(run, answerWith({ quantity: "safety_factor", value: "60 MPa, safety factor 4.6", place: {} }))).toEqual([{ resultMode: "stress", label: "Decides: 60 MPa, safety factor 4.6", location: peakLocations.stress }]);
    expect(decidingMarks(run, answerWith({ quantity: "movement", value: "0.2 mm", place: {} }))).toMatchObject([{ resultMode: "displacement", location: peakLocations.displacement }]);
    // Without a goal nothing is decided.
    expect(decidingMarks(run, answerWith({ quantity: "movement", value: "0.2 mm", place: {} }, { kind: "figures" }))[0]!.label).toBe("0.2 mm");
  });

  test("marks the place away from the open one at the node next to it", () => {
    // The surface is in metres, the place in millimetres.
    const pointMm: [number, number, number] = [100, 0, 0];
    expect(decidingMarks(withRegions({ rest: 40, corner: 60 }), answerWith({ quantity: "safety_factor", value: "40 MPa", place: { region: "rest", pointMm } }))[0]!.location).toEqual({ surfaceMeshId: "surface", surfaceNodeIndex: 0 });
  });

  test("marks the highest stress once, although its element and its region name two places for it", () => {
    const corner = { quantity: "safety_factor", value: "60 MPa, safety factor 4.6", place: { region: "corner", pointMm: [0, 0, 0] } } satisfies Deciding;
    const shown = withRegions({ corner: 60, rest: 40 });
    expect(decidingMarks(shown, answerWith(corner))).toEqual([{ resultMode: "stress", label: "Decides: 60 MPa, safety factor 4.6", location: peakLocations.stress }]);
    // The place with the judged stress stands beside the open one, unless it is in another load case.
    const judgedStress = { quantity: "safety_factor", value: "40 MPa, safety factor 6.9", place: { region: "rest", pointMm: [0, 0, 0] } } satisfies Deciding;
    expect(decidingMarks(shown, answerWith(corner, { kind: "undecided", judgedStress })).map(({ label }) => label)).toEqual(["Open: 60 MPa, safety factor 4.6", "Judged: 40 MPa, safety factor 6.9"]);
    expect(decidingMarks(shown, answerWith(corner, { kind: "undecided", judgedStress: { ...judgedStress, place: { ...judgedStress.place, variantId: "side" } } }))).toHaveLength(1);
    expect(decidingMarks(shown, answerWith(judgedStress, { judgedStress }))).toHaveLength(1);
  });

  test("marks the judged stress where it is, not at the highest one that a farther distance leaves out", () => {
    const farther = { quantity: "safety_factor", value: "30 MPa", place: { region: "rest", pointMm: [100, 0, 0] } } satisfies Deciding;
    expect(decidingMarks(withRegions({ rest: 60, corner: 50 }), answerWith(farther))[0]!.location).toEqual({ surfaceMeshId: "surface", surfaceNodeIndex: 0 });
  });

  test("marks nothing where the run cannot tell the value", () => {
    expect(decidingMarks(run, answerWith({ quantity: "safety_factor", place: {} }))).toEqual([]);
    expect(decidingMarks(run, answerWith(undefined))).toEqual([]);
  });
});

test("the shape in the picture is the one the answer rests on, and the lowest where nothing is asked", () => {
  const summary = summaryOf("modal5");
  // The second one lies in the band.
  expect(decidingMode(summary, askRun({ run: "modal5", goal: { clearBandHz: [45, 65] } }))).toBe(2);
  expect(decidingMode(summary, askRun({ run: "modal5", goal: {} }))).toBeUndefined();
  expect(decidingMode(summary, null)).toBeUndefined();
});
