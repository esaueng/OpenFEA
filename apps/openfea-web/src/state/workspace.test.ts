// @vitest-environment happy-dom
import type { DisplayModel, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AUTOSAVE_STORAGE_KEY, readWorkspacePointer } from "../autosaveStorage";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "../bracketGeometryMigration";
import { sampleOptionFor } from "../components/sampleOptions";
import { createLocalSampleProject } from "../localProjectFactory";
import { deleteLocalRunResults, loadLocalRunResults, saveLocalRunResults } from "../lib/localResultsStore";
import { createProjectShelf, projectJournalKey } from "../lib/projectShelf";
import { keptRuns, saveRunCopy } from "../lib/runCopyStore";
import { buildLocalProjectFile, type LocalProjectFile, type LocalResultBundle } from "../projectFile";
import type { RunCopy } from "../runCopy";
import { createRunRecord, withRunRecord } from "../runHistory";
import { createProjectStorage } from "./projectStorage";
import { defaultWorkspaceServices } from "./services";
import { projectFileBlob } from "./projectActions";
import { activeStudyOf, computedResults, fakeSolver, legacyAutosave, limitStorage, logOf, sampleProject, sessionFor, staticResults, withGeneratedMesh } from "./testSupport";
import { resultSessionReducer } from "./resultSession";
import { createWorkspace, type Workspace, type WorkspaceOptions } from "./workspace";

const sample = await sampleProject();
const running: Array<{ workspace: Workspace; stop: () => void }> = [];

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(async () => {
  await closePage();
  vi.unstubAllGlobals();
});

async function closePage() {
  for (const { workspace, stop } of running.splice(0)) {
    stop();
    await workspace.persistence.flush();
  }
}

const shelf = createProjectShelf();

function start(options: WorkspaceOptions = {}) {
  const saved: Array<{ name: string; blob: Blob }> = [];
  const solver = fakeSolver();
  const workspace = createWorkspace({
    ...options,
    services: {
      ...solver.services,
      generateMesh: (async (_id: string, _preset: string, study: Study) => ({ study: withGeneratedMesh(study), message: "Mesh generated." })) as never,
      // Like the real solver, a finished run is stored before it is reported.
      getResults: async (runId) => (await loadLocalRunResults<LocalResultBundle>(runId)) ?? Promise.reject(new Error("The results are not stored.")),
      prepareBlobSaveToDisk: async (name) => ({ save: async (blob) => { saved.push({ name, blob }); return "saved"; } }),
      ...options.services
    }
  });
  running.push({ workspace, stop: workspace.start() });
  return { workspace, solver, saved };
}

/** A new project from a part, as the start page makes one. */
const create = ({ projects }: Workspace) => projects.create(new File(["solid a\nendsolid a"], "New part.stl"), ["static_stress"]);

/** What a reload of the page does. */
async function reload(options: WorkspaceOptions = {}) {
  const opened = await (options.storage ?? createProjectStorage()).openLast();
  await closePage();
  return start({ ...options, opened });
}

async function solve(workspace: Workspace, solver: ReturnType<typeof fakeSolver>, maxStress = 3) {
  if (!activeStudyOf(workspace).meshSettings.summary?.source) await workspace.meshes.generate();
  await workspace.runs.start();
  const runId = `run-local-${solver.calls.length}`;
  await saveLocalRunResults(runId, staticResults(runId, maxStress));
  await solver.emit({ type: "complete", elapsedMs: 1200 });
  await vi.waitFor(() => expect(sessionFor(workspace)?.data?.summary).toMatchObject({ maxStress }));
}

/** Solves once more with results a finite element solve computed, and waits for the light copy of the run. */
async function solveAndKeep(workspace: Workspace, solver: ReturnType<typeof fakeSolver>, maxStress = 3): Promise<string> {
  if (!activeStudyOf(workspace).meshSettings.summary?.source) await workspace.meshes.generate();
  await workspace.runs.start();
  const runId = `run-local-${solver.calls.length}`;
  await saveLocalRunResults(runId, computedResults(runId, maxStress));
  await solver.emit({ type: "complete", elapsedMs: 1200 });
  await vi.waitFor(async () => expect(await pictured()).toContain(runId));
  return runId;
}

const pictured = async () => [...await keptRuns()].flatMap(([runId, { hasPicture }]) => (hasPicture ? runId : []));

/** Results that did not fit into the browser's storage. */
function notStored(runId: string): LocalResultBundle {
  const bundle = staticResults(runId);
  return { ...bundle, summary: { ...bundle.summary, diagnostics: [{ id: "local-results-persistence", severity: "warning", source: "local_job", message: "", suggestedActions: [] }] } as LocalResultBundle["summary"] };
}

/** The locks this page holds, by name. */
function heldLocks(): string[] {
  const held: string[] = [];
  vi.stubGlobal("navigator", { locks: { request: async (name: string, _options: object, work: () => Promise<void>) => {
    held.push(name);
    await work();
    held.splice(held.indexOf(name), 1);
  } } });
  return held;
}

const names = async () => (await shelf.list()).map((entry) => entry.name);
const project = (workspace: Workspace) => workspace.store.getState().document.project!;

describe("light copies of runs", () => {
  test("stay with the project that lists them and go with it", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    const runIds = [await solveAndKeep(workspace, solver, 3), await solveAndKeep(workspace, solver, 5)];
    await workspace.persistence.flush();
    const [entry] = await shelf.list();
    expect(entry).toMatchObject({ runIds, resultKeys: [runIds[1]] });
    expect(await pictured()).toEqual(runIds);
    await workspace.library.remove(entry!.id);
    expect((await keptRuns()).size).toBe(0);
  });

  test("stay while undo can bring their study back", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    const runId = await solveAndKeep(workspace, solver);
    const { id } = activeStudyOf(workspace);
    workspace.documents.duplicateStudy(id);
    workspace.documents.deleteStudy(id);
    expect(project(workspace).runHistory).toEqual([]);
    await workspace.persistence.flush();
    expect((await shelf.list())[0]!.runIds).toEqual([runId]);
    workspace.documents.undo();
    expect(project(workspace).runHistory!.map((record) => record.runId)).toEqual([runId]);
  });

  test("are neither in a project file nor asked for by one", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solveAndKeep(workspace, solver, 3);
    await solveAndKeep(workspace, solver, 5);
    const { blob } = projectFileBlob(buildLocalProjectFile(project(workspace), workspace.store.getState().document.displayModel!));
    const file = JSON.parse(await blob.text()) as LocalProjectFile;
    expect(file.project.runHistory!.map(({ runId }) => runId)).toEqual(["run-local-1", "run-local-2"]);
    // An entry of the history has the digest of the setup too. The rest of the file has none.
    expect(JSON.stringify({ ...file, project: { ...file.project, runHistory: [] } })).not.toContain("setupFingerprint");
    await workspace.library.remove(workspace.persistence.openProjectId()!);

    await workspace.projects.openFile(new File([await blob.text()], "shared.json"));
    await workspace.persistence.flush();
    expect((await shelf.list())[0]!.runIds).toEqual([]);
  });
});

describe("reloading the page", () => {
  test("brings back every study with its own results, and which one was open", async () => {
    // Only one study's results used to be kept, and only for the first study.
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver, 3);
    const first = activeStudyOf(workspace).id;
    workspace.documents.duplicateStudy(first);
    await solve(workspace, solver, 5);
    const second = activeStudyOf(workspace).id;
    await workspace.persistence.flush();

    const { workspace: reloaded } = await reload();
    expect(activeStudyOf(reloaded).id).toBe(second);
    expect(reloaded.store.getState().navigation.activeStep).toBe("results");
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 5 }));
    expect(sessionFor(reloaded, first)).toMatchObject({ runId: "run-local-1", data: null, outdatedBy: null });
    reloaded.documents.activateStudy(first);
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 3 }));
  });

  test("keeps results outdated that were outdated, and undo brings them up to date", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver);
    workspace.documents.assignMaterial("mat-steel");
    await workspace.persistence.flush();
    const { workspace: reloaded } = await reload();
    expect(sessionFor(reloaded)?.outdatedBy).toBe("Steel assigned to Bracket body.");
    reloaded.documents.undo();
    expect(sessionFor(reloaded)?.outdatedBy).toBeNull();
  });

  test("keeps an edit made just before the page closed", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    workspace.documents.renameProject("Last second");
    window.dispatchEvent(new Event("pagehide"));
    // The page is gone before IndexedDB is written.
    const { projectId } = readWorkspacePointer()!;
    expect(localStorage.getItem(projectJournalKey(projectId!))).toContain("Last second");
    const { workspace: reloaded } = await reload();
    expect(project(reloaded).name).toBe("Last second");
  });

  test("keeps what was typed in an editor that was open", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const load = activeStudyOf(workspace).loads[0]!;
    workspace.edits.register({ commit: () => void workspace.entries.setQuantity({ kind: "load", id: load.id }, "value", 750) });
    window.dispatchEvent(new Event("pagehide"));
    const { workspace: reloaded } = await reload();
    expect(activeStudyOf(reloaded).loads[0]!.parameters.value).toBe(750);
  });

  test("moves the project of an earlier version into the library, results included", async () => {
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, legacyAutosave(sample.project, sample.displayModel, { results: staticResults("run-old", 7) }));
    const { workspace } = await reload();
    expect(sessionFor(workspace)?.data?.summary).toMatchObject({ maxStress: 7 });
    await vi.waitFor(async () => {
      await workspace.persistence.flush();
      expect(localStorage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
    }, { timeout: 3000 });
    expect(await names()).toEqual([sample.project.name]);
    const { workspace: reloaded } = await reload();
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 7 }));
  });
});

