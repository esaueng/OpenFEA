import { normalizeModelJson, type NormalizedOpenFEAModel, type OpenFEAModelJson } from "@openfea/core";
import { createKernelSync, KernelFaultError, KernelInputError, type Kernel } from "@openfea/kernel";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  outOfMemoryError,
  solveDynamicLinearTetLoadCases,
  solveDynamicLinearTetMDOF,
  solveHarmonicResponse,
  solveLinearBuckling,
  solveModalLinearTet,
  solveStaticLinearTet,
  solveStaticLinearTetLoadCases,
  solveStaticNonlinear,
  solveSteadyStateThermal
} from "../src";
import { LinearSystem } from "../src/linear-system";
import { interruptionError } from "../src/memory";
import { prepareStaticLinearTetSystem, solvePreparedStaticLoadCase } from "../src/solver";
import { conjugateGradient, CooAccumulator, withMirrorEntries, type CsrMatrix } from "../src/sparse";
import { UnitLoads } from "../src/unit-loads";
import { assembly, barModel } from "./bar-model";

afterEach(() => vi.restoreAllMocks());

const notFinite = { ok: false, error: { code: "non-finite-values", message: expect.stringContaining("not a finite number") as string } };
const fault = {
  ok: false,
  error: { code: "kernel-fault", message: "The solver stopped because of a fault in OpenFEA, not in your setup. Please report it: broken (factor.rs:1)" }
};
/** Texts that the app takes for a lack of memory. */
const MEMORY = /allocation failed|array buffer length|out of memory|enlarge memory|\(oom\)|bad_alloc|maximum memory size/i;

const bar: OpenFEAModelJson = {
  ...barModel({ size: [60, 10, 10], cells: [6, 1, 1], density: 7.85e-9 }),
  loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce: [-100, 0, 0] }],
  steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }]
};
const request = { boundaryConditions: ["clamp"], loads: ["end"] };
const yielding: OpenFEAModelJson = { ...bar, materials: [{ ...bar.materials[0], hardening: [[0, 250], [0.01, 300]] }] };
const modal: OpenFEAModelJson = { ...bar, steps: [{ name: "modes", type: "modal", boundaryConditions: ["clamp"], modeCount: 2 }] };
const transient: OpenFEAModelJson = {
  ...bar,
  steps: [{ name: "time", type: "dynamicLinear", ...request, startTime: 0, endTime: 0.01, timeStep: 0.005, outputInterval: 0.005, loadProfile: "step", dampingRatio: 0.02 }]
};
const sweep = { ...request, minimumHz: 0, maximumHz: 100, dampingRatio: 0.02 };

function matrix(rows: number[][]): CsrMatrix {
  const coo = new CooAccumulator(rows.length);
  rows.forEach((row, i) => row.forEach((value, j) => coo.addEntry(i, j, value)));
  return coo.finalizeCsr();
}

/** A checked model whose load is then replaced, as if a check had missed it. */
function withForce(model: OpenFEAModelJson, value: number): NormalizedOpenFEAModel {
  const normalized = normalizeModelJson(model);
  if (!normalized.ok) throw new Error("fixture");
  return { ...normalized.model, loads: normalized.model.loads.map((load) => ({ ...load, totalForce: [value, 0, 0] })) as NormalizedOpenFEAModel["loads"] };
}

/** A kernel in which one step of the direct solver fails. */
function failingKernel(error: () => Error, step: "analyze" | "factorize" | "solveRefined" = "factorize"): Kernel {
  const kernel = createKernelSync();
  const analyze = kernel.analyze.bind(kernel);
  vi.spyOn(kernel, "analyze").mockImplementation((...args) => {
    if (step === "analyze") throw error();
    const factor = analyze(...args);
    vi.spyOn(factor, step).mockImplementation(() => { throw error(); });
    return factor;
  });
  return kernel;
}

const broken = () => new KernelFaultError("broken (factor.rs:1)");

