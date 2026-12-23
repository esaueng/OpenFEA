import { readAutosavedWorkspace } from "../appPersistence";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, autosavedProjectId, getEditableStorage, readStorageItem, readWorkspacePointer, type EditableStorage } from "../autosaveStorage";
import { loadLocalRunResults, saveUnlistedRunResults } from "../lib/localResultsStore";
import { createProjectLibrary, type LibraryEntry, type LibraryStudy, type ProjectLibrary } from "../lib/projectLibrary";
import { projectJournalKey } from "../lib/projectShelf";
import { withPictureRoom } from "../lib/runCopyStore";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { LocalResultBundle } from "../projectFile";
import { ownRunIds } from "../runHistory";
import { withProjectName } from "./projectDocument";
import { PartRegistry } from "./projectParts";
import { parseProjectRecord, recordFromAutosave, type ProjectRecord } from "./projectRecord";
import { createProjectTabs, type TabLocks } from "./projectTabs";

/** The place an open project is saved to. */
export interface ProjectSlot {
  id: string;
  /** The library's save count this tab last saw; 0 until the first save. */
  revision: number;
  openedAt: number;
  /** The parts the library holds of it. */
  storedParts: ReadonlySet<string>;
  /** The page whose journal this project was continued from. */
  continuedFrom?: string;
  /** What that journal held, until this tab has saved. */
  continued?: ProjectRecord;
  /** The autosave of an earlier version this project came from, removed once the library holds it. */
  legacy?: LegacyAutosave;
}

interface StoredProject {
  entry: LibraryEntry;
  setup: unknown;
  parts: ReadonlyMap<string, unknown>;
}

interface LegacyAutosave {
  /** Of the project it is moved to. */
  id: string;
  workspace: string;
  ui: string | null;
  /** What its results are stored under. */
  resultKeys: string[];
}

interface MovableAutosave {
  record: ProjectRecord;
  bundles: Record<string, LocalResultBundle>;
  legacy: LegacyAutosave;
}

export interface OpenedProject {
  slot: ProjectSlot;
  record: ProjectRecord;
  /** Results that are in memory already, by study id. */
  bundles: Record<string, LocalResultBundle>;
  untouched: boolean;
  /** The project holds edits the library does not have yet. */
  unsaved: boolean;
  /** Names of the projects made from edits that another tab's save had overtaken. */
  copies: string[];
  /** Edits that a closed tab had not saved could not be read any more. */
  unreadable: boolean;
}

/** "outdated": another tab saved a newer version, and there was nothing but the look of the workspace to save. */
export type SaveOutcome = "saved" | "outdated" | { copy: string };

/** What one page had not saved when it closed. Pages of several tabs may each leave one for the same project. */
interface Journal {
  /** The page that wrote it. */
  writer: string;
  /** The library's revision that page had last seen. */
  baseRevision: number;
  /** False when only the look of the workspace was not saved. */
  changed: boolean;
  setup: unknown;
  parts: Array<[string, unknown]>;
}

export interface ProjectStorageOptions {
  library?: ProjectLibrary;
  storage?: EditableStorage | null;
  results?: { save: (key: string, bundle: LocalResultBundle) => Promise<void>; load: (key: string) => Promise<LocalResultBundle | null> };
  /** Null in a browser without a lock manager. */
  locks?: TabLocks | null;
}

export type ProjectStorage = ReturnType<typeof createProjectStorage>;

