import { bodiesDifferInMaterial } from "@openfea/materials";
import type { DynamicSolverSettings, MeshConnection, StaticSolverSettings, Study, StudyType } from "@openfea/schema";
import { MAX_LOAD_STEPS, MAX_MODE_COUNT, MAX_SWEEP_FREQUENCIES } from "@openfea/schema/limits";
import { loadColumns } from "./loadColumns";

/** What the browser solver allows a run over time. `@openfea/solve-pipeline` and the core adapter enforce the same numbers. */
export const TRANSIENT_LIMITS = {
  endTimeSeconds: 10,
  minTimeStepSeconds: 1e-6,
  timeSteps: 20_000
} as const;

/** Load steps of a nonlinear static solve when the study names none, as in `@openfea/solver-cpu/limits`. */
export const DEFAULT_LOAD_STEPS = { yielding: 10, contactOnly: 1 } as const;

export interface NumberLimit {
  value: number;
  /** The limit itself is not accepted. */
  exclusive?: true;
  /** Why the limit is there, as a sentence. */
  because?: string;
}

export interface NumberLimits {
  lower?: NumberLimit;
  upper?: NumberLimit;
}

type StudyOf<K extends StudyType> = Extract<Study, { type: K }>;

export type NumberSettingKey =
  | "startTime" | "endTime" | "timeStep" | "outputInterval"
  | "minimumFrequency" | "maximumFrequency" | "frequencyCount"
  | "dampingRatio" | "modeCount" | "loadSteps";

export interface NumberSetting<S> {
  kind: "number";
  key: NumberSettingKey;
  label: string;
  /** Time and frequency read the same in every unit system. */
  unit?: "s" | "Hz";
  integer?: true;
  /** One press of the arrow keys. */
  step: number | ((study: S) => number);
  limits: (study: S) => NumberLimits;
  /** Makes the setting optional: the value the solver takes when the field is empty. */
  automatic?: (study: S) => number;
  /** Absent, the setting always applies. */
  applies?: (study: S) => boolean;
  description?: string;
}

export interface ChoiceSetting {
  kind: "choice";
  key: "loadProfile";
  label: string;
  options: ReadonlyArray<{ value: string; label: string; description: string }>;
}

export interface SwitchSetting {
  kind: "switch";
  key: "yielding";
  label: string;
  description: string;
}

export type SolverSetting<S> = NumberSetting<S> | ChoiceSetting | SwitchSetting;
export type SolverSettingKey = SolverSetting<Study>["key"];

/** What a run of one analysis type answers, and everything about it a user can set. */
export interface SolverSettingsDefinition<S> {
  purpose: string;
  settings: ReadonlyArray<SolverSetting<S>>;
}

const LOAD_PROFILES: ReadonlyArray<{ value: DynamicSolverSettings["loadProfile"]; label: string; description: string }> = [
  { value: "ramp", label: "Ramp to full load", description: "The load grows evenly from zero and reaches its full value at the end time." },
  { value: "step", label: "Step load", description: "The full load acts from the first moment and stays." },
  { value: "quasi_static", label: "Quasi-static ramp", description: "The load grows gently from zero to its full value at the end time, which shakes the part less than an even ramp." },
  { value: "sinusoidal", label: "Half-sine pulse", description: "The load rises and falls once: zero at both ends, highest halfway." }
];

/** The name of a load profile, also as the solver writes it in a result. */
export function loadProfileLabel(value: string): string {
  const key = value === "half_sine" ? "sinusoidal" : value === "quasiStatic" ? "quasi_static" : value;
  return LOAD_PROFILES.find((profile) => profile.value === key)?.label ?? value;
}

const MODE_LIMITS: NumberLimits = { lower: { value: 1 }, upper: { value: MAX_MODE_COUNT } };
const TOO_MANY_STEPS = `A run can take at most ${TRANSIENT_LIMITS.timeSteps.toLocaleString("en-US")} time steps.`;

/** How often a run over time stores a frame when the study does not say. */
const DEFAULT_OUTPUT_INTERVAL_SECONDS = 0.005;

/** Results cannot be stored more often than the solver steps. */
export function outputIntervalFor(timeStep: number, requested: number | undefined): number {
  return Math.max(requested ?? DEFAULT_OUTPUT_INTERVAL_SECONDS, timeStep);
}

