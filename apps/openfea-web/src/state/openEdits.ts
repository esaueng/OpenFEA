import { say } from "./runtime";
import type { WorkspaceStore } from "./workspaceState";

/** Something being added to the study, which is no part of it before its button is pressed. */
export interface NewEntry {
  /** What it is, e.g. `load`. */
  noun: string;
  button: string;
}

/** What a form holds that the study does not have yet. */
export interface OpenEdit {
  /** Stores it, as the form's own Save does. Absent when the form has no Save to press for the user. */
  commit?: () => void;
  adds?: NewEntry;
  /** Why it cannot be stored as it is. */
  problem?: string | null;
  /** Puts the user at the field to correct. */
  showProblem?: () => void;
}

export type OpenEdits = ReturnType<typeof createOpenEdits>;

/**
 * The edits still open in the forms on screen. The viewer already shows them,
 * so one rule holds for every way to leave a form: what can be used is stored,
 * and what cannot be used stays open and says why. Only its Cancel, or Escape
 * in a single field, gives an edit up.
 */
export function createOpenEdits(runtime: { store: WorkspaceStore }) {
  const edits = new Set<OpenEdit>();

  /** Stores the open edits. False when one cannot be used: nothing is stored then, and the user is at its field. */
  function commit(): boolean {
    const open = [...edits].filter((edit) => edit.commit);
    const refused = open.find((edit) => edit.problem);
    if (refused) {
      refused.showProblem?.();
      say(runtime, `Correct the open edit first. ${refused.problem}`);
      return false;
    }
    open.forEach(store);
    return true;
  }

  /** Takes it off the list first: its form does so only when it is drawn again, and until then it could be stored twice. */
  function store(edit: OpenEdit): void {
    edits.delete(edit);
    edit.commit?.();
  }

  const newEntry = (): NewEntry | null => [...edits].find((edit) => edit.adds)?.adds ?? null;

  return {
    /** Returns the function that takes the edit off the list. */
    register(edit: OpenEdit): () => void {
      edits.add(edit);
      return () => void edits.delete(edit);
    },

    any: () => edits.size > 0,

    commit,

    /** When the page closes there is nobody left to correct an edit, so the others are stored without it. */
    commitUsable(): void {
      [...edits].filter((edit) => edit.commit && !edit.problem).forEach(store);
    },

    /** The entry still being set up, or null. */
    newEntry,

    /** Before another section, entry or study opens. False when the user has to correct something first, and stays. */
    finishStep(): boolean {
      const left = newEntry();
      if (!commit()) return false;
      if (left) say(runtime, `The new ${left.noun} was not added. To include it, go back and add it.`);
      return true;
    }
  };
}
