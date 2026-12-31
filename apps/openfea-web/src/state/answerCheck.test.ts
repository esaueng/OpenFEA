import type { DisplayModel, Project, SolveRecord, Study } from "@openfea/schema";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { LocalResultBundle } from "../projectFile";
import { projectRecordOf } from "./projectRecord";
import { activeStudyOf, fakeSolver, meshCheckRecord, sampleWorkspace, sessionFor, settled, solvedStress, withGeneratedMesh, type RegionStresses } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { patchSlice } from "./workspaceState";

type StaticStudy = Extract<Study, { type: "static_stress" }>;
const CASE = "case-default";

/** What each run gives, in this order; the last one stays. */
let runs: RegionStresses[];
/** What the coarse, the medium and the fine mesh give. */
let ladder: [RegionStresses, RegionStresses, RegionStresses];
let withVariants: (bundle: LocalResultBundle) => LocalResultBundle;
let solver: ReturnType<typeof fakeSolver>;
let workspace: Workspace;
const runMeshConvergence = vi.fn();
const reasonField = { focus: vi.fn() };

const state = () => workspace.store.getState();
const said = () => workspace.select.answer(state())!;
const strip = () => workspace.select.strip(state())!;
const lastRun = async () => {
  await solver.emit({ type: "complete" });
  await settled();
};
/** The mesher is done, and the solver goes on with its mesh. */
const meshed = (nodes: number) => {
  const { study, options } = solver.calls.at(-1)!;
  options!.onStudyMeshed!(withGeneratedMesh(study, nodes));
};

beforeEach(async () => {
  runs = [{ rest: 60 }];
  withVariants = (bundle) => bundle;
  ladder = [{ rest: 57 }, { rest: 60 }, { rest: 60 }];
  solver = fakeSolver((runId, call) => {
    const bundle = withVariants(solvedStress(runId, runs[Math.min(call, runs.length) - 1]!));
    // Elements of 10 mm are those of the medium mesh. A run is one more mesh of the check only where its elements are smaller.
    const { preset, targetSizeMm = 10 } = solver.calls.at(-1)!.study.meshSettings;
    const times = preset === "ultra" ? 9 : (10 / targetSizeMm) ** 3;
    const { solveRecord } = bundle.summary as { solveRecord: SolveRecord };
    const { elementType, nodes, elements, totalDofs, freeDofs } = solveRecord.mesh;
    const mesh = { elementType, nodes: Math.round(nodes * times), elements: Math.round(elements * times), totalDofs: Math.round(totalDofs * times), freeDofs: Math.round(freeDofs * times) };
    return { ...bundle, summary: { ...bundle.summary, solveRecord: { ...solveRecord, mesh } } as LocalResultBundle["summary"] };
  });
  runMeshConvergence.mockReset().mockImplementation(async (study: StaticStudy, caseId: string, _probe: unknown, displayModel: DisplayModel, { project }: { project: Project }) => meshCheckRecord({ study, caseId, project, displayModel }, ladder));
  reasonField.focus.mockReset();
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { callback(); return 0; });
  vi.stubGlobal("HTMLDetailsElement", class {});
  vi.stubGlobal("document", { activeElement: null, querySelector: () => null, getElementById: (id: string) => (id === "accept-point" ? Object.assign(new HTMLDetailsElement(), { querySelector: () => reasonField }) : null) });
  workspace = createWorkspace({ services: { ...solver.services, runMeshConvergence } });
  const ready = await sampleWorkspace();
  workspace.store.update(() => ready);
  return () => vi.unstubAllGlobals();
});