describe.each([NaN, Infinity, -Infinity])("a value of %s", (value) => {
  const system = [[2, -1], [-1, 2]];

  test.each(["direct", "iterative", "auto"] as const)("is never solved for by the %s solver", (linearSolver) => {
    const created = LinearSystem.create(matrix(system), undefined, { linearSolver });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.system.solve(Float64Array.of(1, value))).toMatchObject(notFinite);
    // The failure leaves no trace in the solves that follow.
    const solved = created.system.solve(Float64Array.of(1, 1));
    expect(solved.ok && solved.converged).toBe(true);
    expect(created.system.diagnostics().backwardError ?? 0).toBeLessThan(1e-13);

    const stiff = matrix(system);
    stiff.values[1] = value;
    expect(LinearSystem.create(stiff, undefined, { linearSolver })).toMatchObject(notFinite);
  });

  test("is refused by conjugate gradients alone", () => {
    expect(conjugateGradient(matrix(system), Float64Array.of(1, value))).toMatchObject(notFinite);
    const stiff = matrix(system);
    stiff.values[1] = value;
    // Without a load there is nothing to multiply the matrix with, which must not make it right.
    for (const load of [0, 1]) expect(conjugateGradient(stiff, Float64Array.of(load, load))).toMatchObject(notFinite);
  });

  test("as a load is named as the cause by every analysis that takes one", () => {
    const model = withForce(bar, value);
    expect(solveStaticLinearTet(model)).toMatchObject(notFinite);
    expect(solveStaticLinearTet(model, { linearSolver: "iterative" })).toMatchObject(notFinite);
    expect(solveLinearBuckling(model, { ...request, modeCount: 1 })).toMatchObject(notFinite);
    expect(solveHarmonicResponse(model, sweep)).toMatchObject(notFinite);
    expect(solveDynamicLinearTetMDOF(withForce(transient, value))).toMatchObject(notFinite);
    expect(solveStaticNonlinear(withForce(yielding, value), request)).toMatchObject(notFinite);
  });

  test("as a load never balances a contact", () => {
    const part = barModel({ size: [20, 10, 10], cells: [2, 1, 1] });
    const model = assembly([{ prefix: "base.", offset: [0, 0, 0], model: part }, { prefix: "top.", offset: [20, 0, 0], model: part }]);
    const touching: OpenFEAModelJson = {
      ...model,
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.2 }],
      loads: [{ name: "end", type: "surfaceForce", surfaceSet: "top.right", totalForce: [-100, 0, 0] }]
    };
    expect(solveStaticNonlinear(touching, request).ok).toBe(true);
    expect(solveStaticNonlinear(withForce(touching, value), request)).toMatchObject(notFinite);
  });
});

