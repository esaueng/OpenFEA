import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";

interface SheetHeights {
  height: number;
  min: number;
  max: number;
}

/** The upper edge of the sheet, which is dragged or moved with the arrow keys. */
export function SheetEdge({ height, min, max, label }: SheetHeights & { label: string }) {
  const { resizeSheet } = useWorkspace();
  const drag = useRef<{ y: number; height: number } | null>(null);
  const resize = (next: number) => resizeSheet(Math.min(max, Math.max(min, next)));

  function resizeByKey(event: KeyboardEvent): void {
    const next = { ArrowUp: height + 24, ArrowDown: height - 24, Home: min, End: max }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    resize(next);
  }

  function stop(event: PointerEvent): void {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div
      className="sheet-edge"
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={height}
      aria-valuemin={min}
      aria-valuemax={Number.isFinite(max) ? max : undefined}
      title="Drag, or use the arrow keys"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus();
        drag.current = { y: event.clientY, height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={({ clientY }) => { if (drag.current) resize(drag.current.height + drag.current.y - clientY); }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={resizeByKey}
    />
  );
}

/** One row of a table under its tabs. */
const PHONE_MIN_HEIGHT = 88;

/**
 * How high the sheet of a phone is, which holds the outline, the panel or a table. The bars take
 * 124 px of the window. The answer and the part have the next 460 px until the edge is dragged,
 * and 270 px at least. What the answer says makes no difference, so that nothing moves in the sheet.
 * A window with the keyboard open keeps 160 px for it, and a very low one what the bars leave.
 */
export function phoneSheetHeights(windowHeight: number, wanted: number | null): SheetHeights {
  const max = Math.max(PHONE_MIN_HEIGHT, Math.min(160, windowHeight - 168), windowHeight - 394);
  return { min: PHONE_MIN_HEIGHT, max, height: Math.min(max, Math.max(PHONE_MIN_HEIGHT, wanted ?? Math.max(160, Math.min(360, windowHeight - 584)))) };
}

export function usePhoneSheetHeights(): SheetHeights {
  const wanted = useWorkspaceState((state) => state.sheet.height);
  return phoneSheetHeights(useWindowHeight(), wanted);
}

const useWindowHeight = () => useSyncExternalStore(onResize, () => window.innerHeight);

function onResize(changed: () => void): () => void {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/** The keyboard of a touch screen takes its room from the window. The field that is typed in stays in sight. */
export function useTypedFieldInSight(): void {
  const windowHeight = useWindowHeight();
  useEffect(() => {
    if (document.activeElement?.matches("input, textarea, select")) document.activeElement.scrollIntoView({ block: "nearest" });
  }, [windowHeight]);
}

export function PhoneSheetEdge() {
  const heights = usePhoneSheetHeights();
  useTypedFieldInSight();
  return <SheetEdge {...heights} label="Height of the lower part" />;
}
