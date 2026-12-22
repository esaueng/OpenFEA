import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { StudySchema, type Study } from "@openfea/schema";

import {
  SLENDER_ASPECT_RATIO_THRESHOLD,
  SOLVE_LADDER_ROWS,
  boundingBoxAspectRatio,
  elementOrderForStudy,
  estimateSolveTime,
  formatSolveTimeRange,
  solveTimeEstimateForStudy,
  type EstimateAnalysis,
  type SolveTimeInput
} from "./runTimeEstimate";

// The ladder's fixtures, by bounding box (mm): block 200 x 100 x 100, slender 1000 x 20 x 20.
const BLOCK_DIMENSIONS = { x: 200, y: 100, z: 100, units: "mm" };
const SLENDER_DIMENSIONS = { x: 1000, y: 20, z: 20, units: "mm" };

const estimateOf = (input: SolveTimeInput) => estimateSolveTime(input)!;
const MEASURED = (["static", "modal", "dynamic"] as const).flatMap((analysis) =>
  (["block", "slender"] as const).flatMap((shape) => SOLVE_LADDER_ROWS[analysis][shape].map((row) => ({ analysis, row }))));

describe("solve-time estimate against the solve ladder", () => {
  test.each(MEASURED)("the range holds what $row.case took", ({ analysis, row }) => {
    const estimate = estimateOf({ analysis, nodes: row.dofs / 3 });
    expect(estimate.extrapolationReasons).toEqual([]);
    expect(row.seconds).toBeGreaterThanOrEqual(estimate.lowSeconds);
    expect(row.seconds).toBeLessThanOrEqual(estimate.highSeconds);
  });

  test("the rows are the ones in the committed measurement", () => {
    const measured = JSON.parse(readFileSync(resolve(__dirname, "../../../../docs/validation/solve-ladder/2026-12-22-chromium.json"), "utf8")) as {
      runs: Array<{ result: { caseId: string; fixture: { totalDofs: number }; timings: { totalSolveMs: number } } }>;
    };
    const rows = measured.runs.map(({ result }) => ({ case: result.caseId, dofs: result.fixture.totalDofs, seconds: Math.round(result.timings.totalSolveMs / 100) / 10 }));
    const byCase = (left: { case: string }, right: { case: string }) => left.case.localeCompare(right.case);
    expect(MEASURED.map(({ row }) => row).sort(byCase)).toEqual(rows.sort(byCase));
  });

  test("takes longer for more unknowns", () => {
    expect(estimateOf({ analysis: "static", nodes: 40_000 }).centralSeconds).toBeGreaterThan(2 * estimateOf({ analysis: "static", nodes: 20_000 }).centralSeconds);
  });

  test("one factorization serves every mode, step and load case, so ten times the work takes less than ten times as long", () => {
    const ratio = (few: Omit<SolveTimeInput, "nodes">, many: Omit<SolveTimeInput, "nodes">) =>
      estimateOf({ ...many, nodes: 10_000 }).centralSeconds / estimateOf({ ...few, nodes: 10_000 }).centralSeconds;
    // Measured in Node on the 30k block: 30 modes against 3 took 2.2x, 200 steps against 20 took 2.1-2.5x, 50 stored frames against 5 took 1.6x.
    expect(ratio({ analysis: "modal", modeCount: 3 }, { analysis: "modal", modeCount: 30 })).toBeCloseTo(2.35, 2);
    expect(ratio({ analysis: "dynamic", timeSteps: 20, storedFrames: 5 }, { analysis: "dynamic", timeSteps: 200, storedFrames: 5 })).toBeCloseTo(2.44, 2);
    expect(ratio({ analysis: "dynamic", timeSteps: 200, storedFrames: 5 }, { analysis: "dynamic", timeSteps: 200, storedFrames: 50 })).toBeCloseTo(1.52, 2);
    expect(ratio({ analysis: "static", loadCaseCount: 1 }, { analysis: "static", loadCaseCount: 10 })).toBeCloseTo(3.25, 2);
  });

  test("thermal uses one unknown per node and a wider range", () => {
    const thermal = estimateOf({ analysis: "thermal", nodes: 40_000 });
    const structural = estimateOf({ analysis: "static", nodes: 40_000 });
    expect(thermal.dofs).toBe(40_000);
    expect(structural.dofs).toBe(120_000);
    expect(thermal.extrapolationReasons.join(" ")).toContain("Thermal solves were not benchmarked");
    expect(thermal.highSeconds / thermal.lowSeconds).toBeGreaterThan(structural.highSeconds / structural.lowSeconds);
  });

  test("says when the model is outside the benchmarked sizes", () => {
    expect(estimateOf({ analysis: "static", nodes: 1_000 }).extrapolationReasons.join(" ")).toContain("30,000 to 150,000 unknowns");
    expect(estimateOf({ analysis: "modal", nodes: 40_000 }).extrapolationReasons.join(" ")).toContain("30,000 to 75,000 unknowns");
  });

  test("returns no estimate without a node count", () => {
    expect(estimateSolveTime({ analysis: "static", nodes: 0 })).toBeNull();
  });
});

