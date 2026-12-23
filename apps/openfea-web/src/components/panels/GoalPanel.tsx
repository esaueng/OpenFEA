import type { StudyGoal } from "@openfea/schema";
import { STARTING_GOAL, goalOf } from "../../state/answer";
import { Callout, HelpLabel, Panel } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { StoredQuantityField } from "./StoredField";

/** An empty field asks for nothing. */
const ASKED = { optional: true, placeholder: "Not asked", check: (value: number) => (value > 0 ? null : "Enter a number above zero, or leave the field empty.") };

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
      <StoredQuantityField {...ASKED} name="Safety factor" label={<HelpLabel helpId="goalSafetyFactor">Safety factor, at least</HelpLabel>} kind="ratio" value={goal.safetyFactor} unitSystem={unitSystem} example="2" onStore={(safetyFactor) => change({ safetyFactor })} />
      {safetyFactorBasis && <SafetyFactorBasisControl basis={safetyFactorBasis} unitSystem={unitSystem} onChange={onSafetyFactorBasisChange} />}
      <StoredQuantityField {...ASKED} name="Largest movement" label={<span>Largest movement, at most</span>} kind="length" value={goal.maxDisplacementMm} unitSystem={unitSystem} example={unitSystem === "US" ? "0.02 in" : "0.5 mm"} onStore={(maxDisplacementMm) => change({ maxDisplacementMm })} />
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
