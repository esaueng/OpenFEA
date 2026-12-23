import { createContext, useContext, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { NewEntry, OpenEdit, OpenEdits } from "../../state/openEdits";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";

export const OpenEditsContext = createContext<Pick<OpenEdits, "register" | "registerMove" | "check" | "commit"> | null>(null);

/** Of a radio group, only the option that Tab reaches. */
const CONTROL = 'input, select, button:not([tabindex="-1"])';

function focusProblem(form: HTMLElement | null): void {
  const wrong = form?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form;
  (wrong?.matches(CONTROL) ? wrong : wrong?.querySelector<HTMLElement>(CONTROL))?.focus();
}

/**
 * Lets a form say that it holds something the study does not have yet; null
 * when it does not. Attach the ref to the form: a refused edit takes the focus
 * to the control marked `aria-invalid`, or else to the first one.
 */
export function useOpenEdit<Form extends HTMLElement = HTMLElement>(edit: OpenEdit | null): RefObject<Form | null> {
  const edits = useContext(OpenEditsContext);
  const form = useRef<Form>(null);
  useIsomorphicLayoutEffect(() => {
    if (!edit) return undefined;
    return edits?.register({
      ...edit,
      showProblem() {
        edit.showProblem?.();
        // After the error is on screen, and after a closing dialog has given the focus back.
        window.requestAnimationFrame(() => focusProblem(form.current));
      }
    });
  });
  return form;
}

/**
 * The form of an entry that exists. Enter in one of its fields saves it as its
 * Save button does, or says why it cannot be saved. Spread the result on the form.
 */
export function useEntryForm({ changed, problem, save, close }: { changed: boolean; problem: string | null | undefined; save: () => void; close: () => void }): { ref: RefObject<HTMLDivElement | null>; onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void } {
  const edits = useContext(OpenEditsContext);
  const ref = useOpenEdit<HTMLDivElement>(changed ? { commit: save, problem } : null);
  return {
    ref,
    onKeyDown(event) {
      if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
      event.preventDefault();
      if (!changed) close();
      else if (edits) edits.commit();
      else if (!problem) save();
    }
  };
}

/** Once a form is closed its row takes the focus, unless the user has gone on to something outside the form. */
export function focusRowOfClosedForm(row: () => HTMLElement | undefined): void {
  const focused = document.activeElement;
  if (focused && focused !== document.body && !focused.closest(".edit-form")) return;
  window.requestAnimationFrame(() => row()?.focus());
}

/** Puts the cursor in the size of the new entry when the card of a face asks for its form, or else on its button. */
export function useAskedForm(asked: string | null | undefined, onOpened: (() => void) | undefined): RefObject<HTMLDivElement | null> {
  const form = useRef<HTMLDivElement>(null);
  useIsomorphicLayoutEffect(() => {
    if (!asked) return;
    const section = form.current?.closest("details");
    if (section) section.open = true;
    const field = form.current?.querySelector<HTMLElement>(".input-with-unit input, button.wide:not(:disabled)") ?? form.current?.querySelector("select");
    field?.focus();
    if (field instanceof HTMLInputElement) field.select();
    onOpened?.();
  });
  return form;
}

/**
 * The form for something new is in use from the first field changed until
 * `entries` changes, which is when it was added, and while it holds a `placed`
 * pick that was not added. A run goes on without what it `adds`, and says so.
 */
export function useNewEntryEdit(entries: unknown, adds?: NewEntry, placed = false): { onChange: () => void } {
  const [changedAt, setChangedAt] = useState<{ entries: unknown } | null>(null);
  const changed = changedAt !== null && Object.is(changedAt.entries, entries);
  useOpenEdit(changed || placed ? { adds, onlyPlaced: !changed } : null);
  return { onChange: () => setChangedAt({ entries }) };
}
