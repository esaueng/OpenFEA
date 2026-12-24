import type { Study } from "@openfea/schema";
import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { createMeshController, MESH_INPUTS_CHANGED_MESSAGE } from "./meshController";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, settled, withGeneratedMesh } from "./testSupport";
import { patchSlice } from "./workspaceState";

async function workspace() {
  const runtime = runtimeFor(await sampleWorkspace());
  const requests: Array<{ study: Study; finish: (nodes?: number) => Promise<void>; fail: (error: Error) => Promise<void> }> = [];
  const services = {
    generateMesh: vi.fn((_id: string, _preset: string, study: Study) => new Promise((resolve, reject) => {
      requests.push({
        study,
        finish: async (nodes = 4242) => { resolve({ study: withGeneratedMesh(study, nodes), message: "Mesh generated." }); await settled(); },
        fail: async (error) => { reject(error); await settled(); }
      });
    })),
    cancelMeshing: vi.fn(),
    runMeshConvergence: vi.fn()
  };
  const documents = createDocumentActions(runtime);
  return { ...runtime, services, requests, documents, entries: createEntryActions(runtime, documents), meshes: createMeshController(runtime, services as never) };
}

describe("meshing", () => {
  test("a finished mesh is not an edit: undo goes back past it, and drops it only with the size it was made for", async () => {
    const { store, meshes, requests, documents } = await workspace();
    documents.setMeshSizing({ preset: "medium", targetSizeMm: 9 });
    documents.renameProject("Other");
    void meshes.generate();
    expect(store.getState().mesh.active?.progress.phase).toBe("load");
    await requests[0]!.finish();
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).toBe(4242);
    expect(store.getState().mesh.active).toBeNull();
    // It stays where the user is, so the mesh can be looked at.
    expect(store.getState().navigation.activeStep).toBe("model");
    documents.undo();
    expect(store.getState().messages.status).toBe("Undid: Rename project.");
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).toBe(4242);
    documents.undo();
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).toBe(557);
  });

  test("edits made while it was built stay", async () => {
    // The mesher's copy of the study used to replace the whole study.
    const { store, meshes, requests, entries } = await workspace();
    void meshes.generate();
    entries.setQuantity({ kind: "load", id: activeStudyOf({ store }).loads[0]!.id }, "value", 42);
    await requests[0]!.finish();
    expect(activeStudyOf({ store }).loads[0]?.parameters.value).toBe(42);
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).toBe(4242);
  });

  test("a mesh of inputs that changed meanwhile is not used, and that is said", async () => {
    const { store, select, meshes, requests, documents } = await workspace();
    void meshes.generate();
    documents.setMeshLocalSizing([{ id: "ls-1", size: 0.5 }] as never);
    await requests[0]!.finish();
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).not.toBe(4242);
    expect(select.meshError(store.getState())).toBe(MESH_INPUTS_CHANGED_MESSAGE);
  });

  test("the preset and the typed size of the study decide the mesh", async () => {
    const { store, select, meshes, requests, documents, services } = await workspace();
    documents.setMeshSizing({ preset: "fine", targetSizeMm: 4 });
    void meshes.generate();
    expect(services.generateMesh.mock.calls[0]?.slice(1, 3)).toEqual(["fine", expect.objectContaining({ meshSettings: { preset: "fine", targetSizeMm: 4, status: "not_started" } })]);
    documents.setMeshSizing({ preset: "fine", targetSizeMm: 5 });
    await requests[0]!.finish();
    expect(select.meshError(store.getState())).toBe(MESH_INPUTS_CHANGED_MESSAGE);
    expect(activeStudyOf({ store }).meshSettings).toEqual({ preset: "fine", targetSizeMm: 5, status: "not_started" });
  });

  test("the mesh goes to the study it was made for, whichever is open", async () => {
    const { store, meshes, requests, documents } = await workspace();
    const first = activeStudyOf({ store }).id;
    void meshes.generate();
    documents.duplicateStudy(first);
    await requests[0]!.finish();
    const [original, copy] = store.getState().document.project!.studies;
    expect([original?.meshSettings.summary?.nodes, copy?.meshSettings.summary?.nodes]).toEqual([4242, 557]);
    expect(activeStudyOf({ store }).id).toBe(copy?.id);
  });

  test("an incomplete setup is named before the mesher starts, and is no failure of the mesh", async () => {
    const { store, select, meshes, entries, services } = await workspace();
    entries.remove({ kind: "support", id: activeStudyOf({ store }).constraints[0]!.id });
    await meshes.generate();
    expect(services.generateMesh).not.toHaveBeenCalled();
    expect(select.meshObstacle(store.getState())).toBe("Missing before it can be meshed: hold the part.");
    expect(store.getState().messages.news?.message).toBe("Missing before it can be meshed: hold the part.");
    expect(select.meshError(store.getState())).toBeNull();
    expect(select.strip(store.getState())).toMatchObject({ sign: "question" });
  });

  test("a failure is shown; a cancelled mesh is not a failure", async () => {
    const { store, select, meshes, requests } = await workspace();
    void meshes.generate();
    await requests[0]!.fail(new Error("Gmsh could not mesh face 3."));
    expect(select.meshError(store.getState())).toBe("Gmsh could not mesh face 3.");
    void meshes.generate();
    expect(select.meshError(store.getState())).toBeNull();
    await requests[1]!.fail(Object.assign(new Error("Mesh generation stopped."), { name: "AbortError" }));
    expect(select.meshError(store.getState())).toBeNull();
    expect(logOf({ store })[0]).toBe("Mesh generation stopped.");
  });
});

