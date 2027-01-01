// Each analysis, solved small: what the run found is what the answer says.
import { expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { BucklingResultSummary, DisplayModel, MeshQuality, ModalResultSummary, StructuralResultSummary, Study, StudyGoal, ThermalResultSummary } from "@openfea/schema";
import { generateMesh, loadSampleProject, type SampleAnalysisType, type SampleModelId } from "../lib/api";
import type { LocalResultBundle } from "../projectFile";
import { createRunRecord, withRunRecord } from "../runHistory";
import { bracketStudyByGmsh } from "../testing/bracketByGmsh";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { solveRecorded } from "../workers/recordedSolve";
import { analysisAnswerFor } from "./analysisAnswers";
import { said } from "./analysisAnswers.testSupport";

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));

interface Asked {
  sample: SampleModelId;
  type: SampleAnalysisType;
  settings?: object;
  /** Another bar than the one of the cantilever: length, height and width in mm. */
  dimensions?: [number, number, number];
  /** The bracket on the mesh Gmsh made of it: these runs are about what such a mesh leaves open. */
  byGmsh?: boolean;
  change?: (study: Study) => Study;
}

type Loaded = Awaited<ReturnType<typeof loadSampleProject>>;

function withDimensions({ displayModel, project }: Loaded, [x, y, z]: [number, number, number]): Pick<Loaded, "displayModel" | "project"> {
  const bar = structuredClone(displayModel) as DisplayModel & { coreCloudGeometry: { descriptor: object } };
  bar.dimensions = { x, y, z, units: "mm" };
  Object.assign(bar.coreCloudGeometry.descriptor, { length: x, height: y, width: z });
  for (const face of bar.faces) face.area = [x, y, z].filter((_, axis) => face.normal[axis] === 0).reduce((area, side) => area * side, 1);
  const [file, ...files] = project.geometryFiles;
  return { displayModel: bar, project: { ...project, geometryFiles: [{ ...file!, metadata: { ...file!.metadata, coreCloudGeometry: bar.coreCloudGeometry } }, ...files] } };
}

/** Solves one setup on each mesh in turn, by preset or element size in mm, and answers by the last run. */
async function solveOn<Summary>(meshes: Array<MeshQuality | number>, { sample, type, settings, dimensions, byGmsh, change = (study) => study }: Asked) {
  const loaded = await loadSampleProject(sample, type);
  const { displayModel, project: opened } = dimensions ? withDimensions(loaded, dimensions) : loaded;
  let project = opened;
  let study = change({ ...project.studies[0]!, solverSettings: { ...project.studies[0]!.solverSettings, ...settings } } as Study);
  let result: LocalResultBundle | undefined;
  for (const mesh of meshes) {
    const preset = typeof mesh === "number" ? "medium" : mesh;
    study = { ...study, meshSettings: { ...study.meshSettings, preset, ...(typeof mesh === "number" ? { targetSizeMm: mesh } : {}) } } as Study;
    study = byGmsh ? await bracketStudyByGmsh(study, preset) : (await generateMesh(study.id, preset, study, displayModel)).study;
    const outcome = await solveRecorded({ study, displayModel, runId: `run-${mesh}` }, {});
    if (!outcome.ok) throw new Error(outcome.reason);
    result = outcome.result as LocalResultBundle;
    project = withRunRecord({ ...project, studies: [study] }, createRunRecord({ runId: `run-${mesh}`, project, study, displayModel, bundle: result })!);
  }
  const { summary, fields, variants = [], variantRefs = [], activeVariantId = "" } = result!;
  const answer = (goal?: StudyGoal, outdatedBy: string | null = null) => analysisAnswerFor({
    project, displayModel,
    study: { ...study, ...(goal ? { goal } : {}) } as Study,
    result: { runId: `run-${meshes.at(-1)}`, summary, fields, variants, variantRefs, activeVariantId, outdatedBy }
  })!;
  return { answer, summary: summary as Summary, fields, variantRefs, record: project.runHistory?.at(-1) };
}

