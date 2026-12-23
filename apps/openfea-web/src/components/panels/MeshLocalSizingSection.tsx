/* Local mesh sizing per B-rep face (plan 036 R2.2), shown in the Mesh panel.
   Sizes are stored in STEP model millimetres and shown in project units. */
import { useState } from "react";

import { AlertTriangle, Plus, X } from "lucide-react";

import type { DisplayModel, MeshLocalSize, Study } from "@openfea/schema";

import {
  MIN_LOCAL_MESH_SIZE_MM,
  isLocalSizableFace,
  isValidLocalMeshSizeMm,
  upsertMeshLocalSizes
} from "../../meshLocalSizing";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import { formatLength, type UnitSystem } from "../../unitDisplay";

import { Callout, Collapsible } from "./PanelChrome";
import { QuantityField } from "./QuantityField";
import type { RightPanelProps } from "./RightPanelProps";
import { useAskedForm, useNewEntryEdit, useOpenEdit } from "./useOpenEdit";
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
} & Pick<RightPanelProps, "askedForm" | "onAskedFormOpened">;

export function MeshLocalSizingSection({ study, displayModel, selectedFace, unitSystem, meshPlan, disabled, onChange, askedForm, onAskedFormOpened }: Props) {
  // The size that is offered comes with the plan, and would push a cursor that is there before it to its end.
  const newForm = useAskedForm(meshPlan && askedForm, onAskedFormOpened);
  const rules = study.meshSettings.localSizing ?? [];
  const [typedMm, setTypedMm] = useState<number | null>(null);
  const newSize = useNewEntryEdit(study.meshSettings.localSizing, { noun: "local mesh size", button: "Add to selected face" });

  if (displayModel.nativeCad?.format !== "step") {
    return rules.length ? <p className="panel-copy">Local mesh sizes apply to STEP models only; they are ignored for this geometry.</p> : null;
  }

  const globalSizeMm = meshPlan?.plan.sizing.size;
  const suggestedMm = globalSizeMm === undefined ? Number.NaN : Number(Math.max(MIN_LOCAL_MESH_SIZE_MM, globalSizeMm / 4).toPrecision(4));
  const draftMm = typedMm ?? suggestedMm;
  const draftValid = isValidLocalMeshSizeMm(draftMm);
  const sizableFace = isLocalSizableFace(selectedFace) ? selectedFace : null;
  const existingForFace = sizableFace ? rules.find((rule) => rule.faceId === sizableFace.id) : undefined;
  const plan = meshPlan?.plan.localSizing ?? null;
  const unresolvedIds = new Set(plan?.unresolved.map((entry) => entry.rule.id) ?? []);

  function addToSelectedFace() {
    if (!sizableFace || !draftValid || !onChange) return;
    onChange(upsertMeshLocalSizes(rules, [sizableFace], draftMm, meshPlan?.registry ?? null));
  }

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
                onCommit={(sizeMm) => onChange?.(rules.map((candidate) => candidate.id === rule.id ? { ...candidate, sizeMm } : candidate))}
                onRemove={() => onChange?.(rules.filter((candidate) => candidate.id !== rule.id))}
              />
            ))}
          </ul>
        )}
        <div ref={newForm} className="local-sizing-add" {...newSize}>
          <div onKeyDown={(event) => event.key === "Enter" && addToSelectedFace()}>
            <QuantityField label="Local size" kind="length" value={draftMm} unitSystem={unitSystem} error={tooSmallError(typedMm, unitSystem)} disabled={disabled} onChange={setTypedMm} />
          </div>
          <button className="secondary wide" type="button" disabled={disabled || !onChange || !sizableFace || !draftValid} onClick={addToSelectedFace}>
            <Plus size={16} />{existingForFace ? "Update selected face" : "Add to selected face"}
          </button>
          <p className="panel-copy">
            {sizableFace
              ? `Selected: ${stepFaceLabelForUnits(sizableFace.label, sizableFace.area, unitSystem)}.`
              : "No face picked. Click one on the part."}
          </p>
        </div>
        {plan?.preflight.message && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{plan.preflight.message}</p>}
        <Callout>If a face changes shape in a new version of the model, its local size is left out and listed as a warning.</Callout>
      </section>
    </Collapsible>
  );
}

function LocalSizeRow({ rule, unitSystem, disabled, unresolved, notFiner, onCommit, onRemove }: {
  rule: MeshLocalSize;
  unitSystem: UnitSystem;
  disabled: boolean;
  unresolved: boolean;
  notFiner: boolean;
  onCommit: (sizeMm: number) => void;
  onRemove: () => void;
}) {
  const [typedMm, setTypedMm] = useState<number | null>(null);
  const label = rule.label ?? rule.faceId;

  function commit(sizeMm: number | null) {
    if (sizeMm !== null && !isValidLocalMeshSizeMm(sizeMm)) return;
    if (sizeMm !== null && sizeMm !== rule.sizeMm) onCommit(sizeMm);
    setTypedMm(null);
  }

  const tooSmall = tooSmallError(typedMm, unitSystem);
  const row = useOpenEdit<HTMLLIElement>(typedMm !== null && typedMm !== rule.sizeMm ? {
    commit: () => commit(typedMm),
    problem: isValidLocalMeshSizeMm(typedMm) ? null : `Local size for ${label}: ${tooSmall ?? "This is not a length."}`
  } : null);

  return (
    <li className="load-case-row local-sizing-row" ref={row} onKeyDown={(event) => event.key === "Escape" && setTypedMm(null)}>
      <span>
        <strong>{label}</strong>
        {unresolved && <small className="panel-warning"><AlertTriangle size={14} aria-hidden="true" />Face changed or missing; pick it again.</small>}
        {!unresolved && notFiner && <small>Not finer than the part's element size; no refinement.</small>}
      </span>
      <button className="remove-glyph" type="button" disabled={disabled} aria-label={`Remove local size from ${label}`} onClick={onRemove}><X size={15} /></button>
      <div className="local-sizing-value">
        <QuantityField
          label={<span className="visually-hidden">Local size for {label}</span>}
          kind="length"
          value={typedMm ?? rule.sizeMm}
          unitSystem={unitSystem}
          error={tooSmall}
          disabled={disabled}
          onChange={setTypedMm}
          onCommit={commit}
        />
      </div>
    </li>
  );
}

function tooSmallError(sizeMm: number | null, unitSystem: UnitSystem): string | null {
  return sizeMm !== null && sizeMm < MIN_LOCAL_MESH_SIZE_MM ? `The smallest local size is ${formatLength(MIN_LOCAL_MESH_SIZE_MM, "mm", unitSystem)}.` : null;
}
