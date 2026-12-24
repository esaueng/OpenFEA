import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PackedCasePicture, PackedSurface, RunCopy } from "../runCopy";
import { limitStorage } from "../state/testSupport";
import { loadLocalRunResults, saveLocalRunResults } from "./localResultsStore";
import { createProjectLibrary, type LibrarySave } from "./projectLibrary";
import { createProjectShelf } from "./projectShelf";
import { deleteRunCopies, keptRuns, loadRunCopy, loadRunPicture, PICTURE_BUDGET_BYTES, saveRunCopy, withPictureRoom, type RunPicture } from "./runCopyStore";

const HOUR = 60 * 60 * 1000;
const HALF = PICTURE_BUDGET_BYTES / 2;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

const copyOf = (runId: string, ...caseIds: string[]) => ({ version: 1, runId, savedAt: Date.now(), cases: (caseIds.length ? caseIds : [""]).map((id) => ({ id })) }) as unknown as RunCopy;
const surface: PackedSurface = { id: "surface", nodes: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), triangles: Uint32Array.of(0, 1, 2) };
const picture: PackedCasePicture = { fields: [{ id: "stress", runId: "run", type: "stress", location: "node", min: 1, max: 3, units: "MPa", surfaceMeshRef: "surface", values: Float32Array.of(1, 2, 3) }] };

/** A picture of the given size in all, without holding that much. */
const pictures = (bytes = 100, ...caseIds: string[]): RunPicture[] => [
  { content: surface, bytes: bytes / 2 },
  ...(caseIds.length ? caseIds : [""]).map((caseId) => ({ caseId, content: picture, bytes: bytes / 2 / (caseIds.length || 1) }))
];

/** One run an hour. */
async function saveRuns(bytes: number, ...runIds: string[]) {
  for (const [index, runId] of runIds.entries()) {
    vi.setSystemTime(Date.now() + HOUR);
    await saveRunCopy(copyOf(runId), pictures(bytes), runIds.slice(0, index + 1));
  }
}

async function saveProject(id: string, runIds: string[] | undefined, resultKeys: string[] = [], savedAt = 1) {
  const save: LibrarySave = { entry: { id, name: id, savedAt, lastOpenedAt: 1, studyCount: 1, resultKeys, ...(runIds ? { runIds } : {}), untouched: false }, setup: {}, parts: new Map(), partIds: [], baseRevision: 0 };
  await createProjectLibrary().save(save);
}

const withPicture = async () => [...await keptRuns()].flatMap(([runId, { hasPicture }]) => (hasPicture ? runId : []));
const withFigures = async () => [...(await keptRuns()).keys()];

describe("light copies of runs", () => {
  test("read back as they were stored, one load case at a time", async () => {
    const copy = copyOf("run-1", "wind", "snow");
    await saveRunCopy(copy, pictures(100, "wind", "snow"), []);
    expect(await loadRunCopy("run-1")).toEqual({ copy, picturedCases: ["wind", "snow"] });
    expect(await loadRunPicture("run-1", "snow")).toEqual({ surface, picture });
    expect(await loadRunPicture("run-1", "ice")).toBeNull();
    expect(await loadRunCopy("run-2")).toBeNull();
  });

  test("beyond the budget of their project the oldest pictures go, and the figures stay", async () => {
    await saveRuns(HALF, "a", "b", "c");
    expect(await withPicture()).toEqual(["b", "c"]);
    expect(await withFigures()).toEqual(["a", "b", "c"]);
    expect((await loadRunCopy("a"))?.picturedCases).toEqual([]);
    expect(await loadRunPicture("a", "")).toBeNull();
  });

  test("the budget counts for each project", async () => {
    await saveRuns(HALF, "a", "b");
    await saveRuns(HALF, "x", "y");
    expect(await withPicture()).toEqual(["a", "b", "x", "y"]);
  });

  test("a run that is larger than the budget keeps the cases that come first", async () => {
    await saveRunCopy(copyOf("run-1", "wind", "snow", "ice"), pictures(PICTURE_BUDGET_BYTES * 1.2, "wind", "snow", "ice"), []);
    expect((await loadRunCopy("run-1"))?.picturedCases).toEqual(["wind", "snow"]);
  });

  test("are not possible without storage, as in some private windows", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(saveRunCopy(copyOf("run-1"), pictures(), [])).rejects.toThrow("does not offer storage");
    await expect(loadRunCopy("run-1")).rejects.toThrow("does not offer storage");
  });
});