/** With as many digits as the app shows. */
const shown = (value: number) => Number(value.toPrecision(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
const support = (id: string, face: string, type: "convection" | "prescribed_temperature", parameters: object) => ({ id, type, selectionRef: `selection-${face}-face`, parameters: { ...parameters, units: "°C" }, status: "complete" });
const air = (id: string, face: string, coefficient: number, ambientTemperature: number) => support(id, face, "convection", { coefficient, coefficientUnits: "W/(m²·K)", ambientTemperature });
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
  expect(answer({ clearBandHz: [first!.frequencyHz - 30, first!.frequencyHz + 30] }).kind).toBe("no");
}, 60_000);

test("frequency response: the assumed damping decides, and more of it does what the answer says", async () => {
  const asked: Asked = { sample: "cantilever", type: "harmonic_response" };
  const { answer, summary: { maxDisplacement, frequencyResponse } } = await solveOn<StructuralResultSummary>(["coarse"], asked);
  const goal = { maxDisplacementMm: 0.8 * maxDisplacement };
  const { sentence, line, kind } = answer(goal);
  expect(kind).toBe("undecided");
  expect(sentence).toMatch(new RegExp(`^Moves ${shown(maxDisplacement)} mm at ${shown(frequencyResponse!.peakFrequencyHz)} Hz, asked at most`));
  expect(line).toBe("With 2.6% damping or more it would hold. The 2% is an assumption.");
  const damped = await solveOn<StructuralResultSummary>(["coarse"], { ...asked, settings: { dampingRatio: 0.0252 } });
  expect(damped.summary.maxDisplacement).toBeLessThan(goal.maxDisplacementMm);
}, 60_000);

test("frequency response: beside a natural frequency the usual damping still counts", async () => {
  const asked: Asked = { sample: "cantilever", type: "harmonic_response" };
  const { summary: { frequencyResponse } } = await solveOn<StructuralResultSummary>(["coarse"], asked);
  // The range ends 3% before it.
  const settings = { maximumFrequency: 0.97 * frequencyResponse!.modeFrequenciesHz[0]!, dampingRatio: 0.02 };
  const below = await solveOn<StructuralResultSummary>(["coarse"], { ...asked, settings });
  const damped = await solveOn<StructuralResultSummary>(["coarse"], { ...asked, settings: { ...settings, dampingRatio: 0.04 } });
  const least = damped.summary.maxDisplacement;
  expect(least).toBeLessThan(0.75 * below.summary.maxDisplacement);
  expect(below.answer({ maxDisplacementMm: 1.02 * least }).kind).toBe("undecided");
  expect(below.answer({ maxDisplacementMm: 0.98 * least }).kind).toBe("no");
}, 60_000);

