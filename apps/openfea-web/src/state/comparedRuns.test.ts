// Runs of samples, meshed and solved the way the app does it, kept, read back and
// compared. Only the message plumbing of the two workers is replaced.
import type { ResultSummary, StructuralResultSummary, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { deleteRunCopies, loadRunCopy } from "../lib/runCopyStore";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { compareRuns, sharedCases, type ComparedRun } from "./compare";
import { comparePictures } from "./comparePictures";
import { readRun, runsOnRecord, type ReadRun } from "./comparedRuns";
import { createComparisonReader } from "./readComparison";
import { activeStudyOf } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";

class NoWorker {}
vi.stubGlobal("Worker", NoWorker);
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));
vi.mock("../workers/solveWorkerClient", async (original) => {
  const client = await original<typeof import("../workers/solveWorkerClient")>();
  return {
    ...client,
    // Without workers it solves on the spot.
    startLocalSolve: (...asked: Parameters<typeof client.startLocalSolve>) => {
      vi.stubGlobal("Worker", undefined);
      try {
        return client.startLocalSolve(...asked);
      } finally {
        vi.stubGlobal("Worker", NoWorker);
      }
    }
  };
});

beforeEach(() => vi.stubGlobal("indexedDB", new IDBFactory()));

async function open(sample: SampleModelId, type: SampleAnalysisType): Promise<Workspace> {
  const workspace = createWorkspace();
  await workspace.projects.loadSample(sample, type);
  return workspace;
}

async function solve(workspace: Workspace): Promise<string> {
  const { store } = workspace;
  const { id } = activeStudyOf({ store });
  const before = store.getState().results[id]?.runId;
  await workspace.runs.start();
  const runId = await vi.waitFor(() => {
    const { run, results } = store.getState();
    if (run.failure) throw new Error(run.failure.message);
    expect(results[id]?.runId ?? before).not.toBe(before);
    return results[id]!.runId;
  }, { timeout: 25_000, interval: 20 });
  const { variants, variantRefs } = store.getState().results[id]!.data!;
  const caseCount = Math.max(1, variants.length, variantRefs.length);
  await vi.waitFor(async () => expect((await loadRunCopy(runId))?.picturedCases).toHaveLength(caseCount), { timeout: 5000 });
  return runId;
}

async function read(workspace: Workspace, runId: string, name: string, studyId = activeStudyOf(workspace).id): Promise<ReadRun> {
  return (await readRun(workspace.store.getState(), { studyId, runId }, name))!;
}

const edit = ({ documents }: Workspace, change: (study: Study) => Study) => documents.editStudy("Edit", (study) => ({ study: change(study), message: "Edited." }));
const scaled = (factor: number) => (study: Study): Study => ({ ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: Number(load.parameters.value) * factor } })) }) as Study;
const figuresOf = ({ cases }: ComparedRun, index = 0) => Object.fromEntries(cases[index]!.figures.map(({ id, value }) => [id, value]));

/** Runs the study, changes it and runs it again. */
async function runTwice(workspace: Workspace, change: (study: Study) => Study): Promise<{ left: ReadRun; right: ReadRun }> {
  const first = await solve(workspace);
  edit(workspace, change);
  const second = await solve(workspace);
  return { left: await read(workspace, first, "Run 1"), right: await read(workspace, second, "Run 2") };
}

const compared = ({ left, right }: { left: ReadRun; right: ReadRun }, caseId = left.run.cases[0]!.id) => compareRuns({ run: left.run, caseId }, { run: right.run, caseId }, "SI");
const sentenceOf = (comparison: ReturnType<typeof compared>, id: string) => comparison.quantities.find((quantity) => quantity.id === id)!.sentence;