describe("the project of an earlier version whose results cannot be stored", () => {
  /** A reload in which the browser has no room for results. */
  const reloadWithoutRoom = () => reload({
    storage: createProjectStorage({ results: { save: async () => { throw new Error("Browser storage is full."); }, load: loadLocalRunResults } }),
    recovery: { requestPersistentStorage: async () => false }
  });

  /** It is in the library, and a project opened since is the one that opens after a reload. */
  async function leftForNewer() {
    const { workspace } = await reloadWithoutRoom();
    const id = workspace.persistence.openProjectId()!;
    await create(workspace);
    workspace.projects.confirmPending();
    await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
    workspace.documents.renameProject("Newer");
    await workspace.persistence.flush();
    return { id, workspace };
  }

  /** Makes the project a copy of its own, as an edit in a second tab does. */
  async function copyOf(id: string) {
    const storage = createProjectStorage();
    const [first, second] = [(await storage.open(id))!, (await storage.open(id))!];
    const edited = (name: string) => ({ ...first.record, project: { ...first.record.project, name } });
    await storage.save(first.slot, edited("First"), false);
    await storage.save(second.slot, edited("Second"), false);
    return second.slot.id;
  }

  beforeEach(() => {
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, legacyAutosave(sample.project, sample.displayModel, { results: staticResults("run-old", 7) }));
  });

  test("still has them when it is opened from the list, and so has a copy of it", async () => {
    // They were said to be gone, although they were still in the old place.
    const { id } = await leftForNewer();
    const copyId = await copyOf(id);
    const { workspace } = await reloadWithoutRoom();
    expect(project(workspace).name).toBe("Newer");
    for (const [stored, name] of [[id, "First"], [copyId, "Second"]] as const) {
      await workspace.projects.openStored(stored);
      if (workspace.store.getState().imports.pendingReplacement) workspace.projects.confirmPending();
      await vi.waitFor(() => expect(project(workspace).name).toBe(name));
      expect(sessionFor(workspace)?.data?.summary).toMatchObject({ maxStress: 7 });
    }
  });

  test("stores them once there is room, without an edit", async () => {
    const { id } = await leftForNewer();
    const { workspace } = await reload();
    await workspace.projects.openStored(id);
    await vi.waitFor(async () => {
      await workspace.persistence.flush();
      expect(localStorage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
    }, { timeout: 3000 });
    const { workspace: reloaded } = await reload();
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 7 }));
  });

  test("does not come back after it was deleted", async () => {
    const { id, workspace } = await leftForNewer();
    await workspace.library.remove(id);
    const { workspace: reloaded } = await reload();
    expect(project(reloaded).name).toBe("Newer");
    expect(await names()).toEqual(["Newer"]);
  });

  test("leaves them to its copy when it is deleted", async () => {
    const { id, workspace } = await leftForNewer();
    const copyId = await copyOf(id);
    await workspace.library.remove(id);
    await workspace.projects.openStored(copyId);
    expect(sessionFor(workspace)?.data?.summary).toMatchObject({ maxStress: 7 });
  });
});

describe("opening another project", () => {
  test("leaves the open one in the library, where it opens again as it was", async () => {
    // Loading a sample or opening a file used to replace the only copy.
    const { workspace } = start();
    await create(workspace);
    workspace.documents.renameProject("My part");
    const id = workspace.persistence.openProjectId()!;
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    expect(await names()).toEqual(expect.arrayContaining(["My part", project(workspace).name]));
    await workspace.projects.openStored(id);
    expect(project(workspace).name).toBe("My part");
    expect(workspace.select.canUndo(workspace.store.getState())).toBe(true);
  });

  test("a sample opens with the load it was tried with, a static one ready to pull it further", async () => {
    const { workspace } = start();
    const opened = () => {
      const { document, navigation } = workspace.store.getState();
      return { loads: document.project!.studies[0]!.loads.map(({ parameters }) => parameters.value), open: navigation.openEntry?.kind };
    };
    await workspace.projects.loadSample("cantilever", "static_stress", 1_500);
    expect(opened()).toEqual({ loads: [1_500], open: "load" });
    await workspace.projects.loadSample("column", "linear_buckling", 5_000);
    expect(opened()).toEqual({ loads: [5_000], open: undefined });
    await workspace.projects.loadSample("cantilever", "static_stress");
    expect(opened()).toEqual({ loads: [500], open: undefined });
  });

  test("samples nobody changed do not pile up, and a part of one's own is kept", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    expect(await names()).toHaveLength(1);
    await workspace.projects.loadSample("plate", "static_stress");
    await create(workspace);
    await workspace.persistence.flush();
    expect(await names()).toEqual(["New part"]);
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    expect((await names()).sort()).toEqual(["Beam Demo", "New part"]);
  });

  test("a sample is meshed before its first run, and is still one that nobody changed", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    await vi.waitFor(() => expect(activeStudyOf(workspace).meshSettings.summary?.source).toBe("core_solver"));
    expect(workspace.select.canUndo(workspace.store.getState())).toBe(false);
    expect(await workspace.persistence.unsavedWork()).toBeNull();
    const { workspace: again } = await reload();
    expect(activeStudyOf(again).meshSettings.summary?.source).toBe("core_solver");
    await create(again);
    await again.persistence.flush();
    expect(await names()).toEqual(["New part"]);
    // What somebody changed first stays theirs.
    await again.projects.loadSample();
    again.documents.renameProject("Mine");
    await vi.waitFor(() => expect(activeStudyOf(again).meshSettings.summary?.source).toBe("core_solver"));
    await create(again);
    await again.persistence.flush();
    expect(await names()).toContain("Mine");
  });

  test("a sample whose page closes before its mesh is saved is still one that nobody changed", async () => {
    let finish = () => undefined as void;
    const generateMesh = async (_id: string, _preset: string, study: Study) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return { study: withGeneratedMesh(study), message: "" };
    };
    const { workspace } = start({ services: { generateMesh: generateMesh as never } });
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    finish();
    await vi.waitFor(() => expect(activeStudyOf(workspace).meshSettings.summary?.source).toBe("core_solver"));
    window.dispatchEvent(new Event("pagehide"));
    const { workspace: again } = start({ opened: await createProjectStorage().openLast() });
    expect(activeStudyOf(again).meshSettings.summary?.source).toBe("core_solver");
    await create(again);
    await again.persistence.flush();
    expect(await names()).toEqual(["New part"]);
  });

  test("only a sample whose answer can follow a load is meshed before its first run", async () => {
    const generateMesh = vi.fn(() => new Promise(() => undefined));
    const { workspace } = start({ services: { generateMesh: generateMesh as never } });
    await workspace.projects.loadSample("bracket", "modal_analysis");
    // A plain bar is solved on a grid of its own.
    await workspace.projects.loadSample("cantilever", "static_stress");
    await create(workspace);
    expect(generateMesh).not.toHaveBeenCalled();
    await workspace.projects.loadSample("bracket", "static_stress");
    expect(generateMesh).toHaveBeenCalledTimes(1);
    expect(workspace.store.getState().mesh.ahead).not.toBeNull();
    await create(workspace);
    expect(workspace.store.getState().mesh.ahead).toBeNull();
  });

  test("the list says what the study that is open asks, and what its results say", async () => {
    const { workspace, solver } = start();
    const listed = async () => { await workspace.persistence.flush(); return (await shelf.list())[0]!.openStudy; };
    await workspace.projects.loadSample();
    expect(await listed()).toEqual({ type: "static_stress", answer: { word: "Not run yet", tone: "plain" } });
    await solve(workspace, solver);
    expect(await listed()).toMatchObject({ type: "static_stress", answer: { sentence: expect.stringContaining("Safety factor") } });
    workspace.documents.createStudy("modal_analysis");
    expect(await listed()).toEqual({ type: "modal_analysis", answer: { word: "Not run yet", tone: "plain" } });
  });

  test("the list gets the word of a result once the rule that judges it is there", async () => {
    const { workspace } = start();
    const listed = async () => { await workspace.persistence.flush(); return (await shelf.list())[0]!.openStudy; };
    await workspace.projects.loadSample("cantilever", "modal_analysis");
    const { id } = activeStudyOf(workspace);
    const summary = { analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ modeIndex: 1, frequencyHz: 80, eigenvalue: 1, scaledResidual: 1e-9, fieldId: "shape-1" }], provenance: computedResults("run").summary.provenance };
    const bundle = { ...computedResults("run"), summary } as unknown as LocalResultBundle;
    workspace.store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "run", bundle, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
    expect(await listed()).toEqual({ type: "modal_analysis", answer: undefined });
    await vi.waitFor(() => expect(workspace.store.getState().answerRule.judge).not.toBeNull());
    expect(await listed()).toMatchObject({ type: "modal_analysis", answer: { word: "Values", sentence: "Lowest natural frequency 80 Hz." } });
  });

  test("results that make no sense keep the project from being answered, not from being saved", async () => {
    // It was said to be larger than this browser can keep.
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver);
    const { id } = activeStudyOf(workspace);
    workspace.store.update((state) => ({ ...state, results: { ...state.results, [id]: { ...state.results[id]!, data: { ...state.results[id]!.data!, summary: computedResults("run").summary, variants: null as never } } } }));
    workspace.documents.renameProject("Odd");
    await workspace.persistence.flush();
    expect(await shelf.list()).toMatchObject([{ name: "Odd", openStudy: { type: "static_stress", answer: undefined } }]);
    expect(workspace.store.getState().storage.saveFailed).toBe(false);
  });

  test("another part opens whole, not with the section cut of the last one", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const { sectionPlane } = workspace.store.getState().viewer;
    workspace.viewer.setViewer({ sectionPlane: { ...sectionPlane, enabled: true } });
    await workspace.projects.loadSample("plate", "static_stress");
    expect(workspace.store.getState().viewer.sectionPlane).toEqual(sectionPlane);
  });

  test("another part does not wait for the load that was asked for on the last one", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    workspace.entries.add("pressure");
    expect(workspace.store.getState().drafts.nextType).toBe("pressure");
    await workspace.projects.loadSample("plate", "static_stress");
    expect(workspace.store.getState().drafts).toMatchObject({ nextType: null, sampleModel: "plate" });
    workspace.entries.add("pressure");
    await create(workspace);
    expect(workspace.store.getState().drafts).toMatchObject({ nextType: null, sampleModel: "plate" });
  });

  test("a failure says why and keeps the open project", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const before = project(workspace);
    await workspace.projects.openFile(new File(["{"], "broken.json"));
    expect(project(workspace)).toBe(before);
    expect(workspace.store.getState().notices.startError).toBeTruthy();
    await workspace.projects.openStored("missing");
    expect(workspace.store.getState().notices.startError).toBe("This project could not be read from browser storage.");
  });

  test("a project that opens late does not replace edits made meanwhile, and that is said", async () => {
    let answer: ((value: typeof sample & { message: string }) => void) | null = null;
    const { workspace } = start({ services: { loadSampleProject: (() => new Promise((resolve) => { answer = resolve as never; })) as never } });
    await create(workspace);
    const loading = workspace.projects.loadSample();
    await vi.waitFor(() => expect(answer).not.toBeNull());
    workspace.documents.renameProject("Edited");
    answer!({ ...sample, message: "" });
    await loading;
    expect(project(workspace).name).toBe("Edited");
    expect(logOf(workspace)[0]).toBe("The sample was not opened because the project was edited meanwhile. Open it again.");
  });
});

