/* How fine the mesh is: a preset or a typed element size, and what that gives. */
import { useMemo, useState } from "react";
import type { DisplayModel, Study } from "@openfea/schema";
import { isWithinLargestSize } from "@openfea/mesh-intake/meshSizing";
import { meshPlanForStudy, type MeshPlan } from "../../meshPlan";
import { MESH_PRESETS, type MeshSizing } from "../../state/meshCommands";
import { capitalize } from "../../textCase";
import { formatLength, type UnitSystem } from "../../unitDisplay";
import { MeshPresetPicture } from "./MeshPresetPicture";
import { HelpLabel, meshPresetDescription } from "./PanelChrome";
import { quantityText } from "./QuantityField";
import { StoredQuantityField } from "./StoredField";
import { useStepMeshPlan, type StepMeshPlanState } from "./useStepMeshPlan";

export type MeshSizeForm = {
  /** What is typed: null when nobody types, undefined for an emptied field and NaN for text that cannot be read. */
  typedMm: number | undefined | null;
  setTypedMm: (typedMm: number | undefined | null) => void;
  /** The size the plan is for: as typed, else as stored; undefined follows the preset. */
  askedMm: number | undefined;
  /** A mesh generated now would not have the size on screen. */
  blocked: boolean;
  plan: MeshPlan | null;
  stepPlan: StepMeshPlanState | null;
};

/** The size is planned while it is typed, and stored in the study when the field is left. */
export function useMeshSizeForm(study: Study, displayModel: DisplayModel, unitSystem: UnitSystem): MeshSizeForm {
  const [typedMm, setTypedMm] = useState<number | undefined | null>(null);
  const storedMm = study.meshSettings.targetSizeMm;
  const askedMm = typedMm === undefined || (typedMm !== null && typedMm > 0) ? typedMm : storedMm;
  // The mesh that is there says nothing of one at another size.
  const planned = useMemo(() => askedMm === storedMm ? study : { ...study, meshSettings: { ...study.meshSettings, targetSizeMm: askedMm, summary: undefined } } as Study, [study, askedMm, storedMm]);
  const stepPlan = useStepMeshPlan(planned, displayModel);
  const plan = useMemo(() => meshPlanForStudy(planned, displayModel, stepPlan?.plan), [planned, displayModel, stepPlan]);
  const blocked = typeof typedMm === "number" && (Number.isNaN(typedMm) || sizeError(typedMm, plan?.largestSizeMm, unitSystem) !== null);
  return { typedMm, setTypedMm, askedMm, blocked, plan, stepPlan };
}

function sizeError(typedMm: number, largestMm: number | undefined, unitSystem: UnitSystem): string | null {
  if (typedMm <= 0) return "Enter a size above zero.";
  if (largestMm !== undefined && !isWithinLargestSize(typedMm, largestMm)) return `The largest element size on this part is ${formatLength(largestMm, "mm", unitSystem)}.`;
  return null;
}

export function MeshSizeSection({ study, unitSystem, form, meshed, disabled, isCheckingAnswer, onChange }: {
  study: Study;
  unitSystem: UnitSystem;
  form: MeshSizeForm;
  /** The panel shows the counts of a finished mesh, so the plan does not repeat them. */
  meshed: boolean;
  disabled: boolean;
  /** The study can take a finer mesh by itself, while somebody types a size here. */
  isCheckingAnswer?: boolean;
  onChange?: (sizing: MeshSizing) => void;
}) {
  const { preset, targetSizeMm } = study.meshSettings;
  const { typedMm, setTypedMm, askedMm, plan } = form;
  // A preset takes the place of what is typed, also of text that cannot be stored.
  const [presetsTaken, setPresetsTaken] = useState(0);
  const takePreset = (option: MeshSizing["preset"]) => {
    setTypedMm(null);
    setPresetsTaken(presetsTaken + 1);
    onChange?.({ preset: option });
  };

  return (
    <>
      <div className="field">
        <HelpLabel helpId="meshQuality">Quality preset</HelpLabel>
        <div className="segmented mesh-quality" role="group" aria-label="Mesh quality">
          {MESH_PRESETS.map((option) => {
            const active = askedMm === undefined && preset === option;
            return (
              <button key={option} className={active ? "active" : ""} type="button" aria-pressed={active} disabled={disabled} onClick={() => takePreset(option)}><MeshPresetPicture preset={option} />{capitalize(option)}</button>
            );
          })}
        </div>
      </div>
      <StoredQuantityField
        key={presetsTaken}
        name="Element size"
        kind="length"
        value={targetSizeMm}
        unitSystem={unitSystem}
        example={unitSystem === "US" ? "0.1 in" : "2 mm"}
        placeholder={askedMm === undefined && plan ? quantityText(Number(plan.sizeMm.toPrecision(4)), "length", unitSystem) : "From the preset"}
        optional
        keepsText={isCheckingAnswer}
        check={(sizeMm) => sizeError(sizeMm, plan?.largestSizeMm, unitSystem)}
        disabled={disabled}
        onTyped={setTypedMm}
        onStore={(sizeMm) => onChange?.({ preset, ...(sizeMm === undefined ? {} : { targetSizeMm: sizeMm }) })}
      />
      <div className="mesh-size-effect" aria-live="polite">
        {form.blocked ? null : <p className="boundary-effect">{meshPlanText(study, plan, askedMm, meshed && typedMm === null, unitSystem)}</p>}
      </div>
    </>
  );
}

function meshPlanText({ meshSettings: { preset } }: Study, plan: MeshPlan | null, askedMm: number | undefined, meshed: boolean, unitSystem: UnitSystem): string {
  const intro = askedMm === undefined ? `${capitalize(preset)} is ${meshPresetDescription(preset)}` : null;
  if (!plan) return intro ? `${intro}.` : "Choose a preset to use its size again.";
  const size = formatLength(plan.sizeMm, "mm", unitSystem);
  const nodes = plan.exact ? `${count(plan.nodes)} nodes` : `about ${count(Number(plan.nodes.toPrecision(2)))} nodes (estimate)`;
  if (plan.coarser) {
    return `${size} needs ${nodes}, more than the ${count(plan.coarser.maxNodes)} a browser can solve. The mesh ${meshed ? "is" : "will be"} coarser: about ${formatLength(Number(plan.coarser.sizeMm.toPrecision(3)), "mm", unitSystem)}.`;
  }
  const outcome = meshed ? size : `${size}, ${nodes}`;
  if (intro) return `${intro}: target element size ${outcome}.`;
  return `${plan.exact ? "Elements up to" : "Target element size"} ${outcome}. Choose a preset to use its size again.`;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}
