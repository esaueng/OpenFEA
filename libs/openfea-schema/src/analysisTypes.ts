/**
 * The one list of every study, support, load and result-field type this
 * version supports. The zod schemas, the TypeScript unions and the registries
 * in `@openfea/study-core` all derive from these tuples, so a type added here
 * fails to compile until each registry describes it. Free of zod so the start
 * screen can import it without loading the validators.
 */
export const STUDY_ANALYSIS_TYPES = ["static_stress", "linear_buckling", "modal_analysis", "harmonic_response", "dynamic_structural", "steady_state_thermal"] as const;
export type SupportedStudyType = (typeof STUDY_ANALYSIS_TYPES)[number];

export const CONSTRAINT_TYPES = ["fixed", "prescribed_displacement", "symmetry", "elastic_support", "prescribed_temperature", "convection"] as const;
export type SupportedConstraintType = (typeof CONSTRAINT_TYPES)[number];

export const LOAD_TYPES = ["force", "pressure", "gravity", "surface_traction", "volume_force", "remote_force", "bearing_load", "bolt_preload", "temperature", "heat_flux", "heat_generation"] as const;
export type SupportedLoadType = (typeof LOAD_TYPES)[number];

export const RESULT_FIELD_TYPES = ["stress", "displacement", "safety_factor", "contact_pressure", "plastic_strain", "velocity", "acceleration", "mode_shape", "temperature", "heat_flux"] as const;
export type ResultFieldType = (typeof RESULT_FIELD_TYPES)[number];

/**
 * Stands in for a study, support or load type written by a newer version. The
 * entry keeps its original type in `unsupportedType` and blocks its own study.
 */
export const UNSUPPORTED_TYPE = "unsupported";

export function isSupportedStudyType(value: unknown): value is SupportedStudyType {
  return (STUDY_ANALYSIS_TYPES as readonly unknown[]).includes(value);
}

export function isSupportedConstraintType(value: unknown): value is SupportedConstraintType {
  return (CONSTRAINT_TYPES as readonly unknown[]).includes(value);
}

export function isSupportedLoadType(value: unknown): value is SupportedLoadType {
  return (LOAD_TYPES as readonly unknown[]).includes(value);
}

export function isResultFieldType(value: unknown): value is ResultFieldType {
  return (RESULT_FIELD_TYPES as readonly unknown[]).includes(value);
}

/** Closes an exhaustive switch: a new union member stops compiling here. */
export function assertNever(value: never, what = "value"): never {
  throw new Error(`Unhandled ${what}: ${JSON.stringify(value)}.`);
}
