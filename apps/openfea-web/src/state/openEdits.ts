import { say } from "./runtime";
import { patchSlice, type WorkspaceStore } from "./workspaceState";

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
  /** Only its face was picked so far. */
  onlyPlaced?: boolean;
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
  let move: (() => void) | null = null;

  /** False when an open edit cannot be used: the user is at its field then, and reads why. */
  function check(): boolean {
    const refused = [...edits].find((edit) => edit.commit && edit.problem);
    if (!refused) return true;
    refused.showProblem?.();
    say(runtime, `Correct the open edit first. ${refused.problem}`);
    return false;
  }

  /** Stores the open edits, or none of them when one cannot be used. */
  function commit(): boolean {
    if (!check()) return false;
    [...edits].filter((edit) => edit.commit).forEach(store);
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

    /** For the editor of an entry: puts the entry on the picked face. */
    registerMove(toPickedFace: () => void): () => void {
      move = toPickedFace;
      return () => {
        if (move === toPickedFace) move = null;
      };
    },

    /** Moves the entry in the open editor to the picked face, and stores it with whatever else was changed there. */
    moveEntry(): void {
      move?.();
      commit();
    },

    any: () => edits.size > 0,

    /** Whether what exists is being changed, not only something new set up. */
    changing: () => [...edits].some((edit) => edit.commit),

    /** For a button that stores the form by itself. */
    check,

    commit,

    /** When the page closes there is nobody left to correct an edit, so the others are stored without it. */
    commitUsable(): void {
      [...edits].filter((edit) => edit.commit && !edit.problem).forEach(store);
    },

    /** The entry still being set up, or null. */
    newEntry,

    /** Goes on to another section, entry or study, perhaps with the picked faces. False when the user has to correct something first, and stays. */
    finishStep(open: () => void, { usesPick = false } = {}): boolean {
      const left = usesPick && [...edits].every((edit) => !edit.adds || edit.onlyPlaced) ? null : newEntry();
      if (!commit()) return false;
      const note = left && `The new ${left.noun} was not added. To include it, go back and add it.`;
      if (note) {
        // The user is told to go back for it, so its type, value and direction stay, also after another load was added.
        runtime.store.update((state) => patchSlice(state, "drafts", { loadAdded: false }));
        say(runtime, note);
      }
      open();
      // What opens may have its own message. The note goes first, where a narrow status bar does not cut it off.
      if (note) runtime.store.update((state) => (state.messages.status === note ? state : patchSlice(state, "messages", { status: `${note} ${state.messages.status}` })));
      return true;
    }
  };
}
