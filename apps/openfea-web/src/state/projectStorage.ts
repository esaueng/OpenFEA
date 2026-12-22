import { readAutosavedWorkspace } from "../appPersistence";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, getEditableStorage, readStorageItem, readWorkspacePointer, type EditableStorage } from "../autosaveStorage";
import { loadLocalRunResults, saveLocalRunResults } from "../lib/localResultsStore";
import { createProjectLibrary, type LibraryEntry, type ProjectLibrary } from "../lib/projectLibrary";
import { projectJournalKey } from "../lib/projectShelf";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { LocalResultBundle } from "../projectFile";
import { withProjectName } from "./projectDocument";
import { PartRegistry } from "./projectParts";
import { parseProjectRecord, recordFromAutosave, type ProjectRecord } from "./projectRecord";

/** The place an open project is saved to. */
export interface ProjectSlot {
  id: string;
  /** The library's save count this tab last saw; 0 until the first save. */
  revision: number;
  openedAt: number;
  storedParts: ReadonlySet<string>;
  /** The page whose journal this project was continued from. */
  continuedFrom?: string;
  /** The autosave of an earlier version this project came from, removed once the library holds it. */
  legacy?: LegacyAutosave;
}

interface LegacyAutosave {
  workspace: string;
  ui: string | null;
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
}

export type ProjectStorage = ReturnType<typeof createProjectStorage>;