describe("starting a project from a part", () => {
  const imports = ({ store }: Workspace) => store.getState().imports;

  test("makes one study per question, named as adding a study names it, and opens the first", async () => {
    const { workspace } = start();
    await workspace.projects.create(new File(["solid a\nendsolid a"], "Arm.stl"), ["static_stress", "modal_analysis", "steady_state_thermal"]);
    const { document, navigation } = workspace.store.getState();
    expect(document.project).toMatchObject({ name: "Arm", geometryFiles: [{ filename: "Arm.stl" }] });
    expect(document.project!.studies.map(({ name, type }) => [name, type])).toEqual([["Static stress", "static_stress"], ["Vibration", "modal_analysis"], ["Heat", "steady_state_thermal"]]);
    // Each is about the part, as if it had been added to it.
    for (const study of document.project!.studies) expect(study).toMatchObject({ geometryScope: [{ label: "Arm body" }], constraints: [], loads: [] });
    expect(document.activeStudyId).toBe(document.project!.studies[0]!.id);
    expect(navigation).toMatchObject({ homeRequested: false, activeStep: "model" });
    expect(workspace.select.canUndo(workspace.store.getState())).toBe(false);
  });

  test("a part that cannot be read leaves the open project, and the start page says why", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const before = project(workspace);
    workspace.projects.showStart();
    await workspace.projects.create(new File([], "empty.stl"), ["static_stress"]);
    expect(project(workspace)).toBe(before);
    expect(workspace.store.getState().notices.startError).toBe("empty.stl is empty.");
    expect(workspace.store.getState().navigation.homeRequested).toBe(true);
    expect(imports(workspace).startingFrom).toBeNull();
  });

  test("says what is being read, and going back to the open project gives it up", async () => {
    let answer = () => undefined as void;
    const { workspace } = start({ services: { uploadModel: (async () => {
      await new Promise<void>((resolve) => { answer = resolve; });
      return { ...sample, project: { ...sample.project, name: "Late" }, message: "" };
    }) as never } });
    await workspace.projects.loadSample();
    workspace.projects.showStart();
    const creating = create(workspace);
    await vi.waitFor(() => expect(imports(workspace).startingFrom).toEqual({ kind: "part", name: "New part.stl" }));
    workspace.projects.returnToWorkspace();
    expect(imports(workspace).startingFrom).toBeNull();
    answer();
    await creating;
    expect(project(workspace).name).toBe("Bracket Demo");
  });

  test("opens although the project that was open is deleted meanwhile", async () => {
    // The part was dropped without a word.
    let answer = () => undefined as void;
    const { workspace } = start({ services: { uploadModel: (async (...args: Parameters<typeof defaultWorkspaceServices.uploadModel>) => {
      await new Promise<void>((resolve) => { answer = resolve; });
      return defaultWorkspaceServices.uploadModel(...args);
    }) as never } });
    await workspace.projects.loadSample();
    workspace.projects.showStart();
    const creating = create(workspace);
    await vi.waitFor(() => expect(imports(workspace).startingFrom).not.toBeNull());
    await workspace.library.remove(workspace.persistence.openProjectId()!);
    expect(imports(workspace).startingFrom).toMatchObject({ name: "New part.stl" });
    answer();
    await creating;
    expect(project(workspace).name).toBe("New part");
    await workspace.persistence.flush();
    expect(await names()).toEqual(["New part"]);
  });

  test("does not wait behind a mesh or a run of the open project, and says that it was stopped", async () => {
    // The part waited for the mesh until it ran out of time, and then took it down.
    const abort = Object.assign(new Error("stopped"), { name: "AbortError" });
    let stopMesh = () => undefined as void;
    const { workspace, solver } = start({ services: {
      generateMesh: (() => new Promise((_, reject) => { stopMesh = () => reject(abort); })) as never,
      cancelMeshing: () => stopMesh()
    } });
    const failure = async () => {
      workspace.projects.showStart();
      await workspace.projects.create(new File([], "empty.stl"), ["static_stress"]);
      return workspace.store.getState().notices.startError;
    };
    await workspace.projects.loadSample();
    void workspace.meshes.generate();
    expect(await failure()).toBe("empty.stl is empty. The mesh generation of the open project was stopped.");
    expect(workspace.store.getState().mesh.active).toBeNull();
    workspace.store.update((state) => ({ ...state, document: { ...state.document, project: { ...state.document.project!, studies: state.document.project!.studies.map((study) => withGeneratedMesh(study)) } } }));
    await workspace.runs.start();
    expect(await failure()).toBe("empty.stl is empty. The simulation of the open project was stopped.");
    expect(solver.cancelled).toEqual(["run-local-1"]);
    expect(await failure()).toBe("empty.stl is empty.");
  });

  test("a folder or a file that is too large is refused by its name", async () => {
    const { workspace } = start();
    const refusal = async (file: File) => {
      await workspace.projects[file.name.endsWith("json") ? "openFile" : "create"](file, ["static_stress"]);
      return workspace.store.getState().notices.startError;
    };
    const large = Object.defineProperty(new File(["x"], "big.step"), "size", { value: 32 * 1024 * 1024 + 1 });
    expect(await refusal(large)).toBe("big.step has 32.1 MiB. A file of this kind can have up to 32 MiB.");
    const gone = async () => { throw new DOMException("A requested file or directory could not be found.", "NotFoundError"); };
    for (const name of ["folder.step", "folder.json"]) {
      expect(await refusal(Object.assign(new File(["x"], name), { arrayBuffer: gone, text: gone }))).toBe(`${name} could not be read. Is it a folder, or was it moved?`);
    }
  });

  test("a new version does not reload the page before the project is stored", async () => {
    const held = heldLocks();
    const { workspace } = start({ storage: createProjectStorage({ locks: null }) });
    await create(workspace);
    expect(held).toEqual(["openfea.hold-update"]);
    await workspace.persistence.flush();
    await vi.waitFor(() => expect(held).toEqual([]));
  });
});

describe("a new version waits with its reload", () => {
  async function savedSample(options: WorkspaceOptions = {}) {
    const held = heldLocks();
    const context = start({ storage: createProjectStorage({ locks: null }), ...options });
    await context.workspace.projects.loadSample();
    await context.workspace.persistence.flush();
    await vi.waitFor(() => expect(held).toEqual([]));
    return { ...context, held };
  }

  test("until a mesh and a run are done and saved", async () => {
    // A reload ended a run that had been going for an hour, because the project itself was saved.
    let finishMesh = () => undefined as void;
    const generateMesh = async (_id: string, _preset: string, study: Study) => {
      await new Promise<void>((resolve) => { finishMesh = resolve; });
      return { study: withGeneratedMesh(study), message: "Mesh generated." };
    };
    const { workspace, solver, held } = await savedSample({ services: { generateMesh: generateMesh as never } });
    const meshing = workspace.meshes.generate();
    await vi.waitFor(() => expect(held).toEqual(["openfea.hold-update"]));
    finishMesh();
    await meshing;
    await vi.waitFor(() => expect(held).toEqual([]));

    await workspace.runs.start();
    await workspace.persistence.flush();
    expect(held).toEqual(["openfea.hold-update"]);
    await saveLocalRunResults("run-local-1", staticResults("run-local-1", 3));
    await solver.emit({ type: "complete", elapsedMs: 1200 });
    await vi.waitFor(() => expect(held).toEqual([]));
    // Without waiting for the usual delay of a save.
    expect((await shelf.list())[0]!.resultKeys).toEqual(["run-local-1"]);
  });

  test("while results are held by this page only", async () => {
    const { workspace, solver, held } = await savedSample({
      services: { getResults: async (runId) => notStored(runId) },
      recovery: { requestPersistentStorage: async () => false }
    });
    await workspace.meshes.generate();
    await workspace.runs.start();
    await solver.emit({ type: "complete", elapsedMs: 1200 });
    await workspace.persistence.flush();
    expect(sessionFor(workspace)?.data).toBeTruthy();
    expect(held).toEqual(["openfea.hold-update"]);
    workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
    await vi.waitFor(() => expect(held).toEqual([]));
  });
});

