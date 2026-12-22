import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { memoryStorage } from "../state/testSupport";
import { loadLocalRunResults, saveLocalRunResults } from "./localResultsStore";
import { createProjectLibrary, type LibrarySave } from "./projectLibrary";
import { createProjectShelf, projectJournalKey } from "./projectShelf";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

const library = createProjectLibrary();

function save(id: string, patch: Partial<LibrarySave> = {}, entry: Partial<LibrarySave["entry"]> = {}): LibrarySave {
  return {
    entry: { id, name: id, savedAt: 1, lastOpenedAt: 1, studyCount: 1, resultKeys: [], untouched: false, ...entry },
    setup: { project: { name: id } },
    parts: new Map(),
    partIds: [],
    baseRevision: 0,
    ...patch
  };
}

describe("the project library", () => {
  test("lists the most recently opened project first", async () => {
    await library.save(save("old", {}, { lastOpenedAt: 1 }));
    await library.save(save("new", {}, { lastOpenedAt: 3 }));
    await library.save(save("middle", {}, { lastOpenedAt: 2 }));
    expect((await library.list()).map((entry) => entry.id)).toEqual(["new", "middle", "old"]);
  });

  test("a part is written once and dropped when the setup no longer refers to it", async () => {
    const model = { contentBase64: "STEP" };
    await library.save(save("a", { parts: new Map<string, object>([["cad", model], ["mesh", { nodes: 1 }]]), partIds: ["cad", "mesh"] }));
    await library.save(save("b", { parts: new Map([["cad", { contentBase64: "other" }]]), partIds: ["cad"] }));
    await library.save(save("a", { partIds: ["cad"], baseRevision: 1 }));
    expect((await library.load("a"))?.parts).toEqual(new Map([["cad", model]]));
    expect((await library.load("b"))?.parts.get("cad")).toEqual({ contentBase64: "other" });
  });

  test("a save based on an older revision changes nothing", async () => {
    await library.save(save("a"));
    expect(await library.save(save("a", { baseRevision: 1 }, { name: "First tab" }))).toEqual({ status: "saved", revision: 2 });
    expect(await library.save(save("a", { baseRevision: 1 }, { name: "Second tab" }))).toEqual({ status: "conflict" });
    expect((await library.load("a"))?.entry.name).toBe("First tab");
  });

  test("a rename reaches the project itself", async () => {
    await library.save(save("a"));
    await library.rename("a", "Lift arm");
    const stored = await library.load("a");
    expect(stored?.entry).toMatchObject({ name: "Lift arm", revision: 2 });
    expect(stored?.setup).toEqual({ project: { name: "Lift arm" } });
  });
});

describe("the project shelf", () => {
  test("deleting a project deletes the results only it shows, and its journal", async () => {
    const storage = memoryStorage({ [projectJournalKey("a")]: "{}", [projectJournalKey("b")]: "{}" });
    await saveLocalRunResults("own", {});
    await saveLocalRunResults("shared", {});
    await library.save(save("a", { partIds: ["cad"], parts: new Map([["cad", {}]]) }, { resultKeys: ["own", "shared"] }));
    await library.save(save("b", {}, { resultKeys: ["shared"] }));
    await createProjectShelf(library, storage).remove("a");
    expect(await library.load("a")).toBeNull();
    expect((await library.list()).map((entry) => entry.id)).toEqual(["b"]);
    expect(await loadLocalRunResults("own")).toBeNull();
    expect(await loadLocalRunResults("shared")).not.toBeNull();
    expect([storage.getItem(projectJournalKey("a")), storage.getItem(projectJournalKey("b"))]).toEqual([null, "{}"]);
  });
});
