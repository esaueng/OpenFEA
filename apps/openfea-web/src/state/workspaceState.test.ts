import { describe, expect, test } from "vitest";
import { commitProject, replaceStudy } from "./projectDocument";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { projectRecordOf } from "./projectRecord";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, dynamicResults, logOf, runtimeFor, sampleWorkspace, sessionFor, staticResults } from "./testSupport";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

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
  const documents = createDocumentActions(runtime);
  return { ...runtime, documents, entries: createEntryActions(runtime, documents) };
}

describe("results stay when the study changes", () => {
  test("every edit that reaches the solver marks them outdated and keeps them", async () => {
    // Solver settings and an assigned custom material used to delete the
    // results; every other edit kept them.
    const edits: Array<(documents: Awaited<ReturnType<typeof solvedRuntime>>["documents"], runtime: Awaited<ReturnType<typeof solvedRuntime>>) => void> = [
      (_documents, runtime) => runtime.entries.setQuantity({ kind: "load", id: activeStudyOf(runtime).loads[0]!.id }, "value", 250),
      (_documents, runtime) => runtime.entries.remove({ kind: "support", id: activeStudyOf(runtime).constraints[0]!.id }),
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

  describe("a support or load that was just made", () => {
    async function placing(activeStep: "supports" | "loads", faces: Partial<WorkspaceState["selection"]> = { primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] }) {
      const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep }, selection: faces }));
      return { ...runtime, entries: createEntryActions(runtime, createDocumentActions(runtime)), documents: createDocumentActions(runtime), state: () => runtime.store.getState(), study: () => activeStudyOf(runtime) };
    }

    test("has all the picked faces, and leaves none picked once its form is left", async () => {
      const { entries, state, study } = await placing("supports");
      entries.add("fixed");
      const support = study().constraints.at(-1)!;
      expect(support.selectionRefs).toEqual(["selection-base-face"]);
      expect(state().selection).toMatchObject({ primaryFaceId: "face-web-front", extraRefs: ["selection-base-face"] });
      entries.escape({ kind: "support", id: support.id });
      expect(state().selection).toMatchObject({ primaryFaceId: null, extraRefs: [] });
    });

    test.each(["bearing_load", "pressure"] as const)("keeps its faces to itself when a %s is asked for after it", async (type) => {
      const { entries, state, study } = await placing("loads");
      entries.add("force");
      const { length } = study().loads;
      entries.add(type);
      // The next load waits for a face of its own.
      expect(study().loads).toHaveLength(length);
      expect(state().drafts.nextType).toBe(type);
      expect(state().navigation.openEntry).toBeNull();
      expect(state().selection).toMatchObject({ primaryFaceId: null, extraRefs: [] });
    });
  });

  describe("the type asked for next", () => {
    async function asked() {
      const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
      const documents = createDocumentActions(runtime);
      createEntryActions(runtime, documents).add("remote_force");
      return { ...runtime, documents, next: () => runtime.store.getState().drafts.nextType };
    }

    test("ends with its section, and is not opened with the project the next time", async () => {
      const { store, next } = await asked();
      expect(next()).toBe("remote_force");
      expect(JSON.stringify(projectRecordOf(store.getState())!.ui)).not.toContain("remote_force");
      store.update((state) => patchSlice(state, "navigation", { activeStep: "mesh" }));
      store.update((state) => patchSlice(state, "navigation", { activeStep: "loads" }));
      expect(next()).toBeNull();
    });

    test("is gone in another study too", async () => {
      const { store, documents, next } = await asked();
      documents.duplicateStudy(activeStudyOf({ store }).id);
      expect(store.getState().navigation.activeStep).toBe("loads");
      expect(next()).toBeNull();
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
    createEntryActions(runtime, documents).remove({ kind: "support", id: activeStudyOf(runtime).constraints[0]!.id });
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