describe("a value that is not finite where a support holds the part", () => {
  // The first node lies on the clamp, so its force never reaches the reduced equations.
  const held = (model: OpenFEAModelJson, value: number): NormalizedOpenFEAModel => {
    const normalized = normalizeModelJson({ ...model, nodeSets: [...model.nodeSets, { name: "corner", nodes: [0] }], loads: [{ name: "end", type: "nodalForce", nodeSet: "corner", vector: [1, 0, 0] }] });
    if (!normalized.ok) throw new Error("fixture");
    return { ...normalized.model, loads: normalized.model.loads.map((load) => ({ ...load, vector: [value, 0, 0] })) as NormalizedOpenFEAModel["loads"] };
  };

  test.each([NaN, Infinity])("is refused as a load of %s by every analysis", (value) => {
    expect(bar.nodes.coordinates.slice(0, 3)).toEqual([0, 0, 0]);
    expect(solveStaticLinearTet(held(bar, 1)).ok).toBe(true);
    for (const method of ["dense", "sparse"] as const) expect(solveStaticLinearTet(held(bar, value), { method })).toMatchObject(notFinite);
    expect(solveStaticLinearTet(held(bar, value), { linearSolver: "iterative" })).toMatchObject(notFinite);
    expect(solveStaticLinearTetLoadCases(held(bar, value), ["clamp"], [{ id: "a", loadNames: ["end"] }])).toMatchObject(notFinite);
    expect(solveLinearBuckling(held(bar, value), { ...request, modeCount: 1 })).toMatchObject(notFinite);
    expect(solveStaticNonlinear(held(yielding, value), request)).toMatchObject(notFinite);
    expect(solveHarmonicResponse(held(bar, value), sweep)).toMatchObject(notFinite);
    expect(solveDynamicLinearTetMDOF(held(transient, value))).toMatchObject(notFinite);
    const unit = UnitLoads.create(bar, ["clamp"]);
    if (!unit.ok) throw new Error(unit.error.message);
    expect(unit.loads.solve(["end"], held(bar, value))).toMatchObject(notFinite);
  });

  test("is refused in every case of a batch over time", () => {
    const model = held(transient, NaN);
    const { loads, steps } = model;
    const batch = { ...model, loads: [{ ...loads[0], name: "good", vector: [1, 0, 0] }, loads[0]], steps: [{ ...steps[0], loads: ["good"] }, steps[0]] } as NormalizedOpenFEAModel;
    expect(solveDynamicLinearTetLoadCases(batch, [{ id: "a", stepIndex: 0 }, { id: "b", stepIndex: 1 }])).toMatchObject({ ...notFinite, caseId: "b" });
  });

  test("is refused when a factor takes a load out of range", () => {
    const prepared = prepareStaticLinearTetSystem(bar, ["clamp"]);
    if (!prepared.ok) throw new Error(prepared.error.message);
    const system = { ...prepared.system, model: held(bar, 1e200) };
    expect(solvePreparedStaticLoadCase(system, [{ name: "end", factor: 1e200 }])).toMatchObject(notFinite);
  });

  test("is refused as a prescribed displacement", () => {
    const normalized = normalizeModelJson({
      ...bar,
      nodeSets: [...bar.nodeSets, { name: "corner", nodes: [0] }],
      boundaryConditions: [
        { name: "clamp", type: "fixed", nodeSet: "leftNodes", components: ["y", "z"] },
        { name: "moved", type: "prescribedDisplacement", nodeSet: "leftNodes", component: "x", value: 0.1 }
      ]
    });
    if (!normalized.ok) throw new Error("fixture");
    const boundaryConditions = normalized.model.boundaryConditions.map((condition) => (condition.name === "moved" ? { ...condition, value: NaN } : condition));
    const model = { ...normalized.model, boundaryConditions, steps: [{ ...normalized.model.steps[0], boundaryConditions: ["clamp", "moved"] }] } as NormalizedOpenFEAModel;
    for (const method of ["dense", "sparse"] as const) expect(solveStaticLinearTet(model, { method })).toMatchObject(notFinite);
  });

  test("is refused as heat", () => {
    const model = barModel({ size: [20, 10, 10], cells: [2, 1, 1] });
    const normalized = normalizeModelJson({
      ...model,
      materials: model.materials.map((material) => ({ ...material, thermalConductivity: 0.05 })),
      boundaryConditions: [{ name: "hot", type: "prescribedTemperature", nodeSet: "leftNodes", value: 100 }],
      loads: [{ name: "flux", type: "surfaceHeatFlux", surfaceSet: "left", flux: 1 }],
      steps: [{ name: "heat", type: "steadyStateThermal", boundaryConditions: ["hot"], loads: ["flux"] }]
    });
    if (!normalized.ok) throw new Error(JSON.stringify(normalized.report.errors));
    const loads = normalized.model.loads.map((load) => ({ ...load, flux: NaN })) as NormalizedOpenFEAModel["loads"];
    expect(solveSteadyStateThermal({ ...normalized.model, loads })).toMatchObject(notFinite);
  });
});

test("a load with squares out of range is solved like any other", () => {
  const rows = [[2, -1], [-1, 2]];
  const load = Float64Array.of(1e155, 1e155);
  const created = LinearSystem.create(matrix(rows), undefined, { linearSolver: "direct" });
  if (!created.ok) throw new Error(created.error.message);
  const solved = created.system.solve(load);
  if (!solved.ok) throw new Error(solved.error.message);
  expect(solved.converged).toBe(true);
  expect(Number.isFinite(solved.residualNorm)).toBe(true);
  for (const value of solved.solution) expect(value / 1e155).toBeCloseTo(1, 14);
  // Conjugate gradients multiply two vectors of that size, and must not blame the supports.
  expect(conjugateGradient(matrix(rows), load)).toMatchObject(notFinite);
});

