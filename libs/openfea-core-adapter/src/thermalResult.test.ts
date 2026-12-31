import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { solverSurfaceMeshFromModel } from "@openfea/core";
import { createKernelSync, KernelFaultError } from "@openfea/kernel";
import type { CpuSolverOptions, SteadyStateThermalSolveResult } from "@openfea/solver-cpu";
import { ResultSummarySchema, StudySchema, type DisplayModel, type Study } from "@openfea/schema";
import { trySolveOpenFeaCoreStudy } from "./solve";
import { buildOpenFeaCoreModelForStudy, structuredBlockGrid } from "./studyModel";

type Solved = Extract<SteadyStateThermalSolveResult, { ok: true }>;

/** What a test does to the answer of the heat solver before anything else sees it, and what the solver was last called with. */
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

const spoil = (change: (solved: Solved) => void) => { solver.spoil = change as (solved: unknown) => void; };

beforeEach(() => { solver.spoil = undefined; });
afterEach(() => { vi.unstubAllGlobals(); });

const part: DisplayModel = {
  id: "display-block",
  name: "block",
  bodyCount: 1,
  dimensions: { x: 60, y: 20, z: 20, units: "mm" },
  faces: (["left", "right"] as const).map((id) => ({ id, label: id, color: "#fff", center: [0, 0, 0], normal: [id === "left" ? -1 : 1, 0, 0], stressValue: 0 }))
};

const entry = (type: string, face: string, parameters: Record<string, unknown> = {}) => ({ id: `${type}-${face}`, type, selectionRef: face, parameters, status: "complete" });

