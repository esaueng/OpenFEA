import { matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { log, say } from "./runtime";
import { patchSlice, withForm, withOpenSheet, type WorkspaceState, type WorkspaceStore } from "./workspaceState";

/** Text in a field that the study does not have yet. */
export interface OpenEdit {
  /** Stores it, as leaving the field does. Without it there is nothing to store: a finished run only does not open its results over what is on screen. */
  commit?: () => void;
  /** Why it cannot be stored. */
  problem?: string | null;
  /** Puts the user at the field. */
  showProblem?: () => void;
  /** Its field stands in the sheet under the part, and goes when that does. */
  inSheet?: boolean;
  /** Its field stands at an arrow on the part, and stays when a form is closed. */
  atArrow?: boolean;
}

export type OpenEdits = ReturnType<typeof createOpenEdits>;

type Which = (edit: OpenEdit) => boolean;
export const ALL_FIELDS: Which = () => true;
export const IN_SHEET: Which = ({ inSheet }) => inSheet === true;
export const OUTSIDE_SHEET: Which = ({ inSheet }) => !inSheet;
export const IN_FORM: Which = ({ inSheet, atArrow }) => !inSheet && !atArrow;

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

  const refused = (which: Which = ALL_FIELDS) => [...edits].find((edit) => edit.problem && which(edit));

  /** Stores what can be used, and returns the words for what cannot. */
  function untaken(which: Which = ALL_FIELDS): string | null {
    storeUsable();
    const edit = refused(which);
    return edit ? `What you typed was not taken. ${edit.problem}` : null;
  }

  /**
   * Goes on to another section, entry or study. Text that cannot be used stays behind, and the user is told so.
   * `open` returns false when it was refused: then the field stays, and so does its text.
   * `which` are the fields that go: the sheet under the part stays open for another section or entry.
   */
  function leave(open: () => unknown, which: Which = OUTSIDE_SHEET): void {
    const note = untaken(which);
    const left = [...edits].filter(which);
    const { status } = runtime.store.getState().messages;
    if (open() === false) return;
    left.forEach((edit) => edits.delete(edit));
    if (note) sayBefore(runtime, note, status);
  }

  return {
    /** Returns the function that takes the edit off the list. */
    register(edit: OpenEdit): () => void {
      edits.add(edit);
      return () => void edits.delete(edit);
    },

    any: (which: Which = ALL_FIELDS) => [...edits].some(which),

    storeUsable,

    untaken: () => untaken(),

    /** For what would go on with other numbers than the user reads on screen, such as a run. False when a text cannot be used: the user is at its field then, and reads why. */
    commit(): boolean {
      storeUsable();
      // On a phone the form takes the place of an open table, and both can be folded away.
      const isOneColumn = matchesMedia(ONE_COLUMN_QUERY);
      const edit = (isOneColumn && refused(IN_SHEET)) || refused();
      if (!edit) return true;
      if (isOneColumn) runtime.store.update(edit.inSheet ? withOpenSheet : withForm);
      edit.showProblem?.();
      log(runtime, `Correct what is typed first. ${edit.problem}`);
      return false;
    },

    leave,

    /** For a change that can bring the form. On a phone that closes an open table, and what is typed there is left like that of a form. */
    change(update: (state: WorkspaceState) => WorkspaceState): void {
      const { store } = runtime;
      const state = store.getState();
      if (state.sheet.tab && !update(state).sheet.tab) leave(() => store.update(update), IN_SHEET);
      else store.update(update);
    }
  };
}

/** Says a note before what was said since `earlier`, where a narrow status bar does not cut it off. */
export function sayBefore(runtime: { store: WorkspaceStore }, note: string, earlier: string): void {
  const { status } = runtime.store.getState().messages;
  say(runtime, note);
  if (status !== earlier) runtime.store.update((state) => patchSlice(state, "messages", { status: `${note} ${status}` }));
}
