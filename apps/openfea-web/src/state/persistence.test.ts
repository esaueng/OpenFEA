// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createPersistence } from "./persistence";
import type { ProjectRecord } from "./projectRecord";
import type { ProjectSlot } from "./projectStorage";
import { runtimeFor, sampleWorkspace } from "./testSupport";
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
    saveResults: vi.fn(async () => undefined)
  };
  const shelf = { remove: vi.fn(async () => undefined) };
  const persistence = createPersistence(runtime, storage as never, shelf as never);
  const stop = persistence.start();
  persistence.enterNewProject({ untouched: false });
  await persistence.flush();
  saves.length = 0;
  return { ...runtime, saves, storage, persistence, stop, documents: createDocumentActions(runtime) };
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

  test("an edit whose save was still running when the page closed is in the journal", async () => {
    // It was in neither place: IndexedDB drops the write, and the journal took only edits no save had started for.
    const { documents, storage } = await workspace();
    let finish = () => undefined as void;
    storage.save.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve("saved"); }));
    documents.renameProject("In flight");
    await vi.advanceTimersByTimeAsync(900);
    expect(storage.save).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.writeJournal).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ project: expect.objectContaining({ name: "In flight" }) }));
    storage.writeJournal.mockClear();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.writeJournal).not.toHaveBeenCalled();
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
