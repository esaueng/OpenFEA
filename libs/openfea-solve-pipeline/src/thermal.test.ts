import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { OPENFEA_CORE_VERSION, OPENFEA_MODEL_SCHEMA_VERSION, solverSurfaceMeshFromModel, type OpenFEAModelJson } from "@openfea/core";
import { solveSteadyStateThermal, type CpuSolverOptions, type SteadyStateThermalSolveResult } from "@openfea/solver-cpu";
import { BROWSER_RUNNER_VERSION, BROWSER_SOLVE_LIMITS, SOLVER_CPU_VERSION, solveThermalModelWithCorePipeline } from "./index";

type Solved = Extract<SteadyStateThermalSolveResult, { ok: true }>;

/** What a test does to the answer of the solver before the pipeline sees it, and what the solver was last called with. */
const solver = vi.hoisted(() => ({ spoil: undefined as ((solved: unknown) => void) | undefined, options: undefined as unknown }));

vi.mock("@openfea/solver-cpu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openfea/solver-cpu")>();
  return {
    ...actual,
    solveSteadyStateThermal: (...args: Parameters<typeof actual.solveSteadyStateThermal>) => {
      solver.options = args[1];
      const solved = actual.solveSteadyStateThermal(...args);
      if (solved.ok) solver.spoil?.(solved);
      return solved;
    }
  };
});

beforeEach(() => { solver.spoil = undefined; });

/** The block of the beam fixture, held at 20 °C at one end and heated at the other. */
function heatedBeam(): OpenFEAModelJson {
  const path = resolve(__dirname, "../../../apps/openfea-web/src/testdata/core-cloud-golden/beam-static.json");
  const model = (JSON.parse(readFileSync(path, "utf8")) as { response: { artifacts: { generatedCoreModel: OpenFEAModelJson } } }).response.artifacts.generatedCoreModel;
  return {
    ...model,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    materials: model.materials.map((material) => ({ ...material, thermalConductivity: 167 })),
    boundaryConditions: [{ name: "cold", type: "prescribedTemperature", surfaceSet: "fixed_support", value: 20 }],
    loads: [{ name: "heater", type: "surfaceHeatFlux", surfaceSet: "load_surface", flux: 5000 }],
    steps: [{ name: "heat", type: "steadyStateThermal", boundaryConditions: ["cold"], loads: ["heater"] }]
  };
}

/** A node that no field on the surface shows. */
function innerNode(): number {
  const model = heatedBeam();
  const onSurface = new Set(solverSurfaceMeshFromModel(model).nodeMap);
  return Array.from({ length: model.nodes.coordinates.length / 3 }, (_, node) => node).find((node) => !onSurface.has(node))!;
}

function solved(input: Parameters<typeof solveThermalModelWithCorePipeline>[0]) {
  const outcome = solveThermalModelWithCorePipeline(input);
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.result;
}

