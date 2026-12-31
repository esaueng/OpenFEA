import { useLayoutEffect, useRef, useState, type FocusEvent, type SyntheticEvent } from "react";
import { flushSync } from "react-dom";

/** How many steps the bar has to give way, found by trying one after the other before it is painted. */
export function useFittingStep(last: number, content: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ content, step: 0 });
  const [keepFocus] = useState(focusKeeper);
  const step = fit.content === content ? Math.min(fit.step, last) : 0;
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => flushSync(() => setFit((current) => ({ ...current, step: 0 }))));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const bar = ref.current!;
    if (step < last && bar.scrollWidth > bar.clientWidth) setFit({ content, step: step + 1 });
    else keepFocus.restore();
  }, [fit, step, last, content, keepFocus]);
  return { ref, step, keepFocus };
}

/** Each fitting makes tabs and switches anew, or moves them into a menu. The focus then stays in the group it was in. */
function focusKeeper() {
  let place: { control: Element; group: HTMLElement | null } | null = null;
  return {
    /** Of a click too: not every browser focuses the button it presses. */
    remember({ currentTarget, target }: SyntheticEvent): void {
      // A menu is a child of its button for React, but not in the page.
      if (target instanceof Element && currentTarget.contains(target)) place = { control: target, group: target.closest<HTMLElement>(".result-bar-cases, .result-bar-end") };
    },
    forget({ currentTarget, target, relatedTarget }: FocusEvent): void {
      if (!relatedTarget && currentTarget.contains(target)) place = null;
    },
    restore(): void {
      if (!place || place.control.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      const { group } = place;
      (group?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? group?.querySelector("button"))?.focus();
    }
  };
}
