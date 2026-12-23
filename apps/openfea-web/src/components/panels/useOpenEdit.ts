import { createContext, useContext } from "react";
import type { OpenEdit, OpenEdits } from "../../state/openEdits";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";

export const OpenEditsContext = createContext<Pick<OpenEdits, "register" | "leave"> | null>(null);

/** Lets a field say that it holds something the study does not have yet; null when it does not. */
export function useOpenEdit(edit: OpenEdit | null): void {
  const edits = useContext(OpenEditsContext);
  useIsomorphicLayoutEffect(() => {
    if (!edit) return undefined;
    // The field takes the focus after its error is on screen, and after a closing dialog has given the focus back.
    return edits?.register({ ...edit, showProblem: () => { window.requestAnimationFrame(() => edit.showProblem?.()); } });
  });
}
