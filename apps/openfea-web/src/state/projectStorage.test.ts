import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY } from "../autosaveStorage";
import { createProjectLibrary } from "../lib/projectLibrary";
import { projectJournalKey } from "../lib/projectShelf";
import type { LocalResultBundle } from "../projectFile";
import { commitProject, openDocument } from "./projectDocument";
import { PartRegistry } from "./projectParts";
import { projectRecordOf, restoredWorkspaceState, type ProjectRecord } from "./projectRecord";
import { createProjectStorage } from "./projectStorage";
import { resultSessionReducer } from "./resultSession";
import { deriveStudyForType } from "./studyCommands";
import { legacyAutosave, memoryStorage, sampleProject, staticResults } from "./testSupport";
import { initialWorkspaceState, patchSlice } from "./workspaceState";

const { project, displayModel, study } = await sampleProject();
const cadModel = { ...displayModel, nativeCad: { format: "step", filename: "part.step", contentBase64: "U1RFUA==" } } as typeof displayModel;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

function setup(initial: Record<string, string> = {}) {
  const storage = memoryStorage(initial);
  const results = new Map<string, LocalResultBundle>();
  const library = createProjectLibrary();
  const open = () => createProjectStorage({
    library,
    storage,
    results: { save: async (key, bundle) => void results.set(key, bundle), load: async (key) => results.get(key) ?? null }
  });
  return { storage, results, library, open, projects: open() };
}

function recordOf(name = "Bracket", savedAt?: string): ProjectRecord {
  const document = commitProject(openDocument(project, cadModel), { label: "Rename project" }, { ...project, name });
  return projectRecordOf(initialWorkspaceState({ document, navigation: { homeRequested: false, activeStep: "loads" }, viewer: { resultMode: "temperature" } }), savedAt)!;
}

function splitRecord(record: ProjectRecord) {
  const { setup: value, parts } = new PartRegistry().split(record);
  return { setup: value, parts, partIds: [...parts.keys()] };
}

describe("saving and opening", () => {
  test("a project opens as it was saved: studies, history, step and view", async () => {
    const { projects, open } = setup();
    const slot = projects.newSlot();
    const record = recordOf("Lift arm");
    await projects.save(slot, record, false);
    const opened = await open().open(slot.id);
    expect(opened).toMatchObject({ unsaved: false, untouched: false });
    expect(opened?.record).toEqual(JSON.parse(JSON.stringify(record)));
    const state = restoredWorkspaceState(opened!.record);
    expect(state.navigation).toEqual({ homeRequested: false, activeStep: "loads", openEntry: null });
    expect(state.viewer.resultMode).toBe("temperature");
    expect(state.document.undo.map((entry) => entry.label)).toEqual(["Rename project"]);
  });

  test("a small edit does not write the CAD file again", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("One"), false);
    const partIds = [...(await library.load(slot.id))!.parts.keys()];
    const reopened = open();
    const opened = (await reopened.open(slot.id))!;
    const save = vi.spyOn(IDBObjectStore.prototype, "put");
    const edited = { ...opened.record, project: { ...opened.record.project, name: "Two" } };
    await reopened.save(opened.slot, edited, false);
    expect(save.mock.calls.filter(([value]) => "partId" in value)).toEqual([]);
    save.mockRestore();
    expect([...(await library.load(slot.id))!.parts.keys()]).toEqual(partIds);
    expect((await open().open(slot.id))?.record.displayModel.nativeCad?.contentBase64).toBe("U1RFUA==");
  });

  test("two tabs on one project end up with a project each", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("Original"), false);
    const [first, second] = [open(), open()];
    const [firstTab, secondTab] = [(await first.open(slot.id))!, (await second.open(slot.id))!];
    expect(await first.save(firstTab.slot, recordOf("First tab"), false)).toBe("saved");
    expect(await second.save(secondTab.slot, recordOf("Second tab"), false)).toBe("saved as copy");
    expect(await second.save(secondTab.slot, recordOf("Second tab again"), false)).toBe("saved");
    expect((await library.list()).map((entry) => entry.name).sort()).toEqual(["First tab", "Second tab again"]);
  });

  test("an unreadable record does not open as an empty project", async () => {
    const { library, projects } = setup();
    await library.save({ entry: { id: "x", name: "x", savedAt: 1, lastOpenedAt: 1, studyCount: 0, resultKeys: [], untouched: false }, setup: { version: 99 }, parts: new Map(), partIds: [], baseRevision: 0 });
    expect(await projects.open("x")).toBeNull();
    expect(await projects.open("missing")).toBeNull();
  });
});

describe("edits in the last moments before the page closes", () => {
  test("come back from the journal when it is newer than the saved project", async () => {
    const { projects, storage, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("Saved", "2026-01-01T00:00:00.000Z"), false);
    expect(projects.writeJournal(slot, recordOf("Edited", "2026-01-01T00:00:05.000Z"))).toBe(true);
    expect(storage.getItem(projectJournalKey(slot.id))).not.toContain("U1RFUA==");
    const opened = (await open().open(slot.id))!;
    expect(opened.unsaved).toBe(true);
    expect(opened.record.project.name).toBe("Edited");
    await projects.save(opened.slot, opened.record, false);
    expect(storage.getItem(projectJournalKey(slot.id))).toBeNull();
  });

  test("an older journal is ignored", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    projects.writeJournal(slot, recordOf("Older", "2026-01-01T00:00:00.000Z"));
    await library.save({ entry: { id: slot.id, name: "", savedAt: 1, lastOpenedAt: 1, studyCount: 1, resultKeys: [], untouched: false }, ...splitRecord(recordOf("Newer", "2026-01-01T00:00:09.000Z")), baseRevision: 0 });
    expect((await open().open(slot.id))?.record.project.name).toBe("Newer");
  });

  test("without room for the undo history, the project itself is still written", async () => {
    const { storage, projects } = setup();
    const { setItem } = storage;
    storage.setItem = (key, value) => {
      if (value.includes("Rename project")) throw new Error("QuotaExceededError");
      setItem(key, value);
    };
    expect(projects.writeJournal(projects.newSlot(), recordOf("Large"))).toBe(true);
  });
});

