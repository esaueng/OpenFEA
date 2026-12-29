import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, writeWorkspacePointer } from "../autosaveStorage";
import { saveLocalRunResults } from "../lib/localResultsStore";
import { createProjectLibrary } from "../lib/projectLibrary";
import { projectJournalKey } from "../lib/projectShelf";
import type { LocalResultBundle } from "../projectFile";
import { commitProject, openDocument } from "./projectDocument";
import { PartRegistry } from "./projectParts";
import { parseProjectRecord, projectRecordOf, restoredWorkspaceState, type ProjectRecord } from "./projectRecord";
import { createProjectStorage, type ProjectStorageOptions } from "./projectStorage";
import { resultSessionReducer } from "./resultSession";
import { deriveStudyForType } from "./studyCommands";
import { fakeLocks, legacyAutosave, memoryStorage, sampleProject, staticResults } from "./testSupport";
import { initialWorkspaceState, patchSlice } from "./workspaceState";

const { project, displayModel, study } = await sampleProject();
const cadModel = { ...displayModel, nativeCad: { format: "step", filename: "part.step", contentBase64: "U1RFUA==" } } as typeof displayModel;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  return () => vi.unstubAllGlobals();
});

function setup(initial: Record<string, string> = {}, { locks }: Pick<ProjectStorageOptions, "locks"> = {}) {
  const storage = memoryStorage(initial);
  const results = new Map<string, LocalResultBundle>();
  const library = createProjectLibrary();
  const open = () => createProjectStorage({
    library,
    storage,
    locks,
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

  test("the load that was open is open again, if it is still there", () => {
    const record = recordOf("Lift arm");
    const [load] = study.loads;
    const reopened = (openEntry: unknown) => restoredWorkspaceState(parseProjectRecord(JSON.parse(JSON.stringify({ ...record, ui: { ...record.ui, openEntry } })))!).navigation;
    const open = { kind: "load", id: load!.id };
    expect(reopened(open)).toEqual({ homeRequested: false, activeStep: "loads", openEntry: open });
    for (const other of [undefined, "L1", { kind: "load" }, { kind: "mesh", id: load!.id }, { kind: "load", id: "gone" }, { kind: "support", id: load!.id }]) {
      expect(reopened(other)).toEqual({ homeRequested: false, activeStep: "loads", openEntry: null });
    }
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
    expect(await second.save(secondTab.slot, recordOf("Second tab"), false)).toEqual({ copy: "Second tab" });
    expect(await second.save(secondTab.slot, recordOf("Second tab again"), false)).toBe("saved");
    expect((await library.list()).map((entry) => entry.name).sort()).toEqual(["First tab", "Second tab again"]);
  });

  test("a copy gets a name of its own, also in the history, when the name is taken", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("Bracket"), false);
    const tabs = [open(), open(), open()];
    const slots = await Promise.all(tabs.map(async (tab) => (await tab.open(slot.id))!.slot));
    await tabs[0]!.save(slots[0]!, recordOf("Bracket"), false);
    const { undo } = recordOf("Bracket");
    const edited = { ...recordOf("Bracket"), undo: [...undo, { label: "Edit load", project: { ...project, name: "Bracket" }, activeStudyId: null }] };
    expect(await tabs[1]!.save(slots[1]!, edited, false)).toEqual({ copy: "Bracket copy" });
    expect(await tabs[2]!.save(slots[2]!, edited, false)).toEqual({ copy: "Bracket copy 2" });
    expect((await library.list()).map((entry) => entry.name).sort()).toEqual(["Bracket", "Bracket copy", "Bracket copy 2"]);
    const copy = (await open().open(slots[1]!.id))!.record;
    expect([copy.project.name, ...copy.undo.map((entry) => entry.project.name)]).toEqual(["Bracket copy", undo[0]!.project.name, "Bracket copy"]);
  });

  test("a tab that only looked around does not hold up or fork the others", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("Original"), false);
    const [first, second] = [open(), open()];
    const [firstTab, secondTab] = [(await first.open(slot.id))!, (await second.open(slot.id))!];
    expect(await second.save(secondTab.slot, recordOf("Original"), false, false)).toBe("saved");
    expect(await first.save(firstTab.slot, recordOf("First tab"), false)).toBe("saved");
    expect(await second.save(secondTab.slot, recordOf("Original"), false, false)).toBe("outdated");
    expect((await library.list()).map((entry) => entry.name)).toEqual(["First tab"]);
    // An edit made in the older version is still not lost.
    expect(await second.save(secondTab.slot, recordOf("Second tab"), false)).toEqual({ copy: "Second tab" });
  });

  test("a project deleted in another tab is stored again when it is edited here", async () => {
    const { projects, library, open } = setup();
    const slot = projects.newSlot();
    await projects.save(slot, recordOf("Original"), false);
    const tab = open();
    const opened = (await tab.open(slot.id))!;
    await library.remove(slot.id);
    expect(await tab.save(opened.slot, recordOf("Original"), false, false)).toBe("outdated");
    expect(await tab.save(opened.slot, recordOf("Original"), false)).toBe("saved");
    expect((await open().open(slot.id))?.record.displayModel.nativeCad?.contentBase64).toBe("U1RFUA==");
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

describe("the journal of one tab and the saves of another", () => {
  /** Two tabs on one saved project. */
  async function twoTabs(options?: Pick<ProjectStorageOptions, "locks">) {
    const context = setup({}, options);
    const slot = context.projects.newSlot();
    await context.projects.save(slot, recordOf("Bracket", "2026-01-01T00:00:00.000Z"), false);
    const [first, second] = [context.open(), context.open()];
    const [firstTab, secondTab] = [(await first.open(slot.id))!, (await second.open(slot.id))!];
    const [firstSlot, secondSlot] = [firstTab.slot, secondTab.slot];
    const reopen = async () => (await context.open().open(slot.id))!;
    return { ...context, id: slot.id, first, second, firstTab, secondTab, firstSlot, secondSlot, reopen, names: async () => (await context.library.list()).map((entry) => entry.name).sort() };
  }

  test("edits that the other tab's save overtook are kept as a copy, once", async () => {
    // The journal used to win because it was written last, and the other tab's saved work was gone.
    const { storage, id, first, second, firstSlot, secondSlot, reopen, names, open, library } = await twoTabs();
    await first.save(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:05.000Z"), false);
    second.writeJournal(secondSlot, recordOf("Edited in B", "2026-01-01T00:00:09.000Z"));
    const opened = await reopen();
    expect(opened).toMatchObject({ unsaved: false, copies: ["Edited in B"], record: { project: { name: "Edited in A" } } });
    expect(await names()).toEqual(["Edited in A", "Edited in B"]);
    expect(storage.getItem(projectJournalKey(id))).toBeNull();
    const copy = (await library.list()).find((entry) => entry.name === "Edited in B")!;
    expect((await open().open(copy.id))?.record.displayModel.nativeCad?.contentBase64).toBe("U1RFUA==");
    expect((await reopen()).copies).toEqual([]);
  });

  test("a tab that only looked around leaves nothing behind", async () => {
    const { storage, id, first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    await first.save(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:05.000Z"), false);
    second.writeJournal(secondSlot, recordOf("Bracket", "2026-01-01T00:00:09.000Z"), false);
    expect(await reopen()).toMatchObject({ copies: [], record: { project: { name: "Edited in A" } } });
    expect(await names()).toEqual(["Edited in A"]);
    expect(storage.getItem(projectJournalKey(id))).toBeNull();
  });

  test("where a tab was looking comes back while nobody edited", async () => {
    const { second, secondSlot, reopen } = await twoTabs();
    const looked = recordOf("Bracket", "2026-01-01T00:00:09.000Z");
    second.writeJournal(secondSlot, { ...looked, ui: { ...looked.ui, activeStep: "mesh" } }, false);
    expect(await reopen()).toMatchObject({ unsaved: false, copies: [], record: { ui: { activeStep: "mesh" } } });
  });

  test("a later look of the other tab does not hide edits", async () => {
    const { first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    second.writeJournal(secondSlot, recordOf("Edited in B", "2026-01-01T00:00:05.000Z"));
    await first.save(firstSlot, recordOf("Bracket", "2026-01-01T00:00:07.000Z"), false, false);
    first.writeJournal(firstSlot, recordOf("Bracket", "2026-01-01T00:00:09.000Z"), false);
    expect(await reopen()).toMatchObject({ unsaved: true, copies: [], record: { project: { name: "Edited in B" } } });
    expect(await names()).toEqual(["Bracket"]);
  });

  test("a save does not remove the edits another tab left in the journal", async () => {
    const { first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    second.writeJournal(secondSlot, recordOf("Edited in B", "2026-01-01T00:00:05.000Z"));
    await first.save(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:09.000Z"), false);
    expect(await reopen()).toMatchObject({ copies: ["Edited in B"], record: { project: { name: "Edited in A" } } });
    expect(await names()).toEqual(["Edited in A", "Edited in B"]);
  });

  test("edits of both tabs are kept when both close before saving", async () => {
    const { first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    first.writeJournal(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:05.000Z"));
    second.writeJournal(secondSlot, recordOf("Edited in B", "2026-01-01T00:00:09.000Z"));
    expect(await reopen()).toMatchObject({ unsaved: true, copies: ["Edited in A"], record: { project: { name: "Edited in B" } } });
    expect(await names()).toEqual(["Bracket", "Edited in A"]);
  });

  test("a tab's own save that finished after it closed is not taken for another tab's", async () => {
    const { storage, id, second, secondSlot, reopen, names } = await twoTabs();
    second.writeJournal(secondSlot, recordOf("Second edit", "2026-01-01T00:00:09.000Z"));
    const left = storage.getItem(projectJournalKey(id))!;
    await second.save(secondSlot, recordOf("First edit", "2026-01-01T00:00:08.000Z"), false);
    storage.setItem(projectJournalKey(id), left);
    expect(await reopen()).toMatchObject({ unsaved: true, copies: [], record: { project: { name: "Second edit" } } });
    expect(await names()).toEqual(["First edit"]);
  });

  test("edits whose mesh the other tab's save removed come back without that mesh", async () => {
    const { library, first, second, firstTab, secondTab, firstSlot, secondSlot, reopen, open } = await twoTabs();
    const meshed = ({ record }: typeof firstTab, name: string, savedAt: string) => {
      const [current] = record.project.studies;
      const meshSettings = { ...current!.meshSettings, summary: { ...current!.meshSettings.summary, artifacts: { actualCoreModel: { model: name } } } };
      return { ...record, savedAt, project: { ...record.project, name, studies: [{ ...current!, meshSettings }] } } as unknown as ProjectRecord;
    };
    const mesh = meshed(secondTab, "Edited in B", "2026-01-01T00:00:03.000Z");
    await second.save(secondSlot, mesh, false);
    Object.assign(firstSlot, { revision: secondSlot.revision });
    await first.save(firstSlot, meshed(firstTab, "Edited in A", "2026-01-01T00:00:05.000Z"), false);
    second.writeJournal(secondSlot, { ...mesh, savedAt: "2026-01-01T00:00:09.000Z" });
    expect(await reopen()).toMatchObject({ copies: ["Edited in B"], record: { project: { name: "Edited in A" } } });
    const copy = (await library.list()).find((entry) => entry.name === "Edited in B")!;
    const { meshSettings } = (await open().open(copy.id))!.record.project.studies[0]!;
    expect(meshSettings).toEqual({ preset: study.meshSettings.preset, status: "not_started" });
  });

  describe("when the other tab gave the project another model", () => {
    /** What a tab has after an edit: the model it read from the library is the same object still. */
    const edited = ({ record }: { record: ProjectRecord }, name: string, savedAt: string): ProjectRecord => ({ ...record, savedAt, project: { ...record.project, name } });
    const other = { format: "step", filename: "other.step", contentBase64: "T1RIRVI=" } as const;
    const otherModel = (name: string, savedAt: string): ProjectRecord => {
      const record = recordOf(name, savedAt);
      return { ...record, displayModel: { ...record.displayModel, nativeCad: other } };
    };
    const parts = async (library: ReturnType<typeof createProjectLibrary>, id: string) => [...(await library.load(id))!.parts.values()].map((part) => (part as { filename?: string }).filename).filter(Boolean).sort();

    test("edits made on the model it replaced are still kept as a copy", async () => {
      // The journal leaves out what the library holds, and the other tab's save had removed it.
      const { id, first, second, firstSlot, secondTab, secondSlot, reopen, names, library, storage, open } = await twoTabs();
      await first.save(firstSlot, otherModel("Edited in A", "2026-01-01T00:00:05.000Z"), false);
      second.writeJournal(secondSlot, edited(secondTab, "Edited in B", "2026-01-01T00:00:09.000Z"));
      expect(await reopen()).toMatchObject({ copies: ["Edited in B"], unreadable: false, record: { project: { name: "Edited in A" }, displayModel: { nativeCad: { filename: "other.step" } } } });
      expect(await names()).toEqual(["Edited in A", "Edited in B"]);
      const copy = (await library.list()).find((entry) => entry.name === "Edited in B")!;
      expect((await open().open(copy.id))?.record.displayModel.nativeCad?.filename).toBe("part.step");
      expect(storage.getItem(projectJournalKey(id))).toBeNull();
    });

    test("the replaced model goes once no other tab and no journal needs it", async () => {
      const locks = fakeLocks();
      const { id, first, second, firstSlot, secondTab, secondSlot, reopen, library } = await twoTabs({ locks });
      first.showOpen(id);
      second.showOpen(id);
      await first.save(firstSlot, otherModel("Edited in A", "2026-01-01T00:00:05.000Z"), false);
      expect(await parts(library, id)).toEqual(["other.step", "part.step"]);
      second.writeJournal(secondSlot, edited(secondTab, "Edited in B", "2026-01-01T00:00:07.000Z"));
      second.showOpen(null);
      await first.save(firstSlot, otherModel("Edited again", "2026-01-01T00:00:08.000Z"), false);
      expect(await parts(library, id)).toEqual(["other.step", "part.step"]);
      expect((await reopen()).copies).toEqual(["Edited in B"]);
      await first.save(firstSlot, otherModel("Edited in the end", "2026-01-01T00:00:09.000Z"), false);
      expect(await parts(library, id)).toEqual(["other.step"]);
    });

    test("edits that can no longer be read are reported once", async () => {
      const { id, first, second, firstSlot, secondTab, secondSlot, reopen, names, storage } = await twoTabs({ locks: fakeLocks() });
      await first.save(firstSlot, otherModel("Edited in A", "2026-01-01T00:00:05.000Z"), false);
      second.writeJournal(secondSlot, edited(secondTab, "Edited in B", "2026-01-01T00:00:09.000Z"));
      expect(await reopen()).toMatchObject({ copies: [], unreadable: true, record: { project: { name: "Edited in A" } } });
      expect(await names()).toEqual(["Edited in A"]);
      expect(storage.getItem(projectJournalKey(id))).toBeNull();
      expect((await reopen()).unreadable).toBe(false);
    });

    test("a journal is not given up while the library cannot be read", async () => {
      const { id, second, secondTab, secondSlot, storage, open, library } = await twoTabs();
      second.writeJournal(secondSlot, edited(secondTab, "Edited in B", "2026-01-01T00:00:09.000Z"));
      storage.setItem("openfea.workspace.open-project.v1", JSON.stringify({ version: 1, projectId: id, themeMode: "dark" }));
      const load = vi.spyOn(library, "load").mockRejectedValueOnce(new Error("Project storage is blocked by another tab."));
      expect(await open().openLast()).toBeNull();
      load.mockRestore();
      expect((await open().openLast())?.record.project.name).toBe("Edited in B");
    });
  });

  describe("when two tabs continue the same journal", () => {
    async function bothContinue() {
      const context = await twoTabs();
      context.first.writeJournal(context.firstSlot, recordOf("Edited", "2026-01-01T00:00:05.000Z"));
      const [third, fourth] = [context.open(), context.open()];
      return { ...context, third, fourth, thirdTab: (await third.open(context.id))!, fourthTab: (await fourth.open(context.id))! };
    }

    test("and nobody edits, there is still one project", async () => {
      const { third, fourth, thirdTab, fourthTab, names, library } = await bothContinue();
      expect(await third.save(thirdTab.slot, thirdTab.record, false)).toBe("saved");
      expect(await fourth.save(fourthTab.slot, { ...fourthTab.record, savedAt: "2026-01-01T00:00:09.000Z" }, false)).toBe("saved");
      expect(await names()).toEqual(["Edited"]);
      // Neither has overtaken the other, so the first to edit goes on with the project.
      expect((await library.list())[0]?.revision).toBe(thirdTab.slot.revision);
      expect(await third.save(thirdTab.slot, recordOf("Edited again"), false)).toBe("saved");
      expect(await names()).toEqual(["Edited again"]);
    });

    test("and one edits first, it goes on with the project", async () => {
      const { third, fourth, thirdTab, fourthTab, names } = await bothContinue();
      await third.save(thirdTab.slot, thirdTab.record, false);
      expect(await fourth.save(fourthTab.slot, recordOf("Edited in the fourth"), false)).toBe("saved");
      expect(await names()).toEqual(["Edited in the fourth"]);
      expect(await third.save(thirdTab.slot, recordOf("Edited in the third"), false)).toEqual({ copy: "Edited in the third" });
    });

    test("and both edit, both versions are kept", async () => {
      const { third, fourth, thirdTab, fourthTab, names } = await bothContinue();
      await third.save(thirdTab.slot, recordOf("Edited in the third"), false);
      expect(await fourth.save(fourthTab.slot, recordOf("Edited in the fourth"), false)).toEqual({ copy: "Edited in the fourth" });
      expect(await names()).toEqual(["Edited in the fourth", "Edited in the third"]);
    });
  });

  test("a copy that cannot be stored yet stays in the journal", async () => {
    const { library, first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    await first.save(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:05.000Z"), false);
    second.writeJournal(secondSlot, recordOf("Edited in B", "2026-01-01T00:00:09.000Z"));
    const save = vi.spyOn(library, "save").mockRejectedValueOnce(new Error("Browser storage is full."));
    expect(await reopen()).toMatchObject({ copies: [], record: { project: { name: "Edited in A" } } });
    save.mockRestore();
    expect(await reopen()).toMatchObject({ copies: ["Edited in B"] });
    expect(await names()).toEqual(["Edited in A", "Edited in B"]);
  });

  test("edits whose own copy cannot be stored either come back after a reload", async () => {
    const { library, first, second, firstSlot, secondSlot, reopen, names } = await twoTabs();
    await first.save(firstSlot, recordOf("Edited in A", "2026-01-01T00:00:05.000Z"), false);
    const { save: write } = library;
    const save = vi.spyOn(library, "save").mockImplementationOnce(write).mockRejectedValueOnce(new Error("Browser storage is full."));
    const edited = recordOf("Edited in B", "2026-01-01T00:00:09.000Z");
    await expect(second.save(secondSlot, edited, false)).rejects.toThrow("Browser storage is full.");
    second.writeJournal(secondSlot, edited);
    save.mockRestore();
    expect(await reopen()).toMatchObject({ copies: ["Edited in B"] });
    expect(await names()).toEqual(["Edited in A", "Edited in B"]);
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

  test("stays one project when two tabs open it at once", async () => {
    const { library, open } = setup({ [AUTOSAVE_STORAGE_KEY]: autosave });
    const [first, second] = [open(), open()];
    const [firstTab, secondTab] = [(await first.openLast())!, (await second.openLast())!];
    expect(await first.save(firstTab.slot, { ...firstTab.record, savedAt: "2026-01-02T00:00:05.000Z" }, false)).toBe("saved");
    expect(await second.save(secondTab.slot, { ...secondTab.record, savedAt: "2026-01-02T00:00:06.000Z" }, false)).toBe("saved");
    // Nobody has overtaken anybody, so the first to edit goes on with the project.
    expect(await first.save(firstTab.slot, recordOf("Edited"), false)).toBe("saved");
    expect((await library.list()).map((entry) => entry.name)).toEqual(["Edited"]);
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

  describe("while its results cannot be stored", () => {
    async function moved() {
      const context = setup({ [AUTOSAVE_STORAGE_KEY]: autosave }, { locks: fakeLocks() });
      const opened = (await context.projects.openLast())!;
      await context.projects.save(opened.slot, opened.record, false);
      expect(context.storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
      const names = async () => (await context.library.list()).map((entry) => entry.name);
      return { ...context, opened, names, key: opened.record.results[study.id]!.storedAs! };
    }

    test("opens with the edits made since, not as it was then", async () => {
      const { projects, open, opened, names } = await moved();
      const edited = { ...opened.record, project: { ...opened.record.project, name: "Edited" } };
      await projects.save(opened.slot, edited, false);
      const again = (await open().openLast())!;
      expect(again.record.project.name).toBe("Edited");
      expect(again.slot.id).toBe(opened.slot.id);
      expect(again.unsaved).toBe(false);
      expect(await names()).toEqual(["Edited"]);
    });

    test("brings the results again, and goes from its old place once they are stored", async () => {
      const { storage, results, open, key } = await moved();
      const projects = open();
      const again = (await projects.openLast())!;
      expect(again.bundles[study.id]).toMatchObject({ completedRunId: "run-old", summary: { maxStress: 3 } });
      results.set(key, again.bundles[study.id]!);
      await projects.save(again.slot, again.record, false, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
      expect((await open().open(again.slot.id))!.bundles).toEqual({});
    });

    test("is not needed any more once the study was run again", async () => {
      const { projects, storage, open, opened } = await moved();
      const rerun = { ...opened.record, results: { [study.id]: { runId: "run-new", inputsSignature: null, elapsedMs: null, outdatedBy: null } } };
      await projects.save(opened.slot, rerun, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
      expect((await open().open(opened.slot.id))!.record.results[study.id]!.runId).toBe("run-new");
    });

    test("does not take the place of the project that was open last, and still opens with its results", async () => {
      const { projects, storage, open, opened } = await moved();
      const other = projects.newSlot("other");
      await projects.save(other, recordOf("Other"), false);
      writeWorkspacePointer({ projectId: "other", themeMode: "dark" }, storage, null);
      expect((await open().openLast())?.record.project.name).toBe("Other");
      expect((await open().open(opened.slot.id))?.bundles[study.id]).toMatchObject({ completedRunId: "run-old" });
    });
  });

  describe("while its results cannot be stored, edited in two tabs", () => {
    async function twoTabs() {
      const context = setup({ [AUTOSAVE_STORAGE_KEY]: autosave }, { locks: fakeLocks() });
      const [first, second] = [context.projects, context.open()];
      const firstTab = (await first.openLast())!;
      first.showOpen(firstTab.slot.id);
      await first.save(firstTab.slot, firstTab.record, false);
      const secondTab = (await second.openLast())!;
      second.showOpen(secondTab.slot.id);
      const edited = (name: string) => ({ ...firstTab.record, project: { ...firstTab.record.project, name } });
      const rerun = { ...edited("First tab"), results: { [study.id]: { runId: "run-new", inputsSignature: null, elapsedMs: null, outdatedBy: null } } };
      const key = firstTab.record.results[study.id]!.storedAs!;
      return { ...context, first, second, firstTab, secondTab, edited, rerun, key };
    }
    const oldResults = { completedRunId: "run-old", summary: { maxStress: 3 } };

    test("the copy brings the results too, however it is opened", async () => {
      const { first, second, firstTab, secondTab, edited, storage, open } = await twoTabs();
      expect(await first.save(firstTab.slot, edited("First tab"), false)).toBe("saved");
      expect(await second.save(secondTab.slot, edited("Second tab"), false)).toEqual({ copy: "Second tab" });
      const copyId = secondTab.slot.id;
      expect(copyId).not.toBe(firstTab.slot.id);
      writeWorkspacePointer({ projectId: copyId, themeMode: "dark" }, storage, null);
      for (const again of [await open().open(copyId), await open().openLast()]) {
        expect(again?.record.project.name).toBe("Second tab");
        expect(again?.bundles[study.id]).toMatchObject(oldResults);
      }
    });

    test("the old place keeps what only the copy still shows", async () => {
      const { first, second, firstTab, secondTab, edited, rerun, storage, results, open, key } = await twoTabs();
      await first.save(firstTab.slot, edited("First tab"), false);
      await second.save(secondTab.slot, edited("Second tab"), false);
      second.showOpen(null);
      await first.save(firstTab.slot, rerun, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
      const third = open();
      const again = (await third.open(secondTab.slot.id))!;
      results.set(key, again.bundles[study.id]!);
      await third.save(again.slot, again.record, false, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
    });

    test("the old place keeps what the other tab has not saved a copy of yet", async () => {
      const { first, second, firstTab, secondTab, edited, rerun, storage, open } = await twoTabs();
      await first.save(firstTab.slot, rerun, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
      await second.save(secondTab.slot, edited("Second tab"), false);
      expect((await open().open(secondTab.slot.id))!.bundles[study.id]).toMatchObject(oldResults);
    });

    test("the old place keeps what the journal of a closed tab still shows", async () => {
      const { first, second, firstTab, secondTab, edited, rerun, library, storage, open } = await twoTabs();
      second.writeJournal(secondTab.slot, edited("Second tab"));
      second.showOpen(null);
      await first.save(firstTab.slot, rerun, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
      await open().open(firstTab.slot.id);
      const copy = (await library.list()).find((entry) => entry.name === "Second tab")!;
      expect((await open().open(copy.id))!.bundles[study.id]).toMatchObject(oldResults);
    });

    test("the old place keeps what a journal shows that becomes a copy at that moment", async () => {
      const { first, second, firstTab, secondTab, edited, rerun, library, storage, open } = await twoTabs();
      second.writeJournal(secondTab.slot, edited("Second tab"));
      second.showOpen(null);
      // Another tab restores the journal while this one looks for what still shows the results.
      const list = library.list.bind(library);
      vi.spyOn(library, "list").mockImplementationOnce(async () => {
        const before = await list();
        await open().open(firstTab.slot.id);
        return before;
      });
      await first.save(firstTab.slot, rerun, false);
      expect(storage.getItem(projectJournalKey(firstTab.slot.id))).toBeNull();
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBe(autosave);
      const copy = (await library.list()).find((entry) => entry.name === "Second tab")!;
      expect((await open().open(copy.id))!.bundles[study.id]).toMatchObject(oldResults);
    });

    test("the old place goes once nothing shows the results any more", async () => {
      const { first, second, firstTab, rerun, storage } = await twoTabs();
      second.showOpen(null);
      await Promise.resolve();
      await first.save(firstTab.slot, rerun, false);
      expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
    });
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

describe("results of a project the library does not hold yet", () => {
  test("stay when other results are stored before it is saved", async () => {
    const projects = createProjectStorage({ storage: memoryStorage() });
    const keys = ["file-1", "file-2", "file-3", "file-4", "file-5", "file-6"];
    for (const key of keys) await projects.saveResults(key, staticResults(key));
    await saveLocalRunResults("unrelated", staticResults("unrelated"));
    const stored = async () => (await Promise.all(keys.map((key) => projects.loadResults(key)))).filter(Boolean);
    expect(await stored()).toHaveLength(6);
    const record = recordOf();
    const results = Object.fromEntries(keys.map((storedAs) => [storedAs, { runId: storedAs, storedAs, inputsSignature: null, elapsedMs: null, outdatedBy: null }]));
    await projects.save(projects.newSlot(), { ...record, results }, false);
    expect(await stored()).toHaveLength(6);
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
