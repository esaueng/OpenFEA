/* Local mesh sizing per B-rep face (plan 036 R2.2), shown in the Mesh panel.
   Sizes are stored in STEP model millimetres and shown in project units. */
import { useEffect, useState } from "react";

import { AlertTriangle, Plus, X } from "lucide-react";

import type { DisplayFace, DisplayModel, MeshLocalSize, Study } from "@openfea/schema";

import {
  MIN_LOCAL_MESH_SIZE_MM,
  isLocalSizableFace,
  isValidLocalMeshSizeMm,
  upsertMeshLocalSizes
} from "../../meshLocalSizing";
import { inPointerWords } from "../../hooks/useMediaQuery";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import { formatLength, type UnitSystem } from "../../unitDisplay";

import { Callout, Collapsible } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { StoredQuantityField } from "./StoredField";
import type { StepMeshPlanState } from "./useStepMeshPlan";

/**
 * Validation scope shown with the controls. Plan 036 kept local sizing
 * development-grade until the plate-with-hole Kt gate, the mm vs m test and
 * the in-browser mesh proof passed (docs/validation/README.md); the note
 * now states what was verified and that the element sizes are gmsh targets.
 */
export const LOCAL_SIZING_MATURITY_NOTE = "Verified on the plate-with-hole Kt benchmark and the in-browser mesh proof. Sizes are mesher targets, not exact element sizes.";

type Props = {
  study: Study;
  displayModel: DisplayModel;
  selectedFace: RightPanelProps["selectedFace"];
  unitSystem: UnitSystem;
  /** Null until the part's faces are read. */
  meshPlan: StepMeshPlanState | null;
  disabled: boolean;
  onChange?: (rules: MeshLocalSize[]) => void;
  /** The picked face was chosen for a finer mesh in the view: it gets one, with the cursor in its size. */
  asked: boolean;
  onAskTaken: () => void;
};

export function MeshLocalSizingSection({ study, displayModel, selectedFace, unitSystem, meshPlan, disabled, onChange, asked, onAskTaken }: Props) {
  const rules = study.meshSettings.localSizing ?? [];
  const [cursorFaceId, setCursorFaceId] = useState<string | null>(null);
  const sizableFace = isLocalSizableFace(selectedFace) ? selectedFace : null;

  /** A quarter of the element size to start from; it is changed in the row it makes. */
  function refine(face: DisplayFace) {
    if (!meshPlan) return;
    if (!rules.some((rule) => rule.faceId === face.id)) {
      const sizeMm = Number(Math.max(MIN_LOCAL_MESH_SIZE_MM, meshPlan.plan.sizing.size / 4).toPrecision(4));
      onChange?.(upsertMeshLocalSizes(rules, [face], sizeMm, meshPlan.registry));
    }
    setCursorFaceId(face.id);
  }

  useEffect(() => {
    // The faces of the part may still be being read.
    if (!asked || !meshPlan) return;
    onAskTaken();
    if (sizableFace) refine(sizableFace);
  });

  if (displayModel.nativeCad?.format !== "step") {
    return rules.length ? <p className="panel-copy">Local mesh sizes apply to STEP models only; they are ignored for this geometry.</p> : null;
  }

  const globalSizeMm = meshPlan?.plan.sizing.size;
  const plan = meshPlan?.plan.localSizing ?? null;
  const unresolvedIds = new Set(plan?.unresolved.map((entry) => entry.rule.id) ?? []);

  return (
    <Collapsible title="Local sizing" subtitle={rules.length ? `${rules.length} ${rules.length === 1 ? "face" : "faces"}` : "Per face"} defaultOpen={rules.length > 0}>
      <section className="local-sizing-card" aria-label="Local mesh sizing">
        <p className="panel-copy">Smaller elements on chosen faces, such as a hole wall. They grow back to the part's element size away from the face.</p>
        <p className="field-note">{LOCAL_SIZING_MATURITY_NOTE}</p>
        {rules.length > 0 && (
          <ul className="local-sizing-list" aria-label="Faces with a local size">
            {rules.map((rule) => (
              <LocalSizeRow
                key={rule.id}
                rule={rule}
                unitSystem={unitSystem}
                disabled={disabled || !onChange}
                unresolved={unresolvedIds.has(rule.id)}
                notFiner={globalSizeMm !== undefined && rule.sizeMm >= globalSizeMm}
                takesCursor={rule.faceId === cursorFaceId}
                onCursorTaken={() => setCursorFaceId(null)}
                onStore={(sizeMm) => onChange?.(rules.map((candidate) => candidate.id === rule.id ? { ...candidate, sizeMm } : candidate))}
                onRemove={() => onChange?.(rules.filter((candidate) => candidate.id !== rule.id))}
              />
            ))}
          </ul>
        )}
        {sizableFace ? (
          <button className="secondary wide" type="button" disabled={disabled || !onChange || !meshPlan} onClick={() => refine(sizableFace)}>
            <Plus size={16} aria-hidden="true" />Finer mesh on {stepFaceLabelForUnits(sizableFace.label, sizableFace.area, unitSystem)}
          </button>
        ) : <p className="panel-copy">{inPointerWords("Click a face on the part to give it a size of its own.")}</p>}
        {plan?.preflight.message && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{plan.preflight.message}</p>}
        <Callout>If a face changes shape in a new version of the model, its local size is left out and listed as a warning.</Callout>
      </section>
    </Collapsible>
  );
}

function LocalSizeRow({ rule, unitSystem, disabled, unresolved, notFiner, takesCursor, onCursorTaken, onStore, onRemove }: {
  rule: MeshLocalSize;
  unitSystem: UnitSystem;
  disabled: boolean;
  unresolved: boolean;
  notFiner: boolean;
  takesCursor: boolean;
  onCursorTaken: () => void;
  onStore: (sizeMm: number) => void;
  onRemove: () => void;
}) {
  const label = rule.label ?? rule.faceId;
  return (
    <li className="local-sizing-row">
      <span>
        <strong>{label}</strong>
        {unresolved && <small className="panel-warning"><AlertTriangle size={14} aria-hidden="true" />Face changed or missing; pick it again.</small>}
        {!unresolved && notFiner && <small>Not finer than the part's element size; no refinement.</small>}
      </span>
      <button className="remove-glyph" type="button" disabled={disabled} aria-label={`Remove local size from ${label}`} onClick={onRemove}><X size={15} /></button>
      <div className="local-sizing-value">
        <StoredQuantityField
          name={`Local size for ${label}`}
          label={<span className="visually-hidden">Local size for {label}</span>}
          kind="length"
          value={rule.sizeMm}
          unitSystem={unitSystem}
          example={unitSystem === "US" ? "0.02 in" : "0.5 mm"}
          check={(sizeMm) => (isValidLocalMeshSizeMm(sizeMm) ? null : `The smallest local size is ${formatLength(MIN_LOCAL_MESH_SIZE_MM, "mm", unitSystem)}.`)}
          disabled={disabled}
          takesCursor={takesCursor}
          onCursorTaken={onCursorTaken}
          onStore={(sizeMm) => sizeMm !== undefined && onStore(sizeMm)}
        />
      </div>
    </li>
  );
}