const study = (type: Study["type"], rest: Record<string, unknown>): Study => StudySchema.parse({
  id: "study",
  projectId: "project",
  name: "Study",
  type,
  geometryScope: [],
  materialAssignments: [{ id: "assignment", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
  namedSelections: [],
  contacts: [],
  constraints: [entry("fixed", "left")],
  loads: [],
  meshSettings: { preset: "medium", status: "complete" },
  solverSettings: {},
  ...rest
});

const heat = study("steady_state_thermal", {
  id: "heat", name: "Heating",
  constraints: [entry("prescribed_temperature", "left", { value: 20 }), entry("prescribed_temperature", "right", { value: 120 })]
});
const heated = study("static_stress", { loads: [entry("temperature", "left", { sourceStudyId: "heat", referenceTemperature: 20 })] });

/** Everyone who solves a heat study: the study itself, and a load that takes its temperatures from it. */
const callers = {
  "a heat study": { input: { study: heat }, prefix: "" },
  "a temperature load": { input: { study: heated, sourceStudies: [heat] }, prefix: "Heating could not be solved: " }
};
const solve = (input: { study: Study; sourceStudies?: Study[] }) => trySolveOpenFeaCoreStudy({ ...input, displayModel: part, runId: "run" });

const NO_VALUE = "The solver did not find a value for every point of the part, so there is no result to show. Check the values in the setup, then run the study again.";
const MISFIT = "The results do not fit the surface of the mesh, so they are not shown.";

/** A node inside the part, so no field on the surface shows its value. */
const innerNode = (() => {
  const { model } = buildOpenFeaCoreModelForStudy(heat, part);
  const onSurface = new Set(solverSurfaceMeshFromModel(model).nodeMap);
  return Array.from({ length: model.nodes.coordinates.length / 3 }, (_, node) => node).find((node) => !onSurface.has(node))!;
})();

test.each(Object.entries(callers))("%s is refused when the answer is not a number everywhere", (_caller, { input, prefix }) => {
  const refused = { ok: false, code: "result-validation-failed", reason: `${prefix}${NO_VALUE}` };
  // What a solver answers that let a value without meaning through and calls it converged.
  spoil(({ result }) => { for (const values of [result.temperature, result.heatFlux, result.heatFluxMagnitude]) values.fill(Number.NaN); });
  expect(solve(input)).toEqual(refused);
  spoil(({ result }) => { result.temperature[innerNode] = Number.POSITIVE_INFINITY; });
  expect(solve(input)).toEqual(refused);
  spoil(({ result }) => { result.heatFluxMagnitude[innerNode] = Number.NaN; });
  expect(solve(input)).toEqual(refused);
  spoil(({ diagnostics }) => { diagnostics.reactionHeatW = Number.NaN; });
  expect(solve(input)).toEqual(refused);
});

test.each(Object.entries(callers))("%s is refused when the answer is not about its mesh", (_caller, { input, prefix }) => {
  spoil(({ result }) => { result.temperature = result.temperature.slice(0, -1); });
  expect(solve(input)).toEqual({ ok: false, code: "result-validation-failed", reason: `${prefix}${NO_VALUE}` });
  spoil(({ result }) => { result.temperature = Float64Array.from([...result.temperature, 20]); });
  expect(solve(input)).toEqual({ ok: false, code: "result-validation-failed", reason: `${prefix}${MISFIT}` });
});

test("a heat result names what computed it like a result of any other study", () => {
  const [thermal, structural] = [heat, study("static_stress", { loads: [entry("force", "right", { value: 100, units: "N", direction: [0, -1, 0] })] })].map((input) => {
    const outcome = solve({ study: input });
    if (!outcome.ok) throw new Error(outcome.reason);
    return { backend: outcome.solverBackend, fields: outcome.result.fields, provenance: ResultSummarySchema.parse(outcome.result.summary).provenance! };
  });
  const { coreVersion, solverCpuVersion, runnerVersion } = structural!.provenance;
  expect(runnerVersion).toMatch(/^browser-/);
  expect(thermal!.provenance).toEqual({
    kind: "opencae_core_fea", solver: "opencae-core-steady-thermal", meshSource: "structured_block_core", resultSource: "computed", units: "m-N-s-Pa",
    coreVersion, solverCpuVersion, runnerVersion
  });
  expect(thermal!.backend).toBe("opencae-core-steady-thermal");
  for (const field of thermal!.fields) expect(field.provenance).toEqual(thermal!.provenance);
});

test.each(Object.entries(callers))("%s reports its progress, can be stopped and uses the kernel it is given", (_caller, { input }) => {
  const phases = new Set<string>();
  expect(trySolveOpenFeaCoreStudy({ ...input, displayModel: part, runId: "run", hooks: { onProgress: ({ phase }) => phases.add(phase) } }).ok).toBe(true);
  expect(phases).toContain("assemble");
  expect(trySolveOpenFeaCoreStudy({ ...input, displayModel: part, runId: "run", hooks: { shouldCancel: () => true } }))
    .toEqual({ ok: false, code: "cancelled", reason: "The run was stopped." });
  const kernel = createKernelSync();
  expect(trySolveOpenFeaCoreStudy({ ...input, displayModel: part, runId: "run", kernel }).ok).toBe(true);
  expect((solver.options as CpuSolverOptions).kernel).toBe(kernel);
  kernel.dispose();
});

test("temperatures are solved on the grid of the stress study, also where the heat study alone would get a finer one", () => {
  vi.stubGlobal("navigator", { deviceMemory: 0.25 });
  const sized = (input: Study): Study => ({ ...input, meshSettings: { ...input.meshSettings, targetSizeMm: 1 } });
  const yielding = sized({ ...heated, solverSettings: { yielding: true } } as Study);
  const { nodes } = structuredBlockGrid(part, yielding);
  expect(structuredBlockGrid(part, sized(heat)).nodes).toBeGreaterThan(1.5 * nodes);
  let solvedNodes = 0;
  spoil(({ result }) => { solvedNodes = result.temperature.length; });
  expect(solve({ study: yielding, sourceStudies: [sized(heat)] })).toMatchObject({ ok: true });
  expect(solvedNodes).toBe(nodes);
}, 60_000);

/** Solves a study whose heat study, which is solved first, meets a fault of the kernel. */
function warningsAfterHeatFault(input: Study) {
  const kernel = createKernelSync();
  vi.spyOn(kernel, "analyze").mockImplementationOnce(() => { throw new KernelFaultError("index out of bounds"); });
  const outcome = trySolveOpenFeaCoreStudy({ study: input, sourceStudies: [heat], displayModel: part, runId: "run", kernel });
  expect(kernel.analyze).toHaveBeenCalled();
  kernel.dispose();
  if (!outcome.ok) throw new Error(outcome.reason);
  const warningsOf = (summary: unknown) => ResultSummarySchema.parse(summary).diagnostics;
  return { summary: warningsOf(outcome.result.summary), variants: Object.fromEntries((outcome.result.variants ?? []).map(({ id, summary }) => [id, warningsOf(summary)])) };
}

const HEAT_FAULT = expect.objectContaining({ id: "kernel-fault", severity: "warning", message: expect.stringMatching(/^Heating: The solver stopped because of a fault in OpenFEA.* index out of bounds$/) });

test("a fault in a heat study is told once in each result that uses its temperatures", () => {
  const [first, second] = [entry("temperature", "left", { sourceStudyId: "heat", referenceTemperature: 20 }), entry("temperature", "right", { sourceStudyId: "heat", referenceTemperature: 40 })];
  const force = entry("force", "right", { value: 100, units: "N", direction: [0, -1, 0] });
  const loadCases = [["hot", [first!.id, second!.id]], ["cold", [force.id]]].map(([id, loadIds]) => ({ id, name: id, loadIds, enabled: true }));
  const loadCombinations = [["both", 1], ["without", 0]].map(([id, factor]) => ({ id, name: id, enabled: true, factors: [{ caseId: "hot", factor }, { caseId: "cold", factor: 1 }] }));
  expect(warningsAfterHeatFault(study("static_stress", { loads: [first, second, force], loadCases, loadCombinations })).variants).toEqual({
    "case:hot": [HEAT_FAULT], "case:cold": [], "combination:both": [HEAT_FAULT], "combination:without": [], envelope: [HEAT_FAULT]
  });
  expect(warningsAfterHeatFault(study("linear_buckling", { loads: [first] })).summary).toEqual([HEAT_FAULT]);
});

test("a vibration, which has no use for loads, does not tell of the heat study of one", () => {
  expect(warningsAfterHeatFault(study("modal_analysis", { loads: heated.loads })).summary).toEqual([]);
});