describe("opening a project in the list that takes long to read", () => {
  /** Two stored projects, of which the first is read only when `finish` is called. */
  async function readingLater() {
    const { workspace: before } = start();
    const ids: string[] = [];
    for (const name of ["Large", "Small"]) {
      await create(before);
      before.documents.renameProject(name);
      await before.persistence.flush();
      ids.push(before.persistence.openProjectId()!);
    }
    await closePage();
    const storage = createProjectStorage();
    let finish = () => undefined as void;
    const open = async (id: string) => {
      if (id === ids[0]) await new Promise<void>((resolve) => { finish = resolve; });
      return storage.open(id);
    };
    const { workspace } = start({ storage: { ...storage, open } });
    await workspace.projects.loadSample();
    const opening = workspace.projects.openStored(ids[0]!);
    await workspace.persistence.flush();
    return { workspace, small: ids[1]!, finish: async () => { finish(); await opening; } };
  }

  test("does not replace the one that was asked for after it", async () => {
    // The slower read won, whichever was clicked last.
    const { workspace, small, finish } = await readingLater();
    await workspace.projects.openStored(small);
    expect(project(workspace).name).toBe("Small");
    await finish();
    expect(project(workspace).name).toBe("Small");
  });

  test("does not replace a sample opened after it either", async () => {
    const { workspace, finish } = await readingLater();
    await workspace.projects.loadSample("plate", "static_stress");
    const { name } = project(workspace);
    await finish();
    expect(project(workspace).name).toBe(name);
  });

  test("does not replace the open one when that is chosen after it", async () => {
    // Its row in the list only closed the start screen, and the other project then took its place.
    const { workspace, finish } = await readingLater();
    const { name } = project(workspace);
    await workspace.projects.openStored(workspace.persistence.openProjectId()!);
    await finish();
    expect(project(workspace).name).toBe(name);
    expect(workspace.store.getState().notices.startError).toBeNull();
  });

  test("does not take over while the open one is edited, and that is said", async () => {
    const { workspace, finish } = await readingLater();
    workspace.documents.renameProject("Edited");
    await finish();
    expect(project(workspace).name).toBe("Edited");
    expect(logOf(workspace)[0]).toBe("The other project was not opened because the project was edited meanwhile. Open it again.");
  });
});

describe("one project in two tabs", () => {
  const forked = (workspace: Workspace) => logOf(workspace).find((message) => message.includes("another tab"));

  async function twoTabs() {
    const { workspace: first } = start();
    await first.projects.loadSample();
    first.documents.renameProject("Bracket");
    await first.persistence.flush();
    const { workspace: second } = start({ opened: await createProjectStorage().openLast() });
    return { first, second };
  }

  test("looking around in both leaves one project", async () => {
    const { first, second } = await twoTabs();
    const revision = (await shelf.list())[0]?.revision;
    for (const workspace of [first, second, first]) {
      workspace.selection.goToStep(workspace.store.getState().navigation.activeStep === "loads" ? "mesh" : "loads");
      await workspace.persistence.flush();
    }
    expect(await shelf.list()).toMatchObject([{ name: "Bracket", revision }]);
    expect([forked(first), forked(second)]).toEqual([undefined, undefined]);
  });

  test("a tab that only looks keeps out of the way of the one that edits", async () => {
    const { first, second } = await twoTabs();
    first.entries.remove({ kind: "load", id: activeStudyOf(first).loads[0]!.id });
    await first.persistence.flush();
    second.selection.goToStep("mesh");
    await second.persistence.flush();
    expect(await names()).toEqual(["Bracket"]);
    expect((await createProjectStorage().openLast())?.record.project.studies[0]?.loads).toHaveLength(0);
  });

  test("edits in both end in two projects that can be told apart", async () => {
    const { first, second } = await twoTabs();
    first.entries.remove({ kind: "load", id: activeStudyOf(first).loads[0]!.id });
    await first.persistence.flush();
    second.entries.remove({ kind: "support", id: activeStudyOf(second).constraints[0]!.id });
    await second.persistence.flush();
    expect(project(second).name).toBe("Bracket copy");
    expect(forked(second)).toBe("This project was changed in another tab. This tab continues with its own copy, “Bracket copy”, listed under Your projects.");
    second.documents.undo();
    expect(project(second).name).toBe("Bracket copy");
    await second.persistence.flush();
    expect((await names()).sort()).toEqual(["Bracket", "Bracket copy"]);
    expect(project(first).name).toBe("Bracket");
  });

  test("edits left behind by a closed tab do not replace what another tab saved", async () => {
    const { first, second } = await twoTabs();
    first.entries.remove({ kind: "load", id: activeStudyOf(first).loads[0]!.id });
    await first.persistence.flush();
    second.entries.remove({ kind: "support", id: activeStudyOf(second).constraints[0]!.id });
    window.dispatchEvent(new Event("pagehide"));
    const { workspace: reopened } = start({ opened: await createProjectStorage().openLast() });
    expect(activeStudyOf(reopened)).toMatchObject({ loads: [], constraints: [{}] });
    expect(logOf(reopened)).toContain("This project was changed in two tabs. Changes that were not saved when their tab closed are kept as a copy, “Bracket copy”, listed under Your projects.");
    const copy = (await shelf.list()).find((entry) => entry.name === "Bracket copy")!;
    expect((await createProjectStorage().open(copy.id))?.record.project.studies[0]).toMatchObject({ loads: [{}], constraints: [] });
  });

  test("two tabs restored from one journal stay one project", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    await workspace.persistence.flush();
    workspace.documents.renameProject("Bracket");
    window.dispatchEvent(new Event("pagehide"));
    const restore = async (storage = createProjectStorage()) => ({ storage, opened: await storage.openLast() });
    const [first, second] = (await Promise.all([restore(), restore()])).map((tab) => start(tab).workspace) as [Workspace, Workspace];
    await first.persistence.flush();
    await second.persistence.flush();
    expect(await names()).toEqual(["Bracket"]);
    expect([forked(first), forked(second)]).toEqual([undefined, undefined]);
  });

  test("says when the edits of a closed tab cannot be read", async () => {
    const { first } = await twoTabs();
    const { workspace } = start({ opened: { ...(await createProjectStorage().openLast())!, unreadable: true } });
    expect(project(workspace).name).toBe(project(first).name);
    expect(logOf(workspace)[0]).toBe("This project was changed in two tabs. The last changes made in the tab that was closed could not be recovered, because this browser no longer holds the part they belong to.");
  });

  test("a sample changed in one is not removed when the other leaves it", async () => {
    const { workspace: first } = start();
    await first.projects.loadSample();
    await first.persistence.flush();
    const { workspace: second } = start({ opened: await createProjectStorage().openLast() });
    second.documents.renameProject("Kept");
    await second.persistence.flush();
    await create(first);
    await first.persistence.flush();
    expect(await names()).toContain("Kept");
  });
});

describe("the library of the open workspace", () => {
  test("renames and deletes the open project through the workspace", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const id = workspace.persistence.openProjectId()!;
    await workspace.library.rename(id, "Renamed");
    expect(project(workspace).name).toBe("Renamed");
    expect(await names()).toEqual(["Renamed"]);
    await workspace.library.remove(id);
    expect(workspace.store.getState().document.project).toBeNull();
    expect(await workspace.library.list()).toEqual([]);
    expect(await createProjectStorage().openLast()).toBeNull();
  });
});