describe("the project of an earlier version", () => {
  const autosave = legacyAutosave(project, cadModel, { results: staticResults("run-old"), ui: { undoStack: [{ ...project, name: "Before" }] } });

  test("opens with its results and history", async () => {
    const { projects } = setup({ [AUTOSAVE_STORAGE_KEY]: autosave });
    const opened = (await projects.openLast())!;
    expect(opened.record.project.name).toBe(project.name);
    expect(opened.record.undo).toMatchObject([{ label: "Earlier change", project: { name: "Before" } }]);
    expect(opened.bundles[study.id]).toMatchObject({ completedRunId: "run-old", summary: { maxStress: 3 } });
    expect(opened.record.ui).toMatchObject({ activeStep: "results", resultMode: "displacement" });
    expect(opened.unsaved).toBe(true);
  });

  test("is removed from its old place only after the library holds the project and its results", async () => {
    const { projects, storage, results, open } = setup({ [AUTOSAVE_STORAGE_KEY]: autosave });
    const opened = (await projects.openLast())!;
    await projects.save(opened.slot, opened.record, false);
    // The results are not stored yet, so the old copy stays.
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
    results.set(opened.record.results[study.id]!.storedAs!, opened.bundles[study.id]!);
    await projects.save(opened.slot, opened.record, false);
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
    const moved = (await open().open(opened.slot.id))!;
    expect(moved.record.project).toEqual(opened.record.project);
    expect(await open().loadResults(moved.record.results[study.id]!.storedAs!)).toMatchObject({ summary: { maxStress: 3 } });
  });

  test("stays where it is when the library cannot be written", async () => {
    const { projects, storage, open } = setup({ [AUTOSAVE_STORAGE_KEY]: autosave });
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("Storage is disabled."); } });
    const opened = (await projects.openLast())!;
    await expect(projects.save(opened.slot, opened.record, false)).rejects.toThrow("Storage is disabled.");
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
    // Edits made meanwhile are in the journal, and are what opens next time.
    projects.writeJournal(opened.slot, { ...opened.record, savedAt: new Date().toISOString(), project: { ...opened.record.project, name: "Edited" } });
    expect((await open().openLast())?.record.project.name).toBe("Edited");
  });

  test("a newer autosave written by another tab of the earlier version is not removed", async () => {
    const { projects, storage, results } = setup({ [AUTOSAVE_STORAGE_KEY]: autosave });
    const opened = (await projects.openLast())!;
    results.set(opened.record.results[study.id]!.storedAs!, opened.bundles[study.id]!);
    const newer = legacyAutosave({ ...project, name: "Newer" }, cadModel, { savedAt: "2026-02-02T00:00:00.000Z" });
    storage.setItem(AUTOSAVE_STORAGE_KEY, newer);
    await projects.save(opened.slot, opened.record, false);
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(newer);
  });

  test("keeps the mark of outdated results", async () => {
    // It used to be dropped on reload, so results of an older setup came back as current ones.
    const { projects } = setup({ [AUTOSAVE_STORAGE_KEY]: legacyAutosave(project, displayModel, { results: staticResults("run-old"), ui: { resultsOutdatedBy: "Load updated." } }) });
    const opened = (await projects.openLast())!;
    expect(restoredWorkspaceState(opened.record).results[study.id]).toMatchObject({ outdatedBy: "Load updated." });
  });

  test("a later look of the workspace saved beside it is used and removed with it", async () => {
    const ui = JSON.stringify({ version: 1, savedAt: "2026-01-02T03:05:00.000Z", ui: { activeStep: "mesh", undoStack: [], redoStack: [], logs: [] } });
    const { projects, storage } = setup({ [AUTOSAVE_STORAGE_KEY]: legacyAutosave(project, displayModel), [AUTOSAVE_UI_STORAGE_KEY]: ui });
    const opened = (await projects.openLast())!;
    expect(opened.record.ui.activeStep).toBe("mesh");
    await projects.save(opened.slot, opened.record, false);
    expect([...storage.items.keys()]).toEqual([]);
  });
});

describe("results in a record", () => {
  test("belong to their study, also while only the history holds it", () => {
    const modal = deriveStudyForType(study, "modal_analysis", { id: "study-modal", name: "Modal" });
    const document = { ...openDocument(project, displayModel), undo: [{ label: "Delete study", project: { ...project, studies: [study, modal] }, activeStudyId: modal.id }] };
    const session = (studyId: string, runId: string) => ({ type: "completed", studyId, runId, bundle: staticResults(runId), inputsSignature: "A", currentSignature: "A", elapsedMs: 1 }) as const;
    let state = initialWorkspaceState({ document });
    for (const [studyId, runId] of [[study.id, "run-1"], [modal.id, "run-2"], ["study-gone", "run-3"]] as const) state = { ...state, results: resultSessionReducer(state.results, session(studyId, runId)) };
    const record = projectRecordOf(patchSlice(state, "viewer", {}))!;
    expect(Object.entries(record.results).map(([studyId, ref]) => [studyId, ref.runId])).toEqual([[study.id, "run-1"], [modal.id, "run-2"]]);
    expect(JSON.stringify(record.results)).not.toContain("values");
  });
});
