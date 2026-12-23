import { getEditableStorage, removeAutosaveOf, type EditableStorage } from "../autosaveStorage";
import { deleteLocalRunResults } from "./localResultsStore";
import { createProjectLibrary, type LibraryEntry } from "./projectLibrary";
import { deleteRunCopies } from "./runCopyStore";

/** What the start screen and the Project menu do with stored projects without opening one. */
export interface ProjectShelf {
  /** Most recently opened first. */
  list: () => Promise<LibraryEntry[]>;
  rename: (id: string, name: string) => Promise<void>;
  /** Deletes a project and the results and copies of runs only it has. */
  remove: (id: string) => Promise<void>;
}

const JOURNAL_KEY_PREFIX = "openfea.workspace.journal.v1.";

/** Edits made in the last moments before the page closed, when IndexedDB no longer answers. */
export function projectJournalKey(projectId: string): string {
  return `${JOURNAL_KEY_PREFIX}${projectId}`;
}

function clearProjectJournal(projectId: string, storage: EditableStorage | null): void {
  try {
    storage?.removeItem(projectJournalKey(projectId));
  } catch {
    // An old journal is ignored once a newer save exists.
  }
}

/** An autosave that is left because its results could not be stored would bring the project back. */
function clearAutosave(projectId: string, storage: EditableStorage | null): void {
  try {
    if (storage) removeAutosaveOf(projectId, storage);
  } catch {
    // An autosave that cannot be read does not open either.
  }
}

export function createProjectShelf(library = createProjectLibrary(), storage: EditableStorage | null = getEditableStorage()): ProjectShelf {
  return {
    list: () => library.list(),
    rename: (id, name) => library.rename(id, name),
    async remove(id) {
      const entries = await library.list();
      await library.remove(id);
      clearProjectJournal(id, storage);
      const removed = entries.find((entry) => entry.id === id);
      const others = entries.filter((entry) => entry !== removed);
      const shownElsewhere = new Set(others.flatMap((entry) => entry.resultKeys));
      const listedElsewhere = new Set(others.flatMap(({ runIds = [] }) => runIds));
      // A copy of the project may still take results from there.
      if (![...shownElsewhere].some((key) => key.startsWith(`${id}:`))) clearAutosave(id, storage);
      await deleteLocalRunResults((removed?.resultKeys ?? []).filter((key) => !shownElsewhere.has(key)));
      // One that is left goes later, like any that no project lists.
      await deleteRunCopies((removed?.runIds ?? []).filter((runId) => !listedElsewhere.has(runId))).catch(() => undefined);
    }
  };
}
