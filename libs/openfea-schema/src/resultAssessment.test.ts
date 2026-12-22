import { describe, expect, test } from "vitest";
import { assessResultFailure, estimateAllowableLoadForSafetyFactor } from "./index";

describe("assessResultFailure", () => {
  test("marks a result as failed when factor of safety is below one", () => {
    expect(assessResultFailure({ safetyFactor: 0.82, maxStress: 338, maxStressUnits: "MPa" })).toMatchObject({
      status: "fail",
      title: "Likely to fail"
    });
  });

  test("warns when the factor of safety has little margin", () => {
    expect(assessResultFailure({ safetyFactor: 1.2, maxStress: 210, maxStressUnits: "MPa" })).toMatchObject({
      status: "warning",
      title: "Low safety margin"
    });
  });

  test("passes when the factor of safety has usable margin", () => {
    expect(assessResultFailure({ safetyFactor: 1.8, maxStress: 142, maxStressUnits: "MPa" })).toMatchObject({
      status: "pass",
      title: "Unlikely to yield"
    });
  });

  test("says that nothing is strained instead of asking for a valid setup", () => {
    expect(assessResultFailure({ safetyFactor: undefined as never, maxStress: 0, maxStressUnits: "MPa" })).toMatchObject({ status: "unknown", title: "No stress in the part" });
    expect(assessResultFailure({ safetyFactor: undefined as never, maxStress: 12, maxStressUnits: "MPa" })).toMatchObject({ status: "unknown", title: "Failure check unavailable" });
  });

  test("names the safety-factor basis it was given, yield by default (plan 036 R3.4)", () => {
    const passing = { safetyFactor: 1.8, maxStress: 142, maxStressUnits: "MPa" };
    const failing = { safetyFactor: 0.82, maxStress: 338, maxStressUnits: "MPa" };
    expect(assessResultFailure(passing, "yield")).toEqual(assessResultFailure(passing));
    expect(assessResultFailure(passing)).toEqual({
      status: "pass",
      title: "Unlikely to yield",
      message: "Safety factor is 1.8. Peak stress is below the assigned material yield limit."
    });
    // The highest stress can sit in a stronger body than the one that yields, so the sentence is about the lowest factor.
    expect(assessResultFailure(failing).message).toBe("Safety factor is 0.82. Where it is lowest, the stress exceeds the assigned material yield limit.");
    expect(assessResultFailure(passing, "ultimate")).toMatchObject({ status: "pass", title: "Below ultimate strength", message: "Safety factor is 1.8. Peak stress is below the assigned material ultimate strength." });
    expect(assessResultFailure(failing, "ultimate")).toMatchObject({ status: "fail", title: "Likely to fail", message: "Safety factor is 0.82. Where it is lowest, the stress exceeds the assigned material ultimate strength." });
    expect(assessResultFailure(passing, "allowable")).toMatchObject({ status: "pass", title: "Within allowable stress" });
    expect(assessResultFailure(failing, "allowable")).toMatchObject({ status: "fail", title: "Exceeds allowable stress", message: "Safety factor is 0.82. Where it is lowest, the stress exceeds the allowable stress." });
  });

  test("names the body with the lowest factor when the solve recorded it", () => {
    const solveRecord = { version: 1 as const, mesh: { elementType: "Tet10" as const, nodes: 10, elements: 1, totalDofs: 30, freeDofs: 15 }, equations: {}, governingBody: { body: "Body 2", material: "Copper" } };
    const verdict = (safetyFactor: number) => assessResultFailure({ safetyFactor, maxStress: 339, maxStressUnits: "MPa", solveRecord }).message;
    expect(verdict(0.579)).toBe("Safety factor is 0.579, lowest in Body 2 (Copper). The stress there exceeds the assigned material yield limit.");
    expect(verdict(1.2)).toBe("Safety factor is 1.2, lowest in Body 2 (Copper). Increase material strength, section size, or reduce load.");
    expect(verdict(2)).toBe("Safety factor is 2, lowest in Body 2 (Copper). Peak stress is below the assigned material yield limit.");
  });

  test("estimates max load for a target factor of safety by linear scaling", () => {
    expect(estimateAllowableLoadForSafetyFactor({ safetyFactor: 0.75, reactionForce: 500, reactionForceUnits: "N" }, 1.5)).toMatchObject({
      status: "available",
      allowableLoad: 250,
      loadScale: 0.5,
      loadUnits: "N"
    });
  });

  test("does not estimate max load when the current result is invalid", () => {
    expect(estimateAllowableLoadForSafetyFactor({ safetyFactor: 0, reactionForce: 500, reactionForceUnits: "N" }, 1.5)).toMatchObject({
      status: "unknown",
      allowableLoad: 0
    });
  });
});
