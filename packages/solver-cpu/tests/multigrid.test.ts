import { normalizeModelJson, type LoadJson, type OpenFEAModelJson } from "@openfea/core";
import { createKernelSync, KernelFaultError, KernelInputError, KernelMemoryError, MultigridUnsuitableError, type Kernel } from "@openfea/kernel";
import { describe, expect, test, vi } from "vitest";
import { solveStaticLinearTet, solveStaticLinearTetLoadCases, solveSteadyStateThermal, type CpuSolverOptions } from "../src";
import { prefersMultigrid } from "../src/limits";
import { LinearSystem, nodesOfFreeDofs } from "../src/linear-system";
import { nodeLayout } from "../src/node-layout";
import { assembleSparseStiffness } from "../src/solver";
import { assembly, barModel } from "./bar-model";

type Support = OpenFEAModelJson["boundaryConditions"][number];
type StepType = "staticLinear" | "steadyStateThermal";

const withStep = (model: OpenFEAModelJson, boundaryConditions: Support[], loads: LoadJson[], type: StepType = "staticLinear"): OpenFEAModelJson => ({
  ...model,
  boundaryConditions,
  loads,
  steps: [{ name: "step", type, boundaryConditions: boundaryConditions.map(({ name }) => name), loads: loads.map(({ name }) => name) }]
});
const clamp = (nodeSet: string): Support => ({ name: "clamp", type: "fixed", nodeSet, components: ["x", "y", "z"] });
const force = (surfaceSet: string, totalForce: [number, number, number], name = "force"): LoadJson => ({ name, type: "surfaceForce", surfaceSet, totalForce });
const conducting = (model: OpenFEAModelJson, thermalConductivity = 0.05): OpenFEAModelJson => ({ ...model, materials: model.materials.map((material) => ({ ...material, thermalConductivity })) });

const block = barModel({ size: [40, 20, 20], cells: [12, 6, 6] });
/** Two blocks end to end whose meshes do not match. */
const pair = (type: "tie" | "contact", youngModulus = 70_000): OpenFEAModelJson => ({
  ...assembly([
    { prefix: "a-", offset: [0, 0, 0], model: barModel({ size: [20, 20, 20], cells: [5, 5, 5] }) },
    { prefix: "b-", offset: [20, 0, 0], model: barModel({ size: [20, 20, 20], cells: [6, 6, 6], youngModulus }) }
  ]),
  meshConnections: [{ type, source: "b-left", target: "a-right", searchTolerance: 0.01 }]
});
const bent = withStep(block, [clamp("leftNodes")], [force("right", [10, 0, -500])]);

/** Largest difference, as a share of the largest value. */
function difference(values: ArrayLike<number>, reference: ArrayLike<number>): number {
  let [most, worst] = [0, 0];
  for (let index = 0; index < reference.length; index += 1) {
    most = Math.max(most, Math.abs(reference[index]!));
    worst = Math.max(worst, Math.abs(values[index]! - reference[index]!));
  }
  return worst / most;
}

function solved(model: OpenFEAModelJson, options: CpuSolverOptions) {
  const outcome = solveStaticLinearTet(model, { method: "sparse", ...options });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome;
}

