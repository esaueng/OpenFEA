import { LOAD_PARAMETER_SCHEMAS, type LoadType, type SupportedLoadType } from "@openfea/schema";
import { defaultQuantities, describeQuantity, type BoundaryDefinition, type ParameterProblem, type QuantityInput } from "./boundaryDefinition";

const MAGNITUDE: ParameterProblem = { id: "value", message: (name) => `Load ${name} needs a size above zero.` };
const SIGNED_MAGNITUDE: ParameterProblem = { id: "value", message: (name) => `Load ${name} needs a size other than zero.` };
const DIRECTION: ParameterProblem = { id: "direction", message: (name) => `Load ${name} needs a direction.` };

const bodyTemperature: readonly QuantityInput[] = [
  { key: "value", label: "Temperature", kind: "temperature", example: { SI: "80 °C", US: "180 °F" }, signed: true },
  { key: "referenceTemperature", label: "Stress-free temperature", kind: "temperature", defaultValue: 20, example: { SI: "20 °C", US: "68 °F" }, signed: true }
];

const FORCE_EXAMPLE = { SI: "1.5 kN", US: "300 lbf" };
const PRESSURE_EXAMPLE = { SI: "2 MPa", US: "300 psi" };

type LoadShape = Pick<BoundaryDefinition, "label" | "help" | "caution" | "alongFaceNormal" | "acrossCylinder" | "multiFace" | "multiFaceNote" | "restriction"> & {
  storedUnits: string;
  quantity: Omit<QuantityInput, "key">;
  selection?: "face" | "body";
  controls?: BoundaryDefinition["controls"];
  problems?: BoundaryDefinition["problems"];
};

function loadDefinition(type: SupportedLoadType, physics: "structural" | "thermal", shape: LoadShape): BoundaryDefinition {
  const { quantity, storedUnits, selection = "face", controls = [], problems = {}, ...text } = shape;
  const structural = physics === "structural";
  const quantities: readonly QuantityInput[] = [{ key: "value", ...quantity }];
  return {
    ...text,
    noun: text.label.toLowerCase(),
    physics,
    selection,
    labelPrefix: "L",
    storedUnits,
    quantities,
    controls: structural ? ["direction", ...controls] : controls,
    parameters: LOAD_PARAMETER_SCHEMAS[type],
    problems: { value: structural ? MAGNITUDE : SIGNED_MAGNITUDE, ...(structural ? { direction: DIRECTION } : {}), ...problems },
    defaultParameters: () => ({ ...defaultQuantities(quantities, storedUnits), ...(structural ? { direction: [0, 0, -1] } : {}) }),
    describe: (entry, context) => `${text.label} ${describeQuantity(entry.parameters.value, quantity.kind, context)}`
  };
}

