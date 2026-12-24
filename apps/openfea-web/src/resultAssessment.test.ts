import { describe, expect, test } from "vitest";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { assessResultFailure } from "@openfea/schema";
import type { BucklingResultSummary, Load, StructuralResultSummary, Study } from "@openfea/schema";
import { createLocalSampleProject } from "./localProjectFactory";
import { harmonicSummary, nonlinearDetails, nonlinearSummary } from "./newAnalysisFixtures";
import { assessStructuralResult, loadMultiplier, reactionIsAppliedLoad, scaledLoads } from "./resultAssessment";
import { YIELD_SAFETY_FACTOR_BASIS } from "./safetyFactorBasis";

const { strength } = YIELD_SAFETY_FACTOR_BASIS;

describe("strength verdict of a nonlinear result", () => {
  test("a part that gives way fails whatever its factor of safety", () => {
    const summary = { ...nonlinearSummary, safetyFactor: 4, nonlinear: { ...nonlinearDetails, loadFraction: 0.62 } };
    expect(assessStructuralResult(summary, strength)).toMatchObject({ status: "fail", title: "Gives way before the full load" });
    expect(assessStructuralResult(summary, strength).message).toContain("62%");
  });

  test("under the full load the factor of safety decides", () => {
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
    const loadScale = loadMultiplier({ summary: first, basisFactor: 1, displayModel, fields: [], study, answer: { loadMultiplier: first.safetyFactor / 1.5 } })!;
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

  test("goes as far as the answer of a static study allows, and to the strength in another analysis", async () => {
    const { project, displayModel } = await createLocalSampleProject("cantilever", "static_stress");
    const summary: StructuralResultSummary = { maxStress: 46, maxStressUnits: "MPa", maxDisplacement: 0.1, maxDisplacementUnits: "mm", safetyFactor: 6, reactionForce: 500, reactionForceUnits: "N", provenance: { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" } };
    const [study] = project.studies;
    const of = (answer: Parameters<typeof loadMultiplier>[0]["answer"], patch: Partial<StructuralResultSummary> = {}, type = study!.type) => loadMultiplier({ summary: { ...summary, ...patch }, basisFactor: 2, displayModel, fields: [], study: { ...study!, type } as Study, answer });
    expect(of({ loadMultiplier: 3 })).toBe(3);
    // Something else decides first, and stress that does not grow with the load.
    expect(of({})).toBeNull();
    expect(of({ loadMultiplier: 3 }, { nonlinear: nonlinearDetails })).toBeNull();
    expect(of(null, {}, "dynamic_structural")).toBe(6);
    // The edge of a support says nothing of the limit, so the rest of the part does, on the basis of the study too.
    const at = (safetyFactor: number) => ({ stress: 250 / safetyFactor, safetyFactor, pointMm: [0, 0, 0] as [number, number, number] });
    const told = (edge: number, rest: number) => of(null, { solveRecord: { version: 1, stress: { regions: { held_edge: at(edge), rest: at(rest) } } } as StructuralResultSummary["solveRecord"] }, "dynamic_structural");
    expect(told(3, 5)).toBe(10);
    expect(told(5, 3)).toBe(6);
  });

  test("names everything the stress is in proportion to", () => {
    const study = { loads: [], constraints: [{ id: "pd", type: "prescribed_displacement", selectionRef: "s", parameters: { value: 0.5 } }] } as unknown as Study;
    expect(scaledLoads({ ...study, constraints: [] })).toBe("every load");
    expect(scaledLoads(study)).toBe("every load and imposed displacement");
    expect(scaledLoads({ ...study, loads: [heat(80)] })).toBe("every load and imposed displacement (for a temperature, its difference from the stress-free temperature)");
  });
});
