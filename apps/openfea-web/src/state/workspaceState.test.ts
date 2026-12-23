import { describe, expect, test } from "vitest";
import { commitProject, replaceStudy } from "./projectDocument";
import { createDocumentActions } from "./documentActions";
import { projectRecordOf } from "./projectRecord";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, dynamicResults, logOf, runtimeFor, sampleWorkspace, sessionFor, staticResults } from "./testSupport";
import { NEW_LOAD, patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

/** The workspace with a finished run of the open study. */
function solved(state: WorkspaceState, bundle = staticResults("run-1")): WorkspaceState {
  const { project, displayModel } = state.document;
  const study = studyOf(state)!;
  const signature = runInputsSignature(project!, study, displayModel);
  return {
    ...state,
    navigation: { homeRequested: false, activeStep: "results", openEntry: null },
    results: resultSessionReducer(state.results, { type: "completed", studyId: study.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 900 })
  };
}

async function solvedRuntime() {
  const runtime = runtimeFor(await sampleWorkspace());
  runtime.store.update((state) => solved(state));
  return { ...runtime, documents: createDocumentActions(runtime) };
}

describe("results stay when the study changes", () => {
  test("every edit that reaches the solver marks them outdated and keeps them", async () => {
    // Solver settings and an assigned custom material used to delete the
    // results; every other edit kept them.
    const edits: Array<(documents: Awaited<ReturnType<typeof solvedRuntime>>["documents"], runtime: Awaited<ReturnType<typeof solvedRuntime>>) => void> = [
      (documents, runtime) => documents.updateLoad({ ...activeStudyOf(runtime).loads[0]!, parameters: { ...activeStudyOf(runtime).loads[0]!.parameters, value: 250 } }),
      (documents, runtime) => documents.removeSupport(activeStudyOf(runtime).constraints[0]!.id),
      (documents) => documents.assignMaterial("mat-steel"),
      (documents) => documents.updateSolverSettings({ smallDisplacement: false } as never),
      (documents) => documents.setMeshSizing({ preset: "medium", targetSizeMm: 4 }),
      (documents) => documents.setMeshLocalSizing([])
    ];
    for (const edit of edits) {
      const runtime = await solvedRuntime();
      const { data } = sessionFor(runtime)!;
      edit(runtime.documents, runtime);
      expect(sessionFor(runtime)).toMatchObject({ outdatedBy: expect.any(String) });
      expect(sessionFor(runtime)?.data).toBe(data);
      expect(logOf(runtime)).toContain("Results are now outdated: the study changed since the last run.");
    }
  });

  test("editing the custom material a study uses outdates its results; editing another one does not", async () => {
    const runtime = runtimeFor(await sampleWorkspace());
    const documents = createDocumentActions(runtime);
    const material = (id: string, youngsModulus: number) => ({ id, name: id, category: "metal", youngsModulus, poissonRatio: 0.33, density: 2700, yieldStrength: 276e6 }) as never;
    documents.saveCustomMaterial(material("custom-1", 70e9));
    documents.saveCustomMaterial(material("custom-2", 70e9));
    documents.assignMaterial("custom-1");
    runtime.store.update((state) => solved(state));
    documents.saveCustomMaterial(material("custom-2", 50e9));
    expect(sessionFor(runtime)?.outdatedBy).toBeNull();
    documents.saveCustomMaterial(material("custom-1", 71e9));
    expect(sessionFor(runtime)).toMatchObject({ outdatedBy: "Custom material custom-1 updated." });
    expect(sessionFor(runtime)?.data).not.toBeNull();
  });

  test("undo of an edit made after the run makes the results current again; redo outdates them again", async () => {
    const runtime = await solvedRuntime();
    runtime.documents.assignMaterial("mat-steel");
    expect(sessionFor(runtime)?.outdatedBy).toBe("Steel assigned to Bracket body.");
    runtime.documents.undo();
    expect(sessionFor(runtime)?.outdatedBy).toBeNull();
    runtime.documents.redo();
    expect(sessionFor(runtime)?.outdatedBy).toBe("Redid: Assign material.");
  });

  test("undo of an edit made before the run outdates the results and keeps them", async () => {
    const runtime = runtimeFor(await sampleWorkspace());
    const documents = createDocumentActions(runtime);
    documents.assignMaterial("mat-steel");
    runtime.store.update((state) => solved(state));
    documents.undo();
    expect(sessionFor(runtime)?.outdatedBy).toBe("Undid: Assign material.");
    expect(sessionFor(runtime)?.data).not.toBeNull();
  });

  test("renaming the project, the study or the units leaves them current", async () => {
    const runtime = await solvedRuntime();
    runtime.documents.renameProject("Other");
    runtime.documents.renameStudy(activeStudyOf(runtime).id, "Other study");
    runtime.documents.setUnitSystem("US");
    expect(sessionFor(runtime)?.outdatedBy).toBeNull();
  });
});

describe("what holds between the parts of the workspace", () => {
  test("another study brings back its own results and drops the picks and the playback position", async () => {
    const runtime = await solvedRuntime();
    const { store, documents } = runtime;
    const first = activeStudyOf(runtime).id;
    store.update((state) => patchSlice(patchSlice(state, "selection", { primaryFaceId: "face-load-top" }), "playback", { frameIndex: 3 }));
    documents.duplicateStudy(first);
    expect(sessionFor(runtime)).toBeUndefined();
    expect(store.getState().selection.primaryFaceId).toBeNull();
    expect(store.getState().playback.frameIndex).toBe(0);
    documents.activateStudy(first);
    expect(sessionFor(runtime)?.data?.summary).toMatchObject({ maxStress: 3 });
  });

  test("probes do not outlive the surface mesh they point into; how results are shown does", async () => {
    const runtime = await solvedRuntime();
    const { store } = runtime;
    store.update((state) => patchSlice(state, "viewer", { probes: [{ id: "p1" }] as never, resultMode: "displacement", showDeformed: true }));
    store.update((state) => ({ ...state, messages: { ...state.messages, status: "still here" } }));
    expect(store.getState().viewer.probes).toHaveLength(1);
    store.update((state) => solved(state, { ...staticResults("run-2"), surfaceMesh: { ...staticResults("run-2").surfaceMesh!, nodes: [[0, 0, 0], [2, 0, 0], [0, 2, 0], [1, 1, 0]] } }));
    expect(store.getState().viewer).toMatchObject({ probes: [], resultMode: "displacement", showDeformed: true });
  });

  test("a result measure the new results do not have falls back to stress", async () => {
    const runtime = await solvedRuntime();
    runtime.store.update((state) => patchSlice(state, "viewer", { resultMode: "temperature" }));
    runtime.store.update((state) => solved(state, staticResults("run-2")));
    expect(runtime.store.getState().viewer.resultMode).toBe("stress");
  });

  test("leaving the Results step stops playback", async () => {
    const runtime = runtimeFor(solved(await sampleWorkspace("dynamic_structural"), dynamicResults("run-1")));
    runtime.store.update((state) => patchSlice(state, "playback", { playing: true }));
    runtime.store.update((state) => patchSlice(state, "navigation", { activeStep: "loads" }));
    expect(runtime.store.getState().playback.playing).toBe(false);
  });

  test("an added entry spends the list of additional faces", async () => {
    const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "supports" } }));
    runtime.store.update((state) => patchSlice(state, "selection", { primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] }));
    createDocumentActions(runtime).addSupport("selection-web-face", undefined, { selectionRefs: ["selection-base-face"] });
    expect(activeStudyOf(runtime).constraints.at(-1)?.selectionRefs).toEqual(["selection-base-face"]);
    expect(runtime.store.getState().selection).toMatchObject({ primaryFaceId: "face-web-front", extraRefs: [] });
  });

  test.each([["bearing_load", ["selection-base-face"]], ["force", []]] as const)("after a %s was added the other faces of its hole stay picked: %j", async (loadType, extraRefs) => {
    const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
    const documents = createDocumentActions(runtime);
    runtime.store.update((state) => patchSlice(patchSlice(state, "drafts", { loadType }), "selection", { primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] }));
    documents.addLoad(loadType, 500, "selection-web-face", "-Z", { selectionRefs: ["selection-base-face"] });
    expect(activeStudyOf(runtime).loads.at(-1)?.selectionRefs).toEqual(["selection-base-face"]);
    expect(runtime.store.getState().selection.extraRefs).toEqual(extraRefs);
    runtime.store.update((state) => patchSlice(state, "navigation", { activeStep: "supports" }));
    expect(runtime.store.getState().selection.extraRefs).toEqual([]);
  });

  test.each<[string, Partial<WorkspaceState["drafts"]>[]]>([
    ["at once", [{ loadType: "force" }]],
    ["after another value was typed for one more", [{ loadValue: 700 }, { loadType: "force" }]],
    ["by a command", [{ ...NEW_LOAD, loadType: "pressure", loadValue: 100 }]]
  ])("the rest of a hole that has its bearing load is not taken over by a load of another type, chosen %s", async (_name, changes) => {
    const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" }, drafts: { loadType: "bearing_load" } }));
    runtime.store.update((state) => patchSlice(state, "selection", { primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] }));
    createDocumentActions(runtime).addLoad("bearing_load", 500, "selection-web-face", "-Z", { selectionRefs: ["selection-base-face"] });
    for (const change of changes) {
      expect(runtime.store.getState().selection.extraRefs).toEqual(["selection-base-face"]);
      runtime.store.update((state) => patchSlice(state, "drafts", change));
    }
    expect(runtime.store.getState().selection).toMatchObject({ primaryFaceId: "face-web-front", extraRefs: [] });
  });

  test("faces ticked for a load stay ticked on the way through the list of types, past the bearing load", async () => {
    const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" }, selection: { primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] } }));
    for (const loadType of ["pressure", "bearing_load", "surface_traction"] as const) runtime.store.update((state) => patchSlice(state, "drafts", { loadType }));
    expect(runtime.store.getState().selection.extraRefs).toEqual(["selection-base-face"]);
  });

  describe("the settings of a load", () => {
    const remote = { loadType: "remote_force", loadValue: 2000, loadDirection: "+X" } as const;
    async function inLoads() {
      const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
      const { store } = runtime;
      const documents = createDocumentActions(runtime);
      return {
        store,
        documents,
        study: () => activeStudyOf(runtime),
        set: (draft: Partial<WorkspaceState["drafts"]>) => store.update((state) => patchSlice(state, "drafts", draft)),
        add: () => expect(documents.addLoad(remote.loadType, remote.loadValue, "selection-web-face", remote.loadDirection)).toBeTruthy(),
        open: (activeStep: "loads" | "mesh") => store.update((state) => patchSlice(state, "navigation", { activeStep })),
        stored: () => projectRecordOf(store.getState())!.ui
      };
    }

    test("stay in the form for one more load beside it, and are gone once the form is left", async () => {
      const { store, set, add, open, stored } = await inLoads();
      set(remote);
      add();
      expect(store.getState().drafts).toMatchObject(remote);
      // Nor does the project open with them the next time.
      expect(stored()).toMatchObject({ draftLoadType: "force", draftLoadValue: 500, draftLoadDirection: "-Z" });
      open("mesh");
      open("loads");
      expect(store.getState().drafts).toMatchObject(NEW_LOAD);
    });

    test("are gone in another study too", async () => {
      const { store, documents, study, set, add } = await inLoads();
      set(remote);
      add();
      documents.duplicateStudy(study().id);
      expect(store.getState().navigation.activeStep).toBe("loads");
      expect(store.getState().drafts).toMatchObject(NEW_LOAD);
    });

    test("are kept while the load was not added, also when the form was used for one before", async () => {
      const { store, set, add, open, stored } = await inLoads();
      set(remote);
      open("mesh");
      expect(store.getState().drafts).toMatchObject(remote);
      open("loads");
      add();
      set({ loadValue: 700 });
      open("mesh");
      expect(store.getState().drafts).toMatchObject({ ...remote, loadValue: 700 });
      expect(stored()).toMatchObject({ draftLoadType: "remote_force", draftLoadValue: 700 });
    });
  });

  test("a modal study opened from the Loads step shows Supports, because it has no loads", async () => {
    const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
    createDocumentActions(runtime).createStudyFromActive("modal_analysis");
    expect(runtime.store.getState().navigation.activeStep).toBe("supports");
  });
});

