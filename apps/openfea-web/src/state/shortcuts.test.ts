import { describe, expect, test } from "vitest";
import { STUDY_ANALYSIS_TYPES } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { stepForShortcut } from "./shortcuts";

describe("section shortcuts", () => {
  test.each(STUDY_ANALYSIS_TYPES)("N and B walk the sections of a %s study in outline order", (type) => {
    const { steps } = STUDY_TYPES[type];
    steps.forEach((step, index) => {
      expect(stepForShortcut("n", step, type)).toBe(steps[index + 1] ?? null);
      expect(stepForShortcut("B", step, type)).toBe(steps[index - 1] ?? null);
    });
  });

  test("a section the analysis does not have leads nowhere, and neither does another key", () => {
    expect(stepForShortcut("n", "loads", "modal_analysis")).toBeNull();
    expect(stepForShortcut("x", "supports", "static_stress")).toBeNull();
  });
});
