import { useCallback, useEffect, useState } from "react";
import { isProjectLibraryAvailable, type LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";

export interface ProjectLibraryView {
  /** Most recently opened first; null until they are read. */
  entries: LibraryEntry[] | null;
  error: string | null;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** The projects stored in this browser, read when the component appears and after each change. */
export function useProjectLibrary(shelf: ProjectShelf): ProjectLibraryView {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isProjectLibraryAvailable()) return setEntries([]);
    try {
      setEntries(await shelf.list());
      setError(null);
    } catch {
      setEntries([]);
      setError("The projects stored in this browser could not be read.");
    }
  }, [shelf]);

  useEffect(() => { void refresh(); }, [refresh]);

  const change = async (work: () => Promise<void>, failure: string) => {
    try {
      await work();
      await refresh();
    } catch {
      setError(failure);
    }
  };

  return {
    entries,
    error,
    rename: (id, name) => change(() => shelf.rename(id, name), "The project could not be renamed."),
    remove: (id) => change(() => shelf.remove(id), "The project could not be deleted.")
  };
}
