import { describe, expect, test } from "vitest";
import { normalizeModelJson, type NormalizedOpenFEAModel, type OpenFEAModelJson } from "@openfea/core";
import { recoverElementResults, solveDynamicLinearTetMDOF } from "../src";
import { StressHistory } from "../src/stress-history";
import { barModel } from "./bar-model";
import { structuredTetMesh } from "./structured-mesh";

const STEEL = { type: "isotropicLinearElastic", youngModulus: 210_000, poissonRatio: 0.3, density: 7.85e-9, yieldStrength: 250 } as const;
const PLASTIC = { type: "isotropicLinearElastic", youngModulus: 2_400, poissonRatio: 0.38, density: 1.2e-9, yieldStrength: 40 } as const;

/** A quarter of a ring, whose Tet10 elements have curved edges unless they are asked to be straight. */
function ring(order: "Tet4" | "Tet10", straightEdges = false): NormalizedOpenFEAModel {
  const mesh = structuredTetMesh({
    divisions: [2, 3, 2],
    order,
    straightEdges,
    map: (u, v, w) => {
      const radius = 10 + 6 * u;
      const angle = (v * Math.PI) / 2;
      return [radius * Math.cos(angle), radius * Math.sin(angle), 5 * w];
    }
  });
  const half = mesh.connectivity.length / 2;
  return normalized({
    schema: "opencae.model",
    schemaVersion: "0.2.0",
    nodes: { coordinates: mesh.coordinates },
    materials: [{ name: "steel", ...STEEL }, { name: "plastic", ...PLASTIC }],
    elementBlocks: [
      { name: "first", type: order, material: "steel", connectivity: mesh.connectivity.slice(0, half) },
      { name: "second", type: order, material: "plastic", connectivity: mesh.connectivity.slice(half) }
    ],
    nodeSets: [{ name: "one", nodes: [0] }],
    elementSets: [],
    boundaryConditions: [{ name: "held", type: "fixed", nodeSet: "one", components: ["x", "y", "z"] }],
    loads: [],
    steps: []
  } as OpenFEAModelJson);
}

function normalized(model: OpenFEAModelJson): NormalizedOpenFEAModel {
  const result = normalizeModelJson(model);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.model;
}

/** Displacements with nothing regular about them, the same in every run. */
function uneven(model: NormalizedOpenFEAModel, seed: number): Float64Array {
  return Float64Array.from({ length: model.counts.nodes * 3 }, (_, dof) => 0.01 * Math.sin(dof * 12.9898 + seed * 78.233));
}