describe("when the storage is full", () => {
  /** Without limit until a test sets what is left. */
  let room: { left: number };
  beforeEach(() => {
    room = { left: Infinity };
    const storage = limitStorage(room);
    return () => storage.restore();
  });

  test("the oldest pictures of any project make room for a new one", async () => {
    await saveRuns(HALF, "a");
    await saveRuns(HALF, "b");
    // The figures of the new run, and none of its picture.
    room.left = 100;
    await saveRuns(HALF, "c");
    expect(await withPicture()).toEqual(["b", "c"]);
    expect(await withFigures()).toEqual(["a", "b", "c"]);
  });

  test("full results take the room of as many pictures as they need, before they lose anything themselves", async () => {
    await saveRuns(HALF, "a", "b", "c");
    room.left = 0;
    const results = { summary: "new", volumeMesh: { points: "p".repeat(300) } };
    await saveLocalRunResults("new", results);
    expect(await loadLocalRunResults("new")).toEqual(results);
    expect(await withPicture()).toEqual(["c"]);
    expect(await withFigures()).toEqual(["a", "b", "c"]);
  });

  test("results of any size try only a few times, because each try writes them all again", async () => {
    for (let project = 0; project < 10; project += 1) await saveRuns(HALF, `b${project}`, `c${project}`);
    let tries = 0;
    // Needs the room of 8 of the 20 pictures.
    const save = async () => {
      tries += 1;
      if ((await withPicture()).length > 12) throw new Error("full", { cause: new DOMException("full", "QuotaExceededError") });
      return "saved";
    };
    expect(await withPictureRoom(save)).toBe("saved");
    expect(tries).toBe(5);
    expect(await withPicture()).toHaveLength(5);
  });

  test("a copy takes no room from full results", async () => {
    const results = { summary: "p".repeat(1000) };
    await saveLocalRunResults("full", results);
    room.left = 0;
    await expect(saveRunCopy(copyOf("run-1"), pictures(), [])).rejects.toThrow("Browser storage is full.");
    expect(await loadLocalRunResults("full")).toEqual(results);
    expect(await withFigures()).toEqual([]);
  });

  test("the figures are kept where no picture fits", async () => {
    room.left = 100;
    await saveRunCopy(copyOf("run-1"), pictures(), []);
    expect(await loadRunCopy("run-1")).toMatchObject({ picturedCases: [] });
  });
});

describe("copies of runs that no project lists", () => {
  test("go after a day, and those of a project stay", async () => {
    await saveRuns(100, "listed", "orphan");
    await saveProject("project-1", ["listed"]);
    vi.setSystemTime(Date.now() + 22 * HOUR);
    await saveRuns(100, "later");
    expect(await withFigures()).toEqual(["listed", "orphan", "later"]);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    await saveRuns(100, "latest");
    expect(await withFigures()).toEqual(["listed", "later", "latest"]);
  });

  test("stay when an earlier version of the app has saved a project since, which does not say what runs it has", async () => {
    await saveRuns(100, "before", "after");
    // Between the two.
    await saveProject("project-1", undefined, [], 1.5 * HOUR);
    vi.setSystemTime(Date.now() + 48 * HOUR);
    await saveRuns(100, "later");
    expect(await withFigures()).toEqual(["before", "later"]);
  });

  test("stay while the library cannot be read", async () => {
    await saveRuns(100, "orphan");
    vi.setSystemTime(Date.now() + 48 * HOUR);
    const { open } = IDBFactory.prototype;
    vi.spyOn(IDBFactory.prototype, "open").mockImplementation(function (this: IDBFactory, name, version) {
      if (name === "openfea-project-library") throw new Error("unreadable");
      return open.call(this, name, version);
    });
    await saveRuns(100, "later");
    vi.restoreAllMocks();
    expect(await withFigures()).toEqual(["orphan", "later"]);
  });

  test("go with their project, unless a copy of it lists them too", async () => {
    await saveRuns(100, "own", "shared");
    await saveProject("project-1", ["own", "shared"]);
    await saveProject("project-2", ["shared"]);
    // Saved by an earlier version.
    await saveProject("project-3", undefined);
    await createProjectShelf(createProjectLibrary(), null).remove("project-1");
    expect(await withFigures()).toEqual(["shared"]);
  });
});

test("a picture is not written to a copy that another tab removed or emptied meanwhile", async () => {
  function* interrupted(): Generator<RunPicture> {
    const [first, ...rest] = pictures(100, "wind");
    yield first!;
    // Asked for before the next picture is.
    void deleteRunCopies(["run-1"]);
    yield* rest;
  }
  await saveRunCopy(copyOf("run-1", "wind"), interrupted(), []);
  expect(await loadRunCopy("run-1")).toBeNull();
  expect(await loadRunPicture("run-1", "wind")).toBeNull();
});

test("two tabs that save at the same time both keep their run", async () => {
  await Promise.all([saveRunCopy(copyOf("tab-1", "a", "b"), pictures(100, "a", "b"), ["tab-1"]), saveRunCopy(copyOf("tab-2", "a", "b"), pictures(100, "a", "b"), ["tab-2"])]);
  expect((await loadRunCopy("tab-1"))?.picturedCases).toEqual(["a", "b"]);
  expect((await loadRunCopy("tab-2"))?.picturedCases).toEqual(["a", "b"]);
});

test("a surface that was stored before the page closed is no picture yet", async () => {
  await saveRunCopy(copyOf("run-1"), pictures().slice(0, 1), []);
  expect((await keptRuns()).get("run-1")).toEqual({ hasPicture: false });
  expect((await loadRunCopy("run-1"))?.picturedCases).toEqual([]);
});
