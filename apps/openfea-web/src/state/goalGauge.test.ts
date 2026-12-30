import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import type { Answer, GoalResult } from "./answer";
import { gaugeOfAnswer, gaugeOfGoal, gaugeOfLive, gaugePosition } from "./goalGauge";
import type { LiveFigures } from "./liveFigures";
import { sampleProject } from "./testSupport";

const { study } = await sampleProject();
const asking = (goal: object, type = study.type) => ({ ...study, type, goal }) as Study;
const factor = { quantity: "safety_factor", value: 4, limit: 2, found: "4", asked: "2", state: "met" } as GoalResult;
const movement = { quantity: "movement", value: 0.9, limit: 1, found: "0.9 mm", asked: "1 mm", state: "met" } as GoalResult;
const answerOf = (...goals: GoalResult[]) => ({ kind: "met", goals }) as unknown as Answer;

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
