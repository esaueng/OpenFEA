import { useState } from "react";
import type { DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { directionComponents, directionOptionLabel, directionProblem, loadDirectionOnFaces } from "../../../loadDirection";
import { AXIS_DIRECTION_VECTORS, axisCrossesFace, LOAD_DIRECTION_LABELS, type LoadDirectionChoice, type LoadDirectionLabel } from "../../../loadPreview";
import { displayFacesForEntry } from "../../../supportDescriptions";
import { StoredVectorField } from "../StoredField";
import { DirectionButtons, type FaceSide } from "./DirectionButtons";

type AxisLabel = keyof typeof AXIS_DIRECTION_VECTORS;

const AXES = LOAD_DIRECTION_LABELS.filter((label): label is AxisLabel => label in AXIS_DIRECTION_VECTORS);
const TYPED = "typed";
const FIXED = "fixed";

interface DirectionProps {
  load: Load;
  study: Study;
  displayModel: DisplayModel;
  onChange: (direction: LoadDirectionChoice) => void;
}

/**
 * What the direction of a load can be: a side of its face, a global axis, or typed components. A pressure
 * has only the two sides, and a bearing load crosses the axis of its hole or pin.
 */
function directionChoices({ load, study, displayModel }: Omit<DirectionProps, "onChange">) {
  const { alongFaceNormal, acrossCylinder } = LOAD_DEFINITIONS[load.type];
  const { choice } = loadDirectionOnFaces(load, study, displayModel);
  const face = displayFacesForEntry(study, displayModel, load)[0];
  const sides: ReadonlyArray<[FaceSide, string]> = alongFaceNormal
    ? [["Opposite normal", "Into the face"], ["Normal", "Out of the face (suction)"]]
    : acrossCylinder ? [] : [["Opposite normal", directionOptionLabel("Opposite normal")], ["Normal", directionOptionLabel("Normal")]];
  const crossesHole = (axis: AxisLabel) => !acrossCylinder || axisCrossesFace(axis, face, displayModel);
  return { choice, face, sides, axes: alongFaceNormal ? null : crossesHole };
}

/** The direction in the form of a load, each with one press. The components are typed in the same place. */
export function DirectionField({ onChange, ...about }: DirectionProps) {
  const { load, displayModel } = about;
  const [asksComponents, setAsksComponents] = useState(false);
  const { choice, face, sides, axes } = directionChoices(about);
  const isTyped = asksComponents || Array.isArray(choice);
  return (
    <>
      <DirectionButtons
        chosen={isTyped || choice === null ? null : choice as LoadDirectionLabel}
        sides={sides}
        axes={axes}
        isTyped={isTyped}
        onChoose={(direction) => {
          setAsksComponents(false);
          onChange(direction);
        }}
        onType={() => setAsksComponents(true)}
      />
      {choice === null && !isTyped ? <p className="field-note">Fixed, not square to the face.</p> : null}
      {isTyped ? (
        <>
          <StoredVectorField
            name="Direction components"
            kind="ratio"
            value={directionComponents(load, displayModel)}
            unitSystem="SI"
            problemOf={(components) => (face ? directionProblem(load.type, components, face) : null)}
            onStore={onChange}
          />
          <p className="field-note">Along the global axes. Only the direction counts, not the length: 1, 0, -1 points halfway between +X and -Z.</p>
        </>
      ) : null}
    </>
  );
}

/** The same in one row, for the box at the arrow. One with typed components says so, and they are typed in the form. */
export function DirectionSelect({ onChange, ...about }: DirectionProps) {
  const { choice, sides, axes } = directionChoices(about);
  const isTyped = Array.isArray(choice);
  return (
    <label className="field">
      <span>Direction</span>
      <select value={isTyped ? TYPED : choice === null ? FIXED : choice as string} onChange={(event) => onChange(event.currentTarget.value as LoadDirectionLabel)}>
        {choice === null && <option value={FIXED} disabled>Fixed, not square to the face</option>}
        {sides.map(([side, label]) => <option key={side} value={side}>{label}</option>)}
        {axes && AXES.map((axis) => {
          const usable = axes(axis);
          return <option key={axis} value={axis} disabled={!usable}>{directionOptionLabel(axis)}{usable ? "" : " (along the hole or pin)"}</option>;
        })}
        {isTyped && <option value={TYPED}>Other: X, Y and Z</option>}
      </select>
    </label>
  );
}
