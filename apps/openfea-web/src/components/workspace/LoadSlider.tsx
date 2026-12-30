import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Load } from "@openfea/schema";
import { toDisplayUnit } from "@openfea/units";
import { pullStep } from "../../arrowPull";
import { entryName, pullableQuantity, storedQuantity } from "../../state/entryCommands";
import { valueText } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning, studyOf } from "../../state/workspaceState";
import { displayUnitText } from "../../unitDisplay";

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
  const { entries, select, selection, setLiveInvited } = useWorkspace();
  const ref = { kind: "load", id: load.id } as const;
  const { kind } = pullableQuantity(load)!;
  const unitSystem = useWorkspaceState(select.unitSystem);
  const name = useWorkspaceState((state) => entryName(studyOf(state)!, ref));
  const stored = storedQuantity(load, "value")!;
  const onScreen = useWorkspaceState((state) => (state.viewer.pulled?.ref.id === load.id ? state.viewer.pulled.stored : stored));
  const holdsTo = useWorkspaceState((state) => (select.pulledLoadId(state) === load.id ? select.liveAnswer(state)?.holdsTo : undefined));
  // Before the first run there is no mesh to work out an answer with.
  const hasAnswer = useWorkspaceState((state) => Boolean(select.resultData(state)));
  const held = useRef(false);
  const shown = (value: number) => toDisplayUnit(value, kind, unitSystem);
  const [size, limit] = [shown(onScreen), holdsTo && shown(holdsTo.size)];
  const wanted = sliderEnd(shown(stored), limit);
  const [end, setEnd] = useState(wanted);
  // The scale stays while a hand is on it, and after that for as long as the load is well on it.
  useEffect(() => {
    if (!held.current && (size > end * 0.97 || size < end * 0.04 || (limit !== undefined && limit > end && wanted > end))) setEnd(wanted);
  }, [end, limit, size, wanted]);
  useEffect(() => () => setLiveInvited(false), [setLiveInvited]);

  const release = (keep: boolean) => {
    if (!held.current) return;
    held.current = false;
    entries.endPull(keep);
  };

  function keyed(event: KeyboardEvent): void {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[event.key];
    if (event.key === "Escape" && (held.current || onScreen !== stored)) {
      event.stopPropagation();
      if (held.current) release(false);
      else entries.endSteps(false);
    }
    if (!steps) return;
    event.preventDefault();
    selection.openEntry("load", load.id);
    entries.step(ref, steps, event.shiftKey);
  }

  const text = displayUnitText(valueText(onScreen, kind, unitSystem));
  const share = (value: number) => Math.min(1, Math.max(0, value / end)).toFixed(4);
  return (
    <div className="load-slider" data-passed={holdsTo?.isPassed || undefined} onPointerEnter={() => setLiveInvited(true)} onPointerLeave={() => setLiveInvited(false)}>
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
          onFocus={() => setLiveInvited(true)}
          onPointerDown={() => {
            selection.openEntry("load", load.id);
            entries.startPull();
            held.current = true;
          }}
          onChange={({ currentTarget }) => {
            // What a screen reader moves has no press before it.
            if (!held.current) selection.openEntry("load", load.id);
            const step = pullStep(end / 2, false);
            const next = Math.max(step, Math.round(Number(currentTarget.value) / step) * step);
            entries.pullTo(ref, Number(next.toPrecision(12)));
            if (!held.current) entries.endSteps(true);
          }}
          onPointerUp={() => release(true)}
          onPointerCancel={() => release(false)}
          onKeyDown={keyed}
          onKeyUp={() => { if (!held.current) entries.endSteps(true); }}
          onBlur={() => (held.current ? release(true) : entries.endSteps(true))}
        />
      </div>
    </div>
  );
}