test("load over time: the worst moment of all steps, and the same words after a change", async () => {
  const settings = { loadProfile: "step", endTime: 0.005, timeStep: 0.00005, outputInterval: 0.0001 };
  const { answer, summary, fields } = await solveOn<StructuralResultSummary>(["coarse"], { sample: "cantilever", type: "dynamic_structural", settings });
  const worst = fields.find(({ type, location, min }) => type === "safety_factor" && location === "element" && min === summary.safetyFactor)!.timeSeconds!;
  expect(worst).toBeGreaterThan(0);
  // With every step saved it is the same.
  const every = await solveOn<StructuralResultSummary>(["coarse"], { sample: "cantilever", type: "dynamic_structural", settings: { ...settings, outputInterval: settings.timeStep } });
  expect(every.summary.transient!.frameCount).toBeGreaterThan(1.8 * summary.transient!.frameCount);
  expect(every.summary.safetyFactor).toBeCloseTo(summary.safetyFactor, 9);
  expect(every.summary.solveRecord!.stress!.regions).toEqual(summary.solveRecord!.stress!.regions);
  // Away from the edge of the support the factor is higher, and that is what a goal it misses is held against.
  const { held_edge: edge, rest } = summary.solveRecord!.stress!.regions!;
  expect(rest!.safetyFactor!).toBeGreaterThan(1.1 * edge!.safetyFactor!);
  expect(answer({ safetyFactor: 1.015 * rest!.safetyFactor! })).toMatchObject({ kind: "undecided", goals: [{ value: rest!.safetyFactor, timeSeconds: rest!.timeSeconds, place: { region: "rest" } }] });
  const missed = answer({ safetyFactor: 1.3 * rest!.safetyFactor! });
  expect(missed.kind).toBe("no");
  expect(missed.sentence).toContain(`Safety factor ${shown(rest!.safetyFactor!)} away from the edge of the support at the worst moment, ${shown(rest!.timeSeconds!)} s,`);
  const safe = answer();
  expect(safe.kind).toBe("probably");
  expect(safe.sentence).toBe(`Safety factor ${shown(summary.safetyFactor)} at the worst moment, ${shown(worst)} s, asked 2.`);
  expect(safe.checks.map(({ id }) => id)).not.toContain("between");
  for (const share of [0.9, 0.985, 1.05, 1.5]) {
    const goal = { maxDisplacementMm: share * summary.maxDisplacement };
    const now = answer(goal);
    expect(answer(goal, "The load changed.").line).toBe(`Before the change: ${now.word}. ${now.sentence}`);
  }
}, 60_000);

// Pushed at 45 degrees, a bar of two different stiffnesses swings in two directions at once.
const period = 1 / 430.5;
const swinging = {
  sample: "cantilever", type: "dynamic_structural", dimensions: [180, 24, 17],
  settings: { loadProfile: "step", endTime: 4 * period, timeStep: period / 50, outputInterval: period / 50, dampingRatio: 0.02 },
  change: (study) => ({ ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, direction: [0, -Math.SQRT1_2, Math.SQRT1_2] } })) }) as Study
} satisfies Asked;

test("load over time: a later swing without damping goes further than the first with it", async () => {
  const { answer, summary } = await solveOn<StructuralResultSummary>([14, 10], swinging);
  const undamped = await solveOn<StructuralResultSummary>([10], { ...swinging, settings: { ...swinging.settings, dampingRatio: 0, endTime: 8 * period } });
  const swing = undamped.summary.maxDisplacement;
  expect(swing).toBeGreaterThan(1.05 * summary.maxDisplacement);
  expect(answer({ maxDisplacementMm: 0.99 * swing }).kind).toBe("undecided");
  expect(answer({ maxDisplacementMm: 1.02 * swing })).toMatchObject({ kind: "probably", line: "The 2% damping is an assumption, and later swings depend on it." });
}, 120_000);

test("load over time: measured damping does not help a run that ends before the later swing", async () => {
  const measured = { ...swinging.settings, dampingRatio: 0.002, dampingMeasured: true };
  const short = await solveOn<StructuralResultSummary>([14, 10], { ...swinging, settings: { ...measured, endTime: 0.75 * period } });
  const long = await solveOn<StructuralResultSummary>([10], { ...swinging, settings: { ...measured, endTime: 8 * period } });
  const between = (short.summary.maxDisplacement + long.summary.maxDisplacement) / 2;
  expect(long.summary.maxDisplacement).toBeGreaterThan(1.02 * short.summary.maxDisplacement);
  expect(short.answer({ maxDisplacementMm: between })).toMatchObject({ kind: "probably", buttons: [{ label: "Run to 0.007 s" }] });
}, 120_000);