describe("two runs of each analysis", () => {
  test("static: twice the load is twice the stress, in words, figures and pictures", async () => {
    const workspace = await open("cantilever", "static_stress");
    const runs = await runTwice(workspace, scaled(2));
    const comparison = compared(runs);
    expect(sentenceOf(comparison, "stress")).toMatch(/^Run 2 is stressed 2 times as high as Run 1: [\d.]+ against [\d.]+ MPa\.$/);
    expect(sentenceOf(comparison, "displacement")).toMatch(/^Run 2 moves 2 times as far as Run 1: /);
    expect(sentenceOf(comparison, "safety_factor")).toMatch(/^Run 1 has 2 times the safety factor of Run 2: /);
    expect(comparison.relation).toBe("Changed from Run 1 to Run 2:");
    expect(comparison.changes).toHaveLength(1);
    expect(comparison.changes[0]).toBe("L1: Force 500 N → Force 1,000 N");

    // The figures are those the answer to the run gave.
    const { answer } = runs.right.run;
    expect(answer!.judgedStress!.value).toContain(comparison.quantities[0]!.right);

    const caseId = runs.left.run.cases[0]!.id;
    const side = async ({ run, pictureOf }: ReadRun) => ({ run, caseId, data: await pictureOf(caseId) });
    const [left, right] = [await side(runs.left), await side(runs.right)];
    const pictures = comparePictures("stress", left, right, "SI");
    expect(pictures.left!.data.surfaceMesh!.nodes).toHaveLength(pictures.right!.data.surfaceMesh!.nodes.length);
    // The surface has the stress averaged at its nodes, the figure is the highest of an element.
    expect(pictures.scale.max).toBe(Math.max(...[pictures.left!, pictures.right!].map(({ fields }) => fields.find(({ type }) => type === "stress")!.max)));
    const { mark } = pictures.right!;
    expect(mark!.label).toBe(`Highest ${comparison.quantities[0]!.right}`);
    // The place is on the surface, next to where the solver found the value.
    const node = pictures.right!.data.surfaceMesh!.nodes[mark!.location.surfaceNodeIndex!]!;
    const place = runs.right.run.cases[0]!.pointMm!;
    expect(Math.hypot(...node.map((value, axis) => value * 1000 - place[axis]!))).toBeLessThan(20);

    const movement = comparePictures("displacement", left, right, "SI");
    expect(movement.displacementPeak).toBeCloseTo(figuresOf(runs.right.run).displacement!, 5);
  });

  test("vibration: a shape and a frequency, and no answer", async () => {
    const runs = await runTwice(await open("cantilever", "modal_analysis"), (study) => ({ ...study, materialAssignments: study.materialAssignments.map((assignment) => ({ ...assignment, materialId: "mat-abs" })) }) as Study);
    expect(runs.left.run.answer).toBeNull();
    const comparison = compared(runs);
    expect(comparison.quantities.map(({ id, mode }) => [id, mode])).toEqual([["frequency", "mode_shape"]]);
    expect(sentenceOf(comparison, "frequency")).toMatch(/^Run 1 first vibrates at [\d.]+ times the frequency of Run 2 on this mesh: /);
    const [caseId] = [runs.left.run.cases[0]!.id];
    const data = await runs.left.pictureOf(caseId);
    expect(data!.fields.map(({ type, modeIndex }) => [type, modeIndex])).toEqual([["mode_shape", expect.any(Number)]]);
    const { fields, mark } = comparePictures("mode_shape", { ...runs.left, caseId, data }, { ...runs.right, caseId, data: await runs.right.pictureOf(caseId) }, "SI").right!;
    expect(fields).toHaveLength(1);
    // A frequency is of the whole part.
    expect(mark).toBeUndefined();
  });

  test("buckling: half the load is twice the factor", async () => {
    const comparison = compared(await runTwice(await open("column", "linear_buckling"), scaled(0.5)));
    expect(sentenceOf(comparison, "load_factor")).toMatch(/^Run 2 has 2 times the buckling load factor of Run 1 on this mesh: /);
  });

  test("temperature: a difference in degrees", async () => {
    const runs = await runTwice(await open("bracket", "steady_state_thermal"), scaled(2));
    const [cool, hot] = [figuresOf(runs.left.run).temperature!, figuresOf(runs.right.run).temperature!];
    expect(hot).toBeGreaterThan(cool);
    expect(sentenceOf(compared(runs), "temperature")).toMatch(/^Run 2 gets [\d.,]+ °C hotter than Run 1 on this mesh: /);
    const { fields } = (await runs.left.pictureOf(runs.left.run.cases[0]!.id))!;
    expect(fields.map(({ type }) => type)).toEqual(["temperature"]);
  });

  test("a load over time: the moment of the highest stress", async () => {
    const workspace = await open("cantilever", "dynamic_structural");
    const runs = await runTwice(workspace, scaled(2));
    expect(sentenceOf(compared(runs), "stress")).toMatch(/^Run 2 is stressed 2 times as high as Run 1: /);
    const caseId = runs.right.run.cases[0]!.id;
    const [left, right] = await Promise.all([runs.left, runs.right].map(async ({ run, pictureOf }) => ({ run, caseId, data: await pictureOf(caseId) })));
    const { right: picture, scale } = comparePictures("stress", left!, right!, "SI");
    expect(picture!.timeSeconds).toBeGreaterThan(0);
    const stress = picture!.fields.find(({ type }) => type === "stress")!;
    // What the picture says it reaches is what it shows, not the range of the whole run.
    expect(Math.max(...stress.values) / stress.max).toBeCloseTo(1, 6);
    expect(scale.max).toBeLessThanOrEqual(stress.max * 1.2);
    // The highest of all is at the edge of the support, which the answer leaves out.
    expect(compared(runs).quantities.filter(({ label }) => label.endsWith(", whole part")).map(({ id }) => id)).toEqual(["stress", "safety_factor"]);
    const side = ({ run }: ReadRun) => ({ studyId: activeStudyOf(workspace).id, runId: run.runId });
    const shown = await createComparisonReader().read(workspace.store.getState(), { left: side(runs.left), right: side(runs.right) }, "stress");
    if ("impossible" in shown) throw new Error(shown.impossible);
    expect(shown.shown.left.figures.map(({ text }) => text)).toEqual([expect.stringMatching(/^factor [\d.]+ in the whole part$/), expect.stringMatching(/^moves /), expect.stringMatching(/^stress up to [\d.]+ MPa in the whole part$/)]);
  });

  test("shaking: each at its own worst frequency", async () => {
    const comparison = compared(await runTwice(await open("cantilever", "harmonic_response"), scaled(2)));
    expect(sentenceOf(comparison, "stress")).toMatch(/^Run 2 is stressed 2 times as high as Run 1: /);
    expect(sentenceOf(comparison, "resonance")).toMatch(/^Run 1 and Run 2 are at their worst at the same frequency on this mesh: /);
  });
});