/** Reads and writes whole projects: the library, the journal beside it, and the autosave of earlier versions. */
export function createProjectStorage({
  library = createProjectLibrary(),
  storage = getEditableStorage(),
  results = { save: saveUnlistedRunResults, load: (key) => loadLocalRunResults<LocalResultBundle>(key) },
  locks = globalThis.navigator?.locks ?? null
}: ProjectStorageOptions = {}) {
  const registry = new PartRegistry();
  /** Names this page; the storage is created once per page. */
  const writer = crypto.randomUUID();
  const tabs = createProjectTabs(writer, locks);

  function newSlot(id: string = crypto.randomUUID()): ProjectSlot {
    return { id, revision: 0, openedAt: Date.now(), storedParts: new Set() };
  }

  /** The record behind a stored setup, or null when it cannot be read. */
  function readSetup(setup: unknown, parts: ReadonlyMap<string, unknown>): ProjectRecord | null {
    if (typeof setup !== "object" || setup === null || !("displayModel" in setup)) return null;
    const displayModel = registry.join(setup.displayModel, parts) as ProjectRecord["displayModel"] | null;
    const parsed = displayModel && parseProjectRecord({ ...setup, displayModel });
    if (!parsed) return null;
    const { nativeCad, visualMesh, coreCloudGeometry } = displayModel;
    return registry.join({
      ...parsed,
      // Checking a display model copies it. The stored objects keep their
      // identity instead, so the next save does not write them again.
      displayModel: { ...parsed.displayModel, ...(nativeCad ? { nativeCad } : {}), ...(visualMesh ? { visualMesh } : {}), ...(coreCloudGeometry ? { coreCloudGeometry } : {}) }
    }, parts) as ProjectRecord | null;
  }

  function readJournals(id: string): Journal[] {
    try {
      const journals: unknown = JSON.parse(readStorageItem(storage, projectJournalKey(id)) ?? "[]");
      return Array.isArray(journals) ? journals.filter((journal: Journal | null) => Array.isArray(journal?.parts)) : [];
    } catch {
      return [];
    }
  }

  function writeJournals(id: string, journals: readonly Journal[]): void {
    if (journals.length) storage?.setItem(projectJournalKey(id), JSON.stringify(journals));
    else storage?.removeItem(projectJournalKey(id));
  }

  function forgetJournals(id: string, isDone: (journal: Journal) => boolean): void {
    const journals = readJournals(id);
    const left = journals.filter((journal) => !isDone(journal));
    if (left.length < journals.length) writeJournals(id, left);
  }

  const isOwn = (journal: Journal, slot: ProjectSlot) => journal.writer === writer || journal.writer === slot.continuedFrom;

  /**
   * A journal leaves out the parts the library held. If one is gone all the
   * same, what needs it is left out: first the undo history, then the meshes,
   * which can be made again.
   */
  function readJournalled({ setup, parts }: Journal, stored: ReadonlyMap<string, unknown> | undefined): ProjectRecord | null {
    const known = new Map([...(stored ?? []), ...parts]);
    const present = { ...(setup as ProjectRecord), undo: [], redo: [] };
    return readSetup(setup, known) ?? readSetup(present, known) ?? readSetup({ ...present, project: withoutMeshes(present.project) }, known);
  }

  /** Whether another tab, or a journal that one left, may still need parts this tab's version no longer has. */
  async function isOlderVersionInUse(slot: ProjectSlot): Promise<boolean> {
    // In this order: a tab that closes writes its journal before it stops counting as open.
    return await tabs.isOpenElsewhere(slot.id) || readJournals(slot.id).some((journal) => journal.changed && !isOwn(journal, slot));
  }

  /** Writes a record and takes over the revision it got. */
  async function write(slot: ProjectSlot, record: ProjectRecord, untouched: boolean, openStudy?: LibraryStudy, viewOnly = false): Promise<"saved" | "conflict"> {
    const { setup, parts } = registry.split(record);
    const leavesParts = [...slot.storedParts].some((partId) => !parts.has(partId));
    const keepParts = leavesParts && await isOlderVersionInUse(slot);
    const outcome = await withPictureRoom(() => library.save({
      entry: {
        id: slot.id,
        name: record.project.name,
        savedAt: Date.parse(record.savedAt),
        savedBy: writer,
        lastOpenedAt: slot.openedAt,
        studyCount: record.project.studies.length,
        openStudy,
        resultKeys: Object.values(record.results).map((ref) => ref.storedAs ?? ref.runId),
        runIds: ownRunIds(record.project),
        untouched
      },
      setup,
      parts: new Map([...parts].filter(([partId]) => !slot.storedParts.has(partId))),
      partIds: [...parts.keys()],
      baseRevision: slot.revision,
      viewOnly,
      keepParts
    }));
    if (outcome.status === "conflict") return "conflict";
    slot.revision = outcome.revision;
    slot.storedParts = new Set([...(keepParts ? slot.storedParts : []), ...parts.keys()]);
    delete slot.continued;
    return "saved";
  }

  /**
   * A browser restores several tabs at once, so another one may have continued
   * the same journal and saved it first. While the library still holds just
   * that, both tabs are on one version, as if they had opened it from there.
   */
  async function writeOverSameJournal(slot: ProjectSlot, record: ProjectRecord, untouched: boolean, openStudy?: LibraryStudy): Promise<"saved" | "conflict"> {
    const { continued } = slot;
    const stored = continued && await library.load(slot.id);
    if (!stored) return "conflict";
    // Each tab that moves the project of an earlier version names its parts anew, so there the parts themselves are compared.
    const inLibrary = slot.legacy ? registry.join(stored.setup, stored.parts) : stored.setup;
    const isInLibrary = (version: ProjectRecord) => isSameVersion(inLibrary, slot.legacy ? version : registry.split(version).setup);
    if (!inLibrary || !isInLibrary(continued)) return "conflict";
    slot.revision = stored.entry.revision;
    slot.storedParts = new Set(stored.parts.keys());
    return write(slot, record, untouched, openStudy, isInLibrary(record));
  }

  async function openStored(id: string, stored: StoredProject | null): Promise<OpenedProject | null> {
    const slot: ProjectSlot = { ...newSlot(id), revision: stored?.entry.revision ?? 0, storedParts: new Set(stored?.parts.keys()) };
    const saved = stored && readSetup(stored.setup, stored.parts);
    /** Whether the library holds nothing newer from another tab. */
    const isLatest = ({ journal, record }: { journal: Journal; record: ProjectRecord }) => {
      if (!saved) return journal.changed;
      // A save that was running when its page closed may still have finished.
      if (journal.writer === stored.entry.savedBy) return true;
      return journal.baseRevision === stored.entry.revision && (journal.changed || record.savedAt > saved.savedAt);
    };
    const lost: Journal[] = [];
    const journals = readJournals(id)
      .flatMap((journal) => {
        const record = readJournalled(journal, stored?.parts);
        if (!record) lost.push(journal);
        return record ? [{ journal, record }] : [];
      })
      .sort((left, right) => Number(right.journal.changed) - Number(left.journal.changed) || right.record.savedAt.localeCompare(left.record.savedAt));
    const continued = journals.find(isLatest);
    const copies: string[] = [];
    for (const entry of journals) {
      if (entry === continued) continue;
      const copy = entry.journal.changed ? await copyOfJournal(id, entry.journal.writer, entry.record) : undefined;
      if (copy) copies.push(copy);
      if (copy !== null) forgetJournals(id, ({ writer: left }) => left === entry.journal.writer);
    }
    // While the project itself cannot be read either, the journal may only be waiting for the same thing.
    if (saved) forgetJournals(id, ({ writer: left }) => lost.some((journal) => journal.writer === left));
    const unreadable = saved !== null && lost.some((journal) => journal.changed);
    if (continued) {
      const { journal: { writer: continuedFrom, changed }, record } = continued;
      return { slot: { ...slot, continuedFrom, continued: record }, record, bundles: {}, untouched: !changed && Boolean(stored?.entry.untouched), unsaved: changed, copies, unreadable };
    }
    return saved ? { slot, record: saved, bundles: {}, untouched: stored.entry.untouched, unsaved: false, copies, unreadable } : null;
  }

  /** Stores what a journal holds as a project of its own. Null when that failed. */
  async function copyOfJournal(id: string, journalWriter: string, record: ProjectRecord): Promise<string | null> {
    // The id is fixed, so opening the project twice at once makes one copy.
    const slot = newSlot(`${id}.${journalWriter}`);
    try {
      const entries = await library.list();
      const known = entries.find((entry) => entry.id === slot.id);
      if (known) return known.name;
      const copy = withProjectName(record, freeName(record.project.name, entries));
      await write(slot, copy, false);
      return copy.project.name;
    } catch {
      return null;
    }
  }

  /** The project an earlier version of the app kept in localStorage. */
  function readLegacyAutosave(): MovableAutosave | null {
    const workspacePayload = readStorageItem(storage, AUTOSAVE_STORAGE_KEY);
    const workspace = workspacePayload && readAutosavedWorkspace(storage);
    if (!workspace) return null;
    const { record, bundles } = recordFromAutosave(workspace);
    // Named after the autosave, so the project it was moved to, its results,
    // and edits journalled while it could not be moved, are found again.
    const id = autosavedProjectId(record.savedAt);
    const refs = Object.fromEntries(Object.entries(record.results).map(([studyId, ref]) => [studyId, bundles[studyId] ? { ...ref, storedAs: `${id}:${studyId}` } : ref]));
    const legacy: LegacyAutosave = {
      id,
      workspace: workspacePayload,
      ui: readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY),
      resultKeys: Object.values(refs).flatMap(({ storedAs }) => storedAs ?? [])
    };
    return { record: { ...record, results: refs }, bundles, legacy };
  }

  /**
   * The autosave stays until its results are stored too. Until then the project
   * moved from it, and every copy of that, takes the results it still shows from there.
   */
  function withAutosavedResults(opened: OpenedProject | null, autosave: MovableAutosave | null): OpenedProject | null {
    if (!opened || !autosave) return opened;
    const shown = Object.entries(autosave.bundles).filter(([studyId]) => opened.record.results[studyId]?.storedAs === autosave.record.results[studyId]?.storedAs);
    if (!shown.length && opened.slot.id !== autosave.legacy.id) return opened;
    return { ...opened, slot: { ...opened.slot, legacy: autosave.legacy }, bundles: Object.fromEntries(shown) };
  }

  async function openLegacyAutosave(autosave: MovableAutosave, stored: StoredProject | null): Promise<OpenedProject> {
    const { record, bundles, legacy } = autosave;
    // It may have been edited since it was moved.
    const continued = withAutosavedResults(await openStored(legacy.id, stored), autosave);
    if (continued) return continued;
    return { slot: { ...newSlot(stored ? undefined : legacy.id), legacy, continued: record }, record, bundles, untouched: false, unsaved: true, copies: [], unreadable: false };
  }

  /** Removes the autosave of an earlier version once the library holds this version of the project, and all its results are stored. */
  async function removeMigratedAutosave(slot: ProjectSlot, record: ProjectRecord): Promise<void> {
    const { legacy } = slot;
    if (!legacy || !storage) return;
    const stored = await library.load(slot.id);
    if (!stored || !readSetup(stored.setup, stored.parts)) return;
    const written = registry.join(stored.setup, stored.parts) as ProjectRecord | null;
    if (!written || !sameContent(written.project, record.project) || !sameContent(written.displayModel, record.displayModel)) return;
    // Another project moved from there may show results that this one does not
    // show any more. In this order: a tab counts as open until it has written
    // its journal, and a journal stays until the library lists the copy made of it.
    const isOpenElsewhere = await tabs.isOpenElsewhere();
    const journalled = [legacy.id, ...(await library.list()).map((entry) => entry.id)].flatMap(readJournals)
      .flatMap(({ setup }) => Object.values((setup as Partial<ProjectRecord> | null)?.results ?? {}).map((ref) => ref.storedAs));
    const shown = new Set([...journalled, ...(await library.list()).flatMap((entry) => entry.resultKeys)]);
    for (const key of legacy.resultKeys) {
      if ((isOpenElsewhere || shown.has(key)) && !(await results.load(key))) return;
    }
    delete slot.legacy;
    // Another tab may still run the earlier version and have written a newer autosave.
    if (readStorageItem(storage, AUTOSAVE_STORAGE_KEY) !== legacy.workspace || readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY) !== legacy.ui) return;
    storage.removeItem(AUTOSAVE_STORAGE_KEY);
    storage.removeItem(AUTOSAVE_UI_STORAGE_KEY);
  }

  return {
    newSlot,

    /** Which project this tab has open, for the saves of other tabs. */
    showOpen: tabs.showOpen,

    async open(id: string): Promise<OpenedProject | null> {
      const stored = await library.load(id);
      const autosave = readLegacyAutosave();
      return stored && autosave?.legacy.id === id ? openLegacyAutosave(autosave, stored) : withAutosavedResults(await openStored(id, stored), autosave);
    },

    /** The project that was open when the page closed. */
    async openLast(): Promise<OpenedProject | null> {
      const projectId = readWorkspacePointer(storage)?.projectId;
      const autosave = readLegacyAutosave();
      if (autosave) {
        const moved = await library.load(autosave.legacy.id).catch(() => null);
        // Once it is moved, it is a project like the others.
        if (!moved || !projectId || projectId === autosave.legacy.id) return openLegacyAutosave(autosave, moved);
      }
      if (!projectId) return null;
      // Without IndexedDB the journal alone may still hold the project.
      return withAutosavedResults(await openStored(projectId, await library.load(projectId).catch(() => null)), autosave);
    },

    /** Saves the record. With `changed` false only the look of the workspace differs from what the library got last. */
    async save(slot: ProjectSlot, record: ProjectRecord, untouched: boolean, changed = true, openStudy?: LibraryStudy): Promise<SaveOutcome> {
      const { id } = slot;
      let stored = record;
      let outcome = await write(slot, record, untouched, openStudy, !changed);
      if (outcome === "conflict" && !changed) return "outdated";
      if (outcome === "conflict") outcome = await writeOverSameJournal(slot, record, untouched, openStudy);
      if (outcome === "conflict") {
        // Another tab saved this project since it was opened here. Neither
        // version may be lost, so this tab continues with a project of its own.
        // One that was deleted there is stored again in its place.
        const entries = await library.list();
        const exists = entries.some((entry) => entry.id === id);
        const own = newSlot(exists ? undefined : id);
        if (exists) stored = withProjectName(record, freeName(record.project.name, entries));
        if (await write(own, stored, untouched, openStudy) === "conflict") throw new Error("The project could not be saved in this browser.");
        // Only now: until the copy is stored, a journal has to stay with the project it is looked for under.
        delete slot.continued;
        Object.assign(slot, own);
      }
      // A page that was closed and came back may have journalled later edits.
      forgetJournals(id, (journal) => isOwn(journal, slot) && String((journal.setup as { savedAt?: unknown } | null)?.savedAt) <= record.savedAt);
      await removeMigratedAutosave(slot, stored);
      return slot.id === id ? "saved" : { copy: stored.project.name };
    },

    /**
     * Writes the record synchronously, for the moment the page closes. Without
     * room for everything, the undo history and then the parts are left out.
     */
    writeJournal(slot: ProjectSlot, record: ProjectRecord, changed = true): boolean {
      if (!storage) return false;
      const others = readJournals(slot.id).filter((journal) => journal.changed && !isOwn(journal, slot));
      const withoutHistory = { ...record, undo: [], redo: [] };
      for (const attempt of [record, withoutHistory]) {
        const { setup, parts } = registry.split(attempt);
        const missing = [...parts].filter(([partId]) => !slot.storedParts.has(partId));
        try {
          writeJournals(slot.id, [...others, { writer, baseRevision: slot.revision, changed, setup, parts: missing }]);
          return true;
        } catch {
          // Storage is full; try the smaller form.
        }
      }
      return false;
    },

    removeMigratedAutosave,
    saveResults: results.save,
    loadResults: results.load
  };
}

/** The name, or the first of `Bracket copy`, `Bracket copy 2`, ... when a stored project has it. */
function freeName(name: string, entries: readonly LibraryEntry[]): string {
  const taken = new Set(entries.map((entry) => entry.name));
  let candidate = name;
  for (let index = 1; taken.has(candidate); index += 1) candidate = `${name} copy${index > 1 ? ` ${index}` : ""}`;
  return candidate;
}

/** Whether two stored setups are one version of a project, whatever the workspace looked like. */
function isSameVersion(left: unknown, right: unknown): boolean {
  const content = (setup: unknown) => {
    const { project, displayModel, results } = setup as ProjectRecord;
    return [project, displayModel.orientation, Object.entries(results).map(([studyId, { runId }]) => [studyId, runId])];
  };
  return sameContent(content(left), content(right));
}

function withoutMeshes(project: ProjectRecord["project"]): ProjectRecord["project"] {
  return { ...project, studies: project.studies.map((study) => ({ ...study, meshSettings: meshSettingsWithoutMesh(study.meshSettings) })) };
}

function sameContent(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