/** Every load type, in the order the panels offer them. */
export const LOAD_DEFINITIONS: Record<LoadType, BoundaryDefinition> = {
  force: loadDefinition("force", "structural", {
    label: "Force",
    help: "A total force, spread evenly over the face. Where its arrow stands does not matter.",
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    multiFace: "shared",
    multiFaceNote: {
      row: "total force shared by area",
      form: (faceCount) => `The total force is shared across all ${faceCount} faces in proportion to their area, not applied in full to each face.`
    }
  }),
  pressure: loadDefinition("pressure", "structural", {
    label: "Pressure",
    help: "Force per area on the face, at right angles to it everywhere.",
    alongFaceNormal: true,
    storedUnits: "kPa",
    quantity: { label: "Pressure", kind: "pressure", example: PRESSURE_EXAMPLE },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full pressure acts on each of the ${faceCount} faces.` }
  }),
  gravity: loadDefinition("gravity", "structural", {
    label: "Payload mass",
    help: "The weight of a carried object, placed on the part.",
    storedUnits: "kg",
    quantity: { label: "Payload mass", kind: "mass", example: { SI: "5 kg", US: "10 lb" } },
    controls: ["payload_object"],
    multiFace: false
  }),
  surface_traction: loadDefinition("surface_traction", "structural", {
    label: "Surface traction",
    help: "Force per area dragged along or pulled off the face.",
    storedUnits: "kPa",
    quantity: { label: "Traction", kind: "pressure", example: PRESSURE_EXAMPLE },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full traction acts on each of the ${faceCount} faces.` }
  }),
  volume_force: loadDefinition("volume_force", "structural", {
    label: "Body force",
    help: "Force per volume through the whole body, such as its own weight or acceleration.",
    storedUnits: "N/m^3",
    quantity: { label: "Force per volume", kind: "force_density", example: { SI: "77 kN/m³", US: "0.28 lbf/in³" } },
    selection: "body",
    multiFace: false
  }),
  remote_force: loadDefinition("remote_force", "structural", {
    label: "Remote force",
    help: "A force acting at a point away from the face, applied as a force and a moment.",
    caution: "The force and its moment are spread over the face, which can still bend. Nothing rigid connects the point of the force to the face.",
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    controls: ["remote_point"],
    problems: { remotePoint: { id: "remote-point", message: (name) => `Remote force ${name} needs the point it acts at.` } },
    multiFace: "shared",
    multiFaceNote: {
      row: "force and moment shared over the combined area",
      form: (faceCount) => `The remote force and its moment are distributed over the combined area of all ${faceCount} faces.`
    }
  }),
  bearing_load: loadDefinition("bearing_load", "structural", {
    label: "Bearing load",
    help: "A pin pressing on one side of a round hole, or a hub on a round pin.",
    caution: "The pressure is highest where the force points and fades to zero a quarter turn away. That shape is assumed: the pin's own stiffness, its clearance and friction are left out.",
    acrossCylinder: true,
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    restriction: { id: "push-only", message: (name) => `Load ${name} is a bearing load, which can only push. It applies to static stress, load over time and buckling studies only.` },
    multiFace: "shared",
    multiFaceNote: {
      row: "one hole or pin, total force shared",
      form: (faceCount) => `The ${faceCount} faces must belong to one hole or one pin. Together they take the total force.`
    }
  }),
  bolt_preload: loadDefinition("bolt_preload", "structural", {
    label: "Bolt preload",
    help: "Equal and opposite clamping force between two faces.",
    caution: "An approximation: it only pulls the two faces together. The joint cannot open or slip, and the bolt has no stiffness.",
    storedUnits: "N",
    quantity: { label: "Preload", kind: "force", example: FORCE_EXAMPLE },
    controls: ["opposing_face"],
    problems: { secondarySelectionRef: { id: "secondary-selection", message: (name) => `Bolt preload ${name} needs another face to pull against.` } },
    restriction: { id: "static-only", message: (name) => `Load ${name} is a bolt preload, which applies to static stress and buckling studies only.` },
    multiFace: false
  }),
  temperature: {
    label: "Temperature",
    noun: "temperature",
    help: "Heats or cools the body, which makes it expand or shrink.",
    caution: "The temperature makes the part expand or shrink, but movement does not change the temperature. The material is the same at every temperature.",
    physics: "structural",
    selection: "body",
    labelPrefix: "L",
    storedUnits: "°C",
    quantities: bodyTemperature,
    controls: ["temperature_source"],
    multiFace: false,
    parameters: LOAD_PARAMETER_SCHEMAS.temperature,
    requiredMaterialProperties: ["thermalExpansionCoefficient"],
    problems: {
      value: { id: "value", message: (name) => `Temperature ${name} needs a value above absolute zero that differs from the stress-free temperature.` },
      referenceTemperature: { id: "reference-temperature", message: (name) => `Temperature ${name} needs a stress-free temperature above absolute zero.` }
    },
    restriction: { id: "steady-only", message: (name) => `Temperature ${name} is steady, so it applies to static stress and buckling studies only.` },
    defaultParameters: () => defaultQuantities(bodyTemperature, "°C"),
    describe: (entry, context) => {
      const reference = describeQuantity(entry.parameters.referenceTemperature, "temperature", context);
      return typeof entry.parameters.sourceStudyId === "string"
        ? `Temperature from a heat study (stress-free at ${reference})`
        : `Temperature ${describeQuantity(entry.parameters.value, "temperature", context)} (stress-free at ${reference})`;
    }
  },
  heat_flux: loadDefinition("heat_flux", "thermal", {
    label: "Heat flux",
    help: "Heat entering through the face. A negative value takes heat out.",
    storedUnits: "W/m²",
    quantity: { label: "Inward heat flux", kind: "heat_flux", example: { SI: "10 kW/m²", US: "3000 BTU/(h·ft²)" }, signed: true },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full heat flux enters each of the ${faceCount} faces.` }
  }),
  heat_generation: loadDefinition("heat_generation", "thermal", {
    label: "Heat generation",
    help: "Heat made evenly through the whole body, such as electrical losses.",
    storedUnits: "W/m³",
    quantity: { label: "Heat per volume", kind: "heat_generation", example: { SI: "1 MW/m³", US: "100000 BTU/(h·ft³)" }, signed: true },
    selection: "body",
    multiFace: false
  }),
  unsupported: {
    label: "Not supported",
    noun: "unsupported entry",
    help: "Made by a newer version of OpenFEA. It is kept and saved, but this version cannot apply it.",
    physics: null,
    selection: "face",
    labelPrefix: "L",
    quantities: [],
    controls: [],
    multiFace: false,
    problems: {},
    defaultParameters: () => ({}),
    describe: (entry) => `Not supported by this version${entry.unsupportedType ? ` (${entry.unsupportedType})` : ""}`
  }
};
