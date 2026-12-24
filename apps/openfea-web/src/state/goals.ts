import type { Study, StudyGoal } from "@openfea/schema";
import { displayUnit, toDisplayUnit, type UnitKind } from "@openfea/units";
import { formatDisplayNumber, type UnitSystem } from "../unitDisplay";
import { capitalize } from "../textCase";

export type GoalKey = keyof StudyGoal;

interface GoalWords {
  /** What the row of the goal is called, and its field. */
  label: string;
  sense: "at_least" | "at_most" | "outside";
  kind: UnitKind;
  /** Stands in front of the value where it is said in a row of text. */
  name: string;
}

/** Everything a study can be asked, in words. */
export const GOALS: Record<GoalKey, GoalWords> = {
  safetyFactor: { label: "Safety factor", sense: "at_least", kind: "ratio", name: "safety factor" },
  maxDisplacementMm: { label: "Largest movement", sense: "at_most", kind: "length", name: "movement" },
  maxPlasticStrain: { label: "Permanent strain", sense: "at_most", kind: "strain", name: "permanent strain" },
  minLoadFactor: { label: "Times the load before it buckles", sense: "at_least", kind: "ratio", name: "holds" },
  minFrequencyHz: { label: "Lowest natural frequency", sense: "at_least", kind: "frequency", name: "lowest frequency" },
  clearBandHz: { label: "No natural frequency between", sense: "outside", kind: "frequency", name: "none between" },
  maxTemperatureC: { label: "Warmest place", sense: "at_most", kind: "temperature", name: "at most" },
  minTemperatureC: { label: "Coldest place", sense: "at_least", kind: "temperature", name: "at least" }
};

/** What the solver rounds must not make a miss of a goal that is met exactly. */
const ROUNDING = 1e-9;
export const isAtLeast = (value: number, limit: number) => value >= limit - ROUNDING * Math.abs(limit);
export const isAtMost = (value: number, limit: number) => isAtLeast(-value, -limit);

const SENSES = { at_least: ", at least", at_most: ", at most", outside: "" } as const;

/** What stands before the number that is asked for. */
export const askedLabel = (key: GoalKey) => `${GOALS[key].label}${SENSES[GOALS[key].sense]}`;

/** What a study asks for until its user says otherwise. The other analyses start by asking for nothing. */
export const STARTING_GOALS: Partial<Record<Study["type"], StudyGoal>> = {
  static_stress: { safetyFactor: 2 },
  dynamic_structural: { safetyFactor: 2 },
  // Real parts buckle earlier than the perfect shape that is computed.
  linear_buckling: { minLoadFactor: 3 }
};

const NOTHING: StudyGoal = {};

/** What a study asks for, by its own goal or by the one it starts with. */
export const goalOf = (study: Study): StudyGoal => (study.type !== "unsupported" && study.goal) || STARTING_GOALS[study.type] || NOTHING;

export const isStartingGoal = (study: Study) => study.type !== "unsupported" && !study.goal && STARTING_GOALS[study.type] !== undefined;

/** A stored value as it is read. */
export function valueText(value: number, kind: UnitKind, unitSystem: UnitSystem): string {
  const { symbol } = displayUnit(kind, unitSystem);
  return `${formatDisplayNumber(toDisplayUnit(value, kind, unitSystem))}${symbol && symbol !== "%" ? " " : ""}${symbol}`;
}

/** What is asked, as a value; null when nothing is. `short` fits several in a row of the outline. */
export function goalText(goal: StudyGoal, unitSystem: UnitSystem, short = false): string | null {
  const asked = (Object.keys(GOALS) as GoalKey[]).filter((key) => goal[key] !== undefined);
  const parts = asked.map((key) => {
    const { kind, name } = GOALS[key];
    const limit = goal[key]!;
    if (typeof limit !== "number") return `${name} ${formatDisplayNumber(limit[0])} and ${valueText(limit[1], kind, unitSystem)}`;
    const value = valueText(limit, kind, unitSystem);
    if (key === "minLoadFactor") return `${name} ${value} times the load`;
    if (short && asked.length > 1 && (key === "safetyFactor" || key === "maxDisplacementMm")) return key === "safetyFactor" ? `factor ${value}` : value;
    return `${name} ${value}`;
  });
  return parts.length ? capitalize(parts.join(", ")) : null;
}
