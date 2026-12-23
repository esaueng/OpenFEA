import { describe, expect, test } from "vitest";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { assessResultFailure } from "@openfea/schema";
import type { BucklingResultSummary, Load, StructuralResultSummary, Study } from "@openfea/schema";
import { createLocalSampleProject } from "./localProjectFactory";
import { bucklingSummary, harmonicSummary, nonlinearDetails, nonlinearSummary } from "./newAnalysisFixtures";
import { assessBuckling, assessStructuralResult, loadMultiplier, reactionIsAppliedLoad, scaledLoads } from "./resultAssessment";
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

  test("a part that yields first has only the margin it has against yield", () => {
    expect(buckling(4.2, 0.7)).toMatchObject({ status: "fail", title: "Yields under the applied load" });
    expect(buckling(4.2, 0.7).message).toContain("reaches yield before that, at 0.7 times the load");
    expect(buckling(2, 0.7).status).toBe("fail");
    expect(buckling(4.2, 1.05)).toMatchObject({ status: "warning", title: "Low margin against yield" });
    expect(buckling(4.2, 1.5).status).toBe("pass");
    // Buckling below the load stays the headline.
    expect(buckling(0.8, 0.7).title).toBe("Buckles under the applied load");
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

describe("a load multiplier for a part that is heated too", () => {
  const STRESS_FREE = 20;
  const heat = (value: number) => ({ id: "heat", type: "temperature", selectionRef: "selection-body-bracket", parameters: { value, referenceTemperature: STRESS_FREE, units: "°C" }, status: "complete" }) as Load;
  const scaled = (study: Study, factor: number, temperature: (value: number) => number) => ({
    ...study,
    loads: study.loads.map((load) => {
      const value = Number(load.parameters.value);
      return { ...load, parameters: { ...load.parameters, value: load.type === "temperature" ? temperature(value) : value * factor } };
    })
  }) as Study;
  const byRise = (factor: number) => (value: number) => STRESS_FREE + factor * (value - STRESS_FREE);
  const byReading = (factor: number) => (value: number) => factor * value;

  test("reaches the target safety factor when the rise above the stress-free temperature is scaled, not the temperature", async () => {
    const { project, displayModel } = await createLocalSampleProject("cantilever", "static_stress");
    const [sample] = project.studies;
    const study = { ...sample!, loads: [...sample!.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: 50 } })), heat(30)], loadCases: undefined } as Study;
    const solve = (solved: Study) => {
      const outcome = trySolveOpenFeaCoreStudy({ study: solved, runId: "run", displayModel });
      if (!outcome.ok) throw new Error(outcome.reason);
      return outcome.result.summary as StructuralResultSummary;
    };
    const first = solve(study);
    const loadScale = loadMultiplier({ summary: first, displayModel, fields: [], study, goals: [{ quantity: "safety_factor", value: first.safetyFactor, limit: 1.5 }] })!;
    expect(loadScale).toBeGreaterThan(2);
    expect(solve(scaled(study, loadScale, byRise(loadScale))).safetyFactor).toBeCloseTo(1.5, 2);
    expect(solve(scaled(study, loadScale, byReading(loadScale))).safetyFactor).toBeLessThan(1);
    expect(scaledLoads(study)).toBe("every load (for a temperature, its difference from the stress-free temperature)");
  });

  test("brings a buckling load factor to 1 in the same way", async () => {
    const { project, displayModel } = await createLocalSampleProject("column", "linear_buckling");
    const [sample] = project.studies;
    const [support] = sample!.constraints;
    const [push] = sample!.loads;
    // Held at both ends, the column can only buckle by its own expansion.
    const study = { ...sample!, constraints: [support!, { ...support!, id: "top", selectionRef: push!.selectionRef }], loads: [heat(80)] } as Study;
    const lowest = (solved: Study) => {
      const outcome = trySolveOpenFeaCoreStudy({ study: solved, runId: "run", displayModel });
      if (!outcome.ok) throw new Error(outcome.reason);
      return (outcome.result.summary as BucklingResultSummary).modes[0]!.loadFactor;
    };
    const loadFactor = lowest(study);
    expect(lowest(scaled(study, loadFactor, byRise(loadFactor)))).toBeCloseTo(1, 3);
    expect(lowest(scaled(study, loadFactor, byReading(loadFactor)))).toBeLessThan(0.95);
  });

  test("a load multiplier goes as far as the first goal allows, and to the strength without one", async () => {
    const { project, displayModel } = await createLocalSampleProject("cantilever", "static_stress");
    const summary: StructuralResultSummary = { maxStress: 46, maxStressUnits: "MPa", maxDisplacement: 0.1, maxDisplacementUnits: "mm", safetyFactor: 6, reactionForce: 500, reactionForceUnits: "N", provenance: { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" } };
    const of = (goals?: Parameters<typeof loadMultiplier>[0]["goals"], patch: Partial<StructuralResultSummary> = {}) => loadMultiplier({ summary: { ...summary, ...patch }, displayModel, fields: [], study: project.studies[0]!, goals });
    const factor = { quantity: "safety_factor" as const, value: 6, limit: 2 };
    expect(of()).toBe(6);
    expect(of([factor])).toBe(3);
    expect(of([factor, { quantity: "movement", value: 0.1, limit: 0.2 }])).toBe(2);
    // Nothing to reach, and stress that does not grow with the load.
    expect(of([])).toBeNull();
    expect(of([factor], { nonlinear: nonlinearDetails })).toBeNull();
  });

  test("names everything the stress is in proportion to", () => {
    const study = { loads: [], constraints: [{ id: "pd", type: "prescribed_displacement", selectionRef: "s", parameters: { value: 0.5 } }] } as unknown as Study;
    expect(scaledLoads({ ...study, constraints: [] })).toBe("every load");
    expect(scaledLoads(study)).toBe("every load and imposed displacement");
    expect(scaledLoads({ ...study, loads: [heat(80)] })).toBe("every load and imposed displacement (for a temperature, its difference from the stress-free temperature)");
  });
});
