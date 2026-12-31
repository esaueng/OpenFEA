import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { LYING_PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";

interface SheetHeights {
  /** None while it is folded away. */
  height: number;
  min: number;
  max: number;
}

/** A press that moves the edge no farther than this only folds or unfolds. */
const TAP_PX = 4;

/** The upper edge of the sheet, which is dragged or moved with the arrow keys. One that can fold away does so at a tap, with Enter, and when it is dragged down to its end. */
export function SheetEdge({ height, min, max, label, onFold }: SheetHeights & { label: string; onFold?: (isFolded: boolean) => void }) {
  const { resizeSheet } = useWorkspace();
  const drag = useRef<{ y: number; height: number; hasMoved: boolean } | null>(null);
  const resize = (next: number) => (onFold && next < min / 2 ? onFold(true) : resizeSheet(Math.min(max, Math.max(min, next))));

  function resizeByKey(event: KeyboardEvent): void {
    if (onFold && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      return onFold(height > 0);
    }
    const next = { ArrowUp: Math.max(min, height + 24), ArrowDown: height && height - 24, Home: min, End: max }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    resize(next);
  }

  function move({ clientY }: PointerEvent): void {
    const { current } = drag;
    if (!current || (!current.hasMoved && Math.abs(current.y - clientY) < TAP_PX)) return;
    current.hasMoved = true;
    resize(current.height + current.y - clientY);
  }

  function stop(event: PointerEvent): void {
    if (event.type === "pointerup" && drag.current && !drag.current.hasMoved) onFold?.(height > 0);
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
      aria-valuemin={onFold ? 0 : min}
      aria-valuemax={Number.isFinite(max) ? max : undefined}
      title={onFold ? `Drag, or press to ${height ? "fold it away" : "open it"}` : "Drag, or use the arrow keys"}
      onPointerDown={(event) => {
        drag.current = { y: event.clientY, height, hasMoved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={resizeByKey}
    />
  );
}

/** One row of a table under its tabs. */
const PHONE_MIN_HEIGHT = 88;

/**
 * How high the sheet of a phone is under the answer, which holds the setup, a form or a table. The bars
 * and its edge take 130 px of the window. The part and the answer have the next 512 px until the edge is
 * dragged, and 296 px at least. What the answer says makes no difference, so that nothing moves in the sheet.
 * A window with the keyboard open keeps 160 px for it, and a very low one what the bars leave.
 */
export function phoneSheetHeights(windowHeight: number, wanted: number | null): SheetHeights {
  const max = Math.max(PHONE_MIN_HEIGHT, Math.min(160, windowHeight - 168), windowHeight - 424);
  return { min: PHONE_MIN_HEIGHT, max, height: Math.min(max, Math.max(PHONE_MIN_HEIGHT, wanted ?? Math.max(160, Math.min(260, windowHeight - 640)))) };
}

export function usePhoneSheetHeights(): SheetHeights {
  const wanted = useWorkspaceState((state) => state.sheet.height);
  const isLying = useMediaQuery(LYING_PHONE_QUERY);
  const isFolded = useWorkspaceState((state) => state.sheet.isFolded && state.comparison === null) && !isLying;
  const heights = phoneSheetHeights(useWindowHeight(), wanted);
  return isFolded ? { ...heights, height: 0 } : heights;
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
  const { foldSheet } = useWorkspace();
  const heights = usePhoneSheetHeights();
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  useTypedFieldInSight();
  return <SheetEdge {...heights} label="Height of the lower part" onFold={isComparing ? undefined : foldSheet} />;
}
