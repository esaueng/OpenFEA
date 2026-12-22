import type { OpenFEAModelJson } from "@openfea/core";
import { createKernelSync, KernelMemoryError, KernelTrapError, type Kernel } from "@openfea/kernel";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  outOfMemoryError,
  solveDynamicLinearTetMDOF,
  solveHarmonicResponse,
  solveLinearBuckling,
  solveModalLinearTet,
  solveStaticLinearTet,
  solveStaticLinearTetLoadCases,
  solveStaticNonlinear
} from "../src";
import { barModel } from "./bar-model";

afterEach(() => vi.unstubAllGlobals());

/** A kernel on a device so small that half of its memory is 128 KiB. */
function smallKernel(): Kernel {
  vi.stubGlobal("navigator", { deviceMemory: 2 ** -12 });
  const kernel = createKernelSync();
  vi.unstubAllGlobals();
  return kernel;
}

const bar: OpenFEAModelJson = {
  ...barModel({ size: [100, 10, 10], cells: [20, 2, 2], density: 7.85e-9 }),
  loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, -100] }],
  steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }]
};
const request = { boundaryConditions: ["clamp"], loads: ["end"] };
const refused = {
  ok: false,
  error: {
    code: "factor-exceeds-memory",
    message: expect.stringMatching(/^This model needs about \d+\.\d GB of memory to solve, and this browser can use 0\.0 GB for it\. Use a coarser mesh, or a fine mesh/) as string
  }
};

describe("a model that needs more memory than there is", () => {
  test("is solved iteratively for one static load case, and says why", () => {
    const exact = solveStaticLinearTet(bar);
    const solved = solveStaticLinearTet(bar, { kernel: smallKernel() });
    if (!solved.ok || !exact.ok) throw new Error("static solve");
    const { linearSolver } = solved.diagnostics;
    expect(linearSolver).toMatchObject({ method: "iterative", fallbackReason: "factor-exceeds-memory", availableBytes: 2 ** 17 });
    expect(linearSolver!.requiredBytes).toBeGreaterThan(2 ** 17);
    const largest = Math.max(...exact.result.displacement.map(Math.abs));
    solved.result.displacement.forEach((value, dof) => expect(Math.abs(value - exact.result.displacement[dof])).toBeLessThan(1e-6 * largest));
  });

  test("is refused for every analysis that solves many times with one matrix", () => {
    const options = { kernel: smallKernel() };
    const modal: OpenFEAModelJson = { ...bar, steps: [{ name: "modes", type: "modal", boundaryConditions: ["clamp"], modeCount: 2 }] };
    const transient: OpenFEAModelJson = {
      ...bar,
      steps: [{ name: "time", type: "dynamicLinear", ...request, startTime: 0, endTime: 0.01, timeStep: 0.005, outputInterval: 0.005, loadProfile: "step", dampingRatio: 0.02 }]
    };
    const cases = [{ id: "a", loadNames: ["end"] }, { id: "b", loadNames: ["end"] }];
    expect(solveStaticLinearTetLoadCases(bar, ["clamp"], cases, options)).toMatchObject(refused);
    expect(solveModalLinearTet(modal, options)).toMatchObject(refused);
    expect(solveDynamicLinearTetMDOF(transient, options)).toMatchObject(refused);
    expect(solveHarmonicResponse(bar, { ...request, minimumHz: 0, maximumHz: 100, dampingRatio: 0.02 }, options)).toMatchObject(refused);
    expect(solveLinearBuckling(bar, { ...request, modeCount: 1 }, options)).toMatchObject(refused);
    const yielding: OpenFEAModelJson = { ...bar, materials: [{ ...bar.materials[0], hardening: [[0, 250], [0.01, 300]] }] };
    expect(solveStaticNonlinear(yielding, request, options)).toMatchObject(refused);
  });

  test("is refused when the caller insists on the direct solver", () => {
    expect(solveStaticLinearTet(bar, { kernel: smallKernel(), linearSolver: "direct" })).toMatchObject(refused);
  });

  test("still solves many load cases iteratively when the caller asks for it", () => {
    const cases = [{ id: "a", loadNames: ["end"] }, { id: "b", loadNames: ["end"] }];
    const solved = solveStaticLinearTetLoadCases(bar, ["clamp"], cases, { kernel: smallKernel(), linearSolver: "iterative" });
    expect(solved.ok).toBe(true);
  });
});

describe("errors that mean memory ran out", () => {
  test.each([
    new KernelMemoryError(2 ** 30),
    new KernelTrapError(new Error("unreachable")),
    // Chromium, Firefox and Safari on an array the browser cannot give.
    new RangeError("Array buffer allocation failed"),
    new RangeError("Invalid array buffer length"),
    new RangeError("Out of memory"),
    new RangeError("Map maximum size exceeded")
  ])("are put in words: %s", (error) => {
    expect(outOfMemoryError(error)).toEqual({
      code: "out-of-memory",
      message: "The browser ran out of memory during the solve. Close other tabs and try again. If that does not help, use a coarser mesh, or a fine mesh only where it matters (local sizes)."
    });
  });

  test.each([new RangeError("Maximum call stack size exceeded"), new RangeError("Invalid typed array length: -1"), new RangeError("Start offset -8 is outside the bounds of the buffer"), new Error("other")])(
    "are told apart from bugs: %s",
    (error) => expect(outOfMemoryError(error)).toBeUndefined()
  );
});
