import { describe, expect, test } from "vitest";
import { assessResultFailure } from "@openfea/schema";
import { bucklingSummary, harmonicSummary, nonlinearDetails, nonlinearSummary } from "./newAnalysisFixtures";
import { assessBuckling, assessStructuralResult, reactionIsAppliedLoad } from "./resultAssessment";
import { YIELD_SAFETY_FACTOR_BASIS } from "./safetyFactorBasis";

const { strength } = YIELD_SAFETY_FACTOR_BASIS;
const buckling = (loadFactor: number, yieldLoadFactor?: number) => assessBuckling({
  modes: [{ modeIndex: 1, loadFactor, scaledResidual: 1e-9, fieldId: "buckling-1" }],
  reference: { ...bucklingSummary.reference, yieldLoadFactor }
});

describe("buckling verdict", () => {
  test("fails below the applied load, warns below the target and passes above it", () => {
    expect(buckling(0.8).status).toBe("fail");
    expect(buckling(2.9).status).toBe("warning");
    expect(buckling(3).status).toBe("pass");
  });

  test("says when the part yields before it buckles", () => {
    expect(assessBuckling(bucklingSummary).message).toContain("reaches yield before that, at 3.5 times the load");
    expect(buckling(4.2, 8).message).not.toContain("yield");
  });

  test("gives no margin without a converged mode", () => {
    expect(assessBuckling({ modes: [], reference: bucklingSummary.reference, warning: "The loads only pull." })).toMatchObject({ status: "unknown", message: "The loads only pull." });
  });
});

describe("strength verdict of a nonlinear result", () => {
  test("a part that gives way fails whatever its factor of safety", () => {
    const summary = { ...nonlinearSummary, safetyFactor: 4, nonlinear: { ...nonlinearDetails, loadFraction: 0.62 } };
    expect(assessStructuralResult(summary, strength)).toMatchObject({ status: "fail", title: "Gives way before the full load" });
    expect(assessStructuralResult(summary, strength).message).toContain("62%");
  });

  test("local yielding at the full load is a warning, not a failure", () => {
    const verdict = assessStructuralResult(nonlinearSummary, strength);
    expect(verdict.status).toBe("warning");
    expect(verdict.message).toContain("14 of 9,000 elements yield, with plastic strain up to 1.2%");
  });

  test("without yielding, the factor of safety decides", () => {
    const elastic = { ...nonlinearSummary, safetyFactor: 3, nonlinear: { ...nonlinearDetails, plasticity: undefined } };
    expect(assessStructuralResult(elastic, strength)).toEqual(assessResultFailure(elastic, strength));
  });
});

test("the reaction is the applied load only where the applied forces add up to it", () => {
  const applied = (reactionForce: number, appliedLoadMagnitude: number) => reactionIsAppliedLoad({ reactionForce, loadSummary: { appliedLoadMagnitude } });
  expect(applied(500, 500)).toBe(true);
  expect(applied(499.9999, 500)).toBe(true);
  expect(applied(50, 1950)).toBe(false);
  expect(applied(1e-10, 2000)).toBe(false);
  // Resonance amplifies the reaction, and a result of an earlier version records no applied load.
  expect(reactionIsAppliedLoad({ ...harmonicSummary, loadSummary: { appliedLoadMagnitude: harmonicSummary.reactionForce } })).toBe(false);
  expect(reactionIsAppliedLoad({ reactionForce: 500 })).toBe(false);
});