describe("a project file", () => {
  async function savedFile(blob: Blob): Promise<LocalProjectFile> {
    return JSON.parse(await blob.text()) as LocalProjectFile;
  }

  test("holds every study's current results and the open study, and opens the same way", async () => {
    const { workspace, solver, saved } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver, 3);
    workspace.documents.duplicateStudy(activeStudyOf(workspace).id);
    await solve(workspace, solver, 5);
    const active = activeStudyOf(workspace).id;
    // Results that are not in memory are read back for the file.
    await workspace.persistence.flush();
    const { workspace: reloaded, saved: savedAfterReload } = await reload();
    await reloaded.projects.saveToFile();
    expect(saved).toEqual([]);
    const file = await savedFile(savedAfterReload[0]!.blob);
    expect(file).toMatchObject({ version: 2, activeStudyId: active, results: { summary: { maxStress: 3 } }, studyResults: [{ studyId: active, summary: { maxStress: 5 } }] });

    await reloaded.projects.openFile(new File([savedAfterReload[0]!.blob], "copy.json"));
    expect(activeStudyOf(reloaded).id).toBe(active);
    expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 5 });
    expect(sessionFor(reloaded, project(reloaded).studies[0]!.id)?.data?.summary).toMatchObject({ maxStress: 3 });
  });

  test("does not count for another project that was opened while its place was chosen", async () => {
    // The other project was then said to be in this page only, although it had just been opened from a complete file.
    let choosePlace = () => undefined as void;
    const prepareBlobSaveToDisk = async () => {
      await new Promise<void>((resolve) => { choosePlace = resolve; });
      return { save: async () => "saved" as const };
    };
    const { workspace } = start({ services: { prepareBlobSaveToDisk }, recovery: { requestPersistentStorage: async () => false } });
    await workspace.projects.loadSample();
    const saving = workspace.projects.saveToFile();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    const other = buildLocalProjectFile({ ...sample.project, name: "Other" }, sample.displayModel, undefined, staticResults("run-elsewhere"));
    await workspace.projects.openFile(new File([JSON.stringify(other)], "other.json"));
    expect(project(workspace).name).toBe("Other");
    choosePlace();
    await saving;
    expect(await workspace.persistence.unsavedWork()).toBeNull();
  });

  test("leaves outdated results out, and says so", async () => {
    const { workspace, solver, saved } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver);
    await workspace.projects.saveToFile();
    expect(logOf(workspace)[0]).toBe("Project saved to a file.");
    workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
    await workspace.projects.saveToFile();
    expect(await savedFile(saved[1]!.blob)).not.toHaveProperty("results");
    expect(logOf(workspace)[0]).toBe("Project saved to a file. The results of Static stress are not in the file because they are outdated. Run the simulation again, then save again to include them.");
  });

  test("a form that is still open goes into the file, and what cannot be stored stays out and is said", async () => {
    const { workspace, saved } = start();
    await workspace.projects.loadSample();
    const load = activeStudyOf(workspace).loads[0]!;
    const close = workspace.edits.register({ commit: () => void workspace.entries.setQuantity({ kind: "load", id: load.id }, "value", 750) });
    await workspace.projects.saveToFile();
    close();
    expect((await savedFile(saved[0]!.blob)).project.studies[0]!.loads[0]!.parameters.value).toBe(750);

    workspace.edits.register({ commit: () => undefined, problem: "The force is not a number." });
    await workspace.projects.saveToFile();
    expect(saved).toHaveLength(2);
    expect((await savedFile(saved[1]!.blob)).project.studies[0]!.loads[0]!.parameters.value).toBe(750);
    expect(workspace.store.getState().messages.status).toMatch(/^What you typed was not taken\. The force is not a number\. Project saved to a file\./);
  });

  test("names the studies whose results could not be read, and holds the rest", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver, 3);
    workspace.documents.duplicateStudy(activeStudyOf(workspace).id);
    await solve(workspace, solver, 5);
    await workspace.persistence.flush();
    await deleteLocalRunResults(["run-local-1"]);
    const { workspace: reloaded, saved } = await reload();
    await reloaded.projects.saveToFile();
    const file = await savedFile(saved[0]!.blob);
    expect(file).not.toHaveProperty("results");
    expect(file.studyResults).toHaveLength(1);
    expect(logOf(reloaded)[0]).toBe("Project saved to a file. The results of Static stress are not in the file because they could not be read from this browser. Run the simulation again, then save again to include them.");
  });

  test("a mesh that is not taken from a file is in the log, not in a notice over the view", async () => {
    const { workspace } = start();
    const [first, ...others] = sample.project.studies;
    const mesh = { preset: "medium", status: "complete", summary: { nodes: 1, elements: 1, warnings: [], artifacts: { actualCoreModel: { model: {} } } } };
    const file = buildLocalProjectFile({ ...sample.project, studies: [{ ...first!, meshSettings: mesh } as Study, ...others] }, sample.displayModel);
    await workspace.projects.openFile(new File([JSON.stringify(file)], "meshed.json"));
    expect(logOf(workspace)[0]).toContain("The mesh is not read from the file");
    expect(workspace.select.notice(workspace.store.getState())).toBeNull();
  });

  test("results that came with a file survive a reload", async () => {
    const { workspace } = start();
    const file = buildLocalProjectFile(sample.project, sample.displayModel, undefined, staticResults("run-elsewhere", 6));
    await workspace.projects.openFile(new File([JSON.stringify(file)], "shared.json"));
    expect(workspace.store.getState().navigation.activeStep).toBe("results");
    await workspace.persistence.flush();
    const { workspace: reloaded } = await reload();
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary).toMatchObject({ maxStress: 6 }));
  });

  test("results that came with a file are not called current until a run here confirms them", async () => {
    const { workspace } = start();
    const studyNote = ({ store, select }: Workspace) => select.outline(store.getState()).find((row) => row.target.kind === "study")?.note;
    const resultsRow = ({ store, select }: Workspace) => select.outline(store.getState()).find((row) => row.id === "step:results");
    const elsewhere = computedResults("run-elsewhere", 6);
    const runRecord = createRunRecord({ runId: "run-elsewhere", ...sample, study: sample.project.studies[0]!, bundle: elsewhere })!;
    const file = buildLocalProjectFile(withRunRecord(sample.project, runRecord), sample.displayModel, undefined, elsewhere);
    await workspace.projects.openFile(new File([JSON.stringify(file)], "shared.json"));
    expect(studyNote(workspace)).toBe("Goal probably met");
    expect(resultsRow(workspace)).toMatchObject({ status: "probable", detail: "Probably" });
    await workspace.persistence.flush();
    const { workspace: reloaded, solver } = await reload();
    expect(studyNote(reloaded)).toBe("Results from file");
    expect(project(reloaded).runHistory).toEqual([{ ...runRecord, number: 1, importedFromFile: true }]);
    await vi.waitFor(() => expect(sessionFor(reloaded)?.data?.summary.provenance).toMatchObject({ kind: "opencae_core_fea", importedFromFile: true }));
    await solve(reloaded, solver, 5);
    expect(studyNote(reloaded)).toBe("Results current");
  });

  test("results of the old bracket shape open as outdated, from a file and from an autosave", async () => {
    // They used to open as current next to the corrected geometry.
    const coreCloudGeometry = structuredClone(BRACKET_CORE_CLOUD_GEOMETRY);
    coreCloudGeometry.descriptor.gusset.thickness = 34;
    const old = {
      project: { ...sample.project, geometryFiles: sample.project.geometryFiles.map((geometry) => ({ ...geometry, metadata: { ...geometry.metadata, coreCloudGeometry } })) },
      displayModel: { ...sample.displayModel, coreCloudGeometry } as DisplayModel
    };
    const { workspace } = start();
    await workspace.projects.openFile(new File([JSON.stringify(buildLocalProjectFile(old.project, old.displayModel, undefined, staticResults("run-old")))], "old.json"));
    const reason = "The shape of the sample bracket was corrected.";
    expect(sessionFor(workspace)).toMatchObject({ runId: "run-old", outdatedBy: reason });
    await closePage();

    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, legacyAutosave(old.project, old.displayModel, { results: staticResults("run-old") }));
    const { workspace: restored } = await reload();
    expect(sessionFor(restored)).toMatchObject({ runId: "run-old", outdatedBy: reason });
  });

  test("results of the bracket on a mesh by Gmsh open as current", async () => {
    const { project, displayModel } = await createLocalSampleProject("bracket", "static_stress");
    const studies = project.studies.map((study) => ({ ...study, meshSettings: { ...study.meshSettings, status: "complete", meshRef: `${project.id}/mesh/wasm-gmsh-mesh.json`, summary: { nodes: 6_996, elements: 4_100, warnings: [], source: "wasm_gmsh" } } }) as Study);
    const { workspace } = start();
    await workspace.projects.openFile(new File([JSON.stringify(buildLocalProjectFile({ ...project, studies }, displayModel, undefined, staticResults("run-gmsh")))], "bracket.json"));
    expect(sessionFor(workspace)).toMatchObject({ runId: "run-gmsh", outdatedBy: null });
  });

  test("that would be too large to open again is saved without results, and that is said", () => {
    // It used to be written whole, and OpenFEA then refused to open it.
    const file = buildLocalProjectFile(sample.project, sample.displayModel, "2026-01-01T00:00:00.000Z", staticResults("run-1"));
    const compact = JSON.stringify(file).length;
    expect(projectFileBlob(file, Number.MAX_SAFE_INTEGER)).toMatchObject({ resultsIncluded: true });
    const squeezed = projectFileBlob(file, compact + 100);
    expect(squeezed.resultsIncluded).toBe(true);
    expect(squeezed.blob.size).toBeLessThan(projectFileBlob(file, Number.MAX_SAFE_INTEGER).blob.size);
    expect(projectFileBlob(file, 100).resultsIncluded).toBe(false);
  });
});

describe("replacing the model", () => {
  const upload = () => new File(["solid a\nendsolid a"], "part.stl");

  test("asks first when setup or results would be lost, and goes on only when confirmed", async () => {
    const uploadModel = vi.fn(async () => ({ project: { ...sample.project, name: "Replaced" }, displayModel: sample.displayModel, message: "Model uploaded." }));
    const { workspace } = start({ services: { uploadModel: uploadModel as never } });
    await workspace.projects.loadSample();
    workspace.projects.uploadModel(upload());
    expect(uploadModel).not.toHaveBeenCalled();
    expect(workspace.store.getState().imports.pendingReplacement?.losses.length).toBeGreaterThan(0);
    workspace.projects.cancelPending();
    expect(logOf(workspace)[0]).toBe("Kept the part.");
    workspace.projects.uploadModel(upload());
    workspace.projects.confirmPending();
    await vi.waitFor(() => expect(project(workspace).name).toBe("Replaced"));
    expect(workspace.store.getState().navigation.openEntry).toBeNull();
  });

  test("that fails keeps the model and says so where the user is", async () => {
    const { workspace } = start({ services: { uploadModel: async (id, file, ...rest) => {
      if (file.name === "part.stl") throw new Error("This STL file is empty.");
      return defaultWorkspaceServices.uploadModel(id, file, ...rest);
    } } });
    await create(workspace);
    const before = project(workspace);
    workspace.projects.uploadModel(upload());
    await vi.waitFor(() => expect(workspace.store.getState().notices.importError).toBe("This STL file is empty. Your project is unchanged."));
    expect(project(workspace)).toBe(before);
  });
});

