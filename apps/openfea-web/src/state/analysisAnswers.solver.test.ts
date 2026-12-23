// Each analysis, solved small: what the run found is what the answer says.
import { expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { BucklingResultSummary, MeshQuality, ModalResultSummary, StructuralResultSummary, Study, StudyGoal, ThermalResultSummary } from "@openfea/schema";
import { generateMesh, loadSampleProject, type SampleAnalysisType, type SampleModelId } from "../lib/api";
import type { LocalResultBundle } from "../projectFile";
import { createRunRecord, withRunRecord } from "../runHistory";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { solveRecorded } from "../workers/recordedSolve";
import { analysisAnswerFor } from "./analysisAnswers";
import { said } from "./analysisAnswers.testSupport";

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  meshGeoScriptInWorker: (payload: MeshWorkerPayloads["meshGeoScript"]) => runMeshOperation(intake, { id: "1", operation: "meshGeoScript", payload }, () => {}),
  cancelMeshWork: () => {}
}));

interface Asked {
  sample: SampleModelId;
  type: SampleAnalysisType;
  settings?: object;
  change?: (study: Study) => Study;
}

/** Solves one setup on each mesh in turn, and answers by the last run. */
async function solveOn<Summary>(meshes: MeshQuality[], { sample, type, settings, change = (study) => study }: Asked) {
  const loaded = await loadSampleProject(sample, type);
  const { displayModel } = loaded;
  let { project } = loaded;
  let study = change({ ...project.studies[0]!, solverSettings: { ...project.studies[0]!.solverSettings, ...settings } } as Study);
  let result: LocalResultBundle | undefined;
  for (const preset of meshes) {
    study = (await generateMesh(study.id, preset, study, displayModel)).study;
    const outcome = await solveRecorded({ study, displayModel, runId: `run-${preset}` }, {});
    if (!outcome.ok) throw new Error(outcome.reason);
    result = outcome.result as LocalResultBundle;
    project = withRunRecord({ ...project, studies: [study] }, createRunRecord({ runId: `run-${preset}`, project, study, displayModel, bundle: result })!);
  }
  const { summary, fields, variants = [], variantRefs = [], activeVariantId = "" } = result!;
  const answer = (goal?: StudyGoal) => analysisAnswerFor({
    project, displayModel,
    study: { ...study, ...(goal ? { goal } : {}) } as Study,
    result: { runId: "run", summary, fields, variants, variantRefs, activeVariantId, outdatedBy: null }
  })!;
  return { answer, summary: summary as Summary, fields };
}

/** With as many digits as the app shows. */
const shown = (value: number) => Number(value.toPrecision(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
const times = (factor: number) => (study: Study) => ({ ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: factor * Number(load.parameters.value) } })) }) as Study;

test("buckling: two presets of one setup are two meshes, and a perfect shape is never a yes", async () => {
  const { answer, summary: { modes: [first] } } = await solveOn<BucklingResultSummary>(["coarse", "medium"], { sample: "column", type: "linear_buckling" });
  const factor = shown(first!.loadFactor);
  const perfect = "This is for a perfect shape. Real parts buckle earlier; thin curved shells much earlier.";
  expect(said(answer({ minLoadFactor: 2 }))).toBe(`Probably. Buckles at ${factor} times the load, asked 2. | ${perfect}`);
  expect(said(answer())).toBe(`No. Buckles at ${factor} times the load, asked 3. | ${perfect}`);
  expect(answer().checks[0]).toMatchObject({ id: "meshes", state: "ok", value: "Agrees" });
}, 60_000);

test("vibration: a yes on two meshes", async () => {
  const { answer, summary: { modes: [first] } } = await solveOn<ModalResultSummary>(["coarse", "medium"], { sample: "cantilever", type: "modal_analysis" });
  expect(said(answer({ minFrequencyHz: 100 }))).toMatch(new RegExp(`^Yes\\. Lowest natural frequency ${shown(first!.frequencyHz)} Hz, asked at least 100 Hz\\. \\| Two meshes agree within 0\\.\\d+%\\.$`));
  expect(answer({ clearBandHz: [first!.frequencyHz - 1, first!.frequencyHz + 1] }).kind).toBe("no");
}, 60_000);

