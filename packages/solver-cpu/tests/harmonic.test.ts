import { describe, expect, test } from "vitest";
import { normalizeModelJson } from "@openfea/core";
import { solveHarmonicResponse, type HarmonicRequest } from "../src/harmonic";
import { solveStaticLinearTet } from "../src";
import { computeVonMisesStress } from "../src/element";
import { prepareStructuralSystem } from "../src/structural-system";
import { barModel, type BarOptions } from "./bar-model";

function loadedBar(change: Partial<BarOptions> = {}) {
  const model = barModel({ size: [100, 10, 6], cells: [10, 1, 1], ...change });
  return { ...model, loads: [{ name: "end", type: "surfaceForce" as const, surfaceSet: "right", totalForce: [0, 0, 10] as [number, number, number] }] };
}

function respond(model: ReturnType<typeof loadedBar>, change: Partial<HarmonicRequest> = {}) {
  const solved = solveHarmonicResponse(model, {
    boundaryConditions: ["clamp"], loads: ["end"], minimumHz: 0, maximumHz: 2_000, dampingRatio: 0.02, pointCount: 41, ...change
  });
  if (!solved.ok) throw new Error(solved.error.message);
  return solved;
}

/** Solves (K − ω²M)u = F by elimination, as the reference without modes. */
function directAmplitude(model: ReturnType<typeof loadedBar>, frequencyHz: number): Float64Array {
  const normalized = normalizeModelJson(model);
  if (!normalized.ok) throw new Error("fixture");
  const prepared = prepareStructuralSystem(normalized.model, ["clamp"], ["end"], undefined, "Modal");
  if (!prepared.ok) throw new Error(prepared.error.message);
  const { stiffness, mass, load, free } = prepared.system;
  const size = free.length;
  const rows = Array.from({ length: size }, (_, row) => {
    const dense = new Float64Array(size + 1);
    for (let entry = stiffness.rowPtr[row]; entry < stiffness.rowPtr[row + 1]; entry += 1) dense[stiffness.colInd[entry]] = stiffness.values[entry];
    dense[row] -= (2 * Math.PI * frequencyHz) ** 2 * mass[row];
    dense[size] = load[row];
    return dense;
  });
  for (let pivot = 0; pivot < size; pivot += 1) {
    const best = rows.slice(pivot).reduce((at, row, index) => (Math.abs(row[pivot]) > Math.abs(rows[at][pivot]) ? pivot + index : at), pivot);
    [rows[pivot], rows[best]] = [rows[best], rows[pivot]];
    for (let row = 0; row < size; row += 1) {
      if (row === pivot) continue;
      const factor = rows[row][pivot] / rows[pivot][pivot];
      if (factor !== 0) for (let column = pivot; column <= size; column += 1) rows[row][column] -= factor * rows[pivot][column];
    }
  }
  const full = new Float64Array(normalized.model.counts.nodes * 3);
  free.forEach((dof, row) => { full[dof] = rows[row][size] / rows[row][row]; });
  return full;
}