describe("a confirmed import", () => {
  const upload = () => new File(["solid a\nendsolid a"], "part.stl");

  /** An import that has been confirmed and is still reading its file. */
  async function importing(prepare: (workspace: Workspace) => unknown = () => undefined) {
    const answers: Array<{ load: () => void; refuse: (error: Error) => void }> = [];
    const uploadModel = () => new Promise((resolve, reject) => {
      answers.push({ load: () => resolve({ project: { ...sample.project, name: "Replaced" }, displayModel: sample.displayModel, message: "Model uploaded." }), refuse: reject });
    });
    const { workspace, solver } = start({ services: { uploadModel: uploadModel as never } });
    await workspace.projects.loadSample();
    await prepare(workspace);
    workspace.projects.uploadModel(upload());
    workspace.projects.confirmPending();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    return { workspace, solver, ...answers[0]! };
  }
  const importError = (workspace: Workspace) => workspace.store.getState().notices.importError;

  test("arrives although the start screen was shown meanwhile", async () => {
    const { workspace, load } = await importing();
    workspace.projects.showStart();
    await workspace.projects.openStored(workspace.persistence.openProjectId()!);
    load();
    await vi.waitFor(() => expect(project(workspace).name).toBe("Replaced"));
  });

  test("stops the run of the project it replaces", async () => {
    const { workspace, solver, load } = await importing((opened) => opened.runs.start());
    expect(workspace.store.getState().run.active).toBeNull();
    expect(solver.cancelled).toEqual(["run-local-1"]);
    // A mesh the stopped run had just finished no longer belongs anywhere.
    const before = project(workspace);
    solver.calls[0]!.options!.onStudyMeshed!(withGeneratedMesh(activeStudyOf(workspace)));
    expect(project(workspace)).toBe(before);
    load();
    await vi.waitFor(() => expect(project(workspace).name).toBe("Replaced"));
  });

  test("is not dropped because a run started meanwhile stores its mesh", async () => {
    const { workspace, solver, load } = await importing();
    await workspace.runs.start();
    solver.calls[0]!.options!.onStudyMeshed!(withGeneratedMesh(activeStudyOf(workspace)));
    load();
    await vi.waitFor(() => expect(project(workspace).name).toBe("Replaced"));
    expect(workspace.store.getState().run.active).toBeNull();
  });

  test("that an edit overtakes says which file was not loaded, and what to do", async () => {
    const { workspace, load } = await importing();
    workspace.documents.renameProject("Renamed meanwhile");
    load();
    await vi.waitFor(() => expect(importError(workspace)).toBe("part.stl was not loaded because the project was edited while the file was being read. Import the file again."));
    expect(project(workspace).name).toBe("Renamed meanwhile");
  });

  test("that fails says that it stopped the run", async () => {
    const { workspace, refuse } = await importing((opened) => opened.runs.start());
    refuse(new Error("This STL file is empty."));
    await vi.waitFor(() => expect(importError(workspace)).toBe("This STL file is empty. Your project is unchanged. The simulation that was running was stopped."));
  });
});

