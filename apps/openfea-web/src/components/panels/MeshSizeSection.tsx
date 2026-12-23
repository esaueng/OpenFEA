/* How fine the mesh is: a preset or a typed element size, and what that gives. */
import { useMemo, useState } from "react";
import type { DisplayModel, Study } from "@openfea/schema";
import { meshPlanForStudy, type MeshPlan } from "../../meshPlan";
import { MESH_PRESETS, type MeshSizing } from "../../state/meshCommands";
import { capitalize } from "../../textCase";
import { formatLength, type UnitSystem } from "../../unitDisplay";
import { EffectLine } from "./BoundaryFields";
import { HelpLabel, meshPresetDescription } from "./PanelChrome";
import { quantityText, QuantityField } from "./QuantityField";
import { useOpenEdit } from "./useOpenEdit";
import { useStepMeshPlan, type StepMeshPlanState } from "./useStepMeshPlan";

type TypedSize = { mm: number; empty: boolean };

export type MeshSizeForm = {
  /** The size being typed, null when nobody types; `mm` is NaN while the field is empty or cannot be read. */
  typed: TypedSize | null;
  setTyped: (typed: TypedSize | null) => void;
  /** The size the plan is for: as typed, else as stored; undefined follows the preset. */
  askedMm: number | undefined;
  /** Why the typed size cannot be used; text that cannot be read has its own message in the field. */
  error: string | null;
  /** A mesh generated now would not have the size on screen. */
  blocked: boolean;
  plan: MeshPlan | null;
  stepPlan: StepMeshPlanState | null;
};

/** The size is planned while it is typed, and stored in the study when the field is left. */
export function useMeshSizeForm(study: Study, displayModel: DisplayModel, unitSystem: UnitSystem): MeshSizeForm {
  const [typed, setTyped] = useState<TypedSize | null>(null);
  const typedMm = typed?.mm ?? null;
  const storedMm = study.meshSettings.targetSizeMm;
  const askedMm = typed?.empty ? undefined : typedMm !== null && typedMm > 0 ? typedMm : storedMm;
  const planned = useMemo(() => askedMm === storedMm ? study : { ...study, meshSettings: { ...study.meshSettings, targetSizeMm: askedMm } } as Study, [study, askedMm, storedMm]);
  const stepPlan = useStepMeshPlan(planned, displayModel);
  const plan = useMemo(() => meshPlanForStudy(planned, displayModel, stepPlan?.plan), [planned, displayModel, stepPlan]);
  const error = sizeError(typedMm, plan?.largestSizeMm, unitSystem);
  return { typed, setTyped, askedMm, error, blocked: error !== null || (typed !== null && !typed.empty && Number.isNaN(typed.mm)), plan, stepPlan };
}

/** The limit is shown rounded, so the number on screen has to pass. */
const ROUNDED_LIMIT_TOLERANCE = 1.001;

function sizeError(typedMm: number | null, largestMm: number | undefined, unitSystem: UnitSystem): string | null {
  if (typedMm === null || Number.isNaN(typedMm)) return null;
  if (typedMm <= 0) return "Enter a size above zero.";
  if (largestMm !== undefined && typedMm > largestMm * ROUNDED_LIMIT_TOLERANCE) return `The largest element size on this part is ${formatLength(largestMm, "mm", unitSystem)}.`;
  return null;
}

export function MeshSizeSection({ study, unitSystem, form, meshed, disabled, onChange }: {
  study: Study;
  unitSystem: UnitSystem;
  form: MeshSizeForm;
  /** The panel shows the counts of a finished mesh, so the plan does not repeat them. */
  meshed: boolean;
  disabled: boolean;
  onChange?: (sizing: MeshSizing) => void;
}) {
  const { preset, targetSizeMm } = study.meshSettings;
  const { typed, setTyped, askedMm, error, plan } = form;
  const typedMm = typed?.mm ?? null;

  function commit(sizeMm: number | null) {
    if (error) return;
    onChange?.({ preset, ...(sizeMm === null ? {} : { targetSizeMm: sizeMm }) });
    setTyped(null);
  }

  const field = useOpenEdit<HTMLDivElement>(typed && (form.blocked || askedMm !== targetSizeMm) ? {
    commit: () => commit(typed.empty ? null : typed.mm),
    problem: form.blocked ? `Element size: ${error ?? "This is not a length."}` : null
  } : null);

  return (
    <>
      <div className="field">
        <HelpLabel helpId="meshQuality">Quality preset</HelpLabel>
        <div className="segmented mesh-quality" role="group" aria-label="Mesh quality">
          {MESH_PRESETS.map((option) => {
            const active = askedMm === undefined && preset === option;
            return (
              <button key={option} className={active ? "active" : ""} type="button" aria-pressed={active} disabled={disabled} onClick={() => { setTyped(null); onChange?.({ preset: option }); }}>{capitalize(option)}</button>
            );
          })}
        </div>
      </div>
      <div ref={field} onKeyDown={(event) => event.key === "Escape" && setTyped(null)}>
        <QuantityField
          label="Element size"
          kind="length"
          value={typedMm ?? targetSizeMm ?? Number.NaN}
          unitSystem={unitSystem}
          placeholder={askedMm === undefined && plan ? quantityText(Number(plan.sizeMm.toPrecision(4)), "length", unitSystem) : "From the preset"}
          error={error}
          disabled={disabled}
          onChange={(mm, empty) => setTyped({ mm, empty })}
          onCommit={commit}
        />
      </div>
      <div className="mesh-size-effect" aria-live="polite">
        <EffectLine text={form.blocked ? null : meshPlanText(study, plan, askedMm, meshed && typed === null, unitSystem)} />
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
