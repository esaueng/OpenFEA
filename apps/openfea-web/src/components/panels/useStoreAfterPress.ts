import { useRef } from "react";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";

let isButtonPressed = false;
if (typeof window !== "undefined") {
  window.addEventListener("mousedown", ({ target }) => { isButtonPressed = target instanceof Element && target.closest("button") !== null; }, true);
  window.addEventListener("mouseup", () => { isButtonPressed = false; }, true);
}

/**
 * For a field that stores its text when it is left. A press on a button leaves
 * the field before it is a click, and storing can move or replace that button,
 * so that the click is lost. Then it is stored right after the click. What needs
 * the text sooner takes it from the open edits.
 */
export function useStoreAfterPress(store: () => void): () => void {
  const latest = useRef<(() => void) | null>(null);
  useIsomorphicLayoutEffect(() => {
    latest.current = store;
    return () => { latest.current = null; };
  });
  return () => {
    if (!isButtonPressed) return store();
    // The click follows the release at once, before any timer.
    window.addEventListener("mouseup", () => window.setTimeout(() => latest.current?.()), { once: true, capture: true });
  };
}