describe("a check of the answer", () => {
  test("solves, compares three meshes, and ends where they agree", async () => {
    void workspace.answerCheck.start();
    await settled();
    expect(state().check).toMatchObject({ number: 1, step: { id: "solve" } });
    await solver.emit({ type: "progress", progress: 45, message: "Factoring the matrix." });
    expect(strip()).toMatchObject({ word: "Checking this answer", sentence: "Step 1: solving. Factoring the matrix.", brief: "step 1, 45%", progress: { share: 0.45 }, actions: [{ id: "stop" }] });
    await lastRun();
    expect(runMeshConvergence).toHaveBeenCalledTimes(1);
    expect(said()).toMatchObject({ kind: "yes", meshes: { status: "pass" }, yields: { status: "pass", value: "22%" } });
    expect(state().check).toBeNull();
    // It stays on its mesh, and there is nothing to undo.
    expect(solver.calls).toHaveLength(1);
    expect(state().document.undo).toHaveLength(0);
    expect(reasonField.focus).not.toHaveBeenCalled();
    expect(state().messages.status).toBe("The check is done after 2 steps.");
  });

  test("goes past the finest mesh of the comparison where that still changes, as one step to undo", async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    runs = [{ rest: 60 }, { rest: 71 }];
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    expect(strip()).toMatchObject({ sentence: "Step 3: solving with the ultra mesh. The run is starting.", brief: expect.stringMatching(/^step 3/) });
    await lastRun();
    expect(solver.calls.map(({ study }) => study.meshSettings.preset)).toEqual(["medium", "ultra"]);
    expect(said().kind).toBe("yes");
    expect(state().document.undo.map(({ label }) => label)).toEqual(["Edit mesh size"]);
  });

  test("gives the study the finer mesh together with its results", async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    runs = [{ rest: 60 }, { rest: 71 }];
    void workspace.answerCheck.start();
    await settled();
    meshed(2000);
    await lastRun();
    const { runId } = sessionFor(workspace)!;
    const { document } = state();
    meshed(9000);
    // Neither the project nor what is said of its results changes before.
    expect(state().document).toBe(document);
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
    await lastRun();
    const last = sessionFor(workspace)!;
    expect(last).toMatchObject({ outdatedBy: null });
    expect(last.runId).not.toBe(runId);
    expect(activeStudyOf(workspace).meshSettings).toMatchObject({ preset: "ultra", summary: { nodes: 9000 } });
    workspace.documents.undo();
    expect(activeStudyOf(workspace).meshSettings).toMatchObject({ preset: "medium", summary: { nodes: 2000 } });
    expect(state().document.project!.runHistory).toHaveLength(2);
    expect(sessionFor(workspace)!.outdatedBy).toBe("Undid: Edit mesh size.");
    workspace.documents.redo();
    expect(activeStudyOf(workspace).meshSettings.summary!.nodes).toBe(9000);
    expect(sessionFor(workspace)!.outdatedBy).toBeNull();
  });

  test("takes the finer mesh over an edit that its results do not depend on", async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    runs = [{ rest: 60 }, { rest: 71 }];
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    workspace.documents.setGoal({ safetyFactor: 3 });
    await lastRun();
    expect(activeStudyOf(workspace)).toMatchObject({ goal: { safetyFactor: 3 }, meshSettings: { preset: "ultra" } });
    expect(sessionFor(workspace)!.outdatedBy).toBeNull();
    expect(state().document.undo.map(({ label }) => label)).toEqual(["Change goal", "Edit mesh size"]);
  });

  test("ends at the finest mesh where the answer never settles", async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    runs = [{ rest: 60 }, { rest: 95 }];
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    await lastRun();
    expect(solver.calls).toHaveLength(2);
    expect(state().check).toBeNull();
    expect(said()).toMatchObject({ kind: "probably", meshes: { value: "Still open" } });
  });

  test("makes a typed element size smaller twice at most, from that of the finest mesh compared", async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    runs = [{ rest: 60 }, { rest: 80 }, { rest: 95 }];
    workspace.documents.setMeshSizing({ preset: "medium", targetSizeMm: 10 });
    void workspace.answerCheck.start();
    await settled();
    for (let run = 0; run < 5; run += 1) await lastRun();
    expect(solver.calls.map(({ study }) => study.meshSettings.targetSizeMm)).toEqual([10, 4.9, 3.4]);
    expect(state().check).toBeNull();
  });

  test("never accepts a sharp corner: it asks for the reason once the meshes are done", async () => {
    ladder = [{ corner: 100, rest: 58 }, { corner: 140, rest: 60 }, { corner: 200, rest: 60 }];
    runs = [{ corner: 140, rest: 60 }];
    void workspace.answerCheck.start();
    await settled();
    expect(reasonField.focus).not.toHaveBeenCalled();
    await lastRun();
    expect(runMeshConvergence).toHaveBeenCalledTimes(1);
    expect(said()).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner", blocks: true }] });
    expect((activeStudyOf(workspace) as StaticStudy).acceptedPoint).toBeUndefined();
    expect(reasonField.focus).toHaveBeenCalledTimes(1);
    // With the reason the word changes at once, without another solve.
    workspace.documents.acceptPoint("corner", "The casting has a fillet there");
    expect(said().kind).toBe("yes");
  });

  test("leaves that question to the answer while somebody types elsewhere", async () => {
    ladder = [{ corner: 100, rest: 58 }, { corner: 140, rest: 60 }, { corner: 200, rest: 60 }];
    runs = [{ corner: 140, rest: 60 }];
    void workspace.answerCheck.start();
    await settled();
    workspace.edits.register({});
    await lastRun();
    expect(state().check).toBeNull();
    expect(strip().actions.map(({ id }) => id)).toContain("accept");
    expect(reasonField.focus).not.toHaveBeenCalled();
  });

  test("compares every load case before it solves on a finer mesh", async () => {
    const cases = [{ id: "one", name: "One" }, { id: "two", name: "Two" }];
    workspace.store.update((current) => {
      const project = current.document.project!;
      // A load belongs to one case.
      const studies = project.studies.map((study) => ({
        ...study,
        loads: cases.map(({ id }) => ({ ...study.loads[0]!, id })),
        loadCases: cases.map((each) => ({ ...each, enabled: true, loadIds: [each.id] }))
      }) as Study);
      return patchSlice(current, "document", { project: { ...project, studies } });
    });
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    withVariants = (bundle) => {
      const variantRefs = cases.map(({ id, name }) => ({ id: `case:${id}`, name, kind: "case" as const, caseId: id }));
      return { ...bundle, variantRefs, variants: variantRefs.map((ref) => ({ ...ref, summary: bundle.summary, fields: bundle.fields })), activeVariantId: "case:one" } as LocalResultBundle;
    };
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    expect(runMeshConvergence.mock.calls.map(([, caseId]) => caseId)).toEqual(["one", "two"]);
    expect(state().check).toMatchObject({ number: 4, step: { id: "refine", sizing: { preset: "ultra" } } });
  });
});

