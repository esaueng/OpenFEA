import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Load } from "@openfea/schema";
import { toDisplayUnit } from "@openfea/units";
import { pullStep } from "../../arrowPull";
import { entryName, pullableQuantity, storedQuantity } from "../../state/entryCommands";
import { valueText } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning, studyOf } from "../../state/workspaceState";
import { displayUnitText } from "../../unitDisplay";
import "../../styles/slider.css";

/** Of the size a load has, and of the size it holds to. */
const ROOM = { size: 2, limit: 1.2 };
/** A part that is far from its goal would leave the load no more than a dot at the left. */
const LONGEST = 6;

/** One, two or five times a power of ten. */
export function roundUp(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  const digit = value / power;
  return Number(((digit <= 1 ? 1 : digit <= 2 ? 2 : digit <= 5 ? 5 : 10) * power).toPrecision(12));
}

/** Where the slider ends for a load of this size, with the size it holds to on it unless that is far off. */
export function sliderEnd(size: number, limit: number | undefined): number {
  const most = limit !== undefined && limit * ROOM.limit <= size * LONGEST ? limit * ROOM.limit : 0;
  return roundUp(Math.max(size * ROOM.size, most));
}

/** The load as a slider under the answer: the same value as its arrow and its number. The answer follows it, and the study gets it on release. */
export function LoadSlider() {
  const { select } = useWorkspace();
  const load = useWorkspaceState((state) => {
    const study = studyOf(state);
    if (study?.type !== "static_stress" || state.comparison || state.exports.capturing || isSolverRunning(state) || state.mesh.active || state.mesh.convergence) return undefined;
    const openId = select.pulledLoadId(state);
    return study.loads.find(({ id }) => id === openId) ?? study.loads.find((item) => pullableQuantity(item));
  });
  return load ? <Slider key={load.id} load={load} /> : null;
}

function Slider({ load }: { load: Load }) {
  const { edits, entries, select, selection, setLiveInvited } = useWorkspace();
  const ref = { kind: "load", id: load.id } as const;
  const { kind } = pullableQuantity(load)!;
  const unitSystem = useWorkspaceState(select.unitSystem);
  const name = useWorkspaceState((state) => entryName(studyOf(state)!, ref));
  const stored = storedQuantity(load, "value")!;
  const onScreen = useWorkspaceState((state) => (state.viewer.pulled?.ref.id === load.id ? state.viewer.pulled.stored : stored));
  const holdsTo = useWorkspaceState((state) => (select.pulledLoadId(state) === load.id ? select.liveAnswer(state)?.holdsTo : undefined));
  // Before the first run there is no mesh to work out an answer with.
  const hasAnswer = useWorkspaceState((state) => Boolean(select.resultData(state)));
  /** What moves the load and has not let go of it: a press, or held keys. */
  const hold = useRef<{ by: "hand" | "keys"; forget: () => void } | null>(null);
  /** The browser goes on with a press after Escape, or after a run took the size. It moves nothing any more. */
  const isSpent = useRef(false);
  const isPointedAt = useRef(false);
  const shown = (value: number) => toDisplayUnit(value, kind, unitSystem);
  const [size, limit] = [shown(onScreen), holdsTo && shown(holdsTo.size)];
  const wanted = sliderEnd(shown(stored), limit);
  const [end, setEnd] = useState(wanted);
  // The scale stays while a hand is on it, and after that for as long as the load is well on it.
  useEffect(() => {
    if (!hold.current && (size > end * 0.97 || size < end * 0.04 || (limit !== undefined && limit > end && wanted > end))) setEnd(wanted);
  }, [end, limit, size, wanted]);

  const letGo = useCallback((keep: boolean) => {
    const { current } = hold;
    if (!current) return;
    hold.current = null;
    current.forget();
    if (current.by === "keys") return entries.endSteps(keep);
    isSpent.current = true;
    entries.endPull(keep);
  }, [entries]);
  // It goes when a comparison opens or the window gets narrow, and then nothing says that it was let go.
  useEffect(() => () => {
    letGo(false);
    setLiveInvited(false);
  }, [letGo, setLiveInvited]);

  function take(by: "hand" | "keys"): void {
    if (hold.current) return;
    selection.openEntry("load", load.id);
    if (by === "hand") entries.startPull();
    // A run that a key starts meanwhile is to solve the size on screen.
    hold.current = { by, forget: edits.register({ atArrow: true, commit: () => letGo(true) }) };
  }

  const invite = (isPointer: boolean) => {
    isPointedAt.current = isPointer;
    setLiveInvited(isPointer);
  };

  function keyed(event: KeyboardEvent): void {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[event.key];
    if (event.key === "Escape" && hold.current) {
      event.stopPropagation();
      letGo(false);
    }
    if (!steps) return;
    event.preventDefault();
    take("keys");
    entries.step(ref, steps, event.shiftKey);
  }

  const text = displayUnitText(valueText(onScreen, kind, unitSystem));
  const share = (value: number) => Math.min(1, Math.max(0, value / end)).toFixed(4);
  return (
    <div className="load-slider" data-passed={holdsTo?.isPassed || undefined} onPointerEnter={() => invite(true)} onPointerLeave={() => invite(false)}>
      <div className="load-slider-words">
        <span><b>{name}</b> {holdsTo ? <em>holds to {displayUnitText(holdsTo.text)}</em> : hasAnswer ? "Try another load" : "Drag to set it"}</span>
        <strong>{text}</strong>
      </div>
      <div className="load-slider-track" style={{ "--at": share(size), "--limit": limit === undefined ? 2 : share(limit) } as CSSProperties}>
        {limit !== undefined && limit <= end ? <i aria-hidden="true" /> : null}
        <input
          type="range"
          min={0}
          max={end}
          step="any"
          value={size}
          aria-label={`${name}, size`}
          aria-valuetext={holdsTo ? `${text}, holds to ${holdsTo.text}` : text}
          title={hasAnswer ? `Drag to try another size of ${name}. The answer follows it.` : `Drag to set the size of ${name}`}
          onFocus={() => {
            isSpent.current = false;
            setLiveInvited(true);
          }}
          onPointerDown={({ button }) => {
            if (button !== 0) return;
            // What a key that is still held has stepped to counts first.
            letGo(true);
            isSpent.current = false;
            take("hand");
          }}
          onChange={({ currentTarget }) => {
            if (isSpent.current) return;
            // What a screen reader moves has no press before it.
            const isByItself = !hold.current;
            if (isByItself) take("keys");
            const step = pullStep(end / 2, false);
            const next = Math.max(step, Math.round(Number(currentTarget.value) / step) * step);
            entries.pullTo(ref, Number(next.toPrecision(12)));
            if (isByItself) letGo(true);
          }}
          onPointerUp={() => {
            letGo(true);
            isSpent.current = false;
          }}
          onPointerCancel={() => {
            letGo(false);
            isSpent.current = false;
          }}
          onKeyDown={keyed}
          onKeyUp={() => { if (hold.current?.by === "keys") letGo(true); }}
          onBlur={() => {
            letGo(true);
            setLiveInvited(isPointedAt.current);
          }}
        />
      </div>
    </div>
  );
}
