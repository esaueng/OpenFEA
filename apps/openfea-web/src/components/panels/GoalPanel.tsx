import { useState, type ReactNode } from "react";
import type { StudyGoal } from "@openfea/schema";
import type { UnitKind } from "@openfea/units";
import { STARTING_GOAL, goalOf } from "../../state/answer";
import type { UnitSystem } from "../../unitDisplay";
import { Callout, HelpLabel, Panel } from "./PanelChrome";
import { QuantityField } from "./QuantityField";
import type { RightPanelProps } from "./RightPanelProps";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { useOpenEdit } from "./useOpenEdit";

/** What the study asks of the part. The last run is held against it at once: a new goal needs no new run. */
export function GoalPanel({ project, study, safetyFactorBasis, onGoalChange, onSafetyFactorBasisChange }: RightPanelProps) {
  const goal = goalOf(study);
  const { unitSystem } = project;
  const asksNothing = goal.safetyFactor === undefined && goal.maxDisplacementMm === undefined;
  const change = (part: StudyGoal) => {
    const { safetyFactor, maxDisplacementMm } = { ...goal, ...part };
    onGoalChange?.({ ...(safetyFactor === undefined ? {} : { safetyFactor }), ...(maxDisplacementMm === undefined ? {} : { maxDisplacementMm }) });
  };
  return (
    <Panel title="Goal" helper="What does the part have to meet, in every load case?">
      <GoalField label={<HelpLabel helpId="goalSafetyFactor">Safety factor, at least</HelpLabel>} name="Safety factor" kind="ratio" value={goal.safetyFactor} unitSystem={unitSystem} onStore={(safetyFactor) => change({ safetyFactor })} />
      {safetyFactorBasis && <SafetyFactorBasisControl basis={safetyFactorBasis} unitSystem={unitSystem} onChange={onSafetyFactorBasisChange} />}
      <GoalField label={<span>Largest movement, at most</span>} name="Largest movement" kind="length" value={goal.maxDisplacementMm} unitSystem={unitSystem} onStore={(maxDisplacementMm) => change({ maxDisplacementMm })} />
      {asksNothing ? (
        <>
          <Callout>Nothing is asked of the part. The results give the figures, without a yes or no.</Callout>
          <button className="secondary wide" type="button" onClick={() => onGoalChange?.({ ...STARTING_GOAL })}>Ask for a safety factor of {STARTING_GOAL.safetyFactor}</button>
        </>
      ) : (
        <>
          <p className="muted">An empty field asks for nothing. {study.type === "static_stress" && !study.goal ? `A study starts with a safety factor of ${STARTING_GOAL.safetyFactor}; enter what your part needs. ` : ""}Changing the goal needs no new run.</p>
          <button className="secondary wide" type="button" onClick={() => onGoalChange?.({})}>Ask for nothing</button>
        </>
      )}
    </Panel>
  );
}

/** One thing to ask for. Leaving the field stores it, and an empty field asks for nothing. */
function GoalField({ label, name, kind, value, unitSystem, onStore }: {
  label: ReactNode;
  name: string;
  kind: UnitKind;
  value: number | undefined;
  unitSystem: UnitSystem;
  onStore: (value: number | undefined) => void;
}) {
  const [typed, setTyped] = useState<{ value: number; empty: boolean } | null>(null);
  const error = typed && typed.value <= 0 ? "Enter a number above zero, or leave the field empty." : null;
  const isUnreadable = typed !== null && !typed.empty && Number.isNaN(typed.value);
  const next = typed?.empty ? undefined : typed?.value ?? value;

  function commit() {
    if (error) return;
    setTyped(null);
    if (next !== value) onStore(next);
  }

  const field = useOpenEdit<HTMLDivElement>(typed && next !== value ? { commit, problem: error || isUnreadable ? `${name}: ${error ?? "This is not a number."}` : null } : null);
  return (
    <div ref={field} onKeyDown={(event) => event.key === "Escape" && setTyped(null)}>
      <QuantityField
        label={label}
        kind={kind}
        value={next ?? Number.NaN}
        unitSystem={unitSystem}
        placeholder="Not asked"
        error={error}
        onChange={(stored, empty) => setTyped({ value: stored, empty })}
        onCommit={commit}
      />
    </div>
  );
}