describe("a check that does not come to its end", () => {
  const unsettled = async () => {
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    expect(state().check?.step.id).toBe("refine");
  };

  test("stops with its run, and leaves what was there", async () => {
    void workspace.answerCheck.start();
    await settled();
    workspace.answerCheck.stop();
    await settled();
    expect(solver.cancelled).toEqual(["run-local-1"]);
    expect(state().check).toBeNull();
    expect(strip()).toMatchObject({ word: "Stopped" });
    expect(runMeshConvergence).not.toHaveBeenCalled();
  });

  test("stops while it compares meshes, and keeps the run before", async () => {
    runMeshConvergence.mockImplementation((...[, , , , { signal }]: [unknown, unknown, unknown, unknown, { signal: AbortSignal }]) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))));
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    expect(strip()).toMatchObject({ word: "Checking this answer", sentence: "Step 2: comparing three meshes. Mesh 1 of 3: meshing.", brief: "step 2, mesh 1 of 3" });
    workspace.answerCheck.stop();
    await settled();
    expect(state().check).toBeNull();
    expect(said().kind).toBe("probably");
  });

  test("leaves the study as it is where a finer mesh is not solved, by Stop or by a failure", async () => {
    await unsettled();
    const { runId } = sessionFor(workspace)!;
    const { document } = state();
    meshed(9000);
    workspace.answerCheck.stop();
    await settled();
    expect(state().document).toBe(document);
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("medium");
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
    expect(state().check).toBeNull();
    expect(state().messages.news?.message).toBe("The check was stopped. The study keeps the mesh it had.");
    expect(strip().word).toBe("Probably");

    void workspace.answerCheck.start();
    await settled();
    expect(state().check).toMatchObject({ number: 1, step: { id: "refine" } });
    await solver.emit({ type: "error", message: "There is not enough memory." });
    await settled();
    expect(state().document).toBe(document);
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
    expect(workspace.select.notice(state())).toMatchObject({ tone: "error", title: "The finer mesh could not be solved", message: expect.stringContaining("There is not enough memory.") });
    expect(said().kind).toBe("probably");
    expect(strip().word).toBe("Probably");
  });

  test("stores no finer mesh that is not solved", async () => {
    await unsettled();
    meshed(9000);
    const { project, results } = projectRecordOf(state())!;
    expect(project.studies[0]!.meshSettings.preset).toBe("medium");
    expect(Object.values(results)).toMatchObject([{ runId: "run-local-1", outdatedBy: null }]);
  });

  test("leaves what can be redone, until a finer mesh is solved", async () => {
    workspace.documents.setGoal({ safetyFactor: 3 });
    workspace.documents.undo();
    await unsettled();
    workspace.answerCheck.stop();
    await settled();
    workspace.documents.redo();
    expect(activeStudyOf(workspace)).toMatchObject({ goal: { safetyFactor: 3 }, meshSettings: { preset: "medium" } });
    workspace.documents.undo();
    void workspace.answerCheck.start();
    await settled();
    expect(state().check?.step.id).toBe("refine");
    await lastRun();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("ultra");
    expect(state().document.redo).toEqual([]);
  });

  test("ends where the study is edited meanwhile, and leaves the edit and the results before it", async () => {
    await unsettled();
    const { runId } = sessionFor(workspace)!;
    workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
    const { document } = state();
    await lastRun();
    expect(state().check).toBeNull();
    expect(state().document).toBe(document);
    expect(activeStudyOf(workspace)).toMatchObject({ loads: [], meshSettings: { preset: "medium" } });
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: expect.stringMatching(/L1/) });
    expect(state().messages.news?.message).toBe("The finer mesh is solved, but the study was changed meanwhile, so its results are not kept.");
    expect(solver.calls).toHaveLength(2);
    // The edit undone, the answer from before it stands again.
    workspace.documents.undo();
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
  });

  test.each<[string, () => Promise<void>]>([
    ["Stop", async () => workspace.answerCheck.stop()],
    ["a failure", () => solver.emit({ type: "error", message: "There is not enough memory." })]
  ])("keeps what was edited meanwhile after %s, each as its own step to undo", async (_name, end) => {
    await unsettled();
    const { runId } = sessionFor(workspace)!;
    workspace.documents.setGoal({ safetyFactor: 3 });
    workspace.documents.setUnitSystem("US");
    await end();
    await settled();
    expect(activeStudyOf(workspace)).toMatchObject({ goal: { safetyFactor: 3 }, meshSettings: { preset: "medium" } });
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
    expect(state().document.undo.map(({ label }) => label)).toEqual(["Change goal", "Change units"]);
    workspace.documents.undo();
    workspace.documents.undo();
    expect(activeStudyOf(workspace)).not.toHaveProperty("goal");
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("medium");
    expect(sessionFor(workspace)!.outdatedBy).toBeNull();
  });

  test("keeps saying what outdated the results, whatever was edited after it", async () => {
    await unsettled();
    workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
    const reason = sessionFor(workspace)!.outdatedBy;
    workspace.documents.setGoal({ safetyFactor: 3 });
    workspace.answerCheck.stop();
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("medium");
    expect(reason).toMatch(/L1/);
    expect(sessionFor(workspace)!.outdatedBy).toBe(reason);
  });

  test("goes on where another study is deleted, with its mesh checks", async () => {
    const { id } = activeStudyOf(workspace);
    workspace.documents.duplicateStudy(id);
    const other = activeStudyOf(workspace) as StaticStudy;
    workspace.store.update((current) => {
      const project = current.document.project!;
      const record = meshCheckRecord({ study: other, caseId: CASE, project, displayModel: current.document.displayModel! }, ladder);
      return patchSlice(current, "document", { project: { ...project, convergenceRecords: [record] } });
    });
    workspace.documents.activateStudy(id);
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    let compared: () => void = () => undefined;
    const compare = runMeshConvergence.getMockImplementation()!;
    runMeshConvergence.mockImplementation(async (...input) => {
      await new Promise<void>((resolve) => { compared = resolve; });
      return compare(...input);
    });
    void workspace.answerCheck.start();
    await settled();
    await lastRun();
    workspace.documents.deleteStudy(other.id);
    expect(state().document.project!.studies).toHaveLength(1);
    compared();
    await settled();
    expect(state().check).toMatchObject({ number: 3, step: { id: "refine" } });
  });

  test("does not keep another project from opening, as an edit of the user does", async () => {
    const { project, displayModel } = state().document;
    for (const isEdited of [false, true]) {
      let read: () => void = () => undefined;
      const opened = createWorkspace({ services: { ...solver.services, runMeshConvergence, importLocalProject: async () => {
        await new Promise<void>((resolve) => { read = resolve; });
        return { project: { ...project!, id: "other", name: "Other" }, displayModel: displayModel!, message: "Opened." } as never;
      } } });
      const ready = await sampleWorkspace();
      opened.store.update(() => ready);
      ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
      void opened.answerCheck.start();
      await settled();
      const opening = opened.projects.openFile(new File(["{}"], "other.json"));
      await settled();
      await lastRun();
      expect(opened.store.getState().check?.step.id).toBe("refine");
      await lastRun();
      expect(activeStudyOf(opened).meshSettings.preset).toBe("ultra");
      if (isEdited) opened.documents.setGoal({ safetyFactor: 3 });
      read();
      await opening;
      await settled();
      expect(opened.store.getState().document.project!.name === "Other").toBe(!isEdited);
      opened.answerCheck.abandon();
    }
  });

  test.each(["fine", "ultra"] as const)("leaves the %s mesh alone that was chosen meanwhile, also where it is the one being solved", async (preset) => {
    await unsettled();
    workspace.documents.setMeshSizing({ preset });
    workspace.answerCheck.stop();
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe(preset);
    expect(state().document.undo).toHaveLength(1);
    workspace.documents.undo();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("medium");
    expect(sessionFor(workspace)!.outdatedBy).toBeNull();
  });

  test("leaves a mesh size alone that was chosen again meanwhile, although it is the one from before", async () => {
    workspace.documents.setMeshSizing({ preset: "fine" });
    await unsettled();
    const { runId } = sessionFor(workspace)!;
    workspace.documents.setMeshSizing({ preset: "medium" });
    workspace.documents.setMeshSizing({ preset: "fine" });
    await lastRun();
    expect(solver.calls.at(-1)!.study.meshSettings.preset).toBe("ultra");
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("fine");
    expect(sessionFor(workspace)).toMatchObject({ runId, outdatedBy: null });
    expect(state().document.undo).toHaveLength(3);
    expect(state().check).toBeNull();
  });

  test("has solved a mesh that was chosen meanwhile, when it is the same", async () => {
    runs = [{ rest: 60 }, { rest: 71 }];
    await unsettled();
    meshed(9000);
    workspace.documents.setMeshSizing({ preset: "ultra" });
    await lastRun();
    expect(activeStudyOf(workspace).meshSettings).toMatchObject({ preset: "ultra", summary: { nodes: 9000 } });
    expect(sessionFor(workspace)).toMatchObject({ runId: "run-local-2", outdatedBy: null });
    expect(state().document.undo).toHaveLength(1);
    expect(state().check).toBeNull();
    expect(said().kind).toBe("yes");
  });

  test("gives another part the mesh size that the study has, and not the one being solved", async () => {
    const uploadModel = vi.fn((_id: string, _file: File, project: Project) => Promise.resolve({ project, displayModel: state().document.displayModel!, message: "Read." }));
    workspace = createWorkspace({ services: { ...solver.services, runMeshConvergence, uploadModel: uploadModel as never } });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
    await unsettled();
    meshed(9000);
    workspace.projects.uploadModel(new File(["solid part"], "part.stl"));
    state().imports.pendingReplacement!.proceed();
    await settled();
    expect(uploadModel.mock.calls[0]![2].studies[0]!.meshSettings.preset).toBe("medium");
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("medium");
    expect(state().check).toBeNull();
  });

  test("never stores what somebody is typing: only the press that starts it does", async () => {
    const typed = vi.fn();
    void workspace.answerCheck.start();
    await settled();
    ladder = [{ rest: 50 }, { rest: 60 }, { rest: 70 }];
    workspace.edits.register({ commit: typed });
    workspace.edits.register({ commit: typed, problem: "The force is not a number.", showProblem: typed });
    await lastRun();
    expect(state().check).toMatchObject({ number: 3, step: { id: "refine" } });
    await lastRun();
    expect(solver.calls).toHaveLength(2);
    expect(state().check).toBeNull();
    expect(typed).not.toHaveBeenCalled();
  });

  test("does nothing in the background for a study that was left", async () => {
    void workspace.answerCheck.start();
    await settled();
    const { id } = activeStudyOf(workspace);
    workspace.documents.duplicateStudy(id);
    expect(activeStudyOf(workspace).id).not.toBe(id);
    expect(strip().sentence).toMatch(/^Static stress: Step 1: solving\./);
    await lastRun();
    expect(state().check).toBeNull();
    expect(runMeshConvergence).not.toHaveBeenCalled();
    expect(activeStudyOf(workspace).id).not.toBe(id);
  });

  test("is over at once when its project or part goes, and the study is as it was", async () => {
    await unsettled();
    const { document } = state();
    workspace.answerCheck.abandon();
    workspace.runs.abandon();
    await settled();
    expect(state().check).toBeNull();
    expect(state().document).toBe(document);
    expect(sessionFor(workspace)!.outdatedBy).toBeNull();
  });

  test("does not start over text that cannot be used, or while something is missing", async () => {
    const close = workspace.edits.register({ commit: vi.fn(), problem: "The force is not a number." });
    await workspace.answerCheck.start();
    expect(solver.calls).toHaveLength(0);
    close();
    workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
    await workspace.answerCheck.start();
    expect(state().messages.status).toMatch(/^Missing before it can run:/);
    expect(state().check).toBeNull();
    expect(solver.calls).toHaveLength(0);
  });
});

test("nothing is undone, and no other run starts, while a check goes on", async () => {
  workspace.documents.setGoal({ safetyFactor: 3 });
  expect(workspace.select.canUndo(state())).toBe(true);
  workspace.store.update((current) => ({ ...current, check: { studyId: activeStudyOf(workspace).id, number: 1, step: { id: "compare", caseId: CASE } } }));
  expect([workspace.select.canUndo(state()), workspace.select.canRun(state())]).toEqual([false, false]);
  workspace.documents.undo();
  expect(activeStudyOf(workspace)).toMatchObject({ goal: { safetyFactor: 3 } });
});