test("load over time: each of two load cases counts, though only one is in memory", async () => {
  const settings = { loadProfile: "step", endTime: 0.005, timeStep: 0.00005, outputInterval: 0.0002 };
  const twice = (study: Study) => ({
    ...study,
    loads: study.loads.flatMap((load) => [load, { ...load, id: "stronger", parameters: { ...load.parameters, value: 1.5 * Number(load.parameters.value) } }]),
    loadCases: [{ id: "light", name: "Light", enabled: true, loadIds: study.loads.map(({ id }) => id) }, { id: "heavy", name: "Heavy", enabled: true, loadIds: ["stronger"] }]
  }) as Study;
  const { answer, variantRefs, record } = await solveOn<StructuralResultSummary>(["coarse"], { sample: "cantilever", type: "dynamic_structural", settings, change: twice });
  const [light, heavy] = variantRefs.map(({ summary }) => summary as StructuralResultSummary);
  expect(heavy!.safetyFactor).toBeLessThan(0.8 * light!.safetyFactor);
  expect(record).toMatchObject({ caseName: "Envelope" });
  expect(record!.figures.find(({ id }) => id === "safety_factor")!.value).toBeCloseTo(heavy!.safetyFactor);
  const { kind, sentence, line, goals } = answer({ safetyFactor: 1 });
  expect(line).not.toMatch(/load case/);
  expect(kind).toBe("probably");
  expect(sentence).toContain(`Safety factor ${shown(heavy!.safetyFactor)}`);
  expect(goals[0]).toMatchObject({ place: { variantId: variantRefs[1]!.id } });
}, 60_000);

test("yielding: carries the load, and the strain of one mesh says little", async () => {
  const { answer, summary: { maxDisplacement, nonlinear, solveRecord } } = await solveOn<StructuralResultSummary>(["coarse"], { sample: "bracket", byGmsh: true, type: "static_stress", settings: { yielding: true, loadSteps: 6 }, change: times(18) });
  const { yieldedElements, elementCount } = nonlinear!.plasticity!;
  expect([nonlinear!.loadFraction, yieldedElements > 0]).toEqual([1, true]);
  expect(said(answer({}))).toBe(`Carries the whole load. The material yields. | ${yieldedElements} of ${elementCount.toLocaleString("en-US")} elements yield. Moves ${shown(maxDisplacement)} mm.`);
  expect(answer({ maxDisplacementMm: 5 })).toMatchObject({ kind: "probably", line: "It was solved on one mesh only." });
  expect(answer({ maxPlasticStrain: 0.5 })).toMatchObject({ kind: "undecided", line: "The highest strain of one mesh says little: it sits at the sharp corner, where it grows with every finer mesh." });
  expect(answer({ maxPlasticStrain: 0.5 }).checks.find(({ id }) => id === "spot")).toMatchObject({ value: "Sharp inside corner", button: { label: "Show where" } });
  // The rest of the part strains too, and what it passes is missed whatever the corner reads.
  const rest = solveRecord!.plasticStrain!.rest!.strain;
  expect(rest).toBeGreaterThan(0.01);
  for (const maxPlasticStrain of [0.8 * rest, 0.01, 0.002, 0.0005]) expect(answer({ maxPlasticStrain })).toMatchObject({ kind: "no", sentence: expect.stringContaining("away from the sharp corner"), goals: [{ value: rest, place: { region: "rest" } }] });
  expect(answer({ maxPlasticStrain: (rest + nonlinear!.plasticity!.maxPlasticStrain) / 2 })).toMatchObject({ kind: "undecided", line: expect.stringMatching(/^Only the sharp corner passes it/) });
}, 60_000);

test("heat: what still changes with the mesh is said", async () => {
  const { answer, summary: { maxTemperature } } = await solveOn<ThermalResultSummary>(["coarse", "medium"], { sample: "bracket", byGmsh: true, type: "steady_state_thermal" });
  expect(said(answer({ maxTemperatureC: 80 }))).toMatch(new RegExp(`^Probably\\. Warmest place ${shown(maxTemperature)} °C, asked at most 80 °C\\. \\| It still changes by \\d\\.\\d% from mesh to mesh\\. \\[Run with the fine mesh\\]$`));
  expect(answer({ maxTemperatureC: maxTemperature - 0.01 }).kind).toBe("undecided");
  expect(answer({ maxTemperatureC: maxTemperature - 1 }).kind).toBe("no");
}, 60_000);

