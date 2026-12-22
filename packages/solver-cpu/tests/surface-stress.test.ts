import { describe, expect, test } from "vitest";
import type { CoreResultField, OpenFEAModelJson, SolverSurfaceMesh } from "@openfea/core";
import {
  combineStaticLinearTetResults,
  computePrincipalStressMeasures,
  computeVonMisesStress,
  solveDynamicLinearTetMDOF,
  solveStaticLinearTet,
  solveStaticLinearTetLoadCases,
  type CoreFeaResult
} from "../src";
import { SAFETY_FACTOR_DISPLAY_CAP, SAFETY_FACTOR_DISPLAY_FLOOR } from "../src/results";
import { near } from "./structured-mesh";
import { bimaterialBar, ringModel, soft, softYield, stiff, stiffYield, strain, YIELD } from "./stress-models";

const OPTIONS = { method: "sparse", tolerance: 1e-12, maxIterations: 20_000 } as const;

function field(result: CoreFeaResult, id: string): CoreResultField {
  const found = result.fields.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Missing field ${id}.`);
  return found;
}

/** Checks every surface measure against the tensor reported with the von Mises field, in Pa. */
function expectMeasuresOfOneTensor(result: CoreFeaResult, prefix = "", yieldAt: (node: number) => number = () => YIELD) {
  const stress = field(result, `${prefix}stress-surface`);
  const tensors = Float64Array.from(stress.tensorValues!, (value) => value * 1e6);
  const measures = {
    "stress-principal-max-surface": (tensor: Float64Array) => computePrincipalStressMeasures(tensor).principalMax,
    "stress-principal-min-surface": (tensor: Float64Array) => computePrincipalStressMeasures(tensor).principalMin,
    "stress-max-shear-surface": (tensor: Float64Array) => computePrincipalStressMeasures(tensor).maxShear,
    "stress-surface": computeVonMisesStress
  };
  expect(stress.units).toBe("MPa");
  expect(tensors.length).toBe(stress.values.length * 6);
  for (const [id, measure] of Object.entries(measures)) {
    field(result, `${prefix}${id}`).values.forEach((value, node) => {
      expect(Math.abs(value * 1e6 - measure(tensors.subarray(node * 6, node * 6 + 6)))).toBeLessThan(1);
    });
  }
  field(result, `${prefix}safety-factor-surface`).values.forEach((value, node) => {
    const factor = yieldAt(node) / (stress.values[node]! * 1e6);
    expect(value).toBeCloseTo(Math.min(SAFETY_FACTOR_DISPLAY_CAP, Math.max(SAFETY_FACTOR_DISPLAY_FLOOR, factor)), 6);
  });
}

describe("surface stress measures", () => {
  test("static von Mises, principal, shear and safety fields come from one tensor", () => {
    const solved = solveStaticLinearTet(ringModel(), OPTIONS);
    expect(solved.ok, solved.ok ? undefined : solved.error.message).toBe(true);
    if (!solved.ok) return;
    expectMeasuresOfOneTensor(solved.result.coreResult!);
  });

  test("dynamic frames keep the same rule", () => {
    const model = ringModel();
    model.steps = [{ name: "dynamic", type: "dynamicLinear", boundaryConditions: ["support-0", "support-1", "support-2"], loads: ["bore", "top"], startTime: 0, endTime: 0.002, timeStep: 0.0005, outputInterval: 0.001, loadProfile: "ramp", dampingRatio: 0.02 }];
    const solved = solveDynamicLinearTetMDOF(model, OPTIONS);
    expect(solved.ok, solved.ok ? undefined : solved.error.message).toBe(true);
    if (!solved.ok) return;
    expectMeasuresOfOneTensor(solved.result.coreResult!, "frame-2-");
  });
});

describe("nodal stress at material interfaces", () => {
  /** The half each surface node belongs to, from the facets that use it. */
  function surfaceStiffness(surfaceMesh: SolverSurfaceMesh, coordinates: number[]): number[] {
    const stiffness: number[] = [];
    for (const triangle of surfaceMesh.triangles) {
      const middle = triangle.reduce((sum, node) => sum + coordinates[surfaceMesh.nodeMap[node]! * 3 + 1]!, 0) / 3;
      for (const node of triangle) {
        const value = middle < 0.5 ? stiff : soft;
        if (stiffness[node] !== undefined) expect(stiffness[node]).toBe(value);
        stiffness[node] = value;
      }
    }
    return stiffness;
  }

  test.each(["Tet4", "Tet10"] as const)("%s keeps each material's own stress on its side", (order) => {
    const { mesh, model } = bimaterialBar(order);
    const solved = solveStaticLinearTet(model, OPTIONS);
    expect(solved.ok, solved.ok ? undefined : solved.error.message).toBe(true);
    if (!solved.ok) return;

    const interfaceNodes = mesh.nodesWhere(([, v]) => near(v, 0.5));
    mesh.parameters.forEach(([, v], node) => {
      // The interface node itself reports the first material that touches it.
      const expected = strain * (v > 0.5 + 1e-9 ? soft : stiff);
      expect(solved.result.nodalStress[node * 6]! / expected).toBeCloseTo(1, 8);
    });
    const { nodes, materialIndices, stress } = solved.result.interfaceNodalStress!;
    expect([...nodes].sort((a, b) => a - b)).toEqual(interfaceNodes);
    expect(new Set(materialIndices)).toEqual(new Set([1]));
    nodes.forEach((_, entry) => expect(stress[entry * 6]! / (strain * soft)).toBeCloseTo(1, 8));
    // The jump is real, so it is not counted as a discretization error.
    expect(solved.diagnostics.stressErrorEstimate!.relativeErrorPercent).toBeLessThan(1e-6);
  });

  test("the surface shows the stress and safety factor of the material being drawn", () => {
    const { model } = bimaterialBar("Tet10");
    const solved = solveStaticLinearTet(model, OPTIONS);
    expect(solved.ok, solved.ok ? undefined : solved.error.message).toBe(true);
    if (!solved.ok) return;
    const result = solved.result.coreResult!;
    const stiffness = surfaceStiffness(result.surfaceMesh!, model.nodes.coordinates);
    expect(new Set(result.surfaceMesh!.nodeMap).size).toBeLessThan(result.surfaceMesh!.nodeMap.length);
    field(result, "stress-surface").values.forEach((value, node) => {
      expect(value * 1e6 / (strain * stiffness[node]!)).toBeCloseTo(1, 8);
    });
    expectMeasuresOfOneTensor(result, "", (node) => stiffness[node] === stiff ? stiffYield : softYield);
    expect(stiffness[result.summary.peakLocations!.stress!.surfaceNodeIndex]).toBe(stiff);
  });
});

describe("load combinations", () => {
  /** The ring with one support face pushed in by 0.2 mm. */
  function settledRing(): OpenFEAModelJson {
    const model = ringModel();
    return {
      ...model,
      loads: [...model.loads, { name: "bore-factored", type: "pressure", surfaceSet: "u0", pressure: 1.2 * 60e6 }, { name: "top-factored", type: "surfaceTraction", surfaceSet: "w1", traction: [1.5 * 20e6, 0, 1.5 * -35e6] }],
      boundaryConditions: [
        { name: "support-0", type: "prescribedDisplacement", nodeSet: "support-0", component: "x", value: -2e-4 },
        ...model.boundaryConditions.slice(1)
      ]
    };
  }

  function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>) {
    const scale = Array.from(expected).reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
    expect(actual.length).toBe(expected.length);
    expect(scale).toBeGreaterThan(0);
    Array.from(actual).forEach((value, index) => expect(Math.abs(value - expected[index]!) / scale).toBeLessThan(1e-8));
  }

  test("factor the loads but not the supports' prescribed displacements", () => {
    const model = settledRing();
    const supports = model.steps[0]!.boundaryConditions;
    const batch = solveStaticLinearTetLoadCases(model, supports, [{ id: "bore", loadNames: ["bore"] }, { id: "top", loadNames: ["top"] }], OPTIONS);
    const direct = solveStaticLinearTet({ ...model, steps: [{ name: "direct", type: "staticLinear", boundaryConditions: supports, loads: ["bore-factored", "top-factored"] }] }, OPTIONS);
    expect(batch.ok && direct.ok).toBe(true);
    if (!batch.ok || !direct.ok) return;
    const combined = combineStaticLinearTetResults(batch.prepared, [
      { factor: 1.2, result: batch.cases[0]!.result },
      { factor: 1.5, result: batch.cases[1]!.result }
    ], OPTIONS);
    expect(combined.ok, combined.ok ? undefined : combined.error.message).toBe(true);
    if (!combined.ok) return;

    expectClose(combined.result.displacement, direct.result.displacement);
    expectClose(combined.result.reactionForce, direct.result.reactionForce);
    expectClose(combined.result.stress, direct.result.stress);
    expectClose(combined.result.nodalStress, direct.result.nodalStress);
    expectClose(combined.result.nodalVonMises, direct.result.nodalVonMises);
    expectClose(combined.result.vonMisesPeak!, direct.result.vonMisesPeak!);
    expect(combined.diagnostics.stressErrorEstimate!.relativeErrorPercent)
      .toBeCloseTo(direct.diagnostics.stressErrorEstimate!.relativeErrorPercent, 6);
    const [combinedCore, directCore] = [combined.result.coreResult!, direct.result.coreResult!];
    expect(combinedCore.fields.map(({ id }) => id)).toEqual(directCore.fields.map(({ id }) => id));
    for (const { id, values } of directCore.fields) expectClose(field(combinedCore, id).values, values);
    expectMeasuresOfOneTensor(combinedCore);
  });

  test("a case scaled alone keeps the prescribed displacement at its value", () => {
    const model = settledRing();
    const batch = solveStaticLinearTetLoadCases(model, model.steps[0]!.boundaryConditions, [{ id: "bore", loadNames: ["bore"] }], OPTIONS);
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const doubled = combineStaticLinearTetResults(batch.prepared, [{ factor: 2, result: batch.cases[0]!.result }], OPTIONS);
    expect(doubled.ok).toBe(true);
    if (!doubled.ok) return;
    const support = model.nodeSets.find(({ name }) => name === "support-0")!.nodes;
    expect(support.every((node) => doubled.result.displacement[node * 3] === -2e-4)).toBe(true);
  });
});