describe("when the browser cannot store the project", () => {
  test("it says so once, keeps the edit in the journal and offers a recovery copy", async () => {
    const requestPersistentStorage = vi.fn(async () => false);
    const { workspace } = start({ recovery: { requestPersistentStorage, rememberPreference: () => true } });
    await workspace.projects.loadSample();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    workspace.documents.renameProject("Unsaved");
    await workspace.persistence.flush();
    const { storage } = workspace.store.getState();
    expect(storage).toMatchObject({ saveFailed: true, recoveryNeeded: true });
    expect(logOf(workspace)).toContain("Autosave failed: Browser storage is full.");
    expect(localStorage.getItem(projectJournalKey(workspace.persistence.openProjectId()!))).toContain("Unsaved");
    expect(requestPersistentStorage).toHaveBeenCalledOnce();
    vi.mocked(indexedDB.open).mockRestore();
    workspace.documents.renameProject("Saved");
    await workspace.persistence.flush();
    expect(workspace.store.getState().storage.saveFailed).toBe(false);
  });

  describe("another project is not opened over it without asking", () => {
    const ways: Array<[string, (workspace: Workspace) => unknown, string]> = [
      ["a sample", ({ projects }) => projects.loadSample("plate", "static_stress"), `Loading the ${sampleOptionFor("plate").title} sample`],
      ["a new project", create, "Starting a new project"],
      ["a file", ({ projects }) => projects.openFile(new File([JSON.stringify(buildLocalProjectFile({ ...sample.project, name: "Shared" }, sample.displayModel))], "shared.json")), "Opening shared.json"],
      ["a stored project", ({ projects }) => projects.openStored("stored"), "Opening another project"]
    ];

    /** A project with an edit that nothing holds; the browser fails only once the project is left. */
    async function unsaved({ projects: atStart = false } = {}) {
      const open = vi.fn(async () => null);
      const storage = { ...createProjectStorage(), open };
      const { workspace, saved } = start({ storage, recovery: { requestPersistentStorage: async () => false } });
      await workspace.projects.loadSample();
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      workspace.documents.renameProject("Unsaved");
      if (atStart) workspace.projects.showStart();
      return { workspace, saved, open };
    }
    const pending = (workspace: Workspace) => workspace.store.getState().imports.pendingReplacement;

    test.each(ways)("%s", async (_name, leave, actionLabel) => {
      const { workspace, open } = await unsaved();
      await leave(workspace);
      expect(pending(workspace)).toMatchObject({ actionLabel, unsavedProject: "Unsaved" });
      expect(project(workspace).name).toBe("Unsaved");
      expect(open).not.toHaveBeenCalled();
      workspace.projects.cancelPending();
      expect(pending(workspace)).toBeNull();
      expect(project(workspace).name).toBe("Unsaved");
    });

    test("nor from the start screen", async () => {
      const { workspace } = await unsaved({ projects: true });
      await create(workspace);
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved" });
      workspace.projects.confirmPending();
      await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
    });

    test("and can be saved to a file first", async () => {
      const { workspace, saved } = await unsaved();
      await create(workspace);
      await workspace.projects.savePendingFirst();
      expect(saved).toHaveLength(1);
      expect(JSON.parse(await saved[0]!.blob.text())).toMatchObject({ project: { name: "Unsaved" } });
      await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
    });

    test("with what an open form holds, in the library as in the file", async () => {
      const { workspace, saved } = await unsaved();
      const load = activeStudyOf(workspace).loads[0]!;
      const close = workspace.edits.register({ commit: () => void workspace.entries.setQuantity({ kind: "load", id: load.id }, "value", 750) });
      await create(workspace);
      close();
      await workspace.projects.savePendingFirst();
      expect(JSON.parse(await saved[0]!.blob.text()).project.studies[0].loads[0].parameters.value).toBe(750);
    });

    test("and the start screen takes no open form with it", async () => {
      const { workspace } = await unsaved();
      const commit = vi.fn();
      const close = workspace.edits.register({ commit });
      workspace.projects.showStart();
      expect(commit).toHaveBeenCalledOnce();
      close();
      workspace.projects.returnToWorkspace();
      workspace.edits.register({ commit, problem: "Type a force, such as 1.5 kN." });
      workspace.projects.showStart();
      expect(commit).toHaveBeenCalledOnce();
      expect(workspace.store.getState().navigation.homeRequested).toBe(true);
      expect(logOf(workspace)[0]).toBe("What you typed was not taken. Type a force, such as 1.5 kN.");
    });

    test("also with a text that cannot be stored, which is said", async () => {
      const { workspace } = await unsaved();
      workspace.edits.register({ commit: () => undefined, problem: "The force is not a number." });
      await create(workspace);
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved" });
      workspace.projects.confirmPending();
      await vi.waitFor(() => expect(logOf(workspace)).toContain("What you typed was not taken. The force is not a number."));
      expect(project(workspace).name).toBe("New part");
    });

    test("and stays open when results are missing from that file", async () => {
      // The project used to close at once, and the only word about it was in the log.
      const { workspace, solver, saved } = start({ recovery: { requestPersistentStorage: async () => false } });
      await workspace.projects.loadSample();
      await solve(workspace, solver);
      workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      workspace.documents.renameProject("Unsaved");
      await create(workspace);
      await workspace.projects.savePendingFirst();
      expect(saved).toHaveLength(1);
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved", incompleteFile: expect.stringContaining("The results of Static stress are not in the file because they are outdated.") });
      expect(project(workspace).name).toBe("Unsaved");
      workspace.projects.confirmPending();
      await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
    });

    test("but one that a file already holds as it is now is simply left", async () => {
      const { workspace, saved } = await unsaved();
      await workspace.projects.saveToFile();
      expect(saved).toHaveLength(1);
      workspace.selection.goToStep("mesh");
      await workspace.projects.loadSample();
      expect(pending(workspace)).toBeNull();
      expect(project(workspace).name).toBe("Bracket Demo");

      await workspace.projects.openFile(new File([saved[0]!.blob], "unsaved.json"));
      expect(project(workspace).name).toBe("Unsaved");
      await workspace.projects.loadSample();
      expect(pending(workspace)).toBeNull();
      await workspace.projects.openFile(new File([saved[0]!.blob], "unsaved.json"));
      workspace.documents.renameProject("Edited since");
      await workspace.projects.loadSample();
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Edited since" });
    });

    test("and a file without the results does not count as holding it", async () => {
      const { workspace, solver } = start({ recovery: { requestPersistentStorage: async () => false } });
      await workspace.projects.loadSample();
      await solve(workspace, solver);
      workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      workspace.documents.renameProject("Unsaved");
      await workspace.projects.saveToFile();
      await create(workspace);
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved" });
    });

    describe("nor over results that only this page holds", () => {
      async function solvedWithoutStorage() {
        const context = start({ services: { getResults: async (runId) => notStored(runId) }, recovery: { requestPersistentStorage: async () => false } });
        await context.workspace.projects.loadSample();
        await context.workspace.meshes.generate();
        await context.workspace.runs.start();
        await context.solver.emit({ type: "complete", elapsedMs: 1200 });
        return context;
      }

      test("they are named, and a file that holds them settles it", async () => {
        const { workspace, saved } = await solvedWithoutStorage();
        expect(logOf(workspace)).toContain("These results are too large for this browser's storage. They are lost when you close this page or open another project. Save the project to a file to keep them.");
        await create(workspace);
        expect(pending(workspace)).toMatchObject({ unsavedProject: "Bracket Demo", unsaved: "the results of Static stress" });
        expect(await names()).toEqual(["Bracket Demo"]);
        await workspace.projects.savePendingFirst();
        expect(JSON.parse(await saved[0]!.blob.text())).toHaveProperty("results");
        await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
      });

      test("outdated ones are not worth a question: no file would hold them either", async () => {
        const { workspace } = await solvedWithoutStorage();
        workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id });
        await create(workspace);
        expect(project(workspace).name).toBe("New part");
      });
    });

    test("and stays open when a run finished while that file was written", async () => {
      // Neither the file nor the browser held those results, and the project closed all the same.
      let choosePlace = () => undefined as void;
      const prepareBlobSaveToDisk = async () => {
        await new Promise<void>((resolve) => { choosePlace = resolve; });
        return { save: async () => "saved" as const };
      };
      const { workspace, solver } = start({ services: { prepareBlobSaveToDisk, getResults: async (runId) => staticResults(runId) }, recovery: { requestPersistentStorage: async () => false } });
      await workspace.projects.loadSample();
      await workspace.meshes.generate();
      await workspace.runs.start();
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      workspace.documents.renameProject("Unsaved");
      await create(workspace);
      const saving = workspace.projects.savePendingFirst();
      await solver.emit({ type: "complete", elapsedMs: 1200 });
      choosePlace();
      await saving;
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved", unsaved: "its latest changes", incompleteFile: "The project changed while the file was being written." });
      expect(sessionFor(workspace)?.data?.summary).toMatchObject({ maxStress: 3 });
    });

    test("and stays open when that file is not written", async () => {
      const prepareBlobSaveToDisk = vi.fn(async () => "cancelled" as const);
      const { workspace } = start({ services: { prepareBlobSaveToDisk: prepareBlobSaveToDisk as never }, recovery: { requestPersistentStorage: async () => false } });
      await workspace.projects.loadSample();
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      workspace.documents.renameProject("Unsaved");
      await create(workspace);
      await workspace.projects.savePendingFirst();
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved" });
      prepareBlobSaveToDisk.mockRejectedValue(new Error("The disk is full."));
      await workspace.projects.savePendingFirst();
      expect(pending(workspace)).toMatchObject({ unsavedProject: "Unsaved", problem: "The disk is full." });
      expect(project(workspace).name).toBe("Unsaved");
    });

    test("but a sample nobody changed is simply left", async () => {
      const { workspace } = start({ recovery: { requestPersistentStorage: async () => false } });
      vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
      await workspace.projects.loadSample();
      await create(workspace);
      expect(project(workspace).name).toBe("New part");
    });
  });

  test("results too large to store do not keep the setup from being saved", async () => {
    const results = new Map<string, LocalResultBundle>();
    const storage = createProjectStorage({ results: { save: async () => { throw new Error("Browser storage is full."); }, load: async (key) => results.get(key) ?? null } });
    const { workspace } = start({ storage, recovery: { requestPersistentStorage: async () => false } });
    const file = buildLocalProjectFile({ ...sample.project, name: "Large results" }, sample.displayModel, undefined, staticResults("run-elsewhere"));
    await workspace.projects.openFile(new File([JSON.stringify(file)], "large.json"));
    await workspace.persistence.flush();
    expect(await names()).toEqual(["Large results"]);
    expect(workspace.store.getState().storage.saveFailed).toBe(true);
  });

  describe("because it is nearly full", () => {
    const [PROJECTS, RESULTS] = ["openfea-project-library", "opencae-local-results"];
    const recovery = { requestPersistentStorage: async () => false };
    let room: { left: number };
    let disk: ReturnType<typeof limitStorage>;
    beforeEach(() => {
      room = { left: Infinity };
      disk = limitStorage(room);
      return () => disk.restore();
    });

    /** A project file with results that take more room than its setup. */
    function fileWith(name: string, studyCount: number, resultCount = studyCount): File {
      const studies = Array.from({ length: studyCount }, (_item, index) => ({ ...sample.study, id: `study-${index}`, name: `Study ${index}` }));
      const results = studies.slice(0, resultCount).map(({ id }, index) => {
        const bundle = staticResults(`run-elsewhere-${index}`);
        const diagnostics = [{ id: "note", severity: "info", source: "solver", message: "x".repeat(100_000), suggestedActions: [] }];
        return { ...bundle, studyId: id, summary: { ...bundle.summary, diagnostics } as LocalResultBundle["summary"] };
      });
      return new File([JSON.stringify(buildLocalProjectFile({ ...sample.project, name, studies }, sample.displayModel, undefined, results[0], { studyResults: results.slice(1) }))], `${name}.json`);
    }

    /** What a file takes in storage when everything fits. */
    async function sizeOf(file: File) {
      const { workspace } = start();
      await workspace.projects.openFile(file);
      await workspace.persistence.flush();
      const size = { setup: disk.used(PROJECTS), results: disk.used(RESULTS) };
      await workspace.library.remove(workspace.persistence.openProjectId()!);
      expect(disk.used(PROJECTS) + disk.used(RESULTS)).toBe(0);
      await closePage();
      return size;
    }

    test.each([5, 3, 0])("a project from a file is saved, and %i of its six results where only those fit", async (fitting) => {
      // The results went first and took the room of the setup, which was then not saved at all.
      const file = fileWith("Shared", 6);
      const size = await sizeOf(file);
      const storedResults = () => Math.round(6 * disk.used(RESULTS) / size.results);
      // Without results that could give way, the edit below has to fit beside what is stored.
      room.left = size.setup * 1.1 + size.results * (fitting + (fitting ? 0.3 : 0.7)) / 6;
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(file);
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Shared"]);
      expect(storedResults()).toBe(fitting);

      // An edit makes the setup larger, and it still goes before the results.
      workspace.documents.renameProject("Edited");
      const unsaved = await workspace.persistence.unsavedWork();
      expect(await names()).toEqual(["Edited"]);
      expect(storedResults()).toBeGreaterThanOrEqual(fitting - 1);
      expect(unsaved).toBe(`the results of ${project(workspace).studies.slice(storedResults()).map(({ name }) => name).join(", ")}`);
      const { workspace: reloaded } = await reload();
      expect(project(reloaded).name).toBe("Edited");
      if (fitting) await vi.waitFor(() => expect(sessionFor(reloaded, "study-0")?.data?.summary).toMatchObject({ maxStress: 3 }));
    });

    test("results that did not fit are said to be in the file", async () => {
      // They only asked for another run, although the user still has the file.
      const file = fileWith("Shared", 1);
      const size = await sizeOf(file);
      room.left = size.setup * 1.1;
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(file);
      await workspace.persistence.flush();
      const { workspace: reloaded } = await reload();
      await vi.waitFor(() => expect(sessionFor(reloaded)?.readError).toBe("The results that came with the project file are not in browser storage. Open the file again, or run the simulation again."));
    });

    test("a project that does not fit leaves the room to the next one", async () => {
      const [large, small] = [fileWith("Large", 60, 1), fileWith("Small", 1)];
      const size = await sizeOf(small);
      room.left = size.setup * 1.1 + size.results;
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(large);
      await workspace.persistence.flush();
      expect(await names()).toEqual([]);
      expect(disk.used(RESULTS)).toBe(0);
      await workspace.projects.openFile(small);
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Small"]);
      expect(await workspace.persistence.unsavedWork()).toBeNull();
    });

    test("results that gave way to an edit that does not fit either are put back", async () => {
      // The library still has the project as it was before the edit, and shows them with it.
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(fileWith("Shared", 2));
      await workspace.persistence.flush();
      const stored = disk.used(RESULTS);
      room.left = 100;
      workspace.documents.renameProject("x".repeat(2 * stored));
      await workspace.persistence.flush();
      expect(workspace.store.getState().storage.saveFailed).toBe(true);
      expect(await names()).toEqual(["Shared"]);
      expect(disk.used(RESULTS)).toBe(stored);
      await workspace.persistence.leaveProject();
      expect(disk.used(RESULTS)).toBe(stored);
    });

    test("results that a copy of the project shows too do not give way", async () => {
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(fileWith("Shared", 2));
      await workspace.persistence.flush();
      const { workspace: second } = start({ opened: await createProjectStorage().openLast(), recovery });
      second.documents.renameProject("Copy");
      await second.persistence.flush();
      workspace.documents.renameProject("Original");
      await workspace.persistence.flush();
      expect((await names()).sort()).toEqual(["Copy", "Original"]);
      const stored = disk.used(RESULTS);
      room.left = 100;
      workspace.documents.renameProject("Edited");
      await workspace.persistence.flush();
      expect(workspace.store.getState().storage.saveFailed).toBe(true);
      expect(disk.used(RESULTS)).toBe(stored);
    });

    test("results that another tab's version of the project shows do not give way", async () => {
      // They made room for the copy that this tab goes on with, and the version of the other tab had lost them.
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(fileWith("Shared", 2));
      await workspace.persistence.flush();
      const { workspace: second } = start({ opened: await createProjectStorage().openLast(), recovery });
      second.documents.renameProject("Edited there");
      await second.persistence.flush();
      const stored = disk.used(RESULTS);
      room.left = 100;
      workspace.documents.renameProject("Edited here");
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Edited there"]);
      expect(disk.used(RESULTS)).toBe(stored);
    });

    test("an edit takes no more of the results than it needs", async () => {
      // All of them were removed and stored again with every save, as replacing the setup takes room for two of it.
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(fileWith("Shared", 6));
      await workspace.persistence.flush();
      const stored = disk.used(RESULTS);
      room.left = 100;
      const removed = vi.spyOn(IDBObjectStore.prototype, "delete");
      workspace.documents.renameProject("Edited");
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Edited"]);
      expect(removed.mock.calls.filter(([key]) => String(key).startsWith("file-"))).toHaveLength(1);
      expect(disk.used(RESULTS)).toBeGreaterThan(0.8 * stored);
    });

    test("an edit is saved where the browser reports the full disk at the request", async () => {
      // By the standard, a request that fails names the reason before its transaction does. It was lost, and the results kept the room.
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(fileWith("Shared", 2));
      await workspace.persistence.flush();
      Object.assign(room, { left: 100, atRequest: true });
      workspace.documents.renameProject("Edited");
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Edited"]);
    });

    test("results stored late stay when the project is left, as another tab's version shows them", async () => {
      // This tab had nothing to save but its look, so it took them for results that no saved project shows.
      const file = fileWith("Shared", 2);
      const size = await sizeOf(file);
      room.left = size.setup * 1.1 + size.results * 0.7;
      const { workspace } = start({ recovery });
      await workspace.projects.openFile(file);
      await workspace.persistence.flush();
      const { workspace: second } = start({ opened: await createProjectStorage().openLast(), recovery });
      room.left = Infinity;
      second.documents.renameProject("Edited there");
      await second.persistence.flush();
      workspace.selection.goToStep("mesh");
      expect(await workspace.persistence.unsavedWork()).toBeNull();
      expect(disk.used(RESULTS)).toBeGreaterThan(0.99 * size.results);
      await workspace.persistence.leaveProject();
      expect(disk.used(RESULTS)).toBeGreaterThan(0.99 * size.results);
    });

    test("pictures of runs give way to an edit before any results do", async () => {
      const { workspace, solver } = start({ recovery });
      await workspace.projects.loadSample();
      const large = { id: "surface", nodes: new Float32Array(100_000), triangles: new Uint32Array(3) };
      await saveRunCopy({ runId: "earlier", savedAt: Date.now() - 1000, cases: [] } as unknown as RunCopy, [{ content: large, bytes: 40 * 1024 * 1024 }, { caseId: "", content: { fields: [] }, bytes: 0 }], []);
      const latest = await solveAndKeep(workspace, solver, 3);
      await workspace.persistence.flush();
      expect(await pictured()).toEqual(["earlier", latest]);
      const results = disk.used(RESULTS);
      room.left = 0;
      workspace.documents.renameProject("Edited");
      await workspace.persistence.flush();
      expect(await names()).toEqual(["Edited"]);
      expect(await pictured()).toEqual([latest]);
      expect([...(await keptRuns()).keys()]).toEqual(["earlier", latest]);
      expect(disk.used(RESULTS)).toBe(results);
    });

    describe("results that wait for their project", () => {
      /** The project could not be saved for another reason than room, so its results wait. */
      async function waiting() {
        const file = fileWith("Shared", 6);
        const size = await sizeOf(file);
        const open = indexedDB.open.bind(indexedDB);
        const blocked = vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
          if (name === PROJECTS) throw new Error("Project storage is blocked by another tab.");
          return open(name, version);
        });
        const { workspace } = start({ recovery });
        await workspace.projects.openFile(file);
        await workspace.persistence.flush();
        expect(disk.used(RESULTS)).toBe(size.results);
        return { workspace, size, unblock: () => blocked.mockRestore() };
      }

      test("give way to it", async () => {
        const { workspace, size, unblock } = await waiting();
        unblock();
        room.left = size.setup / 2;
        workspace.selection.goToStep("mesh");
        await workspace.persistence.flush();
        expect(await names()).toEqual(["Shared"]);
        expect(Math.round(6 * disk.used(RESULTS) / size.results)).toBe(5);
      });

      test("go when the project is left", async () => {
        const { workspace } = await waiting();
        await create(workspace);
        workspace.projects.confirmPending();
        await vi.waitFor(() => expect(project(workspace).name).toBe("New part"));
        await workspace.persistence.flush();
        expect(disk.used(RESULTS)).toBe(0);
      });
    });
  });
});