test("a size still open in its field is stored before the mesher or the convergence check starts", async () => {
  const { store, edits, meshes, requests, documents, services } = await workspace();
  const open = (targetSizeMm: number, problem: string | null) => edits.register({ commit: () => documents.setMeshSizing({ preset: "medium", targetSizeMm }), problem });
  const close = open(-1, "Element size: Enter a size above zero.");
  void meshes.generate();
  void meshes.runConvergence("default");
  expect(services.generateMesh).not.toHaveBeenCalled();
  expect(services.runMeshConvergence).not.toHaveBeenCalled();
  expect(store.getState().messages.status).toBe("Correct what is typed first. Element size: Enter a size above zero.");
  close();
  const closeValid = open(6, null);
  void meshes.generate();
  closeValid();
  expect(requests[0]!.study.meshSettings.targetSizeMm).toBe(6);
  await requests[0]!.finish();
  services.runMeshConvergence.mockReturnValue(new Promise(() => {}));
  open(5, null);
  void meshes.runConvergence("default");
  expect((services.runMeshConvergence.mock.calls[0]![0] as Study).meshSettings.targetSizeMm).toBe(5);
});

describe("mesh convergence", () => {
  const record = (studyId: string) => ({ id: "c1", studyId, classification: "apparent_convergence", rungs: [] });

  test("its record is attached without an undo step", async () => {
    const { store, meshes, services } = await workspace();
    services.runMeshConvergence.mockResolvedValue(record(activeStudyOf({ store }).id));
    await meshes.runConvergence("case-default", {} as never);
    expect(store.getState().document.project?.convergenceRecords).toHaveLength(1);
    expect(store.getState().document.undo).toHaveLength(0);
    expect(store.getState().mesh.convergence).toBeNull();
  });

  test("the record of a study edited meanwhile is not attached", async () => {
    const { store, meshes, services, entries } = await workspace();
    services.runMeshConvergence.mockImplementation(async (study: Study) => {
      entries.remove({ kind: "load", id: study.loads[0]!.id });
      return record(study.id);
    });
    await meshes.runConvergence("case-default", {} as never);
    expect(store.getState().document.project?.convergenceRecords ?? []).toHaveLength(0);
    expect(logOf({ store })[0]).toContain("is not stored, because the study changed while it ran");
  });

  test("a check that fails says so over the view until the next one starts", async () => {
    const { store, meshes, services, select } = await workspace();
    services.runMeshConvergence.mockRejectedValueOnce(new Error("The fine mesh has no volume."));
    await meshes.runConvergence("case-default", {} as never);
    expect(select.notice(store.getState())).toMatchObject({ tone: "error", title: "The mesh check failed for Static stress", message: "The fine mesh has no volume." });
    services.runMeshConvergence.mockReturnValue(new Promise(() => {}));
    void meshes.runConvergence("case-default", {} as never);
    expect(select.notice(store.getState())).toBeNull();
  });

  test("it does not start while a simulation runs", async () => {
    const { store, meshes, services } = await workspace();
    store.update((state) => patchSlice(state, "run", { active: { studyId: activeStudyOf({ store }).id, runId: "run-1" } }));
    await meshes.runConvergence("case-default", {} as never);
    expect(services.runMeshConvergence).not.toHaveBeenCalled();
  });
});
