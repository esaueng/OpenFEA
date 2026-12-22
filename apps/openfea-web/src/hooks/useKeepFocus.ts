import { useEffect, type RefObject } from "react";
import { FOCUSABLE_SELECTOR } from "./useFocusTrap";

interface Place {
  element: HTMLElement;
  /** The part of the page the element was in; null for one outside them, such as a dialog. */
  region: HTMLElement | null;
  /** Which of the region's controls it was. */
  position: number;
}

/**
 * Keeps the keyboard's place when the focused control goes away. A browser
 * drops the focus to the page itself then, so after removing a load a keyboard
 * or screen reader user would start again at the top. The control that took the
 * removed one's place gets the focus instead, or `main` when its whole part of
 * the page is gone. A control that was only switched off gets the focus back
 * when it works again.
 */
export function useKeepFocus(rootRef: RefObject<HTMLElement | null>, mainRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let last: Place | null = null;
    const isLost = () => !document.activeElement || document.activeElement === document.body;
    const remember = ({ target }: FocusEvent) => {
      if (!(target instanceof HTMLElement)) return;
      const region = target.closest<HTMLElement>("aside, header, main, footer");
      last = { element: target, region, position: region ? controlsOf(region).indexOf(target) : -1 };
    };
    const restore = () => {
      if (!last || !isLost()) return;
      const { element, region, position } = last;
      if (element.isConnected) {
        if (!element.matches(":disabled")) element.focus({ preventScroll: true });
        return;
      }
      const controls = region?.isConnected ? controlsOf(region) : [];
      (controls[Math.min(position, controls.length - 1)] ?? mainRef.current)?.focus({ preventScroll: true });
    };
    // A click on nothing is meant to leave the control.
    const release = () => { last = null; };
    if (isLost()) mainRef.current?.focus({ preventScroll: true });
    document.addEventListener("focusin", remember);
    document.addEventListener("pointerdown", release);
    // Between two controls the focus is on the page for a moment. Taking it back
    // then would hold a keyboard user where they are, as at a help mark whose
    // text goes away when it is left. In the next frame the focus has arrived.
    let frame = 0;
    const observer = new MutationObserver(() => {
      frame ||= window.requestAnimationFrame(() => {
        frame = 0;
        restore();
      });
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      document.removeEventListener("focusin", remember);
      document.removeEventListener("pointerdown", release);
    };
  }, [mainRef, rootRef]);
}

/** The controls to go on with. A help mark is no place to arrive at, nor is the face list, which opens over the part. */
function controlsOf(region: HTMLElement): HTMLElement[] {
  return Array.from(region.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((control) => !control.matches(".tooltip-trigger, .viewer-a11y-faces *") && (control.checkVisibility?.() ?? !control.closest("[hidden]")));
}
