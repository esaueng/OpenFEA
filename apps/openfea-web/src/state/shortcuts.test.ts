import { describe, expect, test } from "vitest";
import { STUDY_ANALYSIS_TYPES } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { stepForShortcut } from "./shortcuts";

describe("section shortcuts", () => {
  test.each(STUDY_ANALYSIS_TYPES)("N and B walk the sections of a %s study in outline order", (type) => {
    const { steps } = STUDY_TYPES[type];
    steps.forEach((step, index) => {
      expect(stepForShortcut("n", step, steps)).toBe(steps[index + 1] ?? null);
      expect(stepForShortcut("B", step, steps)).toBe(steps[index - 1] ?? null);
    });
  });

  test("a section the analysis does not have leads nowhere, and neither does another key", () => {
    expect(stepForShortcut("n", "loads", STUDY_TYPES.modal_analysis.steps)).toBeNull();
    expect(stepForShortcut("x", "supports", STUDY_TYPES.static_stress.steps)).toBeNull();
  });
});