test("a stiffness that is not a number does not blame the supports of a vibration study", () => {
  const normalized = normalizeModelJson(modal);
  if (!normalized.ok) throw new Error("fixture");
  const materials = normalized.model.materials.map((material) => ({ ...material, youngModulus: NaN }));
  expect(solveModalLinearTet({ ...normalized.model, materials })).toMatchObject(notFinite);
});

describe("a fault of the kernel", () => {
  test("is told apart from a lack of memory", () => {
    expect(outOfMemoryError(broken())).toBeUndefined();
    expect(interruptionError(broken())).toEqual(fault.error);
    expect(interruptionError(new KernelInputError("malformed", "broken (factor.rs:1)"))).toEqual(fault.error);
    expect(fault.error.message).not.toMatch(MEMORY);
    expect(interruptionError(new KernelInputError("not-finite", "x"))).toMatchObject(notFinite.error);
  });

  test.each(["analyze", "factorize"] as const)("in %s lets a single static run go on iteratively, with the true reason", (step) => {
    const exact = solveStaticLinearTet(bar);
    const solved = solveStaticLinearTet(bar, { kernel: failingKernel(broken, step) });
    if (!solved.ok || !exact.ok) throw new Error("static solve");
    expect(solved.diagnostics.linearSolver).toEqual({ method: "iterative", fallbackReason: "kernel-fault", fallbackDetail: "broken (factor.rs:1)" });
    const largest = Math.max(...exact.result.displacement.map(Math.abs));
    solved.result.displacement.forEach((value, dof) => expect(Math.abs(value - exact.result.displacement[dof])).toBeLessThan(1e-6 * largest));
  });

  test("ends every run that needs the direct solver", () => {
    const kernel = failingKernel(broken);
    expect(solveStaticLinearTet(bar, { kernel, linearSolver: "direct" })).toMatchObject(fault);
    expect(solveModalLinearTet(modal, { kernel })).toMatchObject(fault);
    expect(solveDynamicLinearTetMDOF(transient, { kernel })).toMatchObject(fault);
    expect(solveHarmonicResponse(bar, sweep, { kernel })).toMatchObject(fault);
    expect(solveLinearBuckling(bar, { ...request, modeCount: 1 }, { kernel })).toMatchObject(fault);
    expect(solveStaticNonlinear(yielding, request, { kernel })).toMatchObject(fault);
  });

  test("while solving does not blame the supports", () => {
    const kernel = failingKernel(broken, "solveRefined");
    expect(solveStaticLinearTet(bar, { kernel })).toMatchObject(fault);
    expect(solveModalLinearTet(modal, { kernel })).toMatchObject(fault);
    expect(solveStaticNonlinear(yielding, request, { kernel })).toMatchObject(fault);
  });

  test("during assembly is a failure and not an exception", () => {
    const kernel = createKernelSync();
    vi.spyOn(kernel, "createSolid").mockImplementation(() => { throw broken(); });
    expect(solveStaticLinearTet(bar, { kernel })).toMatchObject(fault);
  });
});

test("an exception from onProgress arrives unchanged and leaves the solver usable", () => {
  const mine = new Error("the page went away");
  const kernel = createKernelSync();
  const hooks = { onProgress: ({ completed }: { completed: number }) => { if (completed > 0) throw mine; } };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    expect(() => solveStaticLinearTet(bar, { kernel, hooks })).toThrow(mine);
    expect(() => solveModalLinearTet(modal, { kernel, hooks })).toThrow(mine);
  }
  expect(kernel.usable).toBe(true);
  expect(solveStaticLinearTet(bar, { kernel }).ok).toBe(true);
});