describe("shortcuts", () => {
  const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };

  test("undo, redo and save work with Ctrl or Cmd; typing keeps its own undo but never blocks saving", async () => {
    const { workspace, saved } = start();
    await workspace.projects.loadSample();
    workspace.documents.renameProject("Edited");
    press("z", { ctrlKey: true });
    expect(project(workspace).name).toBe(sample.project.name);
    press("z", { metaKey: true, shiftKey: true });
    expect(project(workspace).name).toBe("Edited");
    press("z", { ctrlKey: true });
    press("y", { ctrlKey: true });
    expect(project(workspace).name).toBe("Edited");

    const input = document.body.appendChild(document.createElement("input"));
    press("z", { ctrlKey: true }, input);
    expect(project(workspace).name).toBe("Edited");
    expect(press("s", { ctrlKey: true }, input).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    input.remove();
  });

  test("single keys change how a result is shown, in every section of a study that has one", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver);
    const viewer = () => workspace.store.getState().viewer;
    const range = () => workspace.select.colorScale(workspace.store.getState()).control!.range;
    press("2");
    expect(viewer().resultMode).toBe("displacement");
    press("r");
    expect(range()).toBe("result");
    press("1");
    expect(viewer().resultMode).toBe("stress");
    press("R");
    expect(range()).toBe("limit");
    press("r");
    expect(range()).toBe("result");
    const bent = viewer().showDeformed;
    press("b");
    press("e");
    expect(viewer()).toMatchObject({ showDeformed: !bent, showElementEdges: true });

    const input = document.body.appendChild(document.createElement("input"));
    press("e", {}, input);
    input.remove();
    workspace.toggleSingleKeyShortcuts();
    press("e");
    workspace.toggleSingleKeyShortcuts();
    expect(viewer().showElementEdges).toBe(true);
    workspace.selection.goToStep("loads");
    press("e");
    expect(viewer().showElementEdges).toBe(false);
    // B used to go back one section.
    press("b");
    expect(workspace.store.getState().navigation.activeStep).toBe("loads");
    workspace.store.update((state) => ({ ...state, results: {} }));
    press("e");
    expect(viewer().showElementEdges).toBe(false);
  });

  test("the comma and the full stop walk the load cases of a result", async () => {
    const { workspace, solver } = start();
    await workspace.projects.loadSample();
    await solve(workspace, solver);
    const variants = ["Down", "Side"].map((name) => ({ id: name, name, kind: "case" as const, summary: staticResults("run-local-1").summary, fields: staticResults("run-local-1").fields }));
    workspace.store.update((state) => ({ ...state, results: resultSessionReducer(state.results, { type: "loaded", studyId: activeStudyOf(workspace).id, runId: "run-local-1", bundle: { ...staticResults("run-local-1"), variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "Down" } as never }) }));
    const active = () => workspace.select.resultData(workspace.store.getState())!.activeVariantId;
    press(",");
    expect(active()).toBe("Down");
    press(".");
    await vi.waitFor(() => expect(active()).toBe("Side"));
    press(".");
    press(",");
    await vi.waitFor(() => expect(active()).toBe("Down"));
  });

  test("single keys act on the picked faces, before anything else they do", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const { store, selection } = workspace;
    // This sample opens on its load, whose faces are not picked for something new.
    selection.goToStep("model");
    const study = () => activeStudyOf(workspace);
    const pick = (id: string) => selection.pickFace(store.getState().document.displayModel!.faces.find((face) => face.id === id)!);
    const held = study().constraints.length;
    press("s");
    expect(study().constraints).toHaveLength(held);
    pick("face-web-front");
    const input = document.body.appendChild(document.createElement("input"));
    press("s", {}, input);
    press("s", { ctrlKey: true });
    input.remove();
    expect(study().constraints).toHaveLength(held);
    press("s");
    expect(study().constraints).toHaveLength(held + 1);
    // Its form is open now, and its own faces are not picked for something new.
    press("f");
    expect(study().loads).toHaveLength(1);
    selection.pickFace(store.getState().document.displayModel!.faces.find(({ id }) => id === "face-web-front")!, undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } });
    press("f");
    expect(study().loads).toHaveLength(2);
    expect(store.getState()).toMatchObject({ navigation: { activeStep: "loads", openEntry: { id: study().loads[1]!.id } }, selection: { primaryFaceId: "face-web-front" } });
  });

  test("single keys do nothing behind a dialog, on the start screen, or when switched off", async () => {
    const { workspace } = start();
    await workspace.projects.loadSample();
    const fits = () => workspace.store.getState().viewer.fitSignal;
    const before = fits();
    press("h");
    expect(fits()).toBe(before + 1);
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    press("h");
    dialog.remove();
    workspace.projects.showStart();
    press("h");
    workspace.projects.returnToWorkspace();
    workspace.toggleSingleKeyShortcuts();
    press("h");
    expect(fits()).toBe(before + 1);
    workspace.toggleSingleKeyShortcuts();
    press("h");
    expect(fits()).toBe(before + 2);
  });
});
