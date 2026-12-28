import type { ResultField } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import {
  displacementPeakAcrossFrames,
  formatDeformationFactor,
  RESULT_DEFORMATION_CAP_FRACTION,
  RESULT_DEFORMATION_TARGET_FRACTION,
  resolvedDeformation,
  surfaceDeformation
} from "./resultDeformation";
import type { SolverSurfaceMesh } from "./projectFile";

const MM_PER_INCH = 25.4;

/** A 3-4-0 rectangle in decimetres: 0.5 m across, in solver metres. */
const surfaceMesh: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [0.3, 0, 0], [0.3, 0.4, 0], [0, 0.4, 0]],
  triangles: [[0, 1, 2], [0, 2, 3]],
  nodeMap: [0, 1, 2, 3],
  coordinateSpace: "solver"
};
const DIAGONAL_M = 0.5;

function displacement(vectorsMm: number[], units: "mm" | "in" = "mm", overrides: Partial<ResultField> = {}): ResultField {
  const values = vectorsMm.map((value) => (units === "in" ? value / MM_PER_INCH : value));
  return {
    id: "displacement", runId: "run", type: "displacement", location: "node", units, surfaceMeshRef: surfaceMesh.id,
    values: values.map(Math.abs), min: 0, max: Math.max(...values.map(Math.abs)), vectors: values.map((value) => [0, 0, value]),
    ...overrides
  };
}

function deform(field: ResultField, options: Partial<Parameters<typeof surfaceDeformation>[0]> = {}) {
  return surfaceDeformation({
    surfaceMesh, displacementField: field, displacementPeakMagnitude: displacementPeakAcrossFrames([field], "displacement"), emphasis: 1, showDeformed: true, ...options
  });
}

describe("deformation scale", () => {
  test("keeps the fit of the run for larger loads until their shape would pass the ceiling", () => {
    const field = displacement([0, 0.2, 0.2, 0]);
    const fit = deform(field).vectorScale;
    expect(deform(field, { livePeakMagnitude: 0.4 }).vectorScale).toBe(fit);
    const large = deform(field, { livePeakMagnitude: 2 });
    expect(large.vectorScale * 2).toBeCloseTo(DIAGONAL_M * RESULT_DEFORMATION_CAP_FRACTION, 12);
    expect(large.factor).toBeCloseTo(large.vectorScale * 1000, 9);
    expect(deform(field, { livePeakMagnitude: 2, mode: "true_scale" }).factor).toBe(1);
  });

  test("fits the peak to a fixed share of the part and reports the true factor", () => {
    const { vectorScale, factor } = deform(displacement([0, 0.2, 0.2, 0]));

    // 0.2 mm drawn as 8% of 500 mm is 40 mm: 200 times.
    expect(vectorScale * 0.2).toBeCloseTo(DIAGONAL_M * RESULT_DEFORMATION_TARGET_FRACTION, 12);
    expect(factor).toBeCloseTo(200, 9);
  });

  test("does not depend on the display units", () => {
    const metric = deform(displacement([0, 0.2, 0.2, 0]));
    const imperial = deform(displacement([0, 0.2, 0.2, 0], "in"));

    expect(imperial.factor).toBeCloseTo(metric.factor!, 9);
    // The same shape: scale times vector, in metres.
    expect(imperial.vectorScale * (0.2 / MM_PER_INCH)).toBeCloseTo(metric.vectorScale * 0.2, 12);
    // The report reads the same factor from the same fields.
    for (const units of ["mm", "in"] as const) {
      expect(resolvedDeformation({ surfaceMesh, resultFields: [displacement([0, 0.2, 0.2, 0], units)], resultMode: "stress", deformationScale: 1, showDeformed: true })?.factor).toBeCloseTo(200, 9);
    }
  });

  test.each(["mm", "in"] as const)("true scale moves a node by exactly its displacement (%s)", (units) => {
    const field = displacement([0, 0.2, 0.2, 0], units);
    const { vectorScale, factor, capped } = deform(field, { mode: "true_scale", emphasis: 3 });

    expect(vectorScale * field.vectors![1]![2]).toBeCloseTo(0.0002, 15);
    expect(factor).toBe(1);
    expect(capped).toBe(false);
  });

  test("a chosen factor is drawn as entered, past the automatic ceiling and below true size", () => {
    const field = displacement([0, 0.2, 0.2, 0]);
    for (const factor of [0.5, 25, 5000]) {
      const drawn = deform(field, { mode: { factor }, emphasis: 3 });
      expect(drawn.factor).toBe(factor);
      expect(drawn.vectorScale * field.vectors![1]![2]).toBeCloseTo(0.0002 * factor, 12);
    }
    // A factor that is no number falls back to the automatic scale.
    expect(deform(field, { mode: { factor: Number.NaN } })).toEqual(deform(field));
  });

  test("keeps one factor for every frame of a run", () => {
    const frames = [displacement([0, 0.01, 0, 0]), displacement([0, 0.2, 0.2, 0])];
    const peak = displacementPeakAcrossFrames(frames, "displacement");
    const [early, late] = frames.map((field) => deform(field, { displacementPeakMagnitude: peak }));

    expect(peak).toBeCloseTo(0.2);
    expect(early).toEqual(late);
  });

  test("stops at the ceiling and says so", () => {
    const field = displacement([0, 0.2, 0.2, 0]);
    const capped = deform(field, { emphasis: 10 });

    expect(capped.vectorScale * 0.2).toBeCloseTo(DIAGONAL_M * RESULT_DEFORMATION_CAP_FRACTION, 12);
    expect(capped.capped).toBe(true);
    expect(deform(field, { emphasis: 1 }).capped).toBe(false);
  });

  test("gives no factor when there is no physical amplitude or no known unit", () => {
    const shape = displacement([0, 1, 1, 0], "mm", { type: "mode_shape", units: "normalized" });
    expect(deform(shape, { displacementPeakMagnitude: 1 }).factor).toBeNull();
    expect(deform(shape, { displacementPeakMagnitude: 1, mode: "true_scale" }).vectorScale).toBeCloseTo(0.04);
    expect(deform(displacement([0, 1, 1, 0], "mm", { units: "furlong" })).factor).toBeNull();
  });

  test("draws the rest shape when deformation is off or nothing moves", () => {
    expect(deform(displacement([0, 0.2, 0.2, 0]), { showDeformed: false }).vectorScale).toBe(0);
    expect(deform(displacement([0, 0, 0, 0])).vectorScale).toBe(0);
    expect(deform(displacement([0, 0.2, 0.2, 0], "mm", { vectors: undefined })).vectorScale).toBe(0);
  });

  test("prints small factors with a decimal", () => {
    expect(formatDeformationFactor(1.84)).toBe("1.8");
    expect(formatDeformationFactor(0.04)).toBe("0.04");
    expect(formatDeformationFactor(1234.4)).toBe((1234).toLocaleString());
  });
});