describe("bounding-box slenderness heuristic", () => {
  test("measures the ladder fixtures as 2:1 and 50:1", () => {
    expect(boundingBoxAspectRatio(BLOCK_DIMENSIONS)).toBe(2);
    expect(boundingBoxAspectRatio(SLENDER_DIMENSIONS)).toBe(50);
  });

  test("treats a thin plate as slender and ignores unusable extents", () => {
    expect(boundingBoxAspectRatio({ x: 200, y: 200, z: 5, units: "mm" })).toBeGreaterThanOrEqual(SLENDER_ASPECT_RATIO_THRESHOLD);
    expect(boundingBoxAspectRatio({ x: 200, y: 0, z: 5, units: "mm" })).toBeNull();
    expect(boundingBoxAspectRatio(undefined)).toBeNull();
  });
});

describe("range formatting", () => {
  test("rounds to coarse units instead of implying precision", () => {
    expect(formatSolveTimeRange({ lowSeconds: 1, highSeconds: 6 })).toBe("under 10 s");
    expect(formatSolveTimeRange({ lowSeconds: 12, highSeconds: 47 })).toBe("about 10–45 s");
    expect(formatSolveTimeRange({ lowSeconds: 33, highSeconds: 132 })).toBe("about 35 s – 2 min");
    expect(formatSolveTimeRange({ lowSeconds: 660, highSeconds: 2640 })).toBe("about 11–44 min");
    expect(formatSolveTimeRange({ lowSeconds: 2056, highSeconds: 8222 })).toBe("about 34 min – 2.5 h");
  });
});

const baseStudy = StudySchema.parse({
  id: "study-estimate",
  projectId: "project-estimate",
  name: "Static Stress",
  type: "static_stress",
  geometryScope: [],
  materialAssignments: [],
  namedSelections: [],
  contacts: [],
  constraints: [],
  loads: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
});

function meshedStudy(type: Study["type"], nodes: number, elementOrder?: 1 | 2): Study {
  return StudySchema.parse({
    ...baseStudy,
    type,
    solverSettings: {},
    meshSettings: { preset: "medium", status: "complete", summary: { nodes, elements: nodes, warnings: [], source: "wasm_gmsh", ...(elementOrder ? { density: { elementOrder } } : {}) } }
  });
}

describe("study-level estimate", () => {
  test("waits for a generated mesh instead of estimating from preset counts", () => {
    expect(solveTimeEstimateForStudy(baseStudy)).toBeNull();
    const presetOnly = StudySchema.parse({ ...baseStudy, meshSettings: { preset: "medium", status: "complete", summary: { nodes: 42381, elements: 26944, warnings: [], source: "preset_estimate" } } });
    expect(solveTimeEstimateForStudy(presetOnly)).toBeNull();
  });

  test.each([
    ["static_stress", "static"],
    ["modal_analysis", "modal"],
    ["dynamic_structural", "dynamic"],
    ["steady_state_thermal", "thermal"]
  ] as const)("maps %s to the %s fit", (type, analysis: EstimateAnalysis) => {
    expect(solveTimeEstimateForStudy(meshedStudy(type, 10_000, 2))!.analysis).toBe(analysis);
  });

  test("a frequency response does not know its number of modes in advance", () => {
    const sweep = solveTimeEstimateForStudy(meshedStudy("harmonic_response", 10_000, 2))!;
    expect(sweep.extrapolationReasons.join(" ")).toContain("number of modes the sweep needs");
  });

  test("a dynamic run is estimated from its steps and stored frames, never finer than 5 ms", () => {
    const transient = (settings: object) => solveTimeEstimateForStudy({ ...meshedStudy("dynamic_structural", 10_000, 2), solverSettings: { startTime: 0, endTime: 1, timeStep: 0.001, outputInterval: 0.005, dampingRatio: 0.02, integrationMethod: "newmark_average_acceleration", loadProfile: "ramp", ...settings } } as Study)!.centralSeconds;
    expect(transient({ timeStep: 0.0005 })).toBeGreaterThan(transient({}));
    expect(transient({ outputInterval: 0.05 })).toBeLessThan(transient({}));
    expect(transient({ outputInterval: 0.001 })).toBe(transient({}));
  });

  test("gives no time for a nonlinear study, whose steps no benchmark covers", () => {
    const study = meshedStudy("static_stress", 10_000, 2);
    expect(solveTimeEstimateForStudy(study)).not.toBeNull();
    expect(solveTimeEstimateForStudy({ ...study, solverSettings: { yielding: true } } as Study)).toBeNull();
  });

  test("reads the element order the mesh was actually built with", () => {
    expect(elementOrderForStudy(meshedStudy("static_stress", 1000, 1))).toBe("Tet4");
    expect(elementOrderForStudy(meshedStudy("static_stress", 1000, 2))).toBe("Tet10");
    // Requested order before meshing; default is quadratic like the mesher.
    expect(elementOrderForStudy({ ...baseStudy, solverSettings: { elementOrder: 1 } as Study["solverSettings"] })).toBe("Tet4");
    expect(elementOrderForStudy(baseStudy)).toBe("Tet10");
    // The structured block grid is always Tet10.
    expect(elementOrderForStudy({ ...baseStudy, meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [], source: "core_solver" } } })).toBe("Tet10");
  });
});
