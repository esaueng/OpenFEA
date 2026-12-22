import { CONSTRAINT_PARAMETER_SCHEMAS, ELASTIC_SUPPORT_STIFFNESS_UNITS, SUPPORT_COMPONENTS, elasticSupportStiffness, fixedSupportComponents, type Constraint, type ConstraintType } from "@openfea/schema";
import { defaultQuantities, describeQuantity, type BoundaryDefinition, type QuantityInput } from "./boundaryDefinition";

/** 0.05 N/mm^3 (50 MN/m^3), a stiff rubber pad or firm soil; both directions positive so the part is held. */
export const DEFAULT_FOUNDATION_MODULUS_N_PER_M3 = 5e7;

/** Still air around a warm part, W/(m²·K). */
export const DEFAULT_CONVECTION_W_PER_M2K = 10;

const displacement: readonly QuantityInput[] = [{ key: "value", label: "Displacement", kind: "length", defaultValue: 0, signed: true }];
const temperature: readonly QuantityInput[] = [{ key: "value", label: "Temperature", kind: "temperature", defaultValue: 20, signed: true }];
const convection: readonly QuantityInput[] = [
  { key: "coefficient", label: "Heat transfer coefficient", kind: "heat_transfer_coefficient", defaultValue: DEFAULT_CONVECTION_W_PER_M2K },
  { key: "ambientTemperature", label: "Fluid temperature", kind: "temperature", defaultValue: 20, signed: true }
];
const foundation: readonly QuantityInput[] = [
  { key: "normalStiffness", label: "Normal stiffness", kind: "foundation_modulus", defaultValue: DEFAULT_FOUNDATION_MODULUS_N_PER_M3 },
  { key: "tangentialStiffness", label: "Tangential stiffness", kind: "foundation_modulus", defaultValue: DEFAULT_FOUNDATION_MODULUS_N_PER_M3 }
];

const stiffnessProblem = { id: "stiffness", message: (name: string) => `Elastic support ${name} needs a positive normal or tangential stiffness.` };

