/* Fields shared by the add and edit forms of supports and loads. */
import { useEffect, useRef, useState } from "react";
import type { DisplayFace, NamedSelection } from "@openfea/schema";
import { LOAD_DIRECTION_LABELS, type LoadDirectionLabel } from "../../loadPreview";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import type { UnitSystem } from "../../unitDisplay";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";
import { directionOptionLabel, HelpLabel, PlacementReadout } from "./PanelChrome";
import "../../styles/forms.css";

const AXIS_DIRECTIONS = LOAD_DIRECTION_LABELS.filter((label) => label !== "Normal" && label !== "Opposite normal");

type DirectionChoice = { id: string; label: string; title: string; direction: LoadDirectionLabel };

/**
 * These are display labels only: the stored directionMode values ("Opposite
 * normal", "Normal", ±X/±Y/±Z) are unchanged. "Normal" is the face's outward
 * normal, so "Opposite normal" is the one that pushes into the face.
 */
const INTO: DirectionChoice = { id: "into", label: "Into face", title: "Pushes into the selected face (opposite its outward normal)", direction: "Opposite normal" };
const OUT: DirectionChoice = { id: "out", label: "Out of face", title: "Pulls away from the selected face (along its outward normal)", direction: "Normal" };
const PRESSURE_CHOICES: readonly DirectionChoice[] = [{ ...INTO, label: "Into the face" }, { ...OUT, label: "Out of the face (suction)" }];

/**
 * A pressure is either into or out of the face; other loads may also follow a
 * global axis. `value` is null for an older pressure that keeps a fixed
 * direction, which matches neither choice.
 */
export function DirectionField({ alongFaceNormal, value, invalid, onChange }: { alongFaceNormal: boolean; value: LoadDirectionLabel | null; invalid: boolean; onChange: (direction: LoadDirectionLabel) => void }) {
  const axis = AXIS_DIRECTIONS.find((label) => label === value);
  const choices = alongFaceNormal
    ? PRESSURE_CHOICES
    : [INTO, OUT, { id: "axis", label: "Along axis", title: "Acts along a global axis", direction: axis ?? "-Z" as const }];
  const chosen = choices.find((choice) => choice.direction === value);
  return (
    <div className="field direction-field">
      <HelpLabel helpId="loadDirection">Direction</HelpLabel>
      <div className={`segmented direction-choice${alongFaceNormal ? " pressure-direction" : ""}`} aria-invalid={invalid || undefined} role="radiogroup" aria-label="Direction" onKeyDown={handleRadioGroupKeyDown}>
        {choices.map((choice, index) => (
          <button
            key={choice.id}
            type="button"
            role="radio"
            aria-checked={choice === chosen}
            tabIndex={radioTabIndex(chosen ? choice === chosen : index === 0)}
            className={choice === chosen ? "active" : ""}
            title={choice.title}
            onClick={() => { if (choice !== chosen) onChange(choice.direction); }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {axis && !alongFaceNormal ? (
        <select aria-label="Axis direction" value={axis} onChange={(event) => onChange(event.currentTarget.value as LoadDirectionLabel)}>
          {AXIS_DIRECTIONS.map((option) => <option key={option} value={option}>{directionOptionLabel(option)}</option>)}
        </select>
      ) : null}
    </div>
  );
}

/** What the solver does with the entry. The line keeps its height, so picking a face does not move the form. */
export function EffectLine({ text }: { text: string | null }) {
  return text ? <p className="boundary-effect">{text}</p> : null;
}

export interface EntryMove {
  /** The face that is selected in the viewer, when the entry is not on it. */
  picked: DisplayFace | null;
  /** The picked face, once saving moves the entry to it. */
  target: DisplayFace | undefined;
  choose: (move: boolean) => void;
}

/** A face picked while an editor is open becomes the entry's new place. One that was selected before is only offered. */
export function useEntryMove(selectedFace: DisplayFace | null | undefined, ownFaceIds: readonly (string | undefined)[]): EntryMove {
  const picked = selectedFace && !ownFaceIds.includes(selectedFace.id) ? selectedFace : null;
  const [declinedId, setDeclinedId] = useState(selectedFace?.id ?? null);
  if (declinedId !== null && declinedId !== (selectedFace?.id ?? null)) setDeclinedId(null);
  return {
    picked,
    target: picked && picked.id !== declinedId ? picked : undefined,
    choose: (move) => setDeclinedId(move ? null : selectedFace?.id ?? null)
  };
}

/** The entry's place, and the face picked in the viewer that it moves to. The line below is there before a pick, so the form does not move. */
export function EntryPlacement({ selection, label, otherPlaces = 0, move, unitSystem }: { selection: NamedSelection | undefined; label: string | undefined; /** Places the entry acts on beside `selection`, which a move leaves alone. */ otherPlaces?: number; move: EntryMove | null; unitSystem: UnitSystem }) {
  // The stored face label carries the importer's mm² suffix; show it in the project's units.
  const pickedLabel = move?.picked ? stepFaceLabelForUnits(move.picked.label, move.picked.area, unitSystem) : null;
  const moving = Boolean(move?.target);
  const effect = otherPlaces ? `takes the place of ${label ?? "its first face"} when saved; the other ${otherPlaces === 1 ? "face stays" : `${otherPlaces} faces stay`}` : "moves here when saved";
  return (
    <>
      <div role="status"><PlacementReadout selectedRef={selection} label={moving ? `${pickedLabel} (${effect})` : label} /></div>
      {move && (
        <p className="field-note move-to-picked">
          {pickedLabel
            ? <button className="text-button" type="button" onClick={() => move.choose(!moving)}>{moving ? `Keep it on ${label ?? "its face"}` : `Move it to ${pickedLabel}`}</button>
            : "To move it, pick another face in the viewer."}
        </p>
      )}
    </>
  );
}

/**
 * Which entry's editor is open. The study outline opens one by setting
 * `openEntryId`; `onEntryClosed` reports every close that did not come from
 * there: Save, Cancel, removal, or another entry opened in the panel.
 */
export function useOpenEntry(entries: ReadonlyArray<{ id: string }>, openEntryId: string | null | undefined, onEntryClosed: (() => void) | undefined): [string | null, (entryId: string | null) => void] {
  const requestedId = openEntryId ?? null;
  const [editingId, setEditingId] = useState(requestedId);
  const [lastRequestedId, setLastRequestedId] = useState(requestedId);
  if (lastRequestedId !== requestedId) {
    setLastRequestedId(requestedId);
    // Withdrawing a request closes only the editor it opened.
    if (requestedId !== null || editingId === lastRequestedId) setEditingId(requestedId);
  }
  const openId = entries.some((entry) => entry.id === editingId) ? editingId : null;
  const previous = useRef({ openId, requestedId });
  useEffect(() => {
    const before = previous.current;
    previous.current = { openId, requestedId };
    if (before.openId !== null && before.openId !== openId && before.requestedId === requestedId) onEntryClosed?.();
  }, [onEntryClosed, openId, requestedId]);
  return [openId, setEditingId];
}
