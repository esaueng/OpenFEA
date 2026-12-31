import { useRef, useState, type CSSProperties } from "react";
import { roundUp } from "../../roundUp";
import "../../styles/slider.css";

/** Finer than this nobody asks. */
const STEP = 0.1;
/** The scale has room for more than is asked, and has what the part has on it unless that is far off. */
const ROOM = { asked: 2, found: 1.15 };
/** Any shorter and it has too few steps to choose from. */
const SHORTEST = 1;
const LONGEST = 5;

export function askEnd(asked: number, found: number | undefined): number {
  const most = found !== undefined && found * ROOM.found <= asked * LONGEST ? found * ROOM.found : 0;
  return roundUp(Math.max(asked * ROOM.asked, most, SHORTEST));
}

/**
 * How many times over the part has to hold, as a slider on the same value as the number over it. Past the mark is
 * more than the last run found. The study gets it on release, as one undo step.
 */
export function AskSlider({ name, asked, found, onTry, onStore }: {
  name: string;
  asked: number;
  /** What the last run found. */
  found?: number;
  /** What it stands at while it moves, and null once it is let go. */
  onTry: (value: number | null) => void;
  onStore: (value: number) => void;
}) {
  const [moved, setMoved] = useState<number | null>(null);
  const wanted = askEnd(asked, found);
  // The scale stays while a hand is on it.
  const [held, setHeld] = useState(wanted);
  const end = moved === null ? wanted : held;
  /** The browser goes on with a press after Escape. */
  const isSpent = useRef(false);
  const share = (at: number) => Math.min(1, Math.max(0, at / end)).toFixed(4);

  function move(next: number | null): void {
    if (moved === null) setHeld(wanted);
    setMoved(next);
    onTry(next);
  }
  function letGo(): void {
    isSpent.current = false;
    if (moved === null) return;
    move(null);
    if (moved !== asked) onStore(moved);
  }

  return (
    <div className="value-slider ask-slider" style={{ "--at": share(moved ?? asked), "--limit": found === undefined ? 2 : share(found) } as CSSProperties}>
      {found !== undefined && found <= end ? <i aria-hidden="true" /> : null}
      <input
        type="range"
        min={0}
        max={end}
        step={STEP}
        value={moved ?? asked}
        aria-label={`${name}, slider`}
        // The browser rounds what was typed finer than a step.
        aria-valuetext={String(moved ?? asked)}
        title="Drag to ask for more or less"
        onChange={({ currentTarget }) => { if (!isSpent.current) move(Math.max(STEP, Number(Number(currentTarget.value).toFixed(1)))); }}
        onPointerDown={() => { isSpent.current = false; }}
        onPointerUp={letGo}
        onPointerCancel={() => {
          isSpent.current = false;
          move(null);
        }}
        // That of Escape does not end the press which it took back.
        onKeyUp={({ key }) => { if (key !== "Escape") letGo(); }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || moved === null) return;
          event.stopPropagation();
          isSpent.current = true;
          move(null);
        }}
        onBlur={letGo}
      />
    </div>
  );
}
