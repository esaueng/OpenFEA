// The answers to real solves: samples opened, meshed, solved and checked the way
// the app does it. Only the message plumbing of the mesh worker is replaced.
import { describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { coreMeshStatisticsForStudy } from "@openfea/core-adapter";
import type { MeshConvergenceRecord, MeshQuality, Study } from "@openfea/schema";
import { generateMesh, loadSampleProject, type SampleModelId } from "../lib/api";
import { runStaticMeshConvergence } from "../meshConvergence";
import { analyzeRegionStress } from "../meshConvergenceAnalysis";
import { bracketStudyByGmsh } from "../testing/bracketByGmsh";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { solveRecorded } from "../workers/recordedSolve";
import { answerFor } from "./answer";
import { nextCheckStep, type CheckStep } from "./checkSteps";
import { setupFingerprint } from "./runInputs";

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));

type StaticStudy = Extract<Study, { type: "static_stress" }>;

type MeshedBy = (from: StaticStudy, preset: MeshQuality) => Promise<StaticStudy>;

/** `byGiven` meshes the sample instead of the app. */
async function openSample(sample: SampleModelId, byGiven?: MeshedBy) {
  const { project, displayModel } = await loadSampleProject(sample, "static_stress");
  const study = project.studies[0] as StaticStudy;
  const meshed = async (preset: MeshQuality, from: StaticStudy) => byGiven ? byGiven(from, preset) : (await generateMesh(from.id, preset, from, displayModel)).study as StaticStudy;
  const solved = async (from: StaticStudy) => {
    const outcome = await solveRecorded({ study: from, displayModel, runId: "run" }, {});
    if (!outcome.ok) throw new Error(outcome.reason);
    return outcome.result;
  };
  return {
    study,
    run: async (preset: MeshQuality) => solved(await meshed(preset, study)),
    check: () => runStaticMeshConvergence({
      project, study, displayModel, caseId: study.loadCases![0]!.id,
      prepareMesh: async (preset, isolated) => {
        const withMesh = await meshed(preset, isolated);
        const { nodes, elements, totalDofs, freeDofs, representativeElementSizeMm } = coreMeshStatisticsForStudy(withMesh, displayModel);
        return { study: withMesh, statistics: { nodes, elements, totalDofs, freeDofs, actualMeshSizeMm: representativeElementSizeMm } };
      },
      solve: solved
    }),
    answer: ({ summary, variants = [] }: Awaited<ReturnType<typeof solved>>, records: MeshConvergenceRecord[] = [], asked: StaticStudy = study) =>
      answerFor({ project: { ...project, convergenceRecords: records }, study: asked, displayModel, result: { summary, variants, outdatedBy: null } })!,
    accepting: (reason: string): StaticStudy => ({ ...study, acceptedPoint: { point: "corner", reason, setupFingerprint: setupFingerprint(project, study, displayModel) } })
  };
}