describe("load cases and combinations", () => {
  test("a change of another load case is told, but is not what the pictures are of", async () => {
    const workspace = await open("cantilever", "static_stress");
    const [load] = activeStudyOf(workspace).loads;
    const withFactor = (factor: number) => (study: Study) => ({
      ...study,
      loads: [load!, { ...load!, id: "side" }],
      loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: [load!.id] }, { id: "load:side", name: "L2", enabled: false, loadIds: ["side"] }],
      loadCombinations: [{ id: "gust", name: "Gust", enabled: true, factors: [{ caseId: "load:side", factor }] }]
    }) as Study;
    edit(workspace, withFactor(0.5));
    const { left, right } = await runTwice(workspace, withFactor(0.8));
    const [down, gust] = left.run.cases.map(({ id }) => id) as [string, string];
    const ofDown = compared({ left, right }, down);
    expect(sentenceOf(ofDown, "stress")).toMatch(/^For Down, Run 1 and Run 2 are stressed the same: /);
    expect(ofDown.changes).toEqual([expect.stringMatching(/^Load case "Gust": /)]);
    expect(ofDown.own).toBeUndefined();
    expect(compared({ left, right }, gust).own).toBeDefined();
  });

  test("are kept one by one and compared within a run and between runs", async () => {
    const workspace = await open("cantilever", "static_stress");
    const [load] = activeStudyOf(workspace).loads;
    edit(workspace, (study) => ({ ...study, loads: [load!, { ...load!, id: "side", parameters: { ...load!.parameters, value: 250 } }] }) as Study);
    edit(workspace, (study) => ({
      ...study,
      loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: [load!.id] }, { id: "less", name: "Less", enabled: true, loadIds: ["side"] }],
      loadCombinations: [{ id: "both", name: "Both", enabled: true, factors: [{ caseId: "down", factor: 1 }, { caseId: "less", factor: 2 }] }]
    }) as Study);
    const { left, right } = await runTwice(workspace, scaled(3));
    expect(left.run.cases.map(({ name, kind }) => [name, kind])).toEqual([["Down", "case"], ["Less", "case"], ["Both", "combination"], [expect.any(String), "envelope"]]);
    expect(sharedCases(left.run, right.run)).toHaveLength(4);

    const [down, less, both, envelope] = left.run.cases.map(({ id }) => id) as [string, string, string, string];
    const within = compareRuns({ run: left.run, caseId: less }, { run: left.run, caseId: down }, "SI");
    expect(sentenceOf(within, "stress")).toMatch(/^Down is stressed 2 times as high as Less: /);
    expect(within.relation).toBe("Two cases of Run 1.");
    // 500 N and twice 250 N push the same way.
    expect(figuresOf(left.run, 2).displacement! / figuresOf(left.run, 0).displacement!).toBeCloseTo(2, 6);
    expect(sentenceOf(compared({ left, right }, both), "displacement")).toMatch(/^For Both, Run 2 moves 3 times as far as Run 1: /);
    // Three times the load misses the goal at the held edge, whose stress is left out from then on.
    const ofAll = compared({ left, right }, envelope);
    expect(sentenceOf(ofAll, "stress")).toMatch(/^Over all load cases, Run 1 and Run 2 are not judged by the same stress: [\d.]+ against 217\.1 MPa\. With the same left out in both, Run 2 is stressed 3 times as high as Run 1: 217\.1 against [\d.]+ MPa\.$/);
    expect(ofAll.quantities.map(({ change }) => change)).toEqual([null, "+200%", null]);
    expect(ofAll.limits.map(({ text }) => text)).toEqual([
      expect.stringMatching(/^Run 2 leaves the stress at the edge of its held face out within [\d.]+ mm, Run 1 counts it in\.$/),
      expect.stringContaining("the stress of Run 1 and Run 2 has not been checked")
    ]);
    expect((await left.pictureOf(less))!.fields.some(({ type }) => type === "displacement")).toBe(true);
  });
});