/** The frames a run over time stores at its output times. The solver adds the moments of largest deformation. */
export function storedFrames({ startTime, endTime, timeStep, outputInterval }: DynamicSolverSettings): { count: number; interval: number; hasShortLastInterval: boolean } {
  const interval = outputIntervalFor(timeStep, outputInterval);
  const intervals = Math.max(0, endTime - startTime) / interval;
  const whole = Math.floor(intervals + 1e-9);
  const hasShortLastInterval = intervals - whole > 1e-9;
  return { count: whole + 1 + (hasShortLastInterval ? 1 : 0), interval, hasShortLastInterval };
}

/** One press of an arrow key on a time: a tenth of its leading digit. */
const fineStep = (value: number) => Number(`1e${Math.floor(Math.log10(value)) - 1}`);

/** Sums of decimal seconds without their rounding dust, so 0.1 s + 0.2 s allows 0.3 s. */
const seconds = (value: number) => Number(value.toPrecision(12));

type DynamicStudy = StudyOf<"dynamic_structural">;
type HarmonicStudy = StudyOf<"harmonic_response">;

export const SOLVER_SETTINGS: { [K in StudyType]: SolverSettingsDefinition<StudyOf<K>> } = {
  static_stress: {
    purpose: "Finds the movement and stress once the loads have settled. Loads are taken to act slowly, so nothing vibrates.",
    settings: [
      {
        kind: "switch",
        key: "yielding",
        label: "Material can yield",
        description: "Stress stops rising at the yield strength and the part keeps deforming."
      },
      {
        kind: "number",
        key: "loadSteps",
        label: "Load steps",
        integer: true,
        step: 1,
        limits: () => ({ lower: { value: 1 }, upper: { value: MAX_LOAD_STEPS } }),
        automatic: (study) => study.solverSettings.yielding ? DEFAULT_LOAD_STEPS.yielding : DEFAULT_LOAD_STEPS.contactOnly,
        applies: isNonlinearStudy,
        description: "The load is applied in this many equal parts. More steps follow yielding and friction more closely and take longer."
      }
    ]
  },
  linear_buckling: {
    purpose: "Finds how far the loads can grow before the part suddenly gives way sideways, and the shape it takes.",
    settings: [{ kind: "number", key: "modeCount", label: "Number of shapes", integer: true, step: 1, limits: () => MODE_LIMITS }]
  },
  harmonic_response: {
    purpose: "Finds how strongly the part shakes when every load repeats at the same frequency, for each frequency in a range.",
    settings: [
      {
        kind: "number",
        key: "minimumFrequency",
        label: "Lowest frequency",
        unit: "Hz",
        step: 10,
        limits: ({ solverSettings }: HarmonicStudy) => ({ lower: { value: 0 }, upper: { value: solverSettings.maximumFrequency, exclusive: true, because: "It must stay below the highest frequency." } })
      },
      {
        kind: "number",
        key: "maximumFrequency",
        label: "Highest frequency",
        unit: "Hz",
        step: 10,
        limits: ({ solverSettings }: HarmonicStudy) => ({ lower: { value: solverSettings.minimumFrequency, exclusive: true, because: "It must stay above the lowest frequency." } })
      },
      {
        kind: "number",
        key: "frequencyCount",
        label: "Points in the range",
        integer: true,
        step: 10,
        limits: () => ({ lower: { value: 2 }, upper: { value: MAX_SWEEP_FREQUENCIES } }),
        description: "Spaced evenly over the range. The solver adds points at the natural frequencies, so no peak falls between two of them."
      },
      {
        kind: "number",
        key: "dampingRatio",
        label: "Damping ratio",
        step: 0.005,
        limits: () => ({ lower: { value: 0, exclusive: true, because: "Without damping the vibration at a natural frequency grows without limit." }, upper: { value: 1, exclusive: true } }),
        description: "0.02 is 2% of critical damping, a common value for metal structures. It sets how high the peaks are."
      }
    ]
  },
  dynamic_structural: {
    purpose: "Follows the motion and stress of the part through time while the loads act.",
    settings: [
      {
        kind: "number",
        key: "startTime",
        label: "Start time",
        unit: "s",
        step: ({ solverSettings }: DynamicStudy) => solverSettings.timeStep,
        limits: ({ solverSettings: { endTime, timeStep } }: DynamicStudy) => ({
          lower: { value: 0 },
          upper: { value: seconds(endTime - timeStep), because: "A run lasts at least one time step." }
        })
      },
      {
        kind: "number",
        key: "endTime",
        label: "End time",
        unit: "s",
        step: ({ solverSettings }: DynamicStudy) => solverSettings.timeStep,
        limits: ({ solverSettings: { startTime, timeStep } }: DynamicStudy) => {
          const longest = seconds(startTime + TRANSIENT_LIMITS.timeSteps * timeStep);
          return {
            lower: { value: seconds(startTime + timeStep), because: "A run lasts at least one time step." },
            upper: longest < TRANSIENT_LIMITS.endTimeSeconds ? { value: longest, because: TOO_MANY_STEPS } : { value: TRANSIENT_LIMITS.endTimeSeconds }
          };
        }
      },
      {
        kind: "number",
        key: "timeStep",
        label: "Time step",
        unit: "s",
        step: ({ solverSettings }: DynamicStudy) => fineStep(solverSettings.timeStep),
        limits: ({ solverSettings: { startTime, endTime } }: DynamicStudy) => {
          const shortest = seconds((endTime - startTime) / TRANSIENT_LIMITS.timeSteps);
          return {
            lower: shortest > TRANSIENT_LIMITS.minTimeStepSeconds ? { value: shortest, because: TOO_MANY_STEPS } : { value: TRANSIENT_LIMITS.minTimeStepSeconds },
            upper: { value: seconds(endTime - startTime), because: "A run lasts at least one time step." }
          };
        }
      },
      {
        kind: "number",
        key: "outputInterval",
        label: "Output interval",
        unit: "s",
        step: ({ solverSettings }: DynamicStudy) => solverSettings.timeStep,
        limits: ({ solverSettings: { timeStep } }: DynamicStudy) => ({ lower: { value: timeStep, because: "Results cannot be stored more often than the solver steps." } })
      },
      { kind: "choice", key: "loadProfile", label: "Load profile", options: LOAD_PROFILES },
      { kind: "number", key: "dampingRatio", label: "Damping ratio", step: 0.005, limits: () => ({ lower: { value: 0 } }), description: "0.02 is 2% of critical damping, a common value for metal structures. 0 means that vibration never dies out." }
    ]
  },
  modal_analysis: {
    purpose: "Finds the frequencies at which the part vibrates on its own, and the shape of each vibration. Loads are not part of it.",
    settings: [{ kind: "number", key: "modeCount", label: "Number of shapes", integer: true, step: 1, limits: () => MODE_LIMITS, description: "The lowest frequencies are found first." }]
  },
  steady_state_thermal: {
    purpose: "Finds the temperature and heat flow once nothing changes any more. There is nothing to set.",
    settings: []
  },
  unsupported: { purpose: "This version cannot solve the study.", settings: [] }
};

