import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { deleteLocalRunResults, deleteLocalRunVariantResults, loadLocalRunResults, loadLocalRunVariantResult, saveLocalRunResults, saveLocalRunVariantResult } from "./localResultsStore";
import { createProjectLibrary, type LibrarySave } from "./projectLibrary";
import { fakeLocks } from "../state/testSupport";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  return () => vi.unstubAllGlobals();
});

/** A project in the library that shows the given results. */
function projectShowing(resultKeys: string[], id = "project-1"): LibrarySave {
  return { entry: { id, name: "Bracket", savedAt: 1, lastOpenedAt: 1, studyCount: 1, resultKeys, untouched: false }, setup: {}, parts: new Map(), partIds: [], baseRevision: 0 };
}

async function saveRuns(...runIds: string[]) {
  for (const [index, runId] of runIds.entries()) {
    vi.setSystemTime(index * 1000);
    await saveLocalRunResults(runId, { summary: runId });
  }
}

async function storedRuns(...runIds: string[]) {
  const found = await Promise.all(runIds.map((runId) => loadLocalRunResults(runId)));
  return runIds.filter((_runId, index) => found[index] !== null);
}

describe("stored runs", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    return () => vi.useRealTimers();
  });

  test("read back exactly what was saved, long value lists included", async () => {
    const values = Array.from({ length: 5000 }, (_item, index) => index / 7);
    await saveLocalRunResults("run-1", { fields: [{ id: "f", values }], summary: { maxStress: 1 } });
    const loaded = await loadLocalRunResults<{ fields: Array<{ values: number[] }> }>("run-1");
    expect(loaded).toEqual({ fields: [{ id: "f", values }], summary: { maxStress: 1 } });
    expect(Array.isArray(loaded?.fields[0]?.values)).toBe(true);
  });

  test("without room for everything are kept without the values inside the part", async () => {
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, entry: { results?: object; result?: object }) {
      const content = entry.results ?? entry.result ?? {};
      if ("volumeMesh" in content || "volumeStates" in content) throw new DOMException("Full", "QuotaExceededError");
      return put.call(this, entry);
    } as typeof put);
    const volumeStates = [{ fields: [] }];
    await saveLocalRunResults("run-1", { summary: "kept", volumeMesh: {}, volumeStates, variants: [{ id: "a", volumeStates }] });
    await saveLocalRunVariantResult("run-1", "a", { id: "a", volumeStates });
    expect(await loadLocalRunResults("run-1")).toEqual({ summary: "kept", variants: [{ id: "a" }] });
    expect(await loadLocalRunVariantResult("run-1", "a")).toEqual({ id: "a" });
    vi.restoreAllMocks();
  });

  test("the oldest go beyond the last four when no project shows them", async () => {
    await saveRuns("a", "b", "c", "d", "e", "f");
    expect(await storedRuns("a", "b", "c", "d", "e", "f")).toEqual(["c", "d", "e", "f"]);
  });

  test("a run a stored project shows is never removed to make room", async () => {
    // Only the last four runs used to be kept, so a fifth run emptied the
    // results of an older study or project.
    await saveRuns("shown");
    await createProjectLibrary().save(projectShowing(["shown"]));
    await saveRuns("a", "b", "c", "d", "e");
    expect(await storedRuns("shown", "a", "b", "c", "d", "e")).toEqual(["shown", "b", "c", "d", "e"]);
  });

  describe("of a project that is saved after them", () => {
    const shown = ["a", "b", "c", "d", "e", "f"];

    /** The store as another tab loads it. */
    async function otherTab() {
      vi.resetModules();
      return { ...await import("./localResultsStore"), ...await import("./unlistedResults") };
    }

    async function storeWith({ saveUnlistedRunResults }: Pick<Awaited<ReturnType<typeof otherTab>>, "saveUnlistedRunResults">) {
      for (const [index, runId] of shown.entries()) {
        vi.setSystemTime(index * 1000);
        await saveUnlistedRunResults(runId, { summary: runId });
      }
    }

    test.each(["with", "without"])("are all kept, %s a lock manager", async (locks) => {
      vi.stubGlobal("navigator", locks === "with" ? { locks: fakeLocks() } : {});
      await storeWith(await otherTab());
      expect(await storedRuns(...shown)).toEqual(shown);
    });

    test("are not removed by another tab that stores a run meanwhile", async () => {
      vi.stubGlobal("navigator", { locks: fakeLocks() });
      const [importing, running] = [await otherTab(), await otherTab()];
      await storeWith(importing);
      vi.setSystemTime(10_000);
      await running.saveLocalRunResults("unrelated", { summary: "unrelated" });
      expect(await storedRuns(...shown, "unrelated")).toEqual([...shown, "unrelated"]);
    });

    test("go like others once the library listed them and no project shows them any more", async () => {
      vi.stubGlobal("navigator", { locks: fakeLocks() });
      const [importing, running] = [await otherTab(), await otherTab()];
      await storeWith(importing);
      await createProjectLibrary().save(projectShowing(shown));
      importing.releaseListedResults(shown);
      await running.saveLocalRunResults("g", { summary: "g" });
      expect(await storedRuns(...shown, "g")).toHaveLength(7);
      await createProjectLibrary().remove("project-1");
      vi.setSystemTime(10_000);
      await running.saveLocalRunResults("h", { summary: "h" });
      expect(await storedRuns(...shown, "g", "h")).toHaveLength(4);
    });
  });

  test("nothing is removed while the library cannot be read", async () => {
    await saveRuns("a", "b", "c", "d");
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name === "openfea-project-library") throw new Error("The library is broken.");
      return open(name, version);
    });
    await saveRuns("e", "f");
    expect(await storedRuns("a", "b", "c", "d", "e", "f")).toHaveLength(6);
  });

  test("deleting a run deletes its load cases", async () => {
    await saveRuns("a", "b");
    await saveLocalRunVariantResult("a", "case:side", { id: "case:side" });
    await saveLocalRunVariantResult("b", "case:side", { id: "case:side" });
    await deleteLocalRunResults(["a"]);
    expect(await storedRuns("a", "b")).toEqual(["b"]);
    await expect(loadLocalRunVariantResult("a", "case:side")).resolves.toBeNull();
    await expect(loadLocalRunVariantResult("b", "case:side")).resolves.not.toBeNull();
  });
});

describe("local run variant persistence", () => {
  test("saves, loads, and deletes independently keyed case payloads", async () => {
    await saveLocalRunVariantResult("run-1", "case:down", { id: "case:down", fields: [1] });
    await saveLocalRunVariantResult("run-1", "case:side", { id: "case:side", fields: [2] });
    await saveLocalRunVariantResult("run-2", "case:keep", { id: "case:keep", fields: [3] });

    await expect(loadLocalRunVariantResult("run-1", "case:side")).resolves.toEqual({ id: "case:side", fields: [2] });
    await deleteLocalRunVariantResults("run-1");
    await expect(loadLocalRunVariantResult("run-1", "case:down")).resolves.toBeNull();
    await expect(loadLocalRunVariantResult("run-1", "case:side")).resolves.toBeNull();
    await expect(loadLocalRunVariantResult("run-2", "case:keep")).resolves.toEqual({ id: "case:keep", fields: [3] });
  });
});
