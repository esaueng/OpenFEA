import { useState } from "react";
import type { DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { directionComponents, directionOptionLabel, directionProblem, loadDirectionOnFaces } from "../../../loadDirection";
import { AXIS_DIRECTION_VECTORS, axisCrossesFace, LOAD_DIRECTION_LABELS, type LoadDirectionChoice, type LoadDirectionLabel } from "../../../loadPreview";
import { displayFacesForEntry } from "../../../supportDescriptions";
import { StoredVectorField } from "../StoredField";

type AxisLabel = keyof typeof AXIS_DIRECTION_VECTORS;

const AXES = LOAD_DIRECTION_LABELS.filter((label): label is AxisLabel => label in AXIS_DIRECTION_VECTORS);
const TYPED = "typed";
const FIXED = "fixed";

/**
 * The direction of a load: a side of its face, a global axis, or typed
 * components. A pressure has only the two sides, and a bearing load crosses the
 * axis of its hole or pin. Without `typed` the components are not asked for here.
 */
export function DirectionSelect({ load, study, displayModel, typed = true, onChange }: {
  load: Load;
  study: Study;
  displayModel: DisplayModel;
  typed?: boolean;
  onChange: (direction: LoadDirectionChoice) => void;
}) {
  const [asksComponents, setAsksComponents] = useState(false);
  const { alongFaceNormal, acrossCylinder } = LOAD_DEFINITIONS[load.type];
  const { choice } = loadDirectionOnFaces(load, study, displayModel);
  const face = displayFacesForEntry(study, displayModel, load)[0];
  const showsComponents = asksComponents || Array.isArray(choice);
  const value = showsComponents ? TYPED : choice === null ? FIXED : choice as string;
  const sides: ReadonlyArray<[LoadDirectionLabel, string]> = alongFaceNormal
    ? [["Opposite normal", "Into the face"], ["Normal", "Out of the face (suction)"]]
    : acrossCylinder ? [] : [["Opposite normal", directionOptionLabel("Opposite normal")], ["Normal", directionOptionLabel("Normal")]];
  return (
    <>
      <label className="field">
        <span>Direction</span>
        <select
          value={value}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setAsksComponents(next === TYPED);
            if (next !== TYPED) onChange(next as LoadDirectionLabel);
          }}
        >
          {choice === null && <option value={FIXED} disabled>Fixed, not square to the face</option>}
          {sides.map(([side, label]) => <option key={side} value={side}>{label}</option>)}
          {!alongFaceNormal && AXES.map((axis) => {
            const usable = !acrossCylinder || axisCrossesFace(axis, face, displayModel);
            return <option key={axis} value={axis} disabled={!usable}>{directionOptionLabel(axis)}{usable ? "" : " (along the hole or pin)"}</option>;
          })}
          {!alongFaceNormal && (typed || showsComponents) && <option value={TYPED}>Other: X, Y and Z</option>}
        </select>
      </label>
      {typed && showsComponents && (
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
      )}
    </>
  );
}
