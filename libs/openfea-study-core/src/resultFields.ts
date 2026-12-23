import type { ResultFieldType } from "@openfea/schema";
import type { UnitKind } from "@openfea/units";

export interface ResultFieldDefinition {
  /** Name in the result picker, legend and report. */
  label: string;
  kind: UnitKind;
  /** Which of the app's colour ramps draws it; the ramps themselves live with the viewer. */
  ramp: "stress" | "motion" | "safety";
  /** The extreme that decides the design: the peak, or the low end for a margin. */
  governing: "max" | "min";
  /**
   * Where the solver has the value. Element values are averaged at the nodes to
   * draw them, so their contour can stay below the reported peak.
   */
  computedAt: "node" | "element";
  /** How an envelope over load cases combines it; "none" when an envelope has no meaning. */
  envelope: "max" | "min" | "none";
}

/** Every result field the solvers write, in the order the result picker shows them. */
export const RESULT_FIELDS: Record<ResultFieldType, ResultFieldDefinition> = {
  stress: { label: "Stress", kind: "stress", ramp: "stress", governing: "max", computedAt: "element", envelope: "max" },
  displacement: { label: "Displacement", kind: "length", ramp: "motion", governing: "max", computedAt: "node", envelope: "max" },
  safety_factor: { label: "Safety factor", kind: "ratio", ramp: "safety", governing: "min", computedAt: "element", envelope: "min" },
  contact_pressure: { label: "Contact pressure", kind: "stress", ramp: "stress", governing: "max", computedAt: "node", envelope: "max" },
  plastic_strain: { label: "Permanent strain", kind: "strain", ramp: "stress", governing: "max", computedAt: "element", envelope: "max" },
  velocity: { label: "Velocity", kind: "velocity", ramp: "motion", governing: "max", computedAt: "node", envelope: "none" },
  acceleration: { label: "Acceleration", kind: "acceleration", ramp: "motion", governing: "max", computedAt: "node", envelope: "none" },
  mode_shape: { label: "Mode shape", kind: "ratio", ramp: "stress", governing: "max", computedAt: "node", envelope: "none" },
  temperature: { label: "Temperature", kind: "temperature", ramp: "stress", governing: "max", computedAt: "node", envelope: "none" },
  heat_flux: { label: "Heat flux", kind: "heat_flux", ramp: "stress", governing: "max", computedAt: "element", envelope: "none" }
};
