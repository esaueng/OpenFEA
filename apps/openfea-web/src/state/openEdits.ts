import { say } from "./runtime";
import type { WorkspaceStore } from "./workspaceState";

/** What a form holds that the study does not have yet. */
export interface OpenEdit {
  /** Stores it, as the form's own Save does. Absent while a new entry is being set up, which is not part of the study before Add. */
  commit?: () => void;
  /** Why it cannot be stored as it is. */
  problem?: string | null;
  /** Puts the user at the field to correct. */
  showProblem?: () => void;
}

export type OpenEdits = ReturnType<typeof createOpenEdits>;

/**
 * The edits still open in the forms on screen. The viewer already shows them,
 * so they are stored before anything is solved or the user goes on, and
 * nothing but the user closes their form.
 */
export function createOpenEdits(runtime: { store: WorkspaceStore }) {
  const edits = new Set<OpenEdit>();
  return {
    /** Returns the function that takes the edit off the list. */
    register(edit: OpenEdit): () => void {
      edits.add(edit);
      return () => void edits.delete(edit);
    },

    any: () => edits.size > 0,

    /** Stores the open edits. False when one cannot be used: nothing is stored then, and the user is at its field. */
    commit(): boolean {
      const open = [...edits].filter((edit) => edit.commit);
      const refused = open.find((edit) => edit.problem);
      if (refused) {
        refused.showProblem?.();
        say(runtime, `Correct the open edit first. ${refused.problem}`);
        return false;
      }
      for (const edit of open) edit.commit?.();
      return true;
    }
  };
}
