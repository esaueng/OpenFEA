import { normalizeModelJson } from "@openfea/core";
import { singleTetStaticFixture } from "@openfea/examples";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  boundedStructuralMaxDofs,
  boundedThermalMaxDofs,
  DEFAULT_STRUCTURAL_MAX_DOFS,
  DEFAULT_THERMAL_MAX_DOFS,
  estimateFactorCost,
  prepareStaticLinearTetSystem,
  solveDynamicLinearTetLoadCases,
  solveDynamicLinearTetMDOF,
  solveModalLinearTet,
  solveStaticLinearTetLoadCases,
  structuralDofBudget,
  structuralDofCount,
  structuralDofLimitError,
  type PartShape
} from "../src";
import { solveLinearBuckling } from "../src/buckling";
import { solveHarmonicResponse } from "../src/harmonic";
import { solveStaticNonlinear } from "../src/nonlinear";
import { UnitLoads } from "../src/unit-loads";
import { barModel } from "./bar-model";

afterEach(() => vi.unstubAllGlobals());

function box(length: number, width: number, height: number): PartShape {
  return {
    volume: length * width * height,
    surfaceArea: 2 * (length * width + width * height + height * length),
    diagonal: Math.hypot(length, width, height)
  };
}

describe("structural DOF limits", () => {
  test("owns one product ceiling that callers may only lower", () => {
    expect(DEFAULT_STRUCTURAL_MAX_DOFS).toBe(1_000_000);
    for (const [solver, most] of [["multigrid", 1_000_000], ["factorization", 500_000]] as const) {
      expect(boundedStructuralMaxDofs(undefined, solver)).toBe(most);
      expect(boundedStructuralMaxDofs(most + 1, solver)).toBe(most);
      expect(boundedStructuralMaxDofs(12_345.9, solver)).toBe(12_345);
    }
  });

  test("clamps thermal temperature-DOF requests to the solver-owned ceiling", () => {
    expect(DEFAULT_THERMAL_MAX_DOFS).toBe(333_333);
    expect(boundedThermalMaxDofs(undefined)).toBe(333_333);
    expect(boundedThermalMaxDofs(500_000)).toBe(333_333);
    expect(boundedThermalMaxDofs(12_345.9)).toBe(12_345);
  });

  test.each([
    [8, 1_000_000, 500_000, 333_333],
    [4, 500_000, 250_000, 166_666],
    [1, 150_000, 150_000, 166_666]
  ])("gives a device with %i GB a ceiling of %i, of %i with a factorization, and of %i for heat", async (deviceMemory, multigrid, factorization, thermal) => {
    vi.stubGlobal("navigator", { deviceMemory });
    vi.resetModules();
    const limits = await import("../src/limits");
    expect(limits.boundedStructuralMaxDofs(undefined, "multigrid")).toBe(multigrid);
    expect(limits.boundedStructuralMaxDofs(undefined, "factorization")).toBe(factorization);
    expect(limits.DEFAULT_THERMAL_MAX_DOFS).toBe(thermal);
  });

  test("counts three translation DOFs per structural node", () => {
    expect(structuralDofCount(singleTetStaticFixture)).toBe(12);
  });

  test("returns the shared typed error only when the cap is exceeded", () => {
    expect(structuralDofLimitError(12, 12)).toBeUndefined();
    expect(structuralDofLimitError(12, 3)).toEqual({
      code: "max-dofs-exceeded",
      message: "The mesh has 4 nodes, more than the 1 that can be solved here. Use a coarser mesh, or a fine mesh only where it matters (local sizes)."
    });
  });
});

