import { describe, expect, test } from "vitest";
import { solverSurfaceWithOwners, solverVolumeWithOwners, validateCoreResult, type CoreSolveResult, type CoreVolumeState, type OpenFEAModelJson } from "@openfea/core";
import { solveCoreHarmonic, solveCoreModal, solveDynamicLinearTetMDOF, solveStaticLinearTet, solveStaticLinearTetLoadCases } from "../src";
import { barModel } from "./bar-model";
import { bimaterialBar, ringModel, softYield, stiffYield } from "./stress-models";

const OPTIONS = { method: "sparse", tolerance: 1e-12, maxIterations: 20_000 } as const;

/** Volume node of every surface node: the same model node, in the same material. */
function volumeNodesOfSurface(model: OpenFEAModelJson): number[] {
  const { surfaceMesh, nodeBlocks } = solverSurfaceWithOwners(model);
  const volume = solverVolumeWithOwners(model)!;
  const key = (node: number, block: number) => `${node}:${model.elementBlocks[block]!.material}`;
  const byOwner = new Map(volume.nodeMap.map((node, index) => [key(node, volume.nodeBlocks[index]!), index]));
  return surfaceMesh.nodeMap.map((node, index) => byOwner.get(key(node, nodeBlocks[index]!))!);
}

/** Every field that a state holds has the values of its surface field where the two meet. */
function expectVolumeOnSurface(model: OpenFEAModelJson, result: CoreSolveResult, state: CoreVolumeState): void {
  const volumeNodes = volumeNodesOfSurface(model);
  const mesh = result.volume!.mesh;
  result.surfaceMesh!.nodes.forEach((point, index) => {
    expect(Array.from(mesh.nodePositions.subarray(volumeNodes[index]! * 3, volumeNodes[index]! * 3 + 3))).toEqual(point.map(Math.fround));
  });
  for (const inside of state.fields) {
    const surface = result.fields.find((field) => field.type === inside.type && field.location === "node"
      && field.component === inside.component && field.frameIndex === state.frameIndex && field.modeIndex === state.modeIndex)!;
    expect(surface.units).toBe(inside.units);
    expect(surface.values.map(Math.fround)).toEqual(volumeNodes.map((node) => inside.values[node]));
    if (surface.vectors && state.displacement) {
      expect(surface.vectors.map((vector) => vector.map(Math.fround)))
        .toEqual(volumeNodes.map((node) => Array.from(state.displacement!.subarray(node * 3, node * 3 + 3))));
    }
  }
}

describe("results inside the part", () => {
  test("a static solution covers every stress measure and matches the surface", () => {
    const model = ringModel();
    const solved = solveStaticLinearTet(model, OPTIONS);
    if (!solved.ok) throw new Error(solved.error.message);
    const result = solved.result.coreResult!;
    const [state] = result.volume!.states;
    expect(state!.fields.map(({ type, component }) => component ?? type)).toEqual(["von_mises", "principal_max", "principal_min", "max_shear", "displacement"]);
    expect(result.volume!.mesh.nodesPerElement).toBe(10);
    expect(result.volume!.mesh.nodePositions.length).toBeGreaterThan(result.surfaceMesh!.nodes.length * 3);
    expectVolumeOnSurface(model, result, state!);
  });

  test("surface smoothing applies inside as well", () => {
    const model = ringModel();
    const solved = solveStaticLinearTet(model, { ...OPTIONS, visualizationSmoothing: { iterations: 2, alpha: 0.5 } });
    if (!solved.ok) throw new Error(solved.error.message);
    expectVolumeOnSurface(model, solved.result.coreResult!, solved.result.coreResult!.volume!.states[0]!);
  });

  test("a node on a material interface keeps the stress of each side", () => {
    const { model } = bimaterialBar("Tet10");
    const solved = solveStaticLinearTet(model, OPTIONS);
    if (!solved.ok) throw new Error(solved.error.message);
    const result = solved.result.coreResult!;
    const { mesh, states: [state] } = result.volume!;
    expectVolumeOnSurface(model, result, state!);
    const vonMises = state!.fields[0]!.values;
    // 20 MPa in the stiff half and 5 MPa in the soft one, with nothing between.
    vonMises.forEach((value, node) => {
      const isStiff = mesh.yieldStrengths![node] === Math.fround(stiffYield / 1e6);
      if (!isStiff) expect(mesh.yieldStrengths![node]).toBe(Math.fround(softYield / 1e6));
      expect(value).toBeCloseTo(isStiff ? 20 : 5, 3);
    });
    expect(new Set(solverVolumeWithOwners(model)!.nodeMap).size).toBeLessThan(vonMises.length);
  });

  test("load cases of one solve share the solid mesh", () => {
    const model = ringModel();
    const solved = solveStaticLinearTetLoadCases(model, model.steps[0]!.boundaryConditions, [{ id: "a", loadNames: ["bore"] }, { id: "b", loadNames: ["top"] }], OPTIONS);
    if (!solved.ok) throw new Error(solved.error.message);
    const [first, second] = solved.cases.map((entry) => entry.result.coreResult!.volume!.mesh);
    expect(second).toBe(first);
  });

  test("every transient frame has its own state", () => {
    const model = ringModel();
    model.steps = [{ name: "dynamic", type: "dynamicLinear", boundaryConditions: ["support-0", "support-1", "support-2"], loads: ["bore", "top"], startTime: 0, endTime: 0.002, timeStep: 0.0005, outputInterval: 0.001, loadProfile: "ramp", dampingRatio: 0.02 }];
    const solved = solveDynamicLinearTetMDOF(model, OPTIONS);
    if (!solved.ok) throw new Error(solved.error.message);
    const result = solved.result.coreResult!;
    expect(result.volume!.states.map((state) => state.frameIndex)).toEqual(solved.result.frames.map((frame) => frame.frameIndex));
    for (const state of result.volume!.states) expectVolumeOnSurface(model, result, state);
  });

  test("mode shapes and steady vibration cover the inside", () => {
    const bar = barModel({ size: [100, 10, 6], cells: [6, 1, 1] });
    const model: OpenFEAModelJson = { ...bar, loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 10] }] };
    const modal = solveCoreModal({ ...model, steps: [{ name: "modal", type: "modal", boundaryConditions: ["clamp"], modeCount: 2 }] });
    if (!modal.ok) throw new Error(modal.error.message);
    expect(modal.result.volume!.states.map((state) => state.modeIndex)).toEqual([1, 2]);
    for (const state of modal.result.volume!.states) expectVolumeOnSurface(model, modal.result, state);

    const harmonic = solveCoreHarmonic({ ...model, steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }] }, { minimumHz: 0, maximumHz: 2_000, dampingRatio: 0.02, pointCount: 21 });
    if (!harmonic.ok) throw new Error(harmonic.error.message);
    expectVolumeOnSurface(model, harmonic.result, harmonic.result.volume!.states[0]!);
  });

  test("validation rejects a volume field that does not fit its mesh", () => {
    const solved = solveStaticLinearTet(ringModel(), OPTIONS);
    if (!solved.ok) throw new Error(solved.error.message);
    const result = solved.result.coreResult!;
    expect(validateCoreResult(result).errors).toEqual([]);
    const [state] = result.volume!.states;
    const short = { ...state!, fields: [{ ...state!.fields[0]!, values: state!.fields[0]!.values.slice(1) }] };
    expect(validateCoreResult({ ...result, volume: { ...result.volume!, states: [short] } }).errors.map((error) => error.code)).toEqual(["misaligned-volume-field"]);
  });
});