describe("multigrid agrees with the direct solver", () => {
  test.each<[string, OpenFEAModelJson]>([
    ["on a bent block", bent],
    ["on linear elements", withStep(barModel({ size: [40, 20, 20], cells: [20, 10, 10], order: "Tet4" }), [clamp("leftNodes")], [force("right", [10, 0, -500])])],
    ["on a slender bar", withStep(barModel({ size: [500, 10, 10], cells: [100, 2, 2] }), [clamp("leftNodes")], [force("right", [0, 0, -5])])],
    ["on a soft foundation", withStep(block, [{ name: "ground", type: "elasticSupport", surfaceSet: "left", normalStiffness: 100, tangentialStiffness: 50 }], [force("right", [100, 0, -50])])],
    ["with an end moved by a set amount", withStep(block, [clamp("leftNodes"), { name: "pull", type: "prescribedDisplacement", nodeSet: "rightNodes", component: "x", value: 0.1 }], [])],
    ["on tied parts of steel and aluminium", withStep(pair("tie"), [clamp("a-leftNodes")], [force("b-right", [10, 0, -500])])],
    ["on parts in contact", withStep(pair("contact"), [clamp("a-leftNodes"), { name: "guide", type: "fixed", nodeSet: "b-rightNodes", components: ["y", "z"] }], [force("b-right", [-500, 0, 0])])]
  ])("%s", (_name, model) => {
    const multigrid = solved(model, { linearSolver: "multigrid" });
    const direct = solved(model, { linearSolver: "direct" });
    expect(multigrid.diagnostics).toMatchObject({ converged: true, linearSolver: { method: "multigrid", threads: 1 } });
    expect(multigrid.diagnostics.iterations).toBeGreaterThan(0);
    expect(multigrid.diagnostics.linearSolver!.levels).toBeGreaterThan(1);
    expect(multigrid.diagnostics.linearSolver!.backwardError).toBeLessThan(1e-11);
    expect(multigrid.diagnostics.preconditioner).toBeUndefined();
    expect(difference(multigrid.result.displacement, direct.result.displacement)).toBeLessThan(1e-7);
    expect(difference(multigrid.result.vonMises, direct.result.vonMises)).toBeLessThan(1e-7);
    expect(difference(multigrid.result.reactionForce, direct.result.reactionForce)).toBeLessThan(1e-7);
  });

  test("on heat that leaves through a joint into the air", () => {
    const parts = assembly([
      { prefix: "a-", offset: [0, 0, 0], model: conducting(barModel({ size: [20, 20, 20], cells: [6, 6, 6] })) },
      { prefix: "b-", offset: [20, 0, 0], model: conducting(barModel({ size: [20, 20, 20], cells: [7, 7, 7] }), 0.2) }
    ]);
    const model = withStep({ ...parts, meshConnections: [{ type: "tie", source: "b-left", target: "a-right", searchTolerance: 0.01 }] }, [
      { name: "hot", type: "prescribedTemperature", nodeSet: "a-leftNodes", value: 100 },
      { name: "air", type: "convection", surfaceSet: "b-right", coefficient: 1e-4, ambientTemperature: 20 }
    ], [], "steadyStateThermal");
    const [multigrid, direct] = (["multigrid", "direct"] as const).map((linearSolver) => {
      const outcome = solveSteadyStateThermal(model, { linearSolver });
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome;
    });
    expect(multigrid.diagnostics).toMatchObject({ converged: true, linearSolver: { method: "multigrid" } });
    expect(difference(multigrid.result.temperature, direct.result.temperature)).toBeLessThan(1e-8);
    expect(multigrid.diagnostics.energyBalanceRelativeError).toBeLessThan(1e-7);
  });

  test("on several load cases, with progress that only grows", () => {
    const loads = [force("right", [10, 0, 0], "pull"), force("right", [0, 0, -5], "bend"), force("right", [0, 0, -50], "bend-more")];
    const model = withStep(block, [clamp("leftNodes")], loads);
    const cases = loads.map(({ name }) => ({ id: name, loadNames: [name] }));
    const progress: number[] = [];
    const hooks = { onProgress: ({ phase, completed, total }: { phase: string; completed: number; total: number }) => { if (phase === "solve") progress.push(completed / total); } };
    const [multigrid, direct] = (["multigrid", "direct"] as const).map((linearSolver) => {
      const batch = solveStaticLinearTetLoadCases(model, ["clamp"], cases, { linearSolver, ...(linearSolver === "multigrid" ? { hooks } : {}) });
      if (!batch.ok) throw new Error(batch.error.message);
      return batch.cases;
    });
    multigrid.forEach((one, index) => {
      expect(one.diagnostics.linearSolver!.method).toBe("multigrid");
      expect(difference(one.result.displacement, direct[index].result.displacement)).toBeLessThan(1e-7);
    });
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect([progress[0], progress.at(-1)]).toEqual([0, 1]);
  });
});

describe("the solver that auto takes", () => {
  test("depends on the unknowns and the number of loads", () => {
    expect(prefersMultigrid(29_999, 1)).toBe(false);
    expect(prefersMultigrid(30_000, 1)).toBe(true);
    expect(prefersMultigrid(30_000, 10)).toBe(true);
    expect(prefersMultigrid(500_000, 11)).toBe(false);
  });

  test("is multigrid for a large model and the direct solver for a small one", () => {
    const large = withStep(barModel({ size: [40, 20, 20], cells: [20, 10, 10] }), [clamp("leftNodes")], [force("right", [10, 0, -500])]);
    expect(solved(large, {}).diagnostics).toMatchObject({ freeDofs: 52_920, linearSolver: { method: "multigrid" } });
    expect(solved(bent, {}).diagnostics.linearSolver!.method).toBe("direct");
  });
});