describe("what is left of a run", () => {
  const setUp = async () => {
    const workspace = await open("cantilever", "static_stress");
    const first = await solve(workspace);
    edit(workspace, scaled(2));
    const second = await solve(workspace);
    return { workspace, first, second };
  };

  test("is shown from the open results where a run has no copy, as one of an earlier version", async () => {
    const { workspace, first, second } = await setUp();
    const kept = await read(workspace, second, "Run 2");
    await deleteRunCopies([first, second]);
    const shown = await read(workspace, second, "Run 2");
    expect(shown.run.cases).toEqual(kept.run.cases);
    expect(await shown.pictureOf(shown.run.cases[0]!.id)).not.toBeNull();

    // Of the run before that one the history has the figures.
    const figures = await read(workspace, first, "Run 1");
    expect(await figures.pictureOf(figures.run.cases[0]!.id)).toBeNull();
    const [shared] = sharedCases(figures.run, shown.run);
    const comparison = compareRuns({ run: figures.run, caseId: shared!.left }, { run: shown.run, caseId: shared!.right }, "SI");
    // Both by the highest stress of the whole part, whatever the answer to the second leaves out.
    expect(sentenceOf(comparison, "stress")).toMatch(/^Run 2 is stressed 2 times as high as Run 1 on this mesh: /);
    expect(sentenceOf(comparison, "displacement")).toMatch(/^Run 2 moves 2 times as far as Run 1 on this mesh: /);
    expect(comparison.changes[0]).toBe("L1: Force 500 N → Force 1,000 N");
    expect(comparison.limits.map(({ id }) => id)).toContain("only_figures");
  });

  test("stays judged by what it was solved with when the part is replaced", async () => {
    const { workspace, first } = await setUp();
    const before = await read(workspace, first, "Run 1");
    const { store } = workspace;
    store.update((state) => ({ ...state, document: { ...state.document, displayModel: { ...state.document.displayModel!, name: "Another part", dimensions: { x: 1, y: 1, z: 1, units: "mm" } } } }));
    const after = await read(workspace, first, "Run 1");
    expect(after.run.judging!.displayModel).toEqual(before.run.judging!.displayModel);
    expect(after.run.cases).toEqual(before.run.cases);
    expect(await after.pictureOf(after.run.cases[0]!.id)).not.toBeNull();
  });

  test("is what the list of the runs shows, with the change that a comparison of the two gives", async () => {
    const { workspace, first, second } = await setUp();
    const { id } = activeStudyOf(workspace);
    const comparison = compared({ left: await read(workspace, first, "Run 1"), right: await read(workspace, second, "Run 2") });
    const { judged, pictured } = await runsOnRecord(workspace.store.getState(), id);
    expect(judged.get(second)!.changes).toEqual(Object.fromEntries(comparison.quantities.map(({ id: figure, change }) => [figure, change])));
    expect(judged.get(first)!.changes).toBeUndefined();
    expect([...pictured]).toEqual([first, second]);
    await deleteRunCopies([first]);
    expect([...(await runsOnRecord(workspace.store.getState(), id)).pictured]).toEqual([second]);
  });

  test("is judged as the study asks now while it has the setup of the run", async () => {
    const { workspace, first, second } = await setUp();
    workspace.documents.setGoal({ safetyFactor: 3 });
    expect((await read(workspace, second, "Run 2")).run.answer!.goal).toEqual({ safetyFactor: 3 });
    expect((await read(workspace, first, "Run 1")).run.answer!.goal).toEqual({ safetyFactor: 2 });
  });

  test("is not taken for the run that a file names", async () => {
    const { workspace, first } = await setUp();
    const { store } = workspace;
    store.update((state) => ({ ...state, document: { ...state.document, project: { ...state.document.project!, runHistory: state.document.project!.runHistory!.map((record) => ({ ...record, importedFromFile: true as const })) } } }));
    const { run } = await read(workspace, first, "Run 1");
    expect(run.judging).toBeUndefined();
    expect(run.cases[0]!.figures).toEqual(run.record!.figures);
  });

  test("is nothing for a run that nobody knows", async () => {
    const { workspace } = await setUp();
    expect(await readRun(workspace.store.getState(), { studyId: activeStudyOf(workspace).id, runId: "gone" }, "Run 9")).toBeNull();
  });
});

test("the figures of a copy are the stored summaries to the last digit", async () => {
  const workspace = await open("bracket", "static_stress");
  const runId = await solve(workspace);
  const { variants, summary } = workspace.store.getState().results[activeStudyOf(workspace).id]!.data!;
  const { copy } = (await loadRunCopy(runId))!;
  expect(copy.cases.map((item): ResultSummary => item.summary)).toEqual(variants.length ? variants.map((variant) => variant.summary) : [summary]);
  // The bracket has a sharp corner, so the judged stress is not the highest one.
  const { run } = await read(workspace, runId, "Run 1");
  expect(run.answer!.openPoints.map(({ id }) => id)).toContain("corner");
  expect(figuresOf(run).stress).toBeLessThan((copy.cases[0]!.summary as StructuralResultSummary).maxStress);
});