describe("the thermal route", () => {
  test("hands on what the solver found, to the last digit", () => {
    const model = heatedBeam();
    const { maxDofs, maxIterations, tolerance } = BROWSER_SOLVE_LIMITS;
    const direct = solveSteadyStateThermal(model, { maxDofs, maxIterations, tolerance });
    if (!direct.ok) throw new Error(direct.error.message);
    const { summary, fields: [temperature, heatFlux], surfaceMesh, volume, nodalTemperatures } = solved({ model });

    expect(nodalTemperatures).toEqual(direct.result.temperature);
    expect(temperature).toMatchObject({ type: "temperature", units: "°C", values: surfaceMesh!.nodeMap.map((node) => direct.result.temperature[node]) });
    expect(heatFlux).toMatchObject({ type: "heat_flux", units: "W/m^2", values: surfaceMesh!.nodeMap.map((node) => direct.result.heatFluxMagnitude[node]) });
    expect(heatFlux!.vectors).toEqual(surfaceMesh!.nodeMap.map((node) => Array.from(direct.result.heatFlux.slice(node * 3, node * 3 + 3))));
    expect(summary).toMatchObject({
      analysisType: "steady_state_thermal",
      minTemperature: Math.min(...temperature!.values), maxTemperature: Math.max(...temperature!.values), temperatureUnits: "°C",
      maxHeatFlux: Math.max(...heatFlux!.values), heatFluxUnits: "W/m^2",
      appliedHeat: direct.diagnostics.appliedSurfaceHeatW, generatedHeat: 0, reactionHeat: direct.diagnostics.reactionHeatW, heatRateUnits: "W",
      energyBalanceRelativeError: direct.diagnostics.energyBalanceRelativeError
    });
    expect(summary).not.toHaveProperty("convectedHeat");
    // The block has one material, so its solid mesh has the nodes of the model.
    expect(volume!.states[0]!.fields.map(({ type, units }) => [type, units])).toEqual([["temperature", "°C"], ["heat_flux", "W/m^2"]]);
    expect(Float64Array.from(volume!.states[0]!.fields[0]!.values).sort()).toEqual(Float64Array.from(Float32Array.from(direct.result.temperature)).sort());
  });

  test("stamps the versions that every other route stamps, and says which limits applied", () => {
    const { provenance, summary, diagnostics } = solved({ model: heatedBeam() });
    expect(provenance).toEqual({
      kind: "opencae_core_fea", solver: "opencae-core-steady-thermal", resultSource: "computed", meshSource: "structured_block_core", units: "m-N-s-Pa",
      coreVersion: OPENFEA_CORE_VERSION, solverCpuVersion: SOLVER_CPU_VERSION, runnerVersion: BROWSER_RUNNER_VERSION
    });
    expect(summary.provenance).toEqual(provenance);
    expect(solved({ model: heatedBeam(), runnerVersion: "browser-test" }).provenance.runnerVersion).toBe("browser-test");
    expect(diagnostics[0]).toEqual({ id: "core-local-resource-limits", maxDofs: 166_666, maxIterations: 50_000, tolerance: 1e-10 });
    expect(solver.options).toMatchObject({ maxDofs: 166_666, maxIterations: 50_000, tolerance: 1e-10 });
  });

  test("keeps the units of a model in millimetres", () => {
    const model = heatedBeam();
    const inMillimetres: OpenFEAModelJson = {
      ...model,
      nodes: { coordinates: model.nodes.coordinates.map((value) => value * 1000) },
      surfaceFacets: model.surfaceFacets!.map(({ area: _area, center: _center, ...facet }) => facet),
      materials: model.materials.map((material) => ({ ...material, thermalConductivity: 0.167 })),
      loads: [{ name: "heater", type: "surfaceHeatFlux", surfaceSet: "load_surface", flux: 0.005 }],
      coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" }
    };
    const { fields: [, heatFlux], provenance, summary } = solved({ model: inMillimetres });
    expect(summary.maxTemperature).toBeCloseTo(solved({ model }).summary.maxTemperature, 6);
    expect([provenance.units, summary.heatFluxUnits, heatFlux!.units]).toEqual(["mm-N-s-MPa", "W/mm^2", "W/mm^2"]);
  });

  test("refuses a model that is invalid or above the limits", () => {
    const model = heatedBeam();
    expect(solveThermalModelWithCorePipeline({ model: { ...model, materials: [] } })).toMatchObject({
      ok: false, status: 422, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: { ok: false } }
    });
    expect(solveThermalModelWithCorePipeline({ model, limits: { ...BROWSER_SOLVE_LIMITS, maxDofs: 1000 } })).toMatchObject({
      ok: false, status: 422, error: { code: "max-dofs-exceeded", message: expect.stringContaining("more than the 1,000") }, diagnostics: [{ maxDofs: 1000 }, { id: "browser-solve-limits" }]
    });
  });

  test("passes on progress, a request to stop, and the kernel", () => {
    const model = heatedBeam();
    const phases = new Set<string>();
    // One that says it cannot be used, so the solver takes its own after asking.
    const kernel = { usable: false } as NonNullable<CpuSolverOptions["kernel"]>;
    solved({ model, kernel, hooks: { onProgress: ({ phase }) => phases.add(phase) } });
    expect(phases).toContain("assemble");
    expect((solver.options as CpuSolverOptions).kernel).toBe(kernel);
    expect(solveThermalModelWithCorePipeline({ model, hooks: { shouldCancel: () => true } })).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  test.each<[string, (solved: Solved) => void, string]>([
    ["temperatures that are not numbers", ({ result }) => { result.temperature.fill(Number.NaN); }, "non-finite-field-value"],
    ["an infinite heat flux", ({ result }) => { result.heatFluxMagnitude.fill(Number.POSITIVE_INFINITY); }, "non-finite-field-value"],
    ["an energy balance without a value", ({ diagnostics }) => { diagnostics.energyBalanceRelativeError = Number.NaN; }, "non-finite-summary"],
    ["fewer temperatures than nodes", ({ result }) => { result.temperature = result.temperature.slice(0, 10); }, "nodal-temperature-length-mismatch"],
    ["one heat flux vector inside the part that is not a number", ({ result }) => { result.heatFlux[innerNode() * 3] = Number.NaN; }, "non-finite-nodal-heat-flux"]
  ])("refuses %s although the solver calls them a solution", (_what, change, code) => {
    solver.spoil = change as (solved: unknown) => void;
    const outcome = solveThermalModelWithCorePipeline({ model: heatedBeam() });
    expect(outcome).toMatchObject({
      ok: false, status: 500,
      error: { code: "result-validation-failed", message: "The solver did not find a value for every point of the part, so there is no result to show. Check the values in the setup, then run the study again." }
    });
    if (outcome.ok) return;
    expect((outcome.error.report as { errors: { code: string }[] }).errors.map((error) => error.code)).toContain(code);
  });

  test.each<[string, (solved: Solved) => void]>([
    ["more magnitudes than nodes", ({ result }) => { result.heatFluxMagnitude = Float64Array.from([...result.heatFluxMagnitude, 0]); }],
    ["more vectors than nodes", ({ result }) => { result.heatFlux = Float64Array.from([...result.heatFlux, 0, 0, 0]); }]
  ])("refuses a heat flux with %s", (_what, change) => {
    solver.spoil = change as (solved: unknown) => void;
    expect(solveThermalModelWithCorePipeline({ model: heatedBeam() })).toMatchObject({
      ok: false, error: { code: "result-validation-failed", message: "The results do not fit the surface of the mesh, so they are not shown.", report: { errors: [{ code: "nodal-heat-flux-length-mismatch" }] } }
    });
  });
});
