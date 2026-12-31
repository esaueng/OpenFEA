import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  deriveFixedSupportNodeSetFromSurface,
  elevateTet4MeshToTet10,
  MAX_MODE_COUNT,
  volumeMeshToModelJson,
  type OpenFEAModelJson
} from "@openfea/core";
import {
  boundedSolverSettings,
  BROWSER_SOLVE_LIMITS,
  CLOUD_SOLVER_LIMITS,
  DEFAULT_DYNAMIC_MS_PER_STEP,
  dynamicIntegrationSteps,
  estimateDynamicRuntime,
  solveDynamicVariantsWithCorePipeline,
  solveStaticVariantsWithCorePipeline,
  solveStudyModelWithCorePipeline,
  type SolveProgressEvent
} from "./index";

const FIXTURE_DIR = resolve(__dirname, "../../../apps/openfea-web/src/testdata/core-cloud-golden");

function fixtureModel(name: string): OpenFEAModelJson {
  const fixture = JSON.parse(readFileSync(resolve(FIXTURE_DIR, `${name}.json`), "utf8")) as {
    response: { artifacts: { generatedCoreModel: OpenFEAModelJson } };
  };
  return structuredClone(fixture.response.artifacts.generatedCoreModel);
}

describe("browser solve limits", () => {
  test("browser limits deviate from historical reference limits only where documented", () => {
    // The retired cloud runner remains pinned at 100k for golden parity.
    expect(BROWSER_SOLVE_LIMITS.maxDofs).toBe(1_000_000);
    expect(BROWSER_SOLVE_LIMITS).toEqual({
      ...CLOUD_SOLVER_LIMITS,
      maxDofs: 1_000_000,
      minTimeStepSeconds: 1e-6,
      minOutputIntervalSeconds: 1e-6,
      transientFieldBytes: 256e6,
      maxTimeSteps: 20000
    });
  });

  test("running under browser limits surfaces the deviation in diagnostics", () => {
    const outcome = solveStudyModelWithCorePipeline({
      model: fixtureModel("beam-static"),
      analysisType: "static_stress",
      limits: BROWSER_SOLVE_LIMITS
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const deviation = outcome.result.diagnostics.find(
      (entry) => entry && typeof entry === "object" && (entry as { id?: unknown }).id === "browser-solve-limits"
    ) as { deviations?: Record<string, { applied: number; reference: number }> } | undefined;
    expect(deviation).toBeDefined();
    expect(deviation?.deviations).toEqual({
      maxDofs: { applied: 1_000_000, reference: 100_000 },
      minTimeStepSeconds: { applied: 1e-6, reference: 1e-4 },
      minOutputIntervalSeconds: { applied: 1e-6, reference: 5e-4 },
      transientFieldBytes: { applied: 256e6, reference: 1.5e9 },
      maxTimeSteps: { applied: 20000, reference: 100000 }
    });
  });

  test("solver settings cannot raise maxDofs above the browser limit", () => {
    const settings = boundedSolverSettings("static_stress", { maxDofs: 1_500_000 }, fixtureModel("beam-static"), BROWSER_SOLVE_LIMITS);
    expect(settings.maxDofs).toBe(1_000_000);
    const yielding = fixtureModel("beam-static");
    yielding.materials[0]!.hardening = [[2.5e8, 0], [4e8, 0.1]];
    expect(boundedSolverSettings("static_stress", { maxDofs: 1_500_000 }, yielding, BROWSER_SOLVE_LIMITS).maxDofs).toBe(500_000);
  });

  test("bounds dynamic frames against raw and converted result fields", () => {
    const model = fixtureModel("beam-dynamic");
    const nodes = Math.floor(model.nodes.coordinates.length / 3);
    const elements = model.elementBlocks.reduce((count, block) => {
      const nodesPerElement = block.type === "Tet10" ? 10 : 4;
      return count + Math.floor(block.connectivity.length / nodesPerElement);
    }, 0);
    const bytesPerFrame = (nodes * 36 + elements * 17) * 8;
    const settings = boundedSolverSettings(
      "dynamic_structural",
      { maxFrames: 100 },
      model,
      { ...BROWSER_SOLVE_LIMITS, transientFieldBytes: bytesPerFrame * 8 }
    );
    expect(settings.maxFrames).toBe(8);
  });

  test("stores fewer frames of the whole run when memory is short, instead of ending it early", () => {
    const model = fixtureModel("beam-dynamic");
    const limits = { ...BROWSER_SOLVE_LIMITS, transientFieldBytes: 1 };
    const requested = { startTime: 0, endTime: 0.05, timeStep: 0.001, outputInterval: 0.001 };
    const settings = boundedSolverSettings("dynamic_structural", requested, model, { ...limits, maxFrames: 15 });
    // Even no memory at all leaves the start, the end, the three peaks and one interval.
    expect(settings).toMatchObject({ endTime: 0.05, timeStep: 0.001, maxFrames: 6, outputInterval: 0.05 });
    expect(settings.truncation).toEqual({ outputInterval: { requested: 0.001, applied: 0.05 } });

    const outcome = solveStudyModelWithCorePipeline({ model, analysisType: "dynamic_structural", solverSettings: requested, limits: { ...BROWSER_SOLVE_LIMITS, maxFrames: 15 } });
    expect(outcome.ok, outcome.ok ? undefined : outcome.error.message).toBe(true);
    if (!outcome.ok) return;
    const { transient } = outcome.result.summary as { transient: { endTime: number; outputInterval: number; frameCount: number } };
    // Ten intervals fit; five steps each make them whole steps of the run.
    expect(transient).toMatchObject({ endTime: 0.05, outputInterval: 0.005 });
    expect(transient.frameCount).toBeGreaterThanOrEqual(11);
    expect(transient.frameCount).toBeLessThanOrEqual(13);
  });

  test("flags truncated dynamic settings instead of silently clamping them", () => {
    const model = fixtureModel("beam-dynamic");
    const settings = boundedSolverSettings(
      "dynamic_structural",
      { maxFrames: 100, endTime: 10, timeStep: 1e-9, tolerance: 1e-12 },
      model,
      BROWSER_SOLVE_LIMITS
    );
    // timeStep floors at the minimum, tolerance floors at the limit floor.
    expect(settings.truncation?.timeStep).toMatchObject({ requested: 1e-9 });
    expect(settings.truncation?.tolerance).toMatchObject({ requested: 1e-12 });
    expect((settings.truncation?.timeStep?.applied ?? 0)).toBeGreaterThan(1e-9);
    expect((settings.truncation?.tolerance?.applied ?? 0)).toBeGreaterThan(1e-12);
  });

  test("threads the browser limit and bounded mode count into modal solves", () => {
    const dynamic = fixtureModel("beam-dynamic");
    const step = dynamic.steps[0];
    if (!step || step.type !== "dynamicLinear") throw new Error("Expected the dynamic golden fixture.");
    const model: OpenFEAModelJson = {
      ...dynamic,
      schemaVersion: "0.3.0",
      loads: [],
      steps: [{ name: "modes", type: "modal", boundaryConditions: step.boundaryConditions, modeCount: 2 }]
    };
    const settings = boundedSolverSettings("modal_analysis", { maxDofs: 750_000, modeCount: MAX_MODE_COUNT + 10 }, model, BROWSER_SOLVE_LIMITS);
    expect(settings).toMatchObject({ maxDofs: 500_000, modeCount: MAX_MODE_COUNT });
    const outcome = solveStudyModelWithCorePipeline({ model, analysisType: "modal_analysis", solverSettings: { modeCount: 2 }, limits: BROWSER_SOLVE_LIMITS });
    expect(outcome.ok, outcome.ok ? undefined : outcome.error.message).toBe(true);
    if (!outcome.ok) return;
    const resource = outcome.result.diagnostics.find((entry) => entry && typeof entry === "object" && (entry as { id?: unknown }).id === "core-local-resource-limits") as { maxDofs?: number; modeCount?: number } | undefined;
    expect(resource).toMatchObject({ maxDofs: 500_000, modeCount: 2 });
  });

  // (2*28+1)^3 = 185,193 nodes = 555,579 DOFs, and (2*35+1)^3 = 357,911 nodes = 1,073,733 DOFs.
  test.each([
    ["linear_buckling", 28, "185,193 nodes, more than the 166,666"],
    ["static_stress", 35, "357,911 nodes, more than the 333,333"]
  ] as const)("a %s model above its ceiling fails fast with the actionable max-dofs error", { timeout: 120_000 }, (analysisType, divisions, message) => {
    const outcome = solveStudyModelWithCorePipeline({
      model: structuredTet10BlockModel(divisions),
      analysisType,
      limits: BROWSER_SOLVE_LIMITS
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("max-dofs-exceeded");
    expect(outcome.error.message).toContain(message);
  });

  test("running at cloud limits emits no deviation diagnostic (parity mode)", () => {
    const outcome = solveStudyModelWithCorePipeline({
      model: fixtureModel("beam-static"),
      analysisType: "static_stress",
      limits: CLOUD_SOLVER_LIMITS
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.diagnostics.some(
      (entry) => entry && typeof entry === "object" && (entry as { id?: unknown }).id === "browser-solve-limits"
    )).toBe(false);
  });
});

describe("dynamic runtime guards", () => {
  test("estimateDynamicRuntime multiplies steps by the calibrated pace", () => {
    expect(estimateDynamicRuntime({ steps: 100, calibratedMsPerStep: 12 })).toEqual({
      steps: 100,
      calibratedMsPerStep: 12,
      estimatedMs: 1200
    });
    expect(estimateDynamicRuntime({ steps: 10 }).estimatedMs).toBe(10 * DEFAULT_DYNAMIC_MS_PER_STEP);
    expect(estimateDynamicRuntime({ steps: -5 }).estimatedMs).toBe(0);
  });

  test("dynamicIntegrationSteps derives step counts from bounded settings", () => {
    expect(dynamicIntegrationSteps({ startTime: 0, endTime: 0.05, timeStep: 0.005 })).toBe(10);
    expect(dynamicIntegrationSteps({ startTime: 0, endTime: 0, timeStep: 0.005 })).toBe(0);
  });

  test("rejects dynamic solves above the browser step budget with an honest error", () => {
    const outcome = solveStudyModelWithCorePipeline({
      model: fixtureModel("beam-dynamic"),
      analysisType: "dynamic_structural",
      // 10 s at the minimum 0.1 ms time step = 100k steps, above the 20k cap.
      solverSettings: { startTime: 0, endTime: 10, timeStep: 0.0001, outputInterval: 0.005 },
      limits: BROWSER_SOLVE_LIMITS
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("dynamic-step-budget-exceeded");
    expect(outcome.error.message).toContain("time steps, more than the");
    expect(outcome.error.message).toContain("Use a longer time step");
    // The cloud runner is retired; guard messages must not point users at it.
    expect(outcome.error.message).not.toContain("Cloud");
  });

  test("rejects dynamic solves whose model exceeds the browser DOF budget", () => {
    const model = fixtureModel("beam-dynamic");
    const outcome = solveStudyModelWithCorePipeline({
      model,
      analysisType: "dynamic_structural",
      limits: { ...BROWSER_SOLVE_LIMITS, maxDofs: 10 }
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("max-dofs-exceeded");
  });
});

describe("analyses of a static load step", () => {
  test("buckling returns the requested modes with local provenance", () => {
    const outcome = solveStudyModelWithCorePipeline({ model: fixtureModel("beam-static"), analysisType: "linear_buckling", solverSettings: { modeCount: 2 }, limits: BROWSER_SOLVE_LIMITS });
    if (!outcome.ok) throw new Error(outcome.error.message);
    expect(outcome.result.summary).toMatchObject({ analysisType: "linear_buckling", requestedModeCount: 2 });
    expect(outcome.result.provenance.solver).toBe("opencae-core-buckling-tet");
    expect(outcome.result.diagnostics).toContainEqual(expect.objectContaining({ id: "core-local-resource-limits", modeCount: 2 }));
  });

  test("a frequency response sweeps the requested range and needs its settings", () => {
    const model = fixtureModel("beam-dynamic");
    const step = model.steps[0];
    if (step?.type !== "dynamicLinear") throw new Error("Expected the dynamic golden fixture.");
    model.steps = [{ name: "sweep", type: "staticLinear", boundaryConditions: step.boundaryConditions, loads: step.loads }];
    const solve = (solverSettings: Record<string, number>) => solveStudyModelWithCorePipeline({ model, analysisType: "harmonic_response", solverSettings, limits: BROWSER_SOLVE_LIMITS });
    const outcome = solve({ minimumFrequency: 10, maximumFrequency: 400, dampingRatio: 0.03, frequencyCount: 9 });
    if (!outcome.ok) throw new Error(outcome.error.message);
    expect(outcome.result.summary).toMatchObject({ frequencyResponse: { minimumHz: 10, maximumHz: 400, dampingRatio: 0.03 } });
    expect(solve({ dampingRatio: 0.03 }).ok).toBe(false);
    expect(solve({ maximumFrequency: 400 }).ok).toBe(false);
  });
});

describe("run variant pipelines", () => {
  test("solves each static case and each signed combination of them", () => {
    const model = fixtureModel("beam-static");
    const baseStep = model.steps[0];
    const baseLoad = model.loads[0];
    if (!baseStep || baseStep.type !== "staticLinear" || !baseLoad) throw new Error("Expected static fixture step and load.");
    const secondLoad = { ...baseLoad, name: `${baseLoad.name}-second` };
    model.loads.push(secondLoad);
    model.steps = [
      { ...baseStep, name: "loadCase:a", loads: [baseLoad.name] },
      { ...baseStep, name: "loadCase:b", loads: [secondLoad.name] }
    ];

    const outcome = solveStaticVariantsWithCorePipeline({
      model,
      cases: [{ id: "a", stepIndex: 0 }, { id: "b", stepIndex: 1 }],
      combinations: [{ id: "signed", factors: [{ caseId: "a", factor: 1 }, { caseId: "b", factor: -0.5 }] }],
      limits: BROWSER_SOLVE_LIMITS
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.cases).toHaveLength(2);
    expect(outcome.combinations).toHaveLength(1);
    expect(outcome.cases[0]?.result.diagnostics.some((entry) => (entry as { id?: unknown }).id === "browser-solve-limits")).toBe(true);
    expect(outcome.combinations[0]?.result.fields.map((field) => field.component)).toEqual(expect.arrayContaining(["von_mises", "principal_max", "principal_min", "max_shear"]));

    // A case that is only a part is not solved, so nothing has to hold it by itself.
    const parts = solveStaticVariantsWithCorePipeline({
      model,
      cases: [{ id: "a", stepIndex: 0, isPart: true }, { id: "b", stepIndex: 1, isPart: true }],
      combinations: [{ id: "signed", factors: [{ caseId: "b", factor: -0.5 }, { caseId: "a", factor: 1 }] }],
      limits: BROWSER_SOLVE_LIMITS
    });
    if (!parts.ok) throw new Error(parts.error.message);
    expect(parts.cases).toEqual([]);
    expect(parts.combinations).toEqual(outcome.combinations);
  });

  test("solves every case and combination on its own when the material can yield", () => {
    const model = fixtureModel("beam-static");
    const baseStep = model.steps[0];
    const load = model.loads[0];
    if (!baseStep || baseStep.type !== "staticLinear" || load?.type !== "surfaceForce") throw new Error("Expected static fixture step and surface force.");
    const elasticModel = { ...model, loads: [load, { ...load, name: "second" }], steps: ["a", "b"].map((id) => ({ ...baseStep, name: `loadCase:${id}`, loads: [id === "a" ? load.name : "second"] })) };
    const request = {
      cases: [{ id: "a", stepIndex: 0 }, { id: "b", stepIndex: 1 }],
      combinations: [{ id: "both", factors: [{ caseId: "a", factor: 1.5 }, { caseId: "b", factor: -0.5 }] }],
      limits: BROWSER_SOLVE_LIMITS
    };
    const elastic = solveStaticVariantsWithCorePipeline({ model: elasticModel, ...request });
    if (!elastic.ok) throw new Error(elastic.error.message);
    const peak = elastic.cases[0]!.result.summary.maxStress;
    const yieldingAt = (yieldStrength: number) => solveStaticVariantsWithCorePipeline({
      model: { ...elasticModel, materials: model.materials.map((material) => ({ ...material, yieldStrength, hardening: [[0, yieldStrength]] as Array<[number, number]> })) },
      ...request
    });

    // Far below yield the loads of a combination still add up.
    const strong = yieldingAt(peak * 1e6 * 20);
    if (!strong.ok) throw new Error(strong.error.message);
    expect(strong.cases.map(({ id }) => id)).toEqual(["a", "b"]);
    for (const [got, want] of [[strong.cases[0]!, elastic.cases[0]!], [strong.combinations[0]!, elastic.combinations[0]!]] as const) {
      expect(got.id).toBe(want.id);
      expect(got.result.summary.maxDisplacement / want.result.summary.maxDisplacement).toBeCloseTo(1, 6);
      expect(got.result.summary.maxStress / want.result.summary.maxStress).toBeCloseTo(1, 4);
      expect(got.result.summary.nonlinear).toMatchObject({ loadFraction: 1, plasticity: { yieldedElements: 0 } });
      expect(got.result.diagnostics.some((entry) => (entry as { id?: unknown }).id === "core-local-resource-limits")).toBe(true);
    }
  });

  test("reports which combination names an unknown case, linear or not", () => {
    const model = fixtureModel("beam-static");
    const yielding = { ...model, materials: model.materials.map((material) => ({ ...material, hardening: [[0, material.yieldStrength!]] as Array<[number, number]> })) };
    for (const candidate of [model, yielding]) {
      const outcome = solveStaticVariantsWithCorePipeline({
        model: candidate,
        cases: [{ id: "a", stepIndex: 0 }],
        combinations: [{ id: "bad", factors: [{ caseId: "missing", factor: 1 }] }],
        limits: BROWSER_SOLVE_LIMITS
      });
      expect(outcome).toMatchObject({ ok: false, combinationId: "bad", error: { code: "unknown-combination-case" } });
    }
  });

  test("streams dynamic cases in order while retaining only the first completed payload", () => {
    const model = fixtureModel("beam-dynamic");
    const baseStep = model.steps[0];
    const baseLoad = model.loads[0];
    if (!baseStep || baseStep.type !== "dynamicLinear" || !baseLoad) throw new Error("Expected dynamic fixture step and load.");
    const secondLoad = { ...baseLoad, name: `${baseLoad.name}-second` };
    model.loads.push(secondLoad);
    model.steps = [
      { ...baseStep, name: "loadCase:a", loads: [baseLoad.name], endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 },
      { ...baseStep, name: "loadCase:b", loads: [secondLoad.name], endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 }
    ];
    const streamed: string[] = [];

    const outcome = solveDynamicVariantsWithCorePipeline({
      model,
      cases: [{ id: "a", stepIndex: 0 }, { id: "b", stepIndex: 1 }],
      solverSettings: { startTime: 0, endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 },
      limits: BROWSER_SOLVE_LIMITS,
      onCaseComplete: (entry) => streamed.push(entry.id)
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(streamed).toEqual(["a", "b"]);
    expect(outcome.cases.map((entry) => entry.id)).toEqual(["a"]);
    expect(outcome.cases[0]?.result.diagnostics.some((entry) => (entry as { id?: unknown }).id === "browser-solve-limits")).toBe(true);
  });

  test("cancels a dynamic batch after an already-streamed case without reporting success", () => {
    const model = fixtureModel("beam-dynamic");
    const baseStep = model.steps[0];
    const baseLoad = model.loads[0];
    if (!baseStep || baseStep.type !== "dynamicLinear" || !baseLoad) throw new Error("Expected dynamic fixture step and load.");
    const secondLoad = { ...baseLoad, name: `${baseLoad.name}-cancel-second` };
    model.loads.push(secondLoad);
    model.steps = [
      { ...baseStep, name: "loadCase:a", loads: [baseLoad.name], endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 },
      { ...baseStep, name: "loadCase:b", loads: [secondLoad.name], endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 }
    ];
    const streamed: string[] = [];

    const outcome = solveDynamicVariantsWithCorePipeline({
      model,
      cases: [{ id: "a", stepIndex: 0 }, { id: "b", stepIndex: 1 }],
      solverSettings: { startTime: 0, endTime: 0.01, timeStep: 0.005, outputInterval: 0.005 },
      hooks: { shouldCancel: () => streamed.length === 1 },
      onCaseComplete: (entry) => streamed.push(entry.id)
    });

    expect(streamed).toEqual(["a"]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("cancelled");
    expect(outcome.caseId).toBe("b");
  });
});

describe("hooks", () => {
  test("forwards solver progress events and honors cooperative cancel", () => {
    const phases = new Set<string>();
    let cancelAfterAssemble = false;
    const outcome = solveStudyModelWithCorePipeline({
      model: fixtureModel("beam-static"),
      analysisType: "static_stress",
      limits: BROWSER_SOLVE_LIMITS,
      hooks: {
        onProgress: (event: SolveProgressEvent) => {
          phases.add(event.phase);
          if (event.phase === "solve") cancelAfterAssemble = true;
        },
        shouldCancel: () => cancelAfterAssemble
      }
    });
    expect(phases.has("assemble")).toBe(true);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("cancelled");
  });

  test("stamps local solver and browser runner provenance on successful solves", () => {
    const outcome = solveStudyModelWithCorePipeline({
      model: fixtureModel("beam-static"),
      analysisType: "static_stress"
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.provenance.solver).toBe("opencae-core-sparse-tet");
    expect(outcome.result.provenance.runnerVersion).toBe("browser-0.1.0");
    expect(outcome.result.summary.provenance).toEqual(outcome.result.provenance);
    expect(outcome.result.diagnostics.some(
      (entry) => entry && typeof entry === "object" && (entry as { id?: unknown }).id === "core-local-phase"
    )).toBe(true);
    expect(JSON.stringify(outcome.result)).not.toContain("opencae-core-cloud");
  });
});

/**
 * Fully valid (orphan-free, connected, loaded, constrained) structured Tet10
 * block model with (2n+1)^3 nodes — the same 6-tet cube decomposition +
 * quadratic elevation the core adapter uses, so a >100k-DOF model exercises
 * the real fail-fast path instead of tripping validation first.
 */
function structuredTet10BlockModel(divisions: number): OpenFEAModelJson {
  const [sizeX, sizeY, sizeZ] = [0.1, 0.02, 0.02];
  const coordinates: number[] = [];
  for (let k = 0; k <= divisions; k += 1) {
    for (let j = 0; j <= divisions; j += 1) {
      for (let i = 0; i <= divisions; i += 1) {
        coordinates.push((i / divisions) * sizeX, (j / divisions) * sizeY, (k / divisions) * sizeZ);
      }
    }
  }
  const nodeIndex = (i: number, j: number, k: number) => i + (divisions + 1) * (j + (divisions + 1) * k);
  const tet4Elements: number[][] = [];
  const addTet = (a: number, b: number, c: number, d: number) => {
    tet4Elements.push(signedTetVolume(coordinates, a, b, c, d) > 0 ? [a, b, c, d] : [b, a, c, d]);
  };
  for (let k = 0; k < divisions; k += 1) {
    for (let j = 0; j < divisions; j += 1) {
      for (let i = 0; i < divisions; i += 1) {
        const n000 = nodeIndex(i, j, k);
        const n100 = nodeIndex(i + 1, j, k);
        const n010 = nodeIndex(i, j + 1, k);
        const n110 = nodeIndex(i + 1, j + 1, k);
        const n001 = nodeIndex(i, j, k + 1);
        const n101 = nodeIndex(i + 1, j, k + 1);
        const n011 = nodeIndex(i, j + 1, k + 1);
        const n111 = nodeIndex(i + 1, j + 1, k + 1);
        addTet(n000, n100, n110, n111);
        addTet(n000, n110, n010, n111);
        addTet(n000, n010, n011, n111);
        addTet(n000, n011, n001, n111);
        addTet(n000, n001, n101, n111);
        addTet(n000, n101, n100, n111);
      }
    }
  }
  const elevated = elevateTet4MeshToTet10({ coordinates, elements: tet4Elements });
  const material = {
    name: "mat-test-steel",
    type: "isotropicLinearElastic" as const,
    youngModulus: 200e9,
    poissonRatio: 0.3,
    yieldStrength: 250e6,
    density: 7850
  };
  const base = volumeMeshToModelJson({
    nodes: { coordinates: elevated.coordinates },
    materials: [material],
    elementBlocks: [{
      name: "over-cap-block-tet10",
      type: "Tet10",
      material: material.name,
      connectivity: elevated.elements.flat()
    }],
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
    meshProvenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-local",
      resultSource: "computed",
      meshSource: "structured_block_core"
    }
  });
  const facetOnPlane = (facet: { nodes: number[] }, axisValue: number) =>
    facet.nodes.every((node) => Math.abs((elevated.coordinates[node * 3] ?? 0) - axisValue) < 1e-9);
  const surfaceSets = [
    { name: "FS", facets: (base.surfaceFacets ?? []).filter((facet) => facetOnPlane(facet, 0)).map((facet) => facet.id) },
    { name: "LS", facets: (base.surfaceFacets ?? []).filter((facet) => facetOnPlane(facet, sizeX)).map((facet) => facet.id) }
  ];
  const withSurfaces = { ...base, schemaVersion: "0.2.0" as const, surfaceSets };
  const fixedNodes = deriveFixedSupportNodeSetFromSurface("fixedNodes0", "FS", withSurfaces);
  return {
    ...withSurfaces,
    nodeSets: [...withSurfaces.nodeSets, fixedNodes],
    boundaryConditions: [{ name: "fixedSupport0", type: "fixed", nodeSet: fixedNodes.name, components: ["x", "y", "z"] }],
    loads: [{ name: "appliedForce0", type: "surfaceForce", surfaceSet: "LS", totalForce: [0, 0, -500] }],
    steps: [{ name: "loadStep", type: "staticLinear", boundaryConditions: ["fixedSupport0"], loads: ["appliedForce0"] }]
  };
}

function signedTetVolume(coordinates: number[], a: number, b: number, c: number, d: number): number {
  const ax = coordinates[a * 3]!;
  const ay = coordinates[a * 3 + 1]!;
  const az = coordinates[a * 3 + 2]!;
  const bax = coordinates[b * 3]! - ax;
  const bay = coordinates[b * 3 + 1]! - ay;
  const baz = coordinates[b * 3 + 2]! - az;
  const cax = coordinates[c * 3]! - ax;
  const cay = coordinates[c * 3 + 1]! - ay;
  const caz = coordinates[c * 3 + 2]! - az;
  const dax = coordinates[d * 3]! - ax;
  const day = coordinates[d * 3 + 1]! - ay;
  const daz = coordinates[d * 3 + 2]! - az;
  return (
    bax * (cay * daz - caz * day) -
    bay * (cax * daz - caz * dax) +
    baz * (cax * day - cay * dax)
  ) / 6;
}
