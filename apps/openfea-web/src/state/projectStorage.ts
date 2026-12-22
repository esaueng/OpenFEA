import { readAutosavedWorkspace } from "../appPersistence";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, getEditableStorage, readStorageItem, readWorkspacePointer, type EditableStorage } from "../autosaveStorage";
import { loadLocalRunResults, saveLocalRunResults } from "../lib/localResultsStore";
import { createProjectLibrary, type LibraryEntry, type ProjectLibrary } from "../lib/projectLibrary";
import { clearProjectJournal, projectJournalKey } from "../lib/projectShelf";
import type { LocalResultBundle } from "../projectFile";
import { PartRegistry } from "./projectParts";
import { parseProjectRecord, recordFromAutosave, type ProjectRecord } from "./projectRecord";

/** The place an open project is saved to. */
export interface ProjectSlot {
  id: string;
  /** The library's save count this tab last saw; 0 until the first save. */
  revision: number;
  openedAt: number;
  storedParts: ReadonlySet<string>;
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
}

export type SaveOutcome = "saved" | "saved as copy";

interface Journal {
  version: 1;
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

  function readJournal(id: string): Journal | null {
    const payload = readStorageItem(storage, projectJournalKey(id));
    if (!payload) return null;
    try {
      const journal = JSON.parse(payload) as Journal | null;
      return journal?.version === 1 && Array.isArray(journal.parts) ? journal : null;
    } catch {
      return null;
    }
  }

  function openStored(id: string, stored: { entry: LibraryEntry; setup: unknown; parts: ReadonlyMap<string, unknown> } | null): OpenedProject | null {
    const slot: ProjectSlot = { ...newSlot(id), revision: stored?.entry.revision ?? 0, storedParts: new Set(stored?.parts.keys()) };
    const saved = stored && readSetup(stored.setup, stored.parts);
    const journal = readJournal(id);
    const late = journal && readSetup(journal.setup, new Map([...(stored?.parts ?? []), ...journal.parts]));
    if (late && (!saved || late.savedAt > saved.savedAt)) return { slot, record: late, bundles: {}, untouched: false, unsaved: true };
    return saved ? { slot, record: saved, bundles: {}, untouched: stored.entry.untouched, unsaved: false } : null;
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
      const continued = openStored(id, null);
      if (continued) return { ...continued, slot: { ...continued.slot, legacy } };
    }
    const slot = { ...newSlot(known ? undefined : id), legacy };
    const refs = Object.fromEntries(Object.entries(record.results).map(([studyId, ref]) => [studyId, bundles[studyId] ? { ...ref, storedAs: `${slot.id}:${studyId}` } : ref]));
    return { slot, record: { ...record, results: refs }, bundles, untouched: false, unsaved: true };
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

    async save(slot: ProjectSlot, record: ProjectRecord, untouched: boolean): Promise<SaveOutcome> {
      const { setup, parts } = registry.split(record);
      const write = () => library.save({
        entry: {
          id: slot.id,
          name: record.project.name,
          savedAt: Date.parse(record.savedAt),
          lastOpenedAt: slot.openedAt,
          studyCount: record.project.studies.length,
          resultKeys: Object.values(record.results).map((ref) => ref.storedAs ?? ref.runId),
          untouched
        },
        setup,
        parts: new Map([...parts].filter(([partId]) => !slot.storedParts.has(partId))),
        partIds: [...parts.keys()],
        baseRevision: slot.revision
      });
      let outcome = await write();
      const conflicted = outcome.status === "conflict";
      if (conflicted) {
        // Another tab saved this project since it was opened here. Neither
        // version may be lost, so this tab continues with a project of its own.
        Object.assign(slot, newSlot());
        outcome = await write();
      }
      if (outcome.status === "conflict") throw new Error("The project could not be saved in this browser.");
      slot.revision = outcome.revision;
      slot.storedParts = new Set(parts.keys());
      const journal = readJournal(slot.id);
      if (journal && String((journal.setup as { savedAt?: unknown } | null)?.savedAt) <= record.savedAt) clearProjectJournal(slot.id, storage);
      await removeMigratedAutosave(slot, record);
      return conflicted ? "saved as copy" : "saved";
    },

    /**
     * Writes the record synchronously, for the moment the page closes. Without
     * room for everything, the undo history and then the parts are left out.
     */
    writeJournal(slot: ProjectSlot, record: ProjectRecord): boolean {
      if (!storage) return false;
      const withoutHistory = { ...record, undo: [], redo: [] };
      for (const attempt of [record, withoutHistory]) {
        const { setup, parts } = registry.split(attempt);
        const missing = [...parts].filter(([partId]) => !slot.storedParts.has(partId));
        try {
          storage.setItem(projectJournalKey(slot.id), JSON.stringify({ version: 1, setup, parts: missing } satisfies Journal));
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

function sameContent(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
