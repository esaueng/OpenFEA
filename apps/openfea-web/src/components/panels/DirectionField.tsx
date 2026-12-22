/* The direction of a load: a side of the face, a global axis, or typed components. */
import { useState } from "react";
import { AXIS_DIRECTION_VECTORS, LOAD_DIRECTION_LABELS, type LoadDirection, type LoadDirectionChoice, type LoadDirectionLabel } from "../../loadPreview";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";
import { directionOptionLabel, HelpLabel } from "./PanelChrome";
import { QuantityField } from "./QuantityField";
import "../../styles/forms.css";

type AxisLabel = keyof typeof AXIS_DIRECTION_VECTORS;

const AXIS_DIRECTIONS = LOAD_DIRECTION_LABELS.filter((label): label is AxisLabel => label in AXIS_DIRECTION_VECTORS);
const TYPED = "typed";

type DirectionOption = { id: string; label: string; title: string; direction: LoadDirectionLabel };

/**
 * These are display labels only: the stored directionMode values ("Opposite
 * normal", "Normal", ±X/±Y/±Z) are unchanged. "Normal" is the face's outward
 * normal, so "Opposite normal" is the one that pushes into the face.
 */
const INTO: DirectionOption = { id: "into", label: "Into face", title: "Pushes into the selected face (opposite its outward normal)", direction: "Opposite normal" };
const OUT: DirectionOption = { id: "out", label: "Out of face", title: "Pulls away from the selected face (along its outward normal)", direction: "Normal" };
const PRESSURE_OPTIONS: readonly DirectionOption[] = [{ ...INTO, label: "Into the face" }, { ...OUT, label: "Out of the face (suction)" }];

/** Which sides of its face a load may follow: a pressure nothing else, a bearing load none. */
export type FaceSides = "only" | "offered" | "none";

/**
 * A pressure is either into or out of the face; other loads may also follow a
 * global axis or typed components. `value` is null for an older pressure that
 * keeps a fixed direction, which matches neither side.
 */
export function DirectionField({ faceSides, value, invalid, isAxisUsable = () => true, onChange }: {
  faceSides: FaceSides;
  value: LoadDirectionChoice | null;
  invalid: boolean;
  /** False for an axis along the hole or pin a bearing load presses on. */
  isAxisUsable?: (axis: AxisLabel) => boolean;
  onChange: (direction: LoadDirectionChoice) => void;
}) {
  const alongFaceNormal = faceSides === "only";
  const typed = !alongFaceNormal && Array.isArray(value) ? value : null;
  // Of typed components, only their own fields are at fault.
  const choiceInvalid = invalid && !typed;
  // A look at another choice does not lose what was typed.
  const [lastTyped, setLastTyped] = useState<LoadDirection | null>(null);
  const choose = (direction: LoadDirectionChoice) => {
    if (typed) setLastTyped(typed);
    onChange(direction);
  };
  const axis = alongFaceNormal ? undefined : AXIS_DIRECTIONS.find((label) => label === value);
  const options = alongFaceNormal
    ? PRESSURE_OPTIONS
    : [INTO, OUT, { id: "axis", label: "Along axis", title: "Acts along a global axis", direction: axis ?? "-Z" as const }];
  const chosen = options.find((option) => option.direction === value) ?? (typed ? options[2] : undefined);
  return (
    <div className="field direction-field">
      <HelpLabel helpId="loadDirection">Direction</HelpLabel>
      {faceSides === "none" ? null : <div className={`segmented direction-choice${alongFaceNormal ? " pressure-direction" : ""}`} aria-invalid={choiceInvalid || undefined} role="radiogroup" aria-label="Direction" onKeyDown={handleRadioGroupKeyDown}>
        {options.map((option, index) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={option === chosen}
            tabIndex={radioTabIndex(chosen ? option === chosen : index === 0)}
            className={option === chosen ? "active" : ""}
            title={option.title}
            onClick={() => { if (option !== chosen) choose(option.direction); }}
          >
            {option.label}
          </button>
        ))}
      </div>}
      {axis || typed ? (
        <select
          aria-label="Axis direction"
          aria-invalid={choiceInvalid || undefined}
          value={axis ?? TYPED}
          onChange={(event) => choose(event.currentTarget.value === TYPED ? [...(lastTyped ?? AXIS_DIRECTION_VECTORS[axis ?? "-Z"])] : event.currentTarget.value as AxisLabel)}
        >
          {AXIS_DIRECTIONS.map((option) => <option key={option} value={option} disabled={!isAxisUsable(option)}>{directionOptionLabel(option)}{isAxisUsable(option) ? "" : " (along the hole or pin)"}</option>)}
          <option value={TYPED}>Other: type X, Y and Z</option>
        </select>
      ) : null}
      {typed && <TypedDirection value={typed} invalid={invalid} onChange={onChange} />}
    </div>
  );
}

function TypedDirection({ value, invalid, onChange }: { value: LoadDirection; invalid: boolean; onChange: (direction: LoadDirection) => void }) {
  // One that is no number is at fault alone; otherwise all three together are.
  const readable = value.every(Number.isFinite);
  return (
    <>
      <div className="probe-fields" role="group" aria-label="Direction components">
        {(["X", "Y", "Z"] as const).map((axis, index) => (
          <QuantityField
            key={axis}
            label={axis}
            kind="ratio"
            value={value[index]!}
            unitSystem="SI"
            invalid={readable ? invalid : !Number.isFinite(value[index])}
            onChange={(component) => onChange(value.map((current, position) => position === index ? component : current) as LoadDirection)}
          />
        ))}
      </div>
      <small>Along the global axes. Only the direction counts, not the length: 1, 0, -1 points halfway between +X and -Z.</small>
    </>
  );
}

/** Why typed components are no direction, or null. */
export function typedDirectionProblem(value: LoadDirectionChoice | null): string | null {
  if (!Array.isArray(value)) return null;
  if (!value.every(Number.isFinite)) return "Enter X, Y and Z for the direction.";
  return Math.hypot(...value) > 0 ? null : "X, Y and Z cannot all be zero.";
}
