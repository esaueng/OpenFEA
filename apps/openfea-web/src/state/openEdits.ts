import { say } from "./runtime";
import { patchSlice, type WorkspaceStore } from "./workspaceState";

/** Text in a field that the study does not have yet. */
export interface OpenEdit {
  /** Stores it, as leaving the field does. Without it there is nothing to store: a finished run only does not open its results over what is on screen. */
  commit?: () => void;
  /** Why it cannot be stored. */
  problem?: string | null;
  /** Puts the user at the field. */
  showProblem?: () => void;
}

export type OpenEdits = ReturnType<typeof createOpenEdits>;

/**
 * The fields that hold typed text. A field stores its text when it is left; this
 * is for what happens without leaving it, by a key or because the page closes.
 */
export function createOpenEdits(runtime: { store: WorkspaceStore }) {
  const edits = new Set<OpenEdit>();

  /** Takes each off the list first: its field does so only when it is drawn again, and until then it could be stored twice. */
  function storeUsable(): void {
    for (const edit of [...edits]) {
      if (edit.problem || !edit.commit) continue;
      edits.delete(edit);
      edit.commit();
    }
  }

  const refused = () => [...edits].find(({ problem }) => problem);

  /** Stores what can be used, and returns the words for what cannot. */
  function untaken(): string | null {
    storeUsable();
    const edit = refused();
    return edit ? `What you typed was not taken. ${edit.problem}` : null;
  }

  return {
    /** Returns the function that takes the edit off the list. */
    register(edit: OpenEdit): () => void {
      edits.add(edit);
      return () => void edits.delete(edit);
    },

    any: () => edits.size > 0,

    storeUsable,

    untaken,

    /** For what would go on with other numbers than the user reads on screen, such as a run. False when a text cannot be used: the user is at its field then, and reads why. */
    commit(): boolean {
      storeUsable();
      const edit = refused();
      if (!edit) return true;
      edit.showProblem?.();
      say(runtime, `Correct what is typed first. ${edit.problem}`);
      return false;
    },

    /**
     * Goes on to another section, entry or study. Text that cannot be used stays behind, and the user is told so.
     * `open` returns false when it was refused: then the field stays, and so does its text.
     */
    leave(open: () => unknown): void {
      const note = untaken();
      const left = [...edits];
      const { status } = runtime.store.getState().messages;
      if (open() === false) return;
      left.forEach((edit) => edits.delete(edit));
      if (note) sayBefore(runtime, note, status);
    }
  };
}

/** Says a note before what was said since `earlier`, where a narrow status bar does not cut it off. */
export function sayBefore(runtime: { store: WorkspaceStore }, note: string, earlier: string): void {
  const { status } = runtime.store.getState().messages;
  say(runtime, note);
  if (status !== earlier) runtime.store.update((state) => patchSlice(state, "messages", { status: `${note} ${status}` }));
}