/** Reads and writes whole projects: the library, the journal beside it, and the autosave of earlier versions. */
export function createProjectStorage({
  library = createProjectLibrary(),
  storage = getEditableStorage(),
  results = { save: saveLocalRunResults, load: (key) => loadLocalRunResults<LocalResultBundle>(key) }
}: ProjectStorageOptions = {}) {
  const registry = new PartRegistry();
  /** Names this page; the storage is created once per page. */
  const writer = crypto.randomUUID();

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
   * A journal leaves out the parts the library held. If another tab's save has
   * removed one since, what needs it is left out: first the undo history, then
   * the meshes, which can be made again.
   */
  function readJournalled({ setup, parts }: Journal, stored: ReadonlyMap<string, unknown> | undefined): ProjectRecord | null {
    const known = new Map([...(stored ?? []), ...parts]);
    const present = { ...(setup as ProjectRecord), undo: [], redo: [] };
    return readSetup(setup, known) ?? readSetup(present, known) ?? readSetup({ ...present, project: withoutMeshes(present.project) }, known);
  }

  /** Writes a record and takes over the revision it got. */
  async function write(slot: ProjectSlot, record: ProjectRecord, untouched: boolean, viewOnly = false): Promise<"saved" | "conflict"> {
    const { setup, parts } = registry.split(record);
    const outcome = await library.save({
      entry: {
        id: slot.id,
        name: record.project.name,
        savedAt: Date.parse(record.savedAt),
        savedBy: writer,
        lastOpenedAt: slot.openedAt,
        studyCount: record.project.studies.length,
        resultKeys: Object.values(record.results).map((ref) => ref.storedAs ?? ref.runId),
        untouched
      },
      setup,
      parts: new Map([...parts].filter(([partId]) => !slot.storedParts.has(partId))),
      partIds: [...parts.keys()],
      baseRevision: slot.revision,
      viewOnly
    });
    if (outcome.status === "conflict") return "conflict";
    slot.revision = outcome.revision;
    slot.storedParts = new Set(parts.keys());
    return "saved";
  }

  async function openStored(id: string, stored: { entry: LibraryEntry; setup: unknown; parts: ReadonlyMap<string, unknown> } | null): Promise<OpenedProject | null> {
    const slot: ProjectSlot = { ...newSlot(id), revision: stored?.entry.revision ?? 0, storedParts: new Set(stored?.parts.keys()) };
    const saved = stored && readSetup(stored.setup, stored.parts);
    /** Whether the library holds nothing newer from another tab. */
    const isLatest = ({ journal, record }: { journal: Journal; record: ProjectRecord }) => {
      if (!saved) return journal.changed;
      // A save that was running when its page closed may still have finished.
      if (journal.writer === stored.entry.savedBy) return true;
      return journal.baseRevision === stored.entry.revision && (journal.changed || record.savedAt > saved.savedAt);
    };
    const journals = readJournals(id)
      .flatMap((journal) => {
        const record = readJournalled(journal, stored?.parts);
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
    if (continued) return { slot: { ...slot, continuedFrom: continued.journal.writer }, record: continued.record, bundles: {}, untouched: !continued.journal.changed && Boolean(stored?.entry.untouched), unsaved: continued.journal.changed, copies };
    return saved ? { slot, record: saved, bundles: {}, untouched: stored.entry.untouched, unsaved: false, copies } : null;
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
  async function openLegacyAutosave(workspacePayload: string): Promise<OpenedProject | null> {
    const workspace = readAutosavedWorkspace(storage);
    if (!workspace) return null;
    const { record, bundles } = recordFromAutosave(workspace);
    const legacy: LegacyAutosave = { workspace: workspacePayload, ui: readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY) };
    // Named after the autosave, so edits journalled while it could not be
    // moved into the library are found again.
    const id = `autosave-${record.savedAt}`;
    const known = await library.load(id).catch(() => null);
    if (!known) {
      const continued = await openStored(id, null);
      if (continued) return { ...continued, slot: { ...continued.slot, legacy } };
    }
    const slot = { ...newSlot(known ? undefined : id), legacy };
    const refs = Object.fromEntries(Object.entries(record.results).map(([studyId, ref]) => [studyId, bundles[studyId] ? { ...ref, storedAs: `${slot.id}:${studyId}` } : ref]));
    return { slot, record: { ...record, results: refs }, bundles, untouched: false, unsaved: true, copies: [] };
  }

  async function removeMigratedAutosave(slot: ProjectSlot, record: ProjectRecord): Promise<void> {
    const { legacy } = slot;
    if (!legacy || !storage) return;
    const stored = await library.load(slot.id);
    if (!stored || !readSetup(stored.setup, stored.parts)) return;
    const written = registry.join(stored.setup, stored.parts) as ProjectRecord | null;
    if (!written || !sameContent(written.project, record.project) || !sameContent(written.displayModel, record.displayModel)) return;
    for (const { storedAs } of Object.values(record.results)) {
      if (storedAs && !(await results.load(storedAs))) return;
    }
    delete slot.legacy;
    // Another tab may still run the earlier version and have written a newer autosave.
    if (readStorageItem(storage, AUTOSAVE_STORAGE_KEY) !== legacy.workspace || readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY) !== legacy.ui) return;
    storage.removeItem(AUTOSAVE_STORAGE_KEY);
    storage.removeItem(AUTOSAVE_UI_STORAGE_KEY);
  }

  return {
    newSlot,

    async open(id: string): Promise<OpenedProject | null> {
      return openStored(id, await library.load(id));
    },

    /** The project that was open when the page closed. */
    async openLast(): Promise<OpenedProject | null> {
      const autosave = readStorageItem(storage, AUTOSAVE_STORAGE_KEY);
      const migrated = autosave ? await openLegacyAutosave(autosave) : null;
      if (migrated) return migrated;
      const projectId = readWorkspacePointer(storage)?.projectId;
      if (!projectId) return null;
      // Without IndexedDB the journal alone may still hold the project.
      return openStored(projectId, await library.load(projectId).catch(() => null));
    },

    /** Saves the record. With `changed` false only the look of the workspace differs from what the library got last. */
    async save(slot: ProjectSlot, record: ProjectRecord, untouched: boolean, changed = true): Promise<SaveOutcome> {
      const { id } = slot;
      let stored = record;
      if (await write(slot, record, untouched, !changed) === "conflict") {
        if (!changed) return "outdated";
        // Another tab saved this project since it was opened here. Neither
        // version may be lost, so this tab continues with a project of its own.
        // One that was deleted there is stored again in its place.
        const entries = await library.list();
        const exists = entries.some((entry) => entry.id === id);
        Object.assign(slot, newSlot(exists ? undefined : id));
        if (exists) stored = withProjectName(record, freeName(record.project.name, entries));
        if (await write(slot, stored, untouched) === "conflict") throw new Error("The project could not be saved in this browser.");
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

function withoutMeshes(project: ProjectRecord["project"]): ProjectRecord["project"] {
  return { ...project, studies: project.studies.map((study) => ({ ...study, meshSettings: meshSettingsWithoutMesh(study.meshSettings) })) };
}

function sameContent(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
