import { describe, expect, test } from "vitest";
import { StudySchema, type Study } from "@openfea/schema";

import {
  SLENDER_ASPECT_RATIO_THRESHOLD,
  boundingBoxAspectRatio,
  elementOrderForStudy,
  estimateSolveTime,
  formatSolveTimeRange,
  solveTimeEstimateForStudy,
  type SolveTimeInput
} from "./runTimeEstimate";

const BLOCK_DIMENSIONS = { x: 200, y: 100, z: 100, units: "mm" };
const SLENDER_DIMENSIONS = { x: 1000, y: 20, z: 20, units: "mm" };

const BLOCK = { volume: 2e6, surfaceArea: 1e5, diagonal: Math.hypot(200, 100, 100) };
const SLENDER = { volume: 4e5, surfaceArea: 80_800, diagonal: Math.hypot(1000, 20, 20) };

/** The L of the solve ladder: legs of 120 mm, 12 mm thick, 60 mm wide. */
const BRACKET = { volume: 164_160, surfaceArea: 34_272, diagonal: 180 };

/** Node runs on a shared 4-core machine; the 30k ones ran alone. */
const TIMED_RUNS: Array<[string, Partial<SolveTimeInput> & { dofs: number }, number]> = [
  ["slender 30k static", { dofs: 29_841, part: SLENDER, threads: 1 }, 3],
  ["block 30k static", { dofs: 28_611, part: BLOCK, threads: 1 }, 3.9],
  ["slender 30k modal", { dofs: 29_841, part: SLENDER, threads: 1, analysis: "modal", modeCount: 3 }, 3.9],
  ["block 30k modal", { dofs: 28_611, part: BLOCK, threads: 1, analysis: "modal", modeCount: 3 }, 12.5],
  ["slender 30k transient", { dofs: 29_841, part: SLENDER, threads: 1, analysis: "dynamic", timeSteps: 20, frames: 5 }, 6.8],
  ["block 75k static", { dofs: 74_589, part: BLOCK, threads: 4 }, 6.8],
  ["bracket 150k static", { dofs: 148_473, part: BRACKET, threads: 4 }, 10.6],
  ["block 150k static", { dofs: 148_857, part: BLOCK, threads: 4 }, 20.9],
  ["block 300k static", { dofs: 299_811, part: BLOCK, threads: 4 }, 79],
  ["slender 500k static", { dofs: 498_825, part: SLENDER, threads: 4 }, 34.5],
  ["block 300k modal", { dofs: 299_811, part: BLOCK, threads: 3, analysis: "modal", modeCount: 3 }, 131],
  ["slender 500k modal", { dofs: 498_825, part: SLENDER, threads: 3, analysis: "modal", modeCount: 3 }, 85]
];

const estimate = (input: Partial<SolveTimeInput>) => estimateSolveTime({ analysis: "static", nodes: 25_000, part: BLOCK, threads: 3, ...input })!;

describe("solve-time estimate", () => {
  test.each(TIMED_RUNS)("covers the measured time of %s", (_name, { dofs, ...input }, seconds) => {
    const { lowSeconds, highSeconds } = estimate({ ...input, nodes: dofs / 3 });
    expect(seconds).toBeGreaterThan(lowSeconds);
    expect(seconds).toBeLessThan(highSeconds);
  });

  test("a slender part costs less than a block with as many unknowns", () => {
    expect(estimate({ part: SLENDER, nodes: 100_000 }).centralSeconds).toBeLessThan(estimate({ part: BLOCK, nodes: 100_000 }).centralSeconds / 2);
  });

  test("more threads shorten a large solve", () => {
    expect(estimate({ nodes: 100_000, threads: 7 }).centralSeconds).toBeLessThan(estimate({ nodes: 100_000, threads: 1 }).centralSeconds / 2);
  });

  test("load cases share the factorization; modes and time steps add solves", () => {
    const [oneCase, threeCases] = [1, 3].map((loadCaseCount) => estimate({ nodes: 50_000, loadCaseCount }).centralSeconds);
    expect(threeCases).toBeGreaterThan(oneCase!);
    expect(threeCases).toBeLessThan(2 * oneCase!);
    expect(estimate({ analysis: "modal", modeCount: 20 }).centralSeconds).toBeGreaterThan(estimate({ analysis: "modal", modeCount: 3 }).centralSeconds);
    expect(estimate({ analysis: "dynamic", timeSteps: 2_000, frames: 5 }).centralSeconds).toBeGreaterThan(10 * estimate({ analysis: "dynamic", timeSteps: 20, frames: 5 }).centralSeconds);
  });

  test("a thermal mesh has one unknown per node and is cheaper", () => {
    const thermal = estimate({ analysis: "thermal", nodes: 50_000 });
    expect(thermal.dofs).toBe(50_000);
    expect(thermal.centralSeconds).toBeLessThan(estimate({ nodes: 50_000 }).centralSeconds);
  });

  test.each([
    ["thermal", { analysis: "thermal" }, "Thermal runs have not been timed"],
    ["an unknown shape", { part: null }, "The size of the part is unknown"],
    ["contact that can open", { nonlinear: true }, "is not known beforehand"],
    ["a frequency range", { analysis: "modal" }, "depends on the frequency range"],
    ["a model near the memory limit", { nodes: 110_000 }, "may need more memory than the browser has"]
  ] as const)("widens the range for %s", (_name, input, reason) => {
    const uncertain = estimate(input);
    const known = estimate({});
    expect(known.uncertainties).toEqual([]);
    expect(uncertain.uncertainties.join(" ")).toContain(reason);
    expect(uncertain.highSeconds / uncertain.lowSeconds).toBeGreaterThan(known.highSeconds / known.lowSeconds);
  });

  test("returns no estimate without a node count", () => {
    expect(estimateSolveTime({ analysis: "static", nodes: 0, part: BLOCK, threads: 3 })).toBeNull();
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
    expect(solveTimeEstimateForStudy(baseStudy, { dimensions: SLENDER_DIMENSIONS })).toBeNull();
    const presetOnly = StudySchema.parse({ ...baseStudy, meshSettings: { preset: "medium", status: "complete", summary: { nodes: 42381, elements: 26944, warnings: [], source: "preset_estimate" } } });
    expect(solveTimeEstimateForStudy(presetOnly, { dimensions: SLENDER_DIMENSIONS })).toBeNull();
  });

  test.each([
    ["static_stress", "static", []],
    ["modal_analysis", "modal", []],
    ["linear_buckling", "modal", []],
    ["dynamic_structural", "dynamic", []],
    ["harmonic_response", "modal", ["The number of modes depends on the frequency range."]]
  ] as const)("maps %s to the cost of a %s run", (type, analysis, uncertainties) => {
    const result = solveTimeEstimateForStudy(meshedStudy(type, 30_000, 2), { dimensions: BLOCK_DIMENSIONS })!;
    expect(result.analysis).toBe(analysis);
    expect(result.uncertainties).toEqual(uncertainties);
  });

  test("prefers the shape recorded with the mesh to the bounding box", () => {
    const study = meshedStudy("static_stress", 90_000, 2);
    const summary = study.meshSettings.summary!;
    const hollow = { ...study, meshSettings: { ...study.meshSettings, summary: { ...summary, density: { ...summary.density, part: { volume: 2e5, surfaceArea: 1e5, diagonal: 245 } } } } } as Study;
    const at = (candidate: Study) => solveTimeEstimateForStudy(candidate, { dimensions: BLOCK_DIMENSIONS })!.centralSeconds;
    expect(at(hollow)).toBeLessThan(at(study));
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
