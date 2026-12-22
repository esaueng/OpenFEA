import { createContext, useContext, useRef, useState, type RefObject } from "react";
import type { NewEntry, OpenEdit, OpenEdits } from "../../state/openEdits";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";

export const OpenEditsContext = createContext<Pick<OpenEdits, "register"> | null>(null);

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
 * The form for something new is in use from the first field changed until
 * `entries` changes, which is when it was added, and while it holds a `placed`
 * pick that was not added. A run goes on without what it `adds`, and says so.
 */
export function useNewEntryEdit(entries: unknown, adds?: NewEntry, placed = false): { onChange: () => void } {
  const [changedAt, setChangedAt] = useState<{ entries: unknown } | null>(null);
  useOpenEdit(placed || (changedAt && Object.is(changedAt.entries, entries)) ? { adds } : null);
  return { onChange: () => setChangedAt({ entries }) };
}