describe("when multigrid cannot go on", () => {
  // Long and thin, so that the direct solver takes no time.
  const large = withStep(barModel({ size: [400, 4, 4], cells: [410, 4, 4], order: "Tet4" }), [clamp("leftNodes")], [force("right", [10, 0, -1])]);
  const direct = solved(large, { linearSolver: "direct" });

  /** The multigrid solver of this kernel fails, while it is prepared or at its first solve. */
  function failingKernel(error: () => Error, step: "createMultigrid" | "solve"): Kernel {
    const kernel = createKernelSync();
    const fail = () => { throw error(); };
    if (step === "createMultigrid") vi.spyOn(kernel, "createMultigrid").mockImplementation(fail);
    else {
      const create = kernel.createMultigrid.bind(kernel);
      vi.spyOn(kernel, "createMultigrid").mockImplementation((...input) => {
        const multigrid = create(...input);
        vi.spyOn(multigrid, "solve").mockImplementation(fail);
        return multigrid;
      });
    }
    return kernel;
  }

  test.each(["createMultigrid", "solve"] as const)("in %s, the direct solver takes over", (step) => {
    for (const error of [() => new MultigridUnsuitableError(), () => new KernelMemoryError(1e9)]) {
      const taken = solved(large, { kernel: failingKernel(error, step) });
      expect(taken.diagnostics.linearSolver).toMatchObject({ method: "direct" });
      expect(taken.diagnostics.linearSolver!.fallbackReason).toBeUndefined();
      expect(taken.result.displacement).toEqual(direct.result.displacement);
    }
    const [broken, malformed] = [new KernelFaultError("broken (multigrid.rs:1)"), new KernelInputError("malformed", "broken nodes")].map((error) => solved(large, { kernel: failingKernel(() => error, step) }));
    expect(broken.diagnostics.linearSolver).toMatchObject({ method: "direct", fallbackReason: "kernel-fault", fallbackDetail: "broken (multigrid.rs:1)" });
    expect(malformed.diagnostics.linearSolver).toMatchObject({ method: "direct", fallbackReason: "kernel-fault", fallbackDetail: "broken nodes" });
    expect(broken.result.displacement).toEqual(direct.result.displacement);
  });

  test("progress goes on from where multigrid stopped", () => {
    for (const step of ["createMultigrid", "solve"] as const) {
      const progress: number[] = [];
      const hooks: CpuSolverOptions["hooks"] = { onProgress: ({ phase, completed, total }) => { if (phase === "solve") progress.push(completed / total); } };
      solved(large, { kernel: failingKernel(() => new MultigridUnsuitableError(), step), hooks });
      expect(progress.length).toBeGreaterThan(3);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));
      expect([progress[0], progress.at(-1)]).toEqual([0, 1]);
    }
  });

  test("the caller that insists on it is told why", () => {
    const outcome = (error: () => Error) => solveStaticLinearTet(large, { method: "sparse", linearSolver: "multigrid", kernel: failingKernel(error, "solve") });
    expect(outcome(() => new MultigridUnsuitableError())).toMatchObject({ ok: false, error: { code: "solver-unsuitable" } });
    expect(outcome(() => new KernelMemoryError(1e9))).toMatchObject({ ok: false, error: { code: "out-of-memory" } });
    expect(outcome(() => new KernelFaultError("broken"))).toMatchObject({ ok: false, error: { code: "kernel-fault" } });
  });

  test("materials it cannot join go to the direct solver", () => {
    const model = withStep(pair("tie", 5), [clamp("a-leftNodes")], [force("b-right", [0, 0, -1])]);
    expect(solveStaticLinearTet(model, { method: "sparse", linearSolver: "multigrid" })).toMatchObject({ ok: false, error: { code: "solver-unsuitable" } });
    expect(solved(model, { linearSolver: "direct" }).diagnostics.converged).toBe(true);
  });

  test("a stop ends the solve and not only the solver", () => {
    for (const stopAt of [1, 3, 8]) {
      const kernel = createKernelSync();
      const analyze = vi.spyOn(kernel, "analyze");
      let calls = 0;
      const hooks = { shouldCancel: () => (calls += 1) >= stopAt };
      expect(solveStaticLinearTet(large, { method: "sparse", kernel, hooks })).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(analyze).not.toHaveBeenCalled();
    }
  });

  test("a part that nothing holds is the direct solver's to explain", () => {
    const normalized = normalizeModelJson(large);
    if (!normalized.ok) throw new Error("fixture");
    const assembled = assembleSparseStiffness(normalized.model);
    if (!assembled.ok) throw new Error(assembled.error.message);
    const every = Int32Array.from({ length: assembled.stiffness.rowCount }, (_, dof) => dof);
    const nodes = () => nodeLayout(normalized.model, every, 3);
    expect(LinearSystem.create(assembled.stiffness, nodesOfFreeDofs(every), { linearSolver: "multigrid", nodes })).toMatchObject({ ok: false, error: { code: "solver-unsuitable" } });
    const created = LinearSystem.create(assembled.stiffness, nodesOfFreeDofs(every), { nodes });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.system).toMatchObject({ method: "direct", singular: true });
    expect(created.system.solve(new Float64Array(every.length).fill(1))).toMatchObject({ ok: false, error: { code: "singular-system" } });
  });

  test("and the direct solver neither, several load cases are refused", () => {
    const kernel = failingKernel(() => new KernelMemoryError(1e9), "solve");
    vi.spyOn(kernel, "analyze").mockImplementation(() => { throw new KernelMemoryError(4e9); });
    const cases = ["a", "b"].map((id) => ({ id, loadNames: ["force"] }));
    expect(solveStaticLinearTetLoadCases(large, ["clamp"], cases, { kernel })).toMatchObject({ ok: false, caseId: "a", error: { code: "out-of-memory" } });
  });
});