describe("the ceiling of each study", () => {
  // Only the count matters: it is checked before anything is made of the mesh.
  function meshOf(nodes: number) {
    const normalized = normalizeModelJson({ ...barModel({ size: [10, 1, 1], cells: [2, 1, 1] }), loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce: [1, 0, 0] }] });
    if (!normalized.ok) throw new Error("The bar is not valid.");
    return { ...normalized.model, nodes: { coordinates: new Float64Array(3 * nodes) } };
  }
  const study = { boundaryConditions: ["clamp"], loads: ["end"] };
  const cases = (count: number) => Array.from({ length: count }, (_, index) => ({ id: String(index), loadNames: ["end"] }));
  const linearStatic = (nodes: number, caseCount = 1) => solveStaticLinearTetLoadCases(meshOf(nodes), study.boundaryConditions, cases(caseCount));
  /** All nodes are at one point, which is the next thing to be refused. */
  const accepted = { ok: false, error: { code: "degenerate-element" } };

  test.each<[string, (model: ReturnType<typeof meshOf>) => { ok: true } | { ok: false; error: { code: string; message: string } }]>([
    ["natural frequencies", (model) => solveModalLinearTet(model)],
    ["a frequency response", (model) => solveHarmonicResponse(model, { ...study, minimumHz: 1, maximumHz: 10, dampingRatio: 0.02 })],
    ["a run over time", (model) => solveDynamicLinearTetMDOF(model)],
    ["several runs over time", (model) => solveDynamicLinearTetLoadCases(model, [{ id: "one", stepIndex: 0 }])],
    ["buckling", (model) => solveLinearBuckling(model, { ...study, modeCount: 1 })],
    ["a nonlinear study", (model) => solveStaticNonlinear(model, study)],
    ["unit loads", (model) => UnitLoads.create(model, study.boundaryConditions)],
    ["a static study by the direct solver", (model) => prepareStaticLinearTetSystem(model, study.boundaryConditions, { linearSolver: "direct" })]
  ])("is 500,000 for %s, which needs a factorization", (_, solve) => {
    expect(solve(meshOf(166_667))).toMatchObject({
      ok: false,
      error: { code: "max-dofs-exceeded", message: expect.stringContaining("The mesh has 166,667 nodes, more than the 166,666 that can be solved here.") }
    });
  });

  test("is 1,000,000 for a linear static study", () => {
    expect(linearStatic(333_333)).toMatchObject(accepted);
    expect(linearStatic(333_334)).toMatchObject({ ok: false, error: { code: "max-dofs-exceeded", message: expect.stringContaining("more than the 333,333 that can be solved here.") } });
  });

  test("leaves room for the results of many load cases", () => {
    expect(linearStatic(333_333, 10)).toMatchObject(accepted);
    expect(linearStatic(166_667, 11)).toMatchObject({
      ok: false,
      error: {
        code: "max-dofs-exceeded",
        message: "The mesh has 166,667 nodes, more than the 166,666 that can be solved with more than 10 load cases. Switch some off, or use a coarser mesh, or a fine mesh only where it matters (local sizes)."
      }
    });
    expect(linearStatic(333_334, 11)).toMatchObject({ ok: false, error: { message: expect.stringContaining("that can be solved here.") } });
  });
});

describe("cost of a mesh that does not exist yet", () => {
  // Plans of the kernel for structured Tet10 meshes: unknowns, factor in bytes, operations.
  test.each([
    ["cube", box(1, 1, 1), 311_469, 3.86e9, 2.2e12],
    ["bar of 50:1", box(50, 1, 1), 496_125, 2.68e9, 3.56e11],
    ["plate of 30:1", box(30, 30, 1), 306_735, 1.32e9, 1.79e11]
  ])("is close to the plan of a %s", (_, part, dofs, bytes, flops) => {
    const cost = estimateFactorCost(dofs, part);
    expect(cost.factorBytes / bytes).toBeGreaterThan(0.75);
    expect(cost.factorBytes / bytes).toBeLessThan(1.33);
    expect(cost.factorFlops / flops).toBeGreaterThan(0.6);
    expect(cost.factorFlops / flops).toBeLessThan(1.7);
  });

  test("allows a slender part more unknowns than a block of any size", () => {
    expect(structuralDofBudget(box(50, 1, 1), "factorization")).toBe(500_000);
    const cube = structuralDofBudget(box(1, 1, 1), "factorization");
    expect(cube).toBeGreaterThan(200_000);
    expect(cube).toBeLessThan(330_000);
    expect(structuralDofBudget(box(1000, 1000, 1000), "factorization")).toBe(cube);
  });

  test("allows a part of any shape the most unknowns where multigrid solves it", () => {
    for (const part of [box(50, 1, 1), box(1, 1, 1), box(30, 30, 1)]) expect(structuralDofBudget(part, "multigrid")).toBe(DEFAULT_STRUCTURAL_MAX_DOFS);
  });

  test("allows less on a device with less memory", () => {
    const budgets = () => (["multigrid", "factorization"] as const).map((solver) => structuralDofBudget(box(1, 1, 1), solver));
    const [most, mostFactorized] = budgets();
    vi.stubGlobal("navigator", { deviceMemory: 2 });
    const [multigrid, factorized] = budgets();
    expect(multigrid).toBeLessThan(most / 2);
    expect(factorized).toBeLessThan(mostFactorized / 2);
    expect(multigrid).toBeGreaterThan(3 * factorized);
  });

  test.each([0.25, 0.5, 1, 2, 4, 8])("allows multigrid no less than a factorization on a device with %f GB, as that is what it falls back to", (deviceMemory) => {
    vi.stubGlobal("navigator", { deviceMemory });
    for (const part of [box(1000, 1, 1), box(50, 1, 1), box(30, 30, 1), box(1, 1, 1)]) {
      // Within what the search for them stops at.
      expect(structuralDofBudget(part, "multigrid")).toBeGreaterThanOrEqual(structuralDofBudget(part, "factorization") - 100);
    }
  });
});
