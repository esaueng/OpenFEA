import { z } from "zod";
import type { SupportedConstraintType, SupportedLoadType } from "./analysisTypes";
import { ELASTIC_SUPPORT_STIFFNESS_UNITS, SUPPORT_COMPONENTS, type SupportComponent } from "./supports";

/**
 * The parameters each support and load type stores, one schema per type.
 *
 * Study entries keep `parameters` as a plain record, because projects saved
 * before a rule existed must still open. These schemas are the one definition
 * of what a complete entry holds: `validateStudy` reports what they reject,
 * and readers get a typed value from `constraintParameters`/`loadParameters`.
 * Unknown keys (labels, unit text, payload metadata) pass through.
 */
const finite = z.number();
const vec3 = z.tuple([finite, finite, finite]);
const direction = vec3.refine((vector) => Math.hypot(...vector) > 0, "A direction needs a non-zero length.");
const component = z.enum(SUPPORT_COMPONENTS);
const stiffness = z.number().nonnegative();
const units = z.string().optional();

const ELASTIC_STIFFNESS_MESSAGE = "Elastic support stiffnesses must be finite, non-negative numbers in N/m^3, with at least one positive.";
export const ABSOLUTE_ZERO_CELSIUS = -273.15;

const temperature = finite.min(ABSOLUTE_ZERO_CELSIUS);

/** "Normal" points out of the face, "Opposite normal" into it. */
function isFaceDirectionMode(mode: unknown): boolean {
  return mode === "Normal" || mode === "Opposite normal";
}

function isComponentList(value: unknown): value is SupportComponent[] {
  return Array.isArray(value) && value.length > 0
    && value.every((item) => SUPPORT_COMPONENTS.includes(item as SupportComponent))
    && new Set(value).size === value.length;
}

export const CONSTRAINT_PARAMETER_SCHEMAS = {
  /** Absent `components` holds x, y and z, as every support saved before plan 036 R1.4 does. */
  fixed: z.looseObject({
    components: z.custom<SupportComponent[]>(isComponentList, "Fixed support components must be a non-empty list of distinct x, y and z.").optional()
  }),
  /** `value` is in mm. */
  prescribed_displacement: z.looseObject({ value: finite, component, units }),
  symmetry: z.looseObject({}),
  elastic_support: z.looseObject({
    normalStiffness: stiffness,
    tangentialStiffness: stiffness,
    units: z.literal(ELASTIC_SUPPORT_STIFFNESS_UNITS, `Elastic support stiffness is stored in ${ELASTIC_SUPPORT_STIFFNESS_UNITS}.`).optional()
  }).refine((parameters) => parameters.normalStiffness > 0 || parameters.tangentialStiffness > 0, { path: ["normalStiffness"], message: ELASTIC_STIFFNESS_MESSAGE }),
  /** `value` is in °C. */
  prescribed_temperature: z.looseObject({ value: temperature, units }),
  /** `coefficient` is in W/(m²·K); `ambientTemperature`, that of the fluid, in °C. */
  convection: z.looseObject({ coefficient: z.number().positive(), ambientTemperature: temperature, units })
} as const satisfies Record<SupportedConstraintType, z.ZodType>;

export type ConstraintParameters<K extends SupportedConstraintType> = z.output<(typeof CONSTRAINT_PARAMETER_SCHEMAS)[K]>;

/** Structural magnitudes are positive and carry a direction. */
const structuralLoad = z.looseObject({ value: finite.positive(), direction, units, applicationPoint: vec3.optional().catch(undefined) });
/**
 * A pressure acts along the local face normal, so its vector only says which
 * way. On a closed bore the normals cancel and the vector is zero, which is
 * complete as long as `directionMode` names a side of the face.
 */
const pressureLoad = structuralLoad.extend({ direction: vec3, directionMode: z.unknown().optional() }).refine(
  (load) => Math.hypot(...load.direction) > 0 || isFaceDirectionMode(load.directionMode),
  { path: ["direction"], message: "A direction needs a non-zero length." }
);
/** Heat is signed: a negative inward flux or source is cooling. */
const heatLoad = z.looseObject({ value: finite.refine((value) => value !== 0), units });

export const LOAD_PARAMETER_SCHEMAS = {
  force: structuralLoad,
  pressure: pressureLoad,
  /** A payload mass in kg, applied as its weight. */
  gravity: structuralLoad,
  surface_traction: structuralLoad,
  volume_force: structuralLoad,
  remote_force: structuralLoad.extend({ remotePoint: vec3 }),
  /** The total force of a pin in a hole or a hub on a pin, in N. Its direction lies across the axis of the cylinder. */
  bearing_load: structuralLoad,
  bolt_preload: structuralLoad.extend({ secondarySelectionRef: z.string().min(1) }),
  /**
   * The temperature of the body in °C, and the one at which it is free of
   * stress. With a `sourceStudyId` the temperatures come from that thermal
   * study instead, solved on the same mesh, and `value` is not used.
   */
  temperature: z.looseObject({ value: temperature.optional(), referenceTemperature: temperature, sourceStudyId: z.string().min(1).optional(), units })
    .refine((parameters) => parameters.sourceStudyId !== undefined || (parameters.value !== undefined && parameters.value !== parameters.referenceTemperature), { path: ["value"], message: "The temperature must differ from the stress-free temperature." }),
  heat_flux: heatLoad,
  heat_generation: heatLoad
} as const satisfies Record<SupportedLoadType, z.ZodType>;

export type LoadParameters<K extends SupportedLoadType> = z.output<(typeof LOAD_PARAMETER_SCHEMAS)[K]>;

/** The typed parameters of a complete support of `type`, or undefined when it is another type or incomplete. */
export function constraintParameters<K extends SupportedConstraintType>(entry: { type: string; parameters: unknown }, type: K): ConstraintParameters<K> | undefined {
  if (entry.type !== type) return undefined;
  const parsed = CONSTRAINT_PARAMETER_SCHEMAS[type].safeParse(entry.parameters);
  return parsed.success ? parsed.data as ConstraintParameters<K> : undefined;
}

/** The typed parameters of a complete load of `type`, or undefined when it is another type or incomplete. */
export function loadParameters<K extends SupportedLoadType>(entry: { type: string; parameters: unknown }, type: K): LoadParameters<K> | undefined {
  if (entry.type !== type) return undefined;
  const parsed = LOAD_PARAMETER_SCHEMAS[type].safeParse(entry.parameters);
  return parsed.success ? parsed.data as LoadParameters<K> : undefined;
}