test("multigrid takes over where the direct solver cannot go on", () => {
  const byMultigrid = solved(bent, { linearSolver: "multigrid" }).result.displacement;
  const takenAfter = (error: Error) => {
    const kernel = createKernelSync();
    vi.spyOn(kernel, "analyze").mockImplementation(() => { throw error; });
    const { result, diagnostics } = solved(bent, { kernel });
    expect(result.displacement).toEqual(byMultigrid);
    return diagnostics.linearSolver;
  };
  const shortage = takenAfter(new KernelMemoryError(4e9));
  expect(shortage!.method).toBe("multigrid");
  expect(shortage!.fallbackReason).toBeUndefined();
  expect(takenAfter(new KernelFaultError("broken (factor.rs:1)"))).toMatchObject({ method: "multigrid", fallbackReason: "kernel-fault", fallbackDetail: "broken (factor.rs:1)" });
});

describe("the nodes that multigrid is told of", () => {
  test("have the ends of their edges, and only free unknowns", () => {
    const normalized = normalizeModelJson(barModel({ size: [2, 1, 1], cells: [2, 1, 1] }));
    if (!normalized.ok) throw new Error("fixture");
    const { model } = normalized;
    const free = Int32Array.of(3, 4, 8);
    const layout = nodeLayout(model, free, 3);
    expect(layout).toMatchObject({ fields: 3, unknowns: free, coordinates: model.nodes.coordinates });
    const corners = new Set(model.elementBlocks[0].connectivity.filter((_, index) => index % 10 < 4));
    const point = (node: number) => Array.from(model.nodes.coordinates.slice(node * 3, node * 3 + 3));
    for (let node = 0; node < model.counts.nodes; node += 1) {
      const [from, to] = layout.ends!.subarray(node * 2, node * 2 + 2);
      if (corners.has(node)) expect([from, to]).toEqual([-1, -1]);
      else expect(point(node)).toEqual(point(from).map((value, axis) => (value + point(to)[axis]) / 2));
    }
  });

  test("have no edges where every element is linear", () => {
    const normalized = normalizeModelJson(barModel({ size: [2, 1, 1], cells: [2, 1, 1], order: "Tet4" }));
    if (!normalized.ok) throw new Error("fixture");
    expect(nodeLayout(normalized.model, new Int32Array(0), 1).ends).toBeUndefined();
  });
});
