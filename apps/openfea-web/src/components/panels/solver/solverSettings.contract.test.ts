// The limits a form shows are only honest while the solver enforces the same ones.
import { describe, expect, test } from "vitest";
import { MAX_MODE_COUNT as CORE_MAX_MODE_COUNT } from "@openfea/core";
import { MAX_MODE_COUNT } from "@openfea/schema";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { DEFAULT_LOAD_STEPS as SOLVER_LOAD_STEPS } from "@openfea/solver-cpu/limits";
import { DEFAULT_LOAD_STEPS, SOLVER_SETTINGS, TRANSIENT_LIMITS } from "@openfea/study-core";
import { SETTING_HELP } from "../../../settingHelp";
import { HELP_FOR_SETTING } from "./SolverSettingsForm";

describe("solver settings and the solver", () => {
  test("allow the same number of modes", () => {
    expect(MAX_MODE_COUNT).toBe(CORE_MAX_MODE_COUNT);
  });

  test("allow the same length, steps and output of a run over time", () => {
    expect(TRANSIENT_LIMITS).toEqual({
      endTimeSeconds: BROWSER_SOLVE_LIMITS.endTimeSeconds,
      minTimeStepSeconds: BROWSER_SOLVE_LIMITS.minTimeStepSeconds,
      timeSteps: BROWSER_SOLVE_LIMITS.maxTimeSteps
    });
  });

  test("store a frame at every step when asked to", () => {
    expect(BROWSER_SOLVE_LIMITS.minOutputIntervalSeconds).toBe(BROWSER_SOLVE_LIMITS.minTimeStepSeconds);
  });

  test("take the same load steps when a study names none", () => {
    expect(DEFAULT_LOAD_STEPS).toEqual(SOLVER_LOAD_STEPS);
  });

  test("explain every setting", () => {
    const settings = Object.values(SOLVER_SETTINGS).flatMap(({ settings }) => settings.map(({ key }) => key));
    for (const key of settings) expect(SETTING_HELP[HELP_FOR_SETTING[key]].body, key).toBeTruthy();
  });
});