describe("messages", () => {
  test("the newest log entry comes first", async () => {
    const runtime = runtimeFor(await sampleWorkspace());
    const documents = createDocumentActions(runtime);
    documents.renameProject("One");
    documents.removeSupport(activeStudyOf(runtime).constraints[0]!.id);
    const { logs, status } = runtime.store.getState().messages;
    expect(logs[0]!.message).toBe(status);
    expect(logs[0]!.at).toBeGreaterThanOrEqual(logs[1]!.at);
  });
});

describe("history", () => {
  test("the undo list is limited, and a new edit clears redo", async () => {
    const runtime = runtimeFor(await sampleWorkspace());
    const documents = createDocumentActions(runtime);
    for (let index = 0; index < 40; index += 1) documents.renameProject(`Name ${index}`);
    expect(runtime.store.getState().document.undo).toHaveLength(30);
    documents.undo();
    expect(runtime.store.getState().document.project?.name).toBe("Name 38");
    expect(runtime.select.canRedo(runtime.store.getState())).toBe(true);
    documents.renameProject("Another");
    expect(runtime.select.canRedo(runtime.store.getState())).toBe(false);
  });

  test("history shares unchanged parts instead of copying them", async () => {
    const { document } = await sampleWorkspace();
    const study = document.project!.studies[0]!;
    const next = commitProject(document, { label: "Edit" }, replaceStudy(document.project!, { ...study, name: "x" }));
    expect(next.undo[0]?.project.geometryFiles).toBe(next.project?.geometryFiles);
  });
});
