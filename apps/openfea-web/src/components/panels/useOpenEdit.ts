import { createContext, useContext, useRef, useState, type RefObject } from "react";
import type { OpenEdit, OpenEdits } from "../../state/openEdits";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";

export const OpenEditsContext = createContext<Pick<OpenEdits, "register"> | null>(null);

/** An entry being set up: there is nothing to store before it is added. */
const NEW_ENTRY: OpenEdit = {};

/**
 * Lets a form say that it holds something the study does not have yet; null
 * when it does not. Attach the ref to the form: a refused edit takes the focus
 * to the field with the error, or else to the first one.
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
        window.requestAnimationFrame(() => (form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form.current?.querySelector<HTMLElement>("input, select, button"))?.focus());
      }
    });
  });
  return form;
}

/** The form for a new entry is in use from the first field changed until `entries` changes, which is when it was added. */
export function useNewEntryEdit(entries: unknown): { onChange: () => void } {
  const [changedAt, setChangedAt] = useState<{ entries: unknown } | null>(null);
  useOpenEdit(changedAt && Object.is(changedAt.entries, entries) ? NEW_ENTRY : null);
  return { onChange: () => setChangedAt({ entries }) };
}
