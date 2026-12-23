// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createPersistence } from "./persistence";
import type { ProjectRecord } from "./projectRecord";
import type { ProjectSlot } from "./projectStorage";
import { resultSessionReducer } from "./resultSession";
import { runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { patchSlice } from "./workspaceState";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function workspace() {
  const runtime = runtimeFor(await sampleWorkspace());
  const saves: ProjectRecord[] = [];
  const storage = {
    newSlot: (id = "slot"): ProjectSlot => ({ id, revision: 0, openedAt: 0, storedParts: new Set() }),
    save: vi.fn(async (_slot: ProjectSlot, record: ProjectRecord) => { saves.push(record); return "saved" as const; }),
    writeJournal: vi.fn(() => true),
    showOpen: vi.fn(),
    saveResults: vi.fn(async () => undefined),
    removeMigratedAutosave: vi.fn(async () => undefined)
  };
  const shelf = { remove: vi.fn(async () => undefined) };
  const persistence = createPersistence(runtime, storage as never, shelf as never);
  const stop = persistence.start();
  persistence.enterNewProject({ untouched: false });
  await persistence.flush();
  saves.length = 0;
  return { ...runtime, saves, storage, shelf, persistence, stop, documents: createDocumentActions(runtime) };
}

describe("autosave", () => {
  test("waits for a pause in the edits, and then writes once", async () => {
    const { documents, saves } = await workspace();
    documents.renameProject("One");
    documents.renameProject("Two");
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(700);
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(saves.map((record) => record.project.name)).toEqual(["Two"]);
  });

  test("does not wait forever while edits keep coming", async () => {
    const { documents, saves } = await workspace();
    for (let index = 0; index < 12; index += 1) {
      documents.renameProject(`Edit ${index}`);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(saves.length).toBeGreaterThanOrEqual(1);
    expect(saves.length).toBeLessThanOrEqual(3);
  });

  test("is not kept busy by playback or progress", async () => {
    const { store, saves } = await workspace();
    store.update((state) => patchSlice(patchSlice(state, "navigation", { activeStep: "results" }), "playback", { playing: true }));
    await vi.advanceTimersByTimeAsync(1000);
    saves.length = 0;
    store.update((state) => patchSlice(state, "playback", { framePosition: 2, frameIndex: 2 }));
    store.update((state) => patchSlice(state, "run", { progress: 40 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves).toHaveLength(0);
  });

  test("tells an edit from looking around", async () => {
    // Two tabs in which nobody edited anything used to end up with a project each.
    const { store, documents, storage } = await workspace();
    const changed = () => (storage.save.mock.lastCall as unknown[] | undefined)?.[3];
    expect(changed()).toBe(true);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "loads" }));
    await vi.advanceTimersByTimeAsync(900);
    expect(storage.save).toHaveBeenCalledTimes(2);
    expect(changed()).toBe(false);
    documents.renameProject("Edited");
    await vi.advanceTimersByTimeAsync(900);
    expect(changed()).toBe(true);
    store.update((state) => patchSlice(state, "viewer", { showDimensions: true }));
    window.dispatchEvent(new Event("pagehide"));
    expect((storage.writeJournal.mock.lastCall as unknown[] | undefined)?.[2]).toBe(false);
  });

  test("an edit that could not be saved is still an edit at the next try", async () => {
    const { store, documents, storage } = await workspace();
    storage.save.mockRejectedValueOnce(new Error("Browser storage is full."));
    documents.renameProject("Edited");
    await vi.advanceTimersByTimeAsync(900);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "loads" }));
    await vi.advanceTimersByTimeAsync(900);
    expect((storage.save.mock.lastCall as unknown[] | undefined)?.[3]).toBe(true);
  });

  test("results that waited long for a project that could not be saved are stored again with it", async () => {
    // The browser removes them after a day, and the project was then saved with results that are gone.
    const { store, documents, storage } = await workspace();
    const hour = 60 * 60 * 1000;
    const session = { runId: "run-1", storedAs: "file-1", elapsedMs: null, inputsSignature: null, outdatedBy: null };
    const edit = async (name: string) => {
      documents.renameProject(name);
      await vi.advanceTimersByTimeAsync(900);
    };
    storage.save.mockRejectedValue(new Error("Browser storage is full."));
    store.update((state) => {
      const referenced = resultSessionReducer(state.results, { type: "referenced", studyId: "study-1", session, currentSignature: "x" });
      return { ...state, results: resultSessionReducer(referenced, { type: "loaded", studyId: "study-1", runId: "run-1", bundle: staticResults("run-1") }) };
    });
    await vi.advanceTimersByTimeAsync(900);
    await edit("Soon after");
    expect(storage.saveResults).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 25 * hour);
    storage.save.mockResolvedValue("saved");
    await edit("A day later");
    expect(storage.saveResults).toHaveBeenCalledTimes(2);
    // The library lists them now, so they stay.
    vi.setSystemTime(Date.now() + 25 * hour);
    await edit("Another day later");
    expect(storage.saveResults).toHaveBeenCalledTimes(2);
  });

  test("an edit whose save was still running when the page closed is in the journal", async () => {
    // It was in neither place: IndexedDB drops the write, and the journal took only edits no save had started for.
    const { documents, storage } = await workspace();
    let finish = () => undefined as void;
    storage.save.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve("saved"); }));
    documents.renameProject("In flight");
    await vi.advanceTimersByTimeAsync(900);
    expect(storage.save).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.writeJournal).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ project: expect.objectContaining({ name: "In flight" }) }), true);
    storage.writeJournal.mockClear();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.writeJournal).not.toHaveBeenCalled();
  });

  test("a form filled in while the next project was read is stored in the one that is left", async () => {
    const { documents, edits, persistence, saves } = await workspace();
    edits.register({ commit: () => documents.renameProject("Typed late") });
    await persistence.leaveProject();
    expect(saves.map((record) => record.project.name)).toEqual(["Typed late"]);
    expect(edits.any()).toBe(false);
  });

  test("goes on after a project could not be deleted", async () => {
    const { shelf, persistence, documents, saves } = await workspace();
    shelf.remove.mockRejectedValueOnce(new Error("Browser storage is unavailable."));
    await expect(persistence.discardProject()).rejects.toThrow("Browser storage is unavailable.");
    await expect(persistence.unsavedWork()).resolves.toBeNull();
    persistence.enterNewProject({ untouched: false });
    documents.renameProject("Next");
    await persistence.flush();
    expect(saves.at(-1)?.project.name).toBe("Next");
  });

  test("a stopped workspace saves what it has and then leaves storage alone", async () => {
    const { documents, saves, stop, storage } = await workspace();
    documents.renameProject("Last");
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves.map((record) => record.project.name)).toEqual(["Last"]);
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.writeJournal).not.toHaveBeenCalled();
  });
});