test("frequency response: the assumed damping decides, and more of it does what the answer says", async () => {
  const asked: Asked = { sample: "cantilever", type: "harmonic_response" };
  const { answer, summary: { maxDisplacement, frequencyResponse } } = await solveOn<StructuralResultSummary>(["coarse"], asked);
  const goal = { maxDisplacementMm: 0.8 * maxDisplacement };
  const { sentence, line, kind } = answer(goal);
  expect(kind).toBe("undecided");
  expect(sentence).toMatch(new RegExp(`^Moves ${shown(maxDisplacement)} mm at ${shown(frequencyResponse!.peakFrequencyHz)} Hz, asked at most`));
  expect(line).toBe("With 2.5% damping or more it would hold. The 2% is an assumption.");
  const damped = await solveOn<StructuralResultSummary>(["coarse"], { ...asked, settings: { dampingRatio: 0.0252 } });
  expect(damped.summary.maxDisplacement).toBeLessThan(goal.maxDisplacementMm);
}, 60_000);

test("load over time: the worst saved moment, and the first swing without any damping", async () => {
  const settings = { loadProfile: "step", endTime: 0.004, timeStep: 0.00005, outputInterval: 0.0001 };
  const asked: Asked = { sample: "cantilever", type: "dynamic_structural", settings };
  const { answer, summary, fields } = await solveOn<StructuralResultSummary>(["coarse"], asked);
  const worst = fields.find(({ type, location, min }) => type === "safety_factor" && location === "element" && min === summary.safetyFactor)!.timeSeconds!;
  expect(worst).toBeGreaterThan(0);
  const safe = answer();
  expect(safe.kind).toBe("probably");
  expect(safe.sentence).toBe(`Safety factor ${shown(summary.safetyFactor)} at the worst saved moment, ${shown(worst)} s, asked 2.`);
  expect(safe.checks.find(({ id }) => id === "between")!.detail).toBe(`Stress is kept at ${summary.transient!.frameCount} saved moments; the calculation took 80 steps.`);
  // What the answer says about no damping at all holds in a run without any.
  const undamped = await solveOn<StructuralResultSummary>(["coarse"], { ...asked, settings: { ...settings, dampingRatio: 0 } });
  const larger = undamped.summary.maxDisplacement / summary.maxDisplacement - 1;
  expect(safe.checks.find(({ id }) => id === "damping")!.detail).toContain("without any damping it would be 3.1% larger");
  expect(larger).toBeGreaterThan(0.01);
  expect(larger).toBeLessThan(0.035);
}, 60_000);

test("yielding: carries the load, and the strain of one mesh says little", async () => {
  const { answer, summary: { maxDisplacement, nonlinear } } = await solveOn<StructuralResultSummary>(["coarse"], { sample: "bracket", type: "static_stress", settings: { yielding: true, loadSteps: 6 }, change: times(18) });
  const { yieldedElements, elementCount } = nonlinear!.plasticity!;
  expect([nonlinear!.loadFraction, yieldedElements > 0]).toEqual([1, true]);
  expect(said(answer({}))).toBe(`Carries the whole load. The material yields. | ${yieldedElements} of ${elementCount.toLocaleString("en-US")} elements yield. Moves ${shown(maxDisplacement)} mm.`);
  expect(answer({ maxDisplacementMm: 5 })).toMatchObject({ kind: "probably", line: "It was solved on one mesh only." });
  expect(answer({ maxPlasticStrain: 0.5 })).toMatchObject({ kind: "undecided", line: "The highest strain of one mesh says little: at a sharp corner it grows with every finer mesh." });
}, 60_000);

test("heat: what still changes with the mesh is said", async () => {
  const { answer, summary: { maxTemperature } } = await solveOn<ThermalResultSummary>(["coarse", "medium"], { sample: "bracket", type: "steady_state_thermal" });
  expect(said(answer({ maxTemperatureC: 80 }))).toMatch(new RegExp(`^Probably\\. Warmest place ${shown(maxTemperature)} °C, asked at most 80 °C\\. \\| It still changes by \\d\\.\\d% from mesh to mesh\\. \\[Run with the fine mesh\\]$`));
  expect(answer({ maxTemperatureC: maxTemperature - 0.01 }).kind).toBe("undecided");
  expect(answer({ maxTemperatureC: maxTemperature - 1 }).kind).toBe("no");
}, 60_000);