describe("stress followed over every step", () => {
  test.each([
    ["curved Tet10", ring("Tet10")],
    ["straight Tet10", ring("Tet10", true)],
    ["Tet4", ring("Tet4")]
  ])("equals the highest of the full recoveries of a %s mesh", (_name, model) => {
    const created = StressHistory.create(model);
    if (!created.ok) throw new Error(created.error.message);
    const highest = new Float64Array(model.counts.elements);
    const when = new Float64Array(model.counts.elements);
    for (let step = 0; step < 4; step += 1) {
      const displacement = uneven(model, step);
      const moment = created.history.follow(displacement, step * 0.1);
      const full = recoverElementResults(model, displacement);
      if (!full.ok) throw new Error(full.error.message);
      const strengths = model.elementBlocks.flatMap((block) => {
        const count = block.connectivity.length / (block.type === "Tet4" ? 4 : 10);
        return Array.from({ length: count }, () => model.materials[block.materialIndex]!.yieldStrength!);
      });
      const peaks = [...full.vonMisesPeak];
      expect(moment.stress / Math.max(...peaks)).toBeCloseTo(1, 9);
      expect(moment.utilization / Math.max(...peaks.map((peak, element) => peak / strengths[element]!))).toBeCloseTo(1, 9);
      peaks.forEach((peak, element) => {
        if (peak <= highest[element]!) return;
        highest[element] = peak;
        when[element] = step * 0.1;
      });
    }
    const { vonMises, timeSeconds } = created.history.peaks();
    expect(new Set(when).size).toBeGreaterThan(1);
    vonMises.forEach((peak, element) => expect(peak / highest[element]!).toBeCloseTo(1, 9));
    expect([...timeSeconds]).toEqual([...when]);
  });

  test("a run that saves few moments has the same highest stress, place and support force as one that saves all", () => {
    const bar = barModel({ size: [100, 10, 6], cells: [6, 1, 1] });
    const model: OpenFEAModelJson = {
      ...bar,
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 10] }],
      steps: [{ name: "step", type: "dynamicLinear", boundaryConditions: ["clamp"], loads: ["tip"], startTime: 0, endTime: 0.004, timeStep: 2e-5, outputInterval: 2e-5, loadProfile: "step", dampingRatio: 0.02 }]
    };
    const all = solveDynamicLinearTetMDOF(model);
    const few = solveDynamicLinearTetMDOF(model, { outputInterval: 0.002 });
    if (!all.ok || !few.ok) throw new Error("solve");
    expect(few.result.frames.length).toBeLessThan(8);
    expect(few.diagnostics.maxVonMisesStress / all.diagnostics.maxVonMisesStress).toBeCloseTo(1, 12);

    // The second way for the elements: the highest over all the saved moments.
    const { vonMises } = few.result.elementPeaks!;
    vonMises.forEach((peak, element) => {
      expect(peak / Math.max(...all.result.frames.map((frame) => frame.vonMisesPeak!.values[element]!))).toBeCloseTo(1, 9);
    });

    // And for the supports: the reactions recovered from the stiffness.
    const forces = all.result.frames.map(({ reactionForce, timeSeconds }) => {
      const total = [0, 0, 0];
      reactionForce!.forEach((force, dof) => { total[dof % 3] += force; });
      return { force: Math.hypot(...total), timeSeconds };
    });
    const largest = forces.reduce((best, entry) => (entry.force > best.force ? entry : best));
    expect(few.diagnostics.peakSupportForce! / largest.force).toBeCloseTo(1, 6);
    expect(few.diagnostics.peakSupportForceTimeSeconds).toBe(largest.timeSeconds);
    // A load of 10 N that comes on suddenly loads the supports with up to about twice as much, and more with the higher shapes.
    expect(few.diagnostics.peakSupportForce).toBeGreaterThan(18);
  });

  test("an elastic support counts among the supports", () => {
    const bar = barModel({ size: [100, 10, 6], cells: [6, 1, 1] });
    const model: OpenFEAModelJson = {
      ...bar,
      boundaryConditions: [...bar.boundaryConditions, { name: "bedding", type: "elasticSupport", surfaceSet: "right", normalStiffness: 2, tangentialStiffness: 2 }],
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 10] }],
      steps: [{ name: "step", type: "dynamicLinear", boundaryConditions: ["clamp", "bedding"], loads: ["tip"], startTime: 0, endTime: 0.002, timeStep: 2e-5, outputInterval: 2e-5, loadProfile: "step", dampingRatio: 0.02 }]
    };
    const solved = solveDynamicLinearTetMDOF(model);
    if (!solved.ok) throw new Error("solve");
    const forces = solved.result.frames.map(({ reactionForce }) => Math.hypot(...[0, 1, 2].map((axis) => reactionForce!.reduce((sum, force, dof) => (dof % 3 === axis ? sum + force : sum), 0))));
    expect(solved.diagnostics.peakSupportForce! / Math.max(...forces)).toBeCloseTo(1, 6);
  });

  test("where bodies differ in strength, the moment of the lowest safety factor is saved too", () => {
    const bar = barModel({ size: [100, 10, 6], cells: [6, 1, 1] });
    const [block] = bar.elementBlocks;
    const half = block!.connectivity.length / 2;
    const model: OpenFEAModelJson = {
      ...bar,
      // The outer half is weak, and it is stressed most at another moment than the clamped end.
      materials: [...bar.materials, { ...bar.materials[0]!, name: "weak", yieldStrength: 1 }],
      elementBlocks: [{ ...block!, connectivity: block!.connectivity.slice(0, half) }, { ...block!, name: "outer", material: "weak", connectivity: block!.connectivity.slice(half) }],
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 10] }],
      steps: [{ name: "step", type: "dynamicLinear", boundaryConditions: ["clamp"], loads: ["tip"], startTime: 0, endTime: 0.004, timeStep: 2e-5, outputInterval: 2e-5, loadProfile: "step", dampingRatio: 0.02 }]
    };
    const all = solveDynamicLinearTetMDOF(model);
    const few = solveDynamicLinearTetMDOF(model, { outputInterval: 0.004 });
    if (!all.ok || !few.ok) throw new Error("solve");
    const lowest = ({ frames }: typeof all.result) => frames
      .map(({ timeSeconds, safety_factor }) => ({ timeSeconds, factor: Math.min(...safety_factor.values.filter((value) => value > 0)) }))
      .reduce((least, entry) => (entry.factor < least.factor ? entry : least));
    expect(lowest(few.result).timeSeconds).toBe(lowest(all.result).timeSeconds);
    expect(lowest(few.result).timeSeconds).not.toBe(few.diagnostics.peakStressTimeSeconds);
    expect(few.diagnostics.minSafetyFactor! / all.diagnostics.minSafetyFactor!).toBeCloseTo(1, 9);
    expect(few.diagnostics.maxVonMisesStress / all.diagnostics.maxVonMisesStress).toBeCloseTo(1, 9);
    expect(few.result.elementPeaks!.safetyFactor!.reduce((least, value) => Math.min(least, value)) / all.diagnostics.minSafetyFactor!).toBeCloseTo(1, 9);
  });
});
