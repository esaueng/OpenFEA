import { describe, expect, test } from "vitest";
import { OPENFEA_MODEL_SCHEMA_VERSION, type OpenFEAModelJson } from "@openfea/core";
import { solveDynamicLinearTetMDOF, solveStaticLinearTet, type DynamicLoadProfile } from "../src";
import { near, structuredModel, structuredTetMesh } from "./structured-mesh";

const SOLVER = { method: "sparse", tolerance: 1e-12, maxIterations: 20_000 } as const;

/** A bar clamped at one end and loaded on top, whose far support settles. */
function settlingBar(): OpenFEAModelJson {
  const mesh = structuredTetMesh({ divisions: [4, 1, 1], order: "Tet10", map: (u, v, w) => [u, 0.2 * v, 0.2 * w] });
  const model = structuredModel(mesh, {
    material: { youngModulus: 70e9, poissonRatio: 0.3, density: 2700 },
    supports: [{ nodes: mesh.nodesWhere(([u]) => near(u, 0)), components: ["x", "y", "z"] }],
    loads: [{ name: "side", type: "surfaceTraction", surfaceSet: "w1", traction: [0, 0, -2e5] }]
  });
  return {
    ...model,
    nodeSets: [...model.nodeSets, { name: "far", nodes: mesh.nodesWhere(([u]) => near(u, 1)) }],
    boundaryConditions: [...model.boundaryConditions, { name: "settlement", type: "prescribedDisplacement", nodeSet: "far", component: "z", value: -5e-4 }],
    steps: [{ ...model.steps[0]!, boundaryConditions: [...model.steps[0]!.boundaryConditions, "settlement"] }]
  };
}

function expectWithin(actual: Float64Array, expected: Float64Array, scale: number, tolerance: number) {
  const largest = expected.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
  const worst = actual.reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - scale * expected[index]!)), 0);
  expect(largest).toBeGreaterThan(0);
  expect(worst / largest).toBeLessThan(tolerance);
}

