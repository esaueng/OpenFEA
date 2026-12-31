import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { gaugePosition } from "../gaugePosition";
import type { AnalysisAnswer, AnalysisGoal } from "./analysisAnswers";
import type { Answer, GoalResult } from "./answer";
import { foundFactor, gaugeOfAnswer, gaugeOfGoal, gaugeOfLive, goalPositions, runPosition } from "./goalGauge";
import type { LiveFigures } from "./liveFigures";
import { sampleProject } from "./testSupport";

const { study } = await sampleProject();
const asking = (goal: object, type = study.type) => ({ ...study, type, goal }) as Study;
const factor = { quantity: "safety_factor", value: 4, limit: 2, found: "4", asked: "2", state: "met" } as GoalResult;
const movement = { quantity: "movement", value: 0.9, limit: 1, found: "0.9 mm", asked: "1 mm", state: "met" } as GoalResult;
/** The first goal decides. */
const answerOf = (...goals: GoalResult[]) => ({ kind: "met", goals, decides: goals[0] && { quantity: goals[0].quantity, value: goals[0].found } }) as unknown as Answer;

describe("where the mark stands", () => {
  test("a goal that is just met is at the top, whichever way it is asked, and better is always further right", () => {
    expect(gaugePosition(2, 2, "at_least")).toBe(0.5);
    expect(gaugePosition(2, 2, "at_most")).toBe(0.5);
    expect(gaugePosition(4, 2, "at_least")).toBeCloseTo(gaugePosition(1, 2, "at_most"));
    expect(gaugePosition(3, 2, "at_least")).toBeGreaterThan(0.5);
    expect(gaugePosition(3, 2, "at_most")).toBeLessThan(0.5);
  });

  test("it stays on the scale, however far off the value is", () => {
    for (const [value, limit] of [[0, 2], [1e12, 2], [Number.POSITIVE_INFINITY, 2], [0, 0], [3, 0]] as const) {
      for (const sense of ["at_least", "at_most"] as const) {
        const position = gaugePosition(value, limit, sense);
        expect(position).toBeGreaterThanOrEqual(0);
        expect(position).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("the figure beside an answer", () => {
  test("of two goals it is the one with less room", () => {
    expect(gaugeOfAnswer(answerOf(factor, movement), study, "met")).toMatchObject({ found: "0.9 mm", caption: "Moves", asked: "allowed 1 mm", tone: "met", isSettled: true });
  });

  test("it says no more than the word of the answer", () => {
    for (const sign of ["probable", "undecided"] as const) expect(gaugeOfAnswer(answerOf(factor), study, sign)).toMatchObject({ tone: sign, isSettled: false });
    for (const sign of [undefined, "outdated", "problem", "question", "before"] as const) expect(gaugeOfAnswer(answerOf(factor), study, sign)).toBeNull();
  });

  test("any other word than yes has the goal it hangs on beside it, also when another has less room", () => {
    expect(gaugeOfAnswer(answerOf(factor, movement), study, "undecided")).toMatchObject({ caption: "Safety factor", tone: "undecided" });
    const short = { ...factor, value: 1.5, found: "1.5", state: "missed" } as GoalResult;
    expect(gaugeOfAnswer(answerOf(short, movement), study, "missed")).toMatchObject({ found: "1.5", tone: "missed", isSettled: true });
  });

  test("a figure at a part of the load has no place on the scale, though it is missed there already", () => {
    const partly = { ...answerOf({ ...factor, value: 0.5, state: "missed" }), isOfPartLoad: true } as Answer;
    expect(gaugeOfAnswer(partly, study, "missed")).toBeNull();
    expect(goalPositions(partly)).toEqual({});
    expect(foundFactor(partly, "safetyFactor")).toBeUndefined();
    const moved = { key: "maxDisplacementMm", value: 2.4, found: "2.4 mm", asked: "1.5 mm", state: "missed", decides: true } as unknown as AnalysisGoal;
    const yielding = (goal: AnalysisGoal) => ({ figuresAreUnreal: true, goal: { maxDisplacementMm: 1.5 }, goals: [goal] }) as unknown as AnalysisAnswer;
    const asked = asking({ maxDisplacementMm: 1.5 });
    expect(gaugeOfAnswer(yielding({ ...moved, loadFraction: 0.875 }), asked, "missed")).toBeNull();
    expect(goalPositions(yielding({ ...moved, loadFraction: 0.875 }))).toEqual({});
    // With the whole load on it has one.
    expect(gaugeOfAnswer(yielding(moved), asked, "missed")).toMatchObject({ found: "2.4 mm" });
    expect(goalPositions(yielding(moved)).maxDisplacementMm).toBeLessThan(0.5);
  });

  test("a goal that is met is never shown as missed", () => {
    expect(gaugeOfAnswer(answerOf(movement), study, "missed")).toBeNull();
    // The run found no balance, so its figures mean nothing.
    expect(gaugeOfAnswer({ ...answerOf(movement), decides: { quantity: "movement", place: {} } }, study, "undecided")).toBeNull();
  });

  test("a frequency in a band that is kept free leaves no figure for the lowest one, which is met", () => {
    const vibration = asking({ minFrequencyHz: 50, clearBandHz: [125, 135] }, "modal_analysis");
    const lowest = { key: "minFrequencyHz", value: 120, found: "120 Hz", asked: "50 Hz", state: "met", decides: false } as unknown as AnalysisGoal;
    const band = { key: "clearBandHz", value: 130, found: "130 Hz", asked: "none from 125 to 135 Hz", state: "missed", decides: true } as unknown as AnalysisGoal;
    const answer = (...goals: AnalysisGoal[]) => ({ figuresAreUnreal: false, goals }) as unknown as AnalysisAnswer;
    expect(gaugeOfAnswer(answer(lowest, band), vibration, "missed")).toBeNull();
    expect(gaugeOfAnswer(answer(lowest, { ...band, state: "met" }), vibration, "met")).toMatchObject({ found: "120 Hz", tone: "met" });
    expect(gaugeOfAnswer(answer({ ...lowest, value: 40, found: "40 Hz", decides: true }), vibration, "missed")).toMatchObject({ found: "40 Hz", isSettled: true });
  });

  test("nothing is asked, so there is nothing to show", () => {
    expect(gaugeOfAnswer(answerOf(), study, "met")).toBeNull();
    expect(gaugeOfGoal(asking({}, "modal_analysis"), "SI")).toBeNull();
    expect(gaugeOfGoal(asking({ maxTemperatureC: 80 }, "steady_state_thermal"), "SI")).toBeNull();
  });

  test("before a run it has what is asked, and no figure", () => {
    expect(gaugeOfGoal(asking({ safetyFactor: 3 }), "SI")).toMatchObject({ found: "?", asked: "asked 3", position: null, isSettled: false });
    expect(gaugeOfGoal(asking({ maxDisplacementMm: 1 }), "SI")).toMatchObject({ caption: "Moves", asked: "allowed 1 mm" });
  });
});

describe("the bars of rows", () => {
  test("every goal that can be measured has a place, met at the right of the middle and missed at the left", () => {
    const missed = { ...movement, value: 2, state: "missed" } as GoalResult;
    const { safetyFactor, maxDisplacementMm } = goalPositions(answerOf(factor, missed));
    expect(safetyFactor).toBeGreaterThan(0.5);
    expect(maxDisplacementMm).toBeLessThan(0.5);
  });

  test("none speaks against its word, and one that is open may stand on either side", () => {
    expect(goalPositions(answerOf({ ...movement, state: "missed" }))).toEqual({});
    expect(goalPositions(answerOf({ ...factor, value: 1, state: "met" }))).toEqual({});
    for (const value of [1, 4]) expect(goalPositions(answerOf({ ...factor, value, state: "open" }))).toHaveProperty("safetyFactor");
    // Rounded by the solver, exactly met is met.
    expect(goalPositions(answerOf({ ...factor, value: 2 - 1e-9, state: "met" })).safetyFactor).toBeCloseTo(0.5);
  });

  test("a band, a temperature and a goal without a figure have none", () => {
    const goal = { minFrequencyHz: 50, clearBandHz: [125, 135], maxTemperatureC: 80 };
    const goals = [{ key: "minFrequencyHz", value: 120, state: "met" }, { key: "clearBandHz", value: 130, state: "missed" }, { key: "maxTemperatureC", value: 60, state: "met" }, { key: "minLoadFactor", state: "open" }];
    expect(Object.keys(goalPositions({ figuresAreUnreal: false, goal, goals } as unknown as AnalysisAnswer))).toEqual(["minFrequencyHz"]);
  });

  test("a figure of an earlier run is held against what is asked today", () => {
    const asked = asking({ safetyFactor: 2, maxDisplacementMm: 1 });
    expect(runPosition(asked, { id: "safety_factor", value: 2 })).toBe(0.5);
    expect(runPosition(asked, { id: "displacement", value: 2 })).toBeLessThan(0.5);
    expect(runPosition(asking({ minFrequencyHz: 50 }, "modal_analysis"), { id: "frequency", value: 80 })).toBeGreaterThan(0.5);
    // Nothing is asked of a stress, nor of a movement here.
    expect(runPosition(asked, { id: "stress", value: 100 })).toBeUndefined();
    expect(runPosition(asking({ safetyFactor: 2 }), { id: "displacement", value: 2 })).toBeUndefined();
  });

  test("the factor that was found is there only for a goal that asks for one", () => {
    expect(foundFactor(answerOf(factor, movement), "safetyFactor")).toBe(4);
    expect(foundFactor(answerOf(factor, movement), "maxDisplacementMm")).toBeUndefined();
    expect(foundFactor(answerOf({ ...factor, value: Infinity }), "safetyFactor")).toBeUndefined();
    expect(foundFactor({ figuresAreUnreal: false, goals: [{ key: "minLoadFactor", value: 4.2 }] } as unknown as AnalysisAnswer, "minLoadFactor")).toBe(4.2);
  });
});

describe("while a load is changed", () => {
  const figures = (value: number, moves: number, state: LiveFigures["state"]) => ({ state, safetyFactor: { value }, movementMm: { value: moves } }) as unknown as LiveFigures;

  test("it is never settled, and past the goal it says so", () => {
    const goal = asking({ safetyFactor: 2, maxDisplacementMm: 1 });
    expect(gaugeOfLive(figures(3, 0.1, "holds"), goal, "SI")).toMatchObject({ caption: "Safety factor", tone: "live", isSettled: false });
    expect(gaugeOfLive(figures(3, 1.5, "misses"), goal, "SI")).toMatchObject({ caption: "Moves", tone: "past", isSettled: false });
  });

  test("a part without a known strength still has its movement", () => {
    expect(gaugeOfLive({ ...figures(3, 0.5, "holds"), safetyFactor: undefined }, asking({ safetyFactor: 2, maxDisplacementMm: 1 }), "SI")).toMatchObject({ caption: "Moves" });
  });
});