test("a buckling study sets memory aside for its modes before it factors", () => {
  const create = vi.spyOn(LinearSystem, "create");
  expect(solveLinearBuckling(bar, { ...request, modeCount: 3 }).ok).toBe(true);
  expect(create).toHaveBeenCalledTimes(1);
  // Two more than asked for are solved.
  expect(create.mock.calls[0][2]).toMatchObject({ linearSolver: "direct", modeCount: 5 });
});

describe("entries that cancel on one side of the diagonal only", () => {
  // Two pairs of springs, joined by nothing but a rounding error.
  const cancelled = matrix([[2, -1, 1e-17, 0], [-1, 2, 0, 0], [0, 0, 2, -1], [0, 0, -1, 2]]);

  test("do not stop the direct solver", () => {
    const created = LinearSystem.create(cancelled, undefined, { linearSolver: "direct" });
    if (!created.ok) throw new Error(created.error.message);
    const solved = created.system.solve(Float64Array.of(1, 1, 1, 1));
    if (!solved.ok) throw new Error(solved.error.message);
    for (const value of solved.solution) expect(value).toBeCloseTo(1, 14);
    expect(created.system.countModesBelow(1.5, new Float64Array(4).fill(1))).toBe(2);
  });

  test("get a zero opposite them, and nothing else changes", () => {
    const whole = withMirrorEntries(cancelled);
    expect([...whole.rowPtr]).toEqual([0, 3, 5, 8, 10]);
    expect([...whole.colInd]).toEqual([0, 1, 2, 0, 1, 0, 2, 3, 2, 3]);
    expect([...whole.values]).toEqual([2, -1, 1e-17, -1, 2, 0, 2, -1, -1, 2]);
    expect(withMirrorEntries(whole)).toBe(whole);
  });

  test("are not confused with a matrix that is not symmetric", () => {
    const triangle = matrix([[2, -1], [0, 2]]);
    expect(withMirrorEntries(triangle)).toBe(triangle);
    for (const linearSolver of ["auto", "direct"] as const) {
      expect(LinearSystem.create(triangle, undefined, { linearSolver })).toMatchObject({ ok: false, error: { code: "kernel-fault" } });
    }
  });

  test("occur in a valid model, which still runs", () => {
    const part = barModel({ size: [20, 10, 10], cells: [2, 3, 3], poissonRatio: 0.3 });
    const model: OpenFEAModelJson = {
      ...assembly([{ prefix: "base.", offset: [0, 0, 0], model: part }, { prefix: "top.", offset: [20, 0, 0], model: part }]),
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      loads: [{ name: "end", type: "surfaceForce", surfaceSet: "top.right", totalForce: [100, 0, 0] }],
      meshConnections: [{ type: "tie", source: "top.left", target: "base.right" }],
      steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }]
    };
    const prepared = prepareStaticLinearTetSystem(model, ["clamp"]);
    if (!prepared.ok) throw new Error(prepared.error.message);
    const { reducedStiffness } = prepared.system;
    expect(withMirrorEntries(reducedStiffness).values.length).toBeGreaterThan(reducedStiffness.values.length);
    expect(solveStaticLinearTet(model, { linearSolver: "direct" }).ok).toBe(true);
  });
});

test("a heat study names a temperature that is not a number", () => {
  const model = barModel({ size: [20, 10, 10], cells: [2, 1, 1] });
  const normalized = normalizeModelJson({
    ...model,
    materials: model.materials.map((material) => ({ ...material, thermalConductivity: 0.05 })),
    boundaryConditions: [{ name: "hot", type: "prescribedTemperature", nodeSet: "leftNodes", value: 100 }],
    loads: [],
    steps: [{ name: "heat", type: "steadyStateThermal", boundaryConditions: ["hot"], loads: [] }]
  });
  if (!normalized.ok) throw new Error("fixture");
  const boundaryConditions = normalized.model.boundaryConditions.map((condition) => ({ ...condition, value: NaN })) as NormalizedOpenFEAModel["boundaryConditions"];
  expect(solveSteadyStateThermal({ ...normalized.model, boundaryConditions })).toMatchObject(notFinite);
});