test("yielding: a bar near its collapse yields away from the edge of the support too", async () => {
  // By hand it collapses at 276 MPa x 24^3 / 4 over 120 mm.
  const collapse = 276 * 24 ** 3 / 4 / 120;
  const at = (share: number): Asked => ({ sample: "cantilever", type: "static_stress", dimensions: [120, 24, 24], settings: { yielding: true, loadSteps: 6 }, change: (study) => ({ ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: share * collapse } })) }) as Study });
  const near = await solveOn<StructuralResultSummary>([14], at(1.06));
  const { yieldedElements, elementCount } = near.summary.nonlinear!.plasticity!;
  expect(yieldedElements).toBeGreaterThan(0.1 * elementCount);
  expect(near.answer({ safetyFactor: 1 })).toMatchObject({ kind: "no", line: expect.stringContaining(", not only the edge of the support.") });
  // Nothing yields here yet, but on a finer mesh the edge does.
  const below = await solveOn<StructuralResultSummary>([14, 10], at(0.66));
  expect(below.summary.nonlinear!.plasticity!.yieldedElements).toBe(0);
  expect(below.answer({ maxPlasticStrain: 0.00001 })).toMatchObject({ kind: "probably", line: expect.stringContaining("the edge of the support is close to it") });
}, 60_000);

test("heat: between two fluids everything passes through the air, though none is left over", async () => {
  const { answer, summary } = await solveOn<ThermalResultSummary>(["coarse"], {
    sample: "cantilever", type: "steady_state_thermal",
    change: (study) => ({ ...study, loads: [], constraints: [air("hot", "fixed", 200, 100), air("cold", "load", 200, 20)] }) as Study
  });
  expect(summary.convectedHeat!.gained).toBeCloseTo(summary.convectedHeat!.lost, 6);
  expect(summary.convectedHeat!.share).toBeCloseTo(1, 6);
  expect(answer({ maxTemperatureC: 200 }).checks.find(({ id }) => id === "air")).toMatchObject({ state: "assumed", detail: "All of the heat passes through the air. How much depends on the values that were typed in." });
}, 60_000);

test("heat: the value named for the air is the one that just does, and a poor conductor gets none", async () => {
  const cooled = (materialId: string, coefficient: number): Asked => ({
    sample: "cantilever", type: "steady_state_thermal",
    change: (study) => ({
      ...study,
      materialAssignments: study.materialAssignments.map((assignment) => ({ ...assignment, materialId })),
      constraints: [air("air", "web", coefficient, 20)],
      loads: [{ id: "flux", type: "heat_flux", selectionRef: "selection-load-face", parameters: { value: 1000, units: "W/m²", direction: [0, -1, 0], directionMode: "opposite_normal" }, status: "complete" }]
    }) as Study
  });
  const metal = await solveOn<ThermalResultSummary>(["coarse"], cooled("mat-aluminum-6061", 20));
  const limit = 20 + 1.4 * (metal.summary.maxTemperature - 20);
  const [, needed] = /at least about ([\d.]+) W/.exec(metal.answer({ maxTemperatureC: limit }).line)!;
  const again = await solveOn<ThermalResultSummary>(["coarse"], cooled("mat-aluminum-6061", Number(needed)));
  expect((again.summary.maxTemperature - 20) / (limit - 20)).toBeCloseTo(1, 1.7);
  const plastic = await solveOn<ThermalResultSummary>(["coarse"], cooled("mat-acrylic", 20));
  expect(plastic.answer({ maxTemperatureC: plastic.summary.maxTemperature + 25 }).line).toMatch(/^All of the heat leaves to the air\./);
}, 60_000);