/** The settings of a study's type, widened for callers that hold any study. */
export function solverSettingsDefinition(study: Pick<Study, "type">): SolverSettingsDefinition<Study> {
  return SOLVER_SETTINGS[study.type] as SolverSettingsDefinition<Study>;
}

/** Contacts whose faces may come apart. Only a static study can follow them. */
export function openingContacts(study: Pick<Study, "contacts">): MeshConnection[] {
  return study.contacts.filter((connection) => connection.type === "contact" && connection.separation === true);
}

export function yields(study: Study): boolean {
  return study.type === "static_stress" && (study.solverSettings as StaticSolverSettings).yielding === true;
}

/** Whether doubling the loads no longer doubles the answer, so the solver has to find it step by step. */
export function isNonlinearStudy(study: Study): boolean {
  return study.type === "static_stress" && (yields(study) || openingContacts(study).length > 0);
}

/** The most load cases and combinations a static study can have on the largest meshes, as in `@openfea/solver-cpu/limits`. */
const MULTIGRID_LOAD_CASES = 10;

/**
 * What the mesh of a study has to leave memory for. Multigrid solves linear
 * static and heat studies. It gives up where a stiff material is joined to a
 * much softer one, and a factorization stands in, so a stress study with
 * different materials is planned for that.
 */
export function studySolver(study: Study): "multigrid" | "factorization" {
  if (study.type === "steady_state_thermal") return "multigrid";
  return study.type === "static_stress"
    && !isNonlinearStudy(study)
    && !bodiesDifferInMaterial(study.materialAssignments)
    && loadColumns(study).filter(({ enabled }) => enabled).length <= MULTIGRID_LOAD_CASES
    ? "multigrid"
    : "factorization";
}
