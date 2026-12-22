import { singleTetStaticFixture } from "@openfea/examples";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  boundedStructuralMaxDofs,
  boundedThermalMaxDofs,
  DEFAULT_STRUCTURAL_MAX_DOFS,
  DEFAULT_THERMAL_MAX_DOFS,
  estimateFactorCost,
  structuralDofBudget,
  structuralDofCount,
  structuralDofLimitError,
  type PartShape
} from "../src";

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
    expect(DEFAULT_STRUCTURAL_MAX_DOFS).toBe(500_000);
    expect(boundedStructuralMaxDofs(undefined)).toBe(500_000);
    expect(boundedStructuralMaxDofs(750_000)).toBe(500_000);
    expect(boundedStructuralMaxDofs(12_345.9)).toBe(12_345);
  });

  test("clamps thermal temperature-DOF requests to the solver-owned ceiling", () => {
    expect(DEFAULT_THERMAL_MAX_DOFS).toBe(166_666);
    expect(boundedThermalMaxDofs(undefined)).toBe(166_666);
    expect(boundedThermalMaxDofs(250_000)).toBe(166_666);
    expect(boundedThermalMaxDofs(12_345.9)).toBe(12_345);
  });

  test.each([[8, 500_000], [4, 250_000], [1, 150_000]])("gives a device with %i GB a ceiling of %i", async (deviceMemory, ceiling) => {
    vi.stubGlobal("navigator", { deviceMemory });
    vi.resetModules();
    expect((await import("../src/limits")).DEFAULT_STRUCTURAL_MAX_DOFS).toBe(ceiling);
  });

  test("counts three translation DOFs per structural node", () => {
    expect(structuralDofCount(singleTetStaticFixture)).toBe(12);
  });

  test("returns the shared typed error only when the cap is exceeded", () => {
    expect(structuralDofLimitError(12, 12)).toBeUndefined();
    expect(structuralDofLimitError(12, 3)).toEqual({
      code: "max-dofs-exceeded",
      message: "The model has 12 degrees of freedom, more than the 3 allowed here. Use a coarser mesh, or a fine mesh only where it matters (local sizes)."
    });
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
    expect(structuralDofBudget(box(50, 1, 1))).toBe(DEFAULT_STRUCTURAL_MAX_DOFS);
    const cube = structuralDofBudget(box(1, 1, 1));
    expect(cube).toBeGreaterThan(200_000);
    expect(cube).toBeLessThan(330_000);
    expect(structuralDofBudget(box(1000, 1000, 1000))).toBe(cube);
  });

  test("allows less on a device with less memory", () => {
    const cube = structuralDofBudget(box(1, 1, 1));
    vi.stubGlobal("navigator", { deviceMemory: 2 });
    expect(structuralDofBudget(box(1, 1, 1))).toBeLessThan(cube / 2);
  });
});
