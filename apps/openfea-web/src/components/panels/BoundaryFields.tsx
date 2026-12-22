/* Fields shared by the add and edit forms of supports and loads. */
import { useEffect, useRef, useState } from "react";
import type { DisplayFace } from "@openfea/schema";
import { LOAD_DIRECTION_LABELS, type LoadDirectionLabel } from "../../loadPreview";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import type { UnitSystem } from "../../unitDisplay";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";
import { directionOptionLabel, HelpLabel } from "./PanelChrome";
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

/** Moves an entry to the face picked while its editor is open. The line is there before a pick, so the form does not move. */
export function MoveToPickedFace({ face, checked, unitSystem, onChange }: { face: DisplayFace | null; checked: boolean; unitSystem: UnitSystem; onChange: (checked: boolean) => void }) {
  if (!face) return <p className="field-note move-to-picked">To move it, pick another face in the viewer.</p>;
  // The stored face label carries the importer's mm² suffix; show it in the project's units.
  const label = stepFaceLabelForUnits(face.label, face.area, unitSystem);
  return (
    <label className="toggle move-to-picked">
      <input type="checkbox" aria-label={`Move to ${label}`} checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
      <span>Move to {label} (picked in the viewer)</span>
    </label>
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