describe("the answer to a solved sample", { timeout: 120_000 }, () => {
  test("a clamped bar probably holds on one mesh, and holds once finer meshes agree", async () => {
    const bar = await openSample("cantilever");
    const result = await bar.run("medium");
    const onOneMesh = bar.answer(result);
    expect(onOneMesh).toMatchObject({ kind: "probably", sentence: "Safety factor 5.85, asked 2.", openPoints: [], goals: [{ state: "met", place: { region: "held_edge" } }] });
    expect(onOneMesh.next[0]).toEqual({ id: "check_finer_meshes", caseId: "case-default" });
    // The last step raises the stress at its clamp by 2.5%, less than the accepted 5%.
    expect(bar.answer(result, [await bar.check()])).toMatchObject({ kind: "yes", openPoints: [] });
  });

  test("the bracket is undecided because of its sharp corner, until its user accepts it", async () => {
    const bracket = await openSample("bracket");
    const result = await bracket.run("medium");
    expect(bracket.answer(result)).toMatchObject({ kind: "undecided", goals: [{ state: "open", place: { region: "rest" } }], openPoints: [{ id: "corner", blocks: true }] });
    expect(bracket.answer(result).sentence).toMatch(/^Safety factor 7\.\d+ away from the sharp corner, asked 2\.$/);

    const record = await bracket.check();
    expect(analyzeRegionStress(record, ["rest"])!.lastChange).toBeLessThan(0.05);
    expect(analyzeRegionStress(record, ["corner"])!.lastChange).toBeGreaterThan(0.05);
    expect(bracket.answer(result, [record])).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner", blocks: true }] });
    expect(bracket.answer(result, [record], bracket.accepting("The casting has a fillet there"))).toMatchObject({ kind: "yes", openPoints: [{ blocks: false, acceptedReason: "The casting has a fillet there" }] });
  });

  test("a bracket whose stress still changes with the mesh asks for one more mesh, also once its corner is accepted", async () => {
    const bracket = await openSample("bracket", bracketStudyByGmsh);
    const result = await bracket.run("medium");
    const onOneMesh = bracket.answer(result);
    expect(onOneMesh).toMatchObject({ kind: "undecided", goals: [{ state: "open", place: { region: "rest" } }], openPoints: [{ id: "corner", blocks: true }] });
    expect(onOneMesh.sentence).toMatch(/^Safety factor 7\.\d+ away from the sharp corner, asked 2\.$/);

    // Between the corner and the hole behind it 6 mm of wall are left. The last mesh changes the stress there by 7%, that at the corner by more.
    const record = await bracket.check();
    const { lastChange } = analyzeRegionStress(record, ["rest"])!;
    expect(lastChange).toBeGreaterThan(0.05);
    expect(lastChange).toBeLessThan(0.1);
    expect(analyzeRegionStress(record, ["corner"])!.lastChange).toBeGreaterThan(0.1);
    expect(bracket.answer(result, [record])).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner", blocks: true }] });
    const accepted = bracket.accepting("The casting has a fillet there");
    expect(bracket.answer(result, [record], accepted)).toMatchObject({ kind: "probably", next: [{ id: "use_finer_mesh", beyondCheck: true }, { id: "report" }], openPoints: [{ blocks: false, acceptedReason: "The casting has a fillet there" }] });
    // The run it asks for is one more mesh of the check, and settles it.
    expect(bracket.answer(await bracket.run("ultra"), [record], accepted)).toMatchObject({ kind: "yes" });
  });

  /** Does what the check asks for, step by step, with the study on the mesh it is solved on. */
  async function checked(sample: SampleModelId, preset: MeshQuality, byGiven?: MeshedBy) {
    const part = await openSample(sample, byGiven);
    let mesh = preset;
    let result = await part.run(mesh);
    const records: MeshConvergenceRecord[] = [];
    const done: CheckStep[] = [];
    const onMesh = () => ({ ...part.study, meshSettings: { ...part.study.meshSettings, preset: mesh } });
    for (let step = nextCheckStep(part.answer(result, records), onMesh()); step; step = nextCheckStep(part.answer(result, records), onMesh(), done)) {
      done.push(step);
      if (step.id === "compare") records.push(await part.check());
      else if (step.id === "refine") result = await part.run(mesh = step.sizing.preset);
    }
    return { done, answer: part.answer(result, records) };
  }

  test("a check of the bar needs only the comparison, and ends with yes", async () => {
    const { done, answer } = await checked("cantilever", "medium");
    expect(done).toEqual([{ id: "compare", caseId: "case-default" }]);
    expect(answer).toMatchObject({ kind: "yes", yields: { id: "yield", status: "pass" } });
  });

  test("a check of the bracket leaves only the question about its corner", async () => {
    const { done, answer } = await checked("bracket", "medium");
    expect(done).toEqual([{ id: "compare", caseId: "case-default" }]);
    expect(answer).toMatchObject({ kind: "undecided", meshSteps: [], meshes: { status: "pass" }, openPoints: [{ id: "corner", blocks: true }] });
    expect(answer.next.map(({ id }) => id)).toEqual(["use_part_with_fillets", "accept", "report"]);
  });

  test("a check whose meshes do not agree yet goes on to the ultra mesh", async () => {
    const { done, answer } = await checked("bracket", "medium", bracketStudyByGmsh);
    expect(done).toEqual([{ id: "compare", caseId: "case-default" }, { id: "refine", sizing: { preset: "ultra" } }]);
    expect(answer).toMatchObject({ kind: "undecided", meshSteps: [], meshes: { status: "pass" }, openPoints: [{ id: "corner", blocks: true }] });
    expect(answer.next.map(({ id }) => id)).toEqual(["use_part_with_fillets", "accept", "report"]);
  });
});