/** Every support type, in the order the panels offer them. */
export const CONSTRAINT_DEFINITIONS: Record<ConstraintType, BoundaryDefinition> = {
  fixed: {
    label: "Fixed",
    noun: "fixed support",
    help: "Holds the face still in the chosen directions, all three by default.",
    physics: "structural",
    selection: "face",
    labelPrefix: "FS",
    quantities: [],
    controls: ["held_components"],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.fixed,
    problems: { components: { id: "components", message: (name) => `Support ${name} must hold at least one of x, y and z.` } },
    defaultParameters: () => ({}),
    describe: (entry) => {
      const components = fixedSupportComponents(entry as Pick<Constraint, "type" | "parameters">);
      if (components.length === SUPPORT_COMPONENTS.length) return "Fixed support (X, Y, Z)";
      const free = SUPPORT_COMPONENTS.filter((component) => !components.includes(component));
      return `Fixed support (${componentList(components)}; ${componentList(free)} free)`;
    }
  },
  prescribed_displacement: {
    label: "Displacement",
    noun: "prescribed displacement",
    help: "Moves the face a set distance along one axis. Zero holds it still along that axis.",
    physics: "structural",
    selection: "face",
    labelPrefix: "PD",
    storedUnits: "mm",
    quantities: displacement,
    controls: ["displacement_component"],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.prescribed_displacement,
    problems: {
      value: { id: "value", message: (name) => `Support ${name} needs a finite displacement value in mm.` },
      component: { id: "component", message: (name) => `Support ${name} needs a displacement component (x, y, or z).` }
    },
    defaultParameters: () => ({ ...defaultQuantities(displacement, "mm"), component: "z" }),
    describe: (entry, context) => `Prescribed displacement (${describeQuantity(Number(entry.parameters.value ?? 0), "length", context)} ${String(entry.parameters.component ?? "z")})`
  },
  symmetry: {
    label: "Symmetry",
    noun: "symmetry support",
    help: "Holds a flat face only in its normal direction, like a roller or a symmetry plane.",
    physics: "structural",
    selection: "face",
    labelPrefix: "SYM",
    quantities: [],
    controls: [],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.symmetry,
    problems: {},
    defaultParameters: () => ({}),
    describe: (_entry, context) => context.heldAxis
      ? `Symmetry / roller (holds ${context.heldAxis.toUpperCase()}, the face normal)`
      : "Symmetry / roller (holds the face normal)"
  },
  elastic_support: {
    label: "Elastic",
    noun: "elastic support",
    help: "Rests the face on springs, like a rubber pad or soil.",
    caution: "Winkler foundation: independent linear springs per unit area, normal and tangential to each face. They pull as well as push (no lift-off) and do not spread load through the foundation.",
    physics: "structural",
    selection: "face",
    labelPrefix: "ES",
    storedUnits: ELASTIC_SUPPORT_STIFFNESS_UNITS,
    quantities: foundation,
    controls: [],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.elastic_support,
    problems: { normalStiffness: stiffnessProblem, tangentialStiffness: stiffnessProblem },
    defaultParameters: () => defaultQuantities(foundation, ELASTIC_SUPPORT_STIFFNESS_UNITS),
    describe: (entry, context) => {
      const stiffness = elasticSupportStiffness(entry as Pick<Constraint, "type" | "parameters">);
      return `Elastic support (normal ${describeQuantity(stiffness.normal, "foundation_modulus", context)}, tangential ${describeQuantity(stiffness.tangential, "foundation_modulus", context)})`;
    }
  },
  prescribed_temperature: {
    label: "Temperature",
    noun: "fixed temperature",
    help: "Keeps the face at a set temperature.",
    physics: "thermal",
    selection: "face",
    labelPrefix: "T",
    storedUnits: "°C",
    quantities: temperature,
    controls: [],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.prescribed_temperature,
    problems: { value: { id: "value", message: (name) => `Fixed temperature ${name} needs a value above absolute zero.` } },
    defaultParameters: () => defaultQuantities(temperature, "°C"),
    describe: (entry, context) => `Fixed temperature (${describeQuantity(Number(entry.parameters.value ?? 20), "temperature", context)})`
  },
  convection: {
    label: "Convection",
    noun: "convection",
    help: "Lets the face exchange heat with a fluid, such as air or cooling water.",
    caution: "One coefficient holds for the whole face at every temperature. Typical values: still air 5–25, moving air 25–250, water 500–10,000 W/(m²·K).",
    physics: "thermal",
    selection: "face",
    labelPrefix: "CV",
    storedUnits: "W/(m²·K)",
    quantities: convection,
    controls: [],
    multiFace: "each",
    parameters: CONSTRAINT_PARAMETER_SCHEMAS.convection,
    problems: {
      coefficient: { id: "coefficient", message: (name) => `Convection ${name} needs a positive heat transfer coefficient.` },
      ambientTemperature: { id: "ambient-temperature", message: (name) => `Convection ${name} needs a fluid temperature above absolute zero.` }
    },
    defaultParameters: () => defaultQuantities(convection, "W/(m²·K)"),
    describe: (entry, context) =>
      `Convection (${describeQuantity(entry.parameters.coefficient, "heat_transfer_coefficient", context)}, fluid at ${describeQuantity(entry.parameters.ambientTemperature, "temperature", context)})`
  },
  unsupported: {
    label: "Not supported",
    noun: "unsupported entry",
    help: "Made by a newer version of OpenFEA. It is kept and saved, but this version cannot apply it.",
    physics: null,
    selection: "face",
    labelPrefix: "NS",
    quantities: [],
    controls: [],
    multiFace: false,
    problems: {},
    defaultParameters: () => ({}),
    describe: (entry) => `Not supported by this version${entry.unsupportedType ? ` (${entry.unsupportedType})` : ""}`
  }
};

function componentList(components: readonly string[]): string {
  return components.map((component) => component.toUpperCase()).join(", ");
}
