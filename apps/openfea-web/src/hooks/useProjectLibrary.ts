import { useCallback, useEffect, useState } from "react";
import { isProjectLibraryAvailable, type LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";

export interface ProjectLibraryView {
  /** Most recently opened first; null until they are read. */
  entries: LibraryEntry[] | null;
  /** False once it is known that this browser offers no storage for projects, or none that works. */
  keepsProjects: boolean;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** The projects stored in this browser, read when the component appears, after each change here, and when `version` changes. */
export function useProjectLibrary(shelf: ProjectShelf, onProblem?: (problem: string) => void, version?: unknown): ProjectLibraryView {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [keepsProjects, setKeepsProjects] = useState(isProjectLibraryAvailable);

  const refresh = useCallback(async () => {
    if (!isProjectLibraryAvailable()) return setEntries([]);
    try {
      setEntries(await shelf.list());
      setKeepsProjects(true);
    } catch {
      setEntries([]);
      setKeepsProjects(false);
      onProblem?.("The projects stored in this browser could not be read.");
    }
  }, [onProblem, shelf]);

  useEffect(() => { void refresh(); }, [refresh, version]);

  const change = async (work: () => Promise<void>, failure: string) => {
    try {
      await work();
      await refresh();
    } catch {
      onProblem?.(failure);
    }
  };

  return {
    entries,
    keepsProjects,
    rename: (id, name) => change(() => shelf.rename(id, name), "The project could not be renamed."),
    remove: (id) => change(() => shelf.remove(id), "The project could not be deleted.")
  };
}