/** The unit tetrahedron on three supported nodes: k = 200 N/m and m = 1/24 kg at the tip. */
function movingBaseTet(): OpenFEAModelJson {
  return {
    schema: "opencae.model",
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: { coordinates: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
    materials: [{ name: "solid", type: "isotropicLinearElastic", youngModulus: 1000, poissonRatio: 0.25, density: 1 }],
    elementBlocks: [{ name: "tet", type: "Tet4", material: "solid", connectivity: [0, 1, 2, 3] }],
    nodeSets: [{ name: "base", nodes: [0, 1, 2] }, { name: "tip", nodes: [3] }],
    elementSets: [],
    boundaryConditions: [
      { name: "guide", type: "fixed", nodeSet: "base", components: ["x", "y"] },
      { name: "tip-guide", type: "fixed", nodeSet: "tip", components: ["x", "y"] },
      { name: "base-motion", type: "prescribedDisplacement", nodeSet: "base", component: "z", value: 0.01 }
    ],
    loads: [],
    steps: [{ name: "motion", type: "dynamicLinear", boundaryConditions: ["guide", "tip-guide", "base-motion"], loads: [],
      startTime: 0, endTime: 0.1, timeStep: 1e-4, outputInterval: 0.01, loadProfile: "ramp", dampingRatio: 0 }]
  };
}

describe("dynamic analysis with a prescribed displacement", () => {
  test("the largest support force counts what the moving supports carry along", () => {
    const model = movingBaseTet();
    const solvedEvery = (outputInterval: number) => {
      const solved = solveDynamicLinearTetMDOF({ ...model, steps: [{ ...model.steps[0]!, loadProfile: "quasi_static", dampingRatio: 0.05, outputInterval } as OpenFEAModelJson["steps"][number]] }, SOLVER);
      if (!solved.ok) throw new Error(solved.error.message);
      return solved;
    };
    const { diagnostics } = solvedEvery(0.01);
    // The second way: the reactions that the stiffness gives at every step.
    const forces = solvedEvery(1e-4).result.frames.map(({ reactionForce, timeSeconds }) => ({ timeSeconds, force: Math.abs(reactionForce![2]! + reactionForce![5]! + reactionForce![8]!) }));
    const largest = forces.reduce((most, entry) => (entry.force > most.force ? entry : most));
    expect(largest.force).toBeGreaterThan(0);
    expect(diagnostics.peakSupportForce! / largest.force).toBeCloseTo(1, 4);
    expect(diagnostics.peakSupportForceTimeSeconds).toBe(largest.timeSeconds);
  });

  test("the largest support force is only told where the supports set off gently", () => {
    const peakOf = (loadProfile: "ramp" | "quasi_static" | "half_sine" | "step", cells: number, moves = true) => {
      const mesh = structuredTetMesh({ divisions: [2 * cells, cells, cells], order: "Tet10", map: (u, v, w) => [0.12 * u, 0.024 * v, 0.024 * w] });
      const held = mesh.nodesWhere(([u]) => near(u, 0));
      const model = structuredModel(mesh, {
        material: { youngModulus: 69e9, poissonRatio: 0.3, density: 2700 },
        supports: [{ nodes: held, components: moves ? ["x", "z"] : ["x", "y", "z"] }],
        loads: [{ name: "side", type: "surfaceTraction", surfaceSet: "w1", traction: [0, 0, -100] }]
      });
      const solved = solveDynamicLinearTetMDOF({
        ...model,
        nodeSets: [...model.nodeSets, { name: "held", nodes: held }],
        boundaryConditions: [...model.boundaryConditions, ...(moves ? [{ name: "move", type: "prescribedDisplacement" as const, nodeSet: "held", component: "y" as const, value: 5e-4 }] : [])],
        steps: [{ name: "motion", type: "dynamicLinear", boundaryConditions: ["support-0", ...(moves ? ["move"] : [])], loads: ["side"], startTime: 0, endTime: 0.02, timeStep: 2e-4, outputInterval: 0.02, loadProfile, dampingRatio: 0.02 }]
      }, SOLVER);
      if (!solved.ok) throw new Error(solved.error.message);
      return solved.diagnostics.peakSupportForce;
    };
    expect(peakOf("quasi_static", 2)! / peakOf("quasi_static", 1)!).toBeCloseTo(1, 1);
    // Otherwise it would double with every halving of the elements.
    for (const loadProfile of ["ramp", "half_sine", "step"] as const) expect(peakOf(loadProfile, 1)).toBeUndefined();
    expect(peakOf("step", 1, false)).toBeGreaterThan(0);
  });

  test.each(["ramp", "quasi_static"] as const)("a slow %s ends at the static answer", (loadProfile) => {
    const model = settlingBar();
    const staticSolve = solveStaticLinearTet(model, SOLVER);
    // The first mode in the loaded plane is at 661 Hz, so 0.5 s is slow.
    const dynamicSolve = solveDynamicLinearTetMDOF(
      { ...model, steps: [{ name: "slow", type: "dynamicLinear", boundaryConditions: ["support-0", "settlement"], loads: ["side"],
        startTime: 0, endTime: 0.5, timeStep: 0.005, outputInterval: 0.25, loadProfile, dampingRatio: 0.05 }] },
      SOLVER
    );
    if (!staticSolve.ok) throw new Error(staticSolve.error.message);
    if (!dynamicSolve.ok) throw new Error(dynamicSolve.error.message);
    const [start, middle, end] = dynamicSolve.result.frames;
    expect(start!.displacement.values.every((value) => value === 0)).toBe(true);
    for (const [frame, scale] of [[middle!, 0.5], [end!, 1]] as const) {
      expect(frame.loadScale).toBeCloseTo(scale, 12);
      expectWithin(frame.displacement.values, staticSolve.result.displacement, scale, 1e-3);
      expectWithin(frame.nodalStress.values, staticSolve.result.nodalStress, scale, 1e-3);
      expectWithin(frame.reactionForce!, staticSolve.result.reactionForce, scale, 1e-3);
    }
  });

  test.each([0, 1.5e-3])("a ramped base motion excites the exact response with stiffness damping %s", (rayleighBeta) => {
    const model = movingBaseTet();
    const solved = solveDynamicLinearTetMDOF(model, { ...SOLVER, rayleighAlpha: 0, rayleighBeta });
    if (!solved.ok) throw new Error(solved.error.message);
    const [stiffness, mass, travel, duration] = [200, 1 / 24, 0.01, 0.1];
    const omega = Math.sqrt(stiffness / mass);
    const decay = rayleighBeta * omega ** 2 / 2;
    const damped = Math.sqrt(omega ** 2 - decay ** 2);
    for (const frame of solved.result.frames) {
      const t = frame.timeSeconds;
      // The tip lags the base by a free vibration that starts at the base's speed.
      const lag = travel / duration / damped * Math.exp(-decay * t) * Math.sin(damped * t);
      expect(frame.displacement.values[2]).toBeCloseTo(travel * t / duration, 14);
      expect(frame.velocity.values[2]).toBeCloseTo(travel / duration, 14);
      expect(Math.abs(frame.displacement.values[11]! - (travel * t / duration - lag))).toBeLessThan(1e-4 * travel);
    }
  });

  test.each(["ramp", "quasi_static", "half_sine"] as DynamicLoadProfile[])("support reactions drive the whole mass during a %s", (loadProfile) => {
    const [mass, rayleighAlpha] = [1 / 24, 1.2];
    const solved = solveDynamicLinearTetMDOF(movingBaseTet(), { ...SOLVER, loadProfile, timeStep: 1e-3, rayleighAlpha, rayleighBeta: 1e-3 });
    if (!solved.ok) throw new Error(solved.error.message);
    const sumZ = (values: Float64Array) => values[2]! + values[5]! + values[8]! + values[11]!;
    let largest = 0;
    for (const frame of solved.result.frames) {
      const reaction = sumZ(frame.reactionForce!);
      largest = Math.max(largest, Math.abs(reaction));
      expect(reaction - mass * (sumZ(frame.acceleration.values) + rayleighAlpha * sumZ(frame.velocity.values))).toBeCloseTo(0, 9);
    }
    expect(largest).toBeGreaterThan(0.01);
    expect(solved.diagnostics.reactionBalance.every(({ relativeImbalance }) => relativeImbalance < 1e-8)).toBe(true);
  });
});
