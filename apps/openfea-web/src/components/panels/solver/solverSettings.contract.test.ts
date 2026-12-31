// The limits a form shows are only honest while the solver enforces the same ones.
import { describe, expect, test } from "vitest";
import { MAX_MODE_COUNT as CORE_MAX_MODE_COUNT } from "@openfea/core";
import { MAX_MODE_COUNT, type Study } from "@openfea/schema";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { DEFAULT_LOAD_STEPS as SOLVER_LOAD_STEPS, staticStudySolver } from "@openfea/solver-cpu/limits";
import { createStudy, DEFAULT_LOAD_STEPS, SOLVER_SETTINGS, studySolver, TRANSIENT_LIMITS } from "@openfea/study-core";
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

  test("plan the mesh of a static study with many load cases for the same solver", () => {
    const study = createStudy("static_stress", { id: "study", projectId: "project", namedSelections: [] });
    for (const count of [1, 10, 11, 64]) {
      const loadCases = Array.from({ length: count }, (_, index) => ({ id: `case-${index}`, name: `Case ${index}`, enabled: true, loadIds: [] }));
      expect(studySolver({ ...study, loadCases } as Study), `${count} load cases`).toBe(staticStudySolver(count));
    }
  });

  test("take the same load steps when a study names none", () => {
    expect(DEFAULT_LOAD_STEPS).toEqual(SOLVER_LOAD_STEPS);
  });

  test("explain every setting", () => {
    const settings = Object.values(SOLVER_SETTINGS).flatMap(({ settings }) => settings.map(({ key }) => key));
    for (const key of settings) expect(SETTING_HELP[HELP_FOR_SETTING[key]].body, key).toBeTruthy();
  });
});