describe("harmonic response", () => {
  test("starts from the static solution", () => {
    const model = loadedBar();
    const statically = solveStaticLinearTet({ ...model, steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }] }, { method: "sparse" });
    if (!statically.ok) throw new Error(statically.error.message);
    const { fields } = respond(model, { fieldFrequenciesHz: [0] });
    const field = fields.find((candidate) => candidate.frequencyHz === 0)!;
    const scale = Math.max(...statically.result.displacement.map(Math.abs));
    field.real.forEach((value, dof) => expect(Math.abs(value - statically.result.displacement[dof])).toBeLessThan(1e-8 * scale));
    expect(Math.max(...field.quadrature)).toBe(0);
    const stress = statically.result.nodalStress!;
    field.vonMisesAmplitude.forEach((value, node) => expect(value).toBeCloseTo(computeVonMisesStress(stress.subarray(node * 6, node * 6 + 6)), 5));
  });

  test("matches a direct dynamic solution between resonances", () => {
    // Damping this light changes nothing this far from a resonance.
    const model = loadedBar({ cells: [5, 1, 1], order: "Tet4" });
    for (const frequencyHz of [500, 1_900]) {
      const { fields } = respond(model, { dampingRatio: 1e-7, fieldFrequenciesHz: [frequencyHz] });
      const { real } = fields.find((field) => field.frequencyHz === frequencyHz)!;
      const reference = directAmplitude(model, frequencyHz);
      const scale = Math.max(...reference.map(Math.abs));
      const error = Math.max(...real.map((value, dof) => Math.abs(value - reference[dof]))) / scale;
      expect(error).toBeLessThan(2e-3);
    }
  });

  test.each([0.7, 0.45])("amplifies a mode above a sweep that ends at %d of its frequency", (share) => {
    const model = loadedBar({ cells: [5, 1, 1], order: "Tet4" });
    const [first] = respond(model).diagnostics.modeFrequenciesHz;
    const maximumHz = share * first;
    const { fields, points, diagnostics } = respond(model, { dampingRatio: 1e-7, maximumHz, fieldFrequenciesHz: [maximumHz] });
    // At 0.45 the mode is too far above the sweep to be solved for on its own.
    expect(diagnostics.modeFrequenciesHz.length > 0).toBe(share > 0.5);
    const { real } = fields.find((field) => field.frequencyHz === maximumHz)!;
    const reference = directAmplitude(model, maximumHz);
    const scale = Math.max(...reference.map(Math.abs));
    expect(Math.max(...real.map((value, dof) => Math.abs(value - reference[dof]))) / scale).toBeLessThan(2e-3);
    expect(points.at(-1)!.peakDisplacement).toBeGreaterThan(1.2 * points[0].peakDisplacement);
    expect(diagnostics.warning).toBeUndefined();
  });

  test("amplifies the first resonance by 1/(2ζ) of its modal share", () => {
    const model = loadedBar();
    const { points, diagnostics } = respond(model, { maximumHz: 800, dampingRatio: 0.01 });
    const [first] = diagnostics.modeFrequenciesHz;
    // Euler-Bernoulli first bending frequency in the weak direction.
    const theory = (1.8751 ** 2 / (2 * Math.PI)) * Math.sqrt((210_000 * 6 ** 2) / (12 * 7.85e-9 * 100 ** 4));
    expect(Math.abs(first / theory - 1)).toBeLessThan(0.02);
    const peak = points.reduce((best, point) => (point.peakDisplacement > best.peakDisplacement ? point : best));
    expect(Math.abs(peak.frequencyHz / first - 1)).toBeLessThan(1e-3);
    // The first bending mode holds 97.1% of the tip's static deflection under an end load.
    expect(peak.peakDisplacement / points[0].peakDisplacement).toBeGreaterThan(0.96 * 50);
    expect(peak.peakDisplacement / points[0].peakDisplacement).toBeLessThan(0.98 * 50);
    // Half-power points sit ζ either side of the peak.
    const flank = points.find((point) => Math.abs(point.frequencyHz / (first * 1.01) - 1) < 1e-3)!;
    expect(flank.peakDisplacement / peak.peakDisplacement).toBeCloseTo(Math.SQRT1_2, 1);
  });

  test("shaking the supports slowly equals a steady acceleration", () => {
    const acceleration = 9_810;
    const { fields } = respond(loadedBar(), { loads: [], baseAcceleration: [0, 0, acceleration], fieldFrequenciesHz: [0] });
    const { real } = fields.find((field) => field.frequencyHz === 0)!;
    // Uniformly loaded cantilever: w L⁴ / (8 E I).
    const deflection = (7.85e-9 * 60 * acceleration * 100 ** 4) / (8 * 210_000 * ((10 * 6 ** 3) / 12));
    expect(Math.min(...real) / -deflection).toBeCloseTo(1, 1);
  });

  test("rejects missing damping and an empty range", () => {
    const request: HarmonicRequest = { boundaryConditions: ["clamp"], loads: ["end"], minimumHz: 0, maximumHz: 100, dampingRatio: 0 };
    expect(solveHarmonicResponse(loadedBar(), request)).toMatchObject({ ok: false, error: { code: "invalid-damping-ratio" } });
    expect(solveHarmonicResponse(loadedBar(), { ...request, dampingRatio: 0.02, minimumHz: 100 })).toMatchObject({ ok: false, error: { code: "invalid-frequency-range" } });
  });
});
