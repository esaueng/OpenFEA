import { describe, expect, test } from "vitest";
import { shouldShowDimensionOverlay } from "./dimensions";

describe("dimension overlay", () => {
  test("hides overall dimensions in result view even when dimensions are enabled", () => {
    expect(shouldShowDimensionOverlay(true, "results")).toBe(false);
    expect(shouldShowDimensionOverlay(true, "model")).toBe(true);
    expect(shouldShowDimensionOverlay(false, "model")).toBe(false);
  });
});
