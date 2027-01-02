// Reads the study of the caller: says what is wrong with it, and writes it as
// a study of the app, which the adapter of the app then solves.
import { STANDARD_GRAVITY } from "@openfea/units";
import type { Constraint, CustomMaterial, DisplayModel, GeometryReference, Load as AppLoad, Study as AppStudy } from "@openfea/schema";
import type { Axis, EngineErrorCode, EngineErrorDetails, FaceNumber, Load, Material, StaticStudy, Support, Vector } from "./api";
import { EngineError } from "./errors";
import { isFaceNumber } from "./mesher";

/** The name of a face in the mesh and the study of the app. */
export const faceId = (face: FaceNumber) => `face-${face}`;

const MATERIAL_ID = "material";
const BODY: GeometryReference = { bodyId: "body", entityType: "body", entityId: "body", label: "Part" };

/** The part as the app knows an upload, whose axes stay as they are. Its size is only asked to be there. */
export const DISPLAY_MODEL: DisplayModel = { id: "display-uploaded", name: "Part", bodyCount: 1, dimensions: { x: 1, y: 1, z: 1, units: "mm" }, faces: [] };

/** What can be wrong with a study. */
const fault = (code: EngineErrorCode, message: string, details: EngineErrorDetails = {}) => new EngineError(code, message, details);
const invalid = (path: string, message: string, details: EngineErrorDetails = {}) => fault("invalid-study", message, { path, ...details });

export type ReadStudy = { study: AppStudy; materials: CustomMaterial[]; supports: readonly Support[] };

/** Throws an `EngineError` for everything that can be told without the mesh itself. */
export function readStudy(input: StaticStudy, faceCount: number): ReadStudy {
  if (input?.type !== "static") throw invalid("type", "The type of the study has to be static.");
  const faces = new FaceReader(faceCount);
  const supports = listOf<Support>(input.supports, "supports");
  const loads = listOf<Load>(input.loads, "loads");
  const material = readMaterial(input.material, loads.some((load) => load?.type === "weight"));
  if (!supports.length) throw fault("no-support", "Nothing holds the part. Add a support.");
  const constraints = supports.map((support, at) => readSupport(support, `supports[${at}]`, `support-${at}`, faces));
  const acting = loads.flatMap((load, at) => readLoad(load, `loads[${at}]`, `load-${at}`, faces, input.material));
  const moves = supports.some((support) => support.type === "displacement" && support.distanceMm !== 0);
  if (!acting.length && !moves) throw fault("no-load", "Nothing acts on the part. Add a load.");
  const springsOnly = supports.every((support) => support.type === "elastic");
  if (springsOnly && !supports.some((support) => support.type === "elastic" && support.normalStiffnessNPerMm3 > 0 && support.tangentialStiffnessNPerMm3 > 0)) {
    throw fault("unheld", "An elastic support with only one of its two stiffnesses cannot hold the part on its own. Give one elastic support both, or add another support.");
  }
  return {
    supports,
    materials: [material],
    study: {
      id: "study",
      projectId: "project",
      name: "Static stress",
      type: "static_stress",
      geometryScope: [BODY],
      materialAssignments: [{ id: "material-assignment", materialId: MATERIAL_ID, selectionRef: "body", parameters: {}, status: "complete" }],
      namedSelections: [
        { id: "body", name: "Body", entityType: "body", geometryRefs: [BODY], fingerprint: "body" },
        ...faces.named().map((face) => ({
          id: faceId(face),
          name: faceId(face),
          entityType: "face" as const,
          geometryRefs: [{ bodyId: BODY.bodyId, entityType: "face" as const, entityId: faceId(face), label: `Face ${face}` }],
          fingerprint: faceId(face)
        }))
      ],
      contacts: [],
      constraints,
      loads: acting,
      meshSettings: { preset: "medium", status: "complete" },
      solverSettings: {},
      validation: [],
      runs: []
    }
  };
}

function listOf<Entry>(value: unknown, path: string): readonly Entry[] {
  if (!Array.isArray(value)) throw invalid(path, `The ${path} of the study have to be a list.`);
  return value as readonly Entry[];
}

/** Checks the faces of each entry, and remembers them for the selections of the study. */
class FaceReader {
  readonly #seen = new Set<FaceNumber>();

  constructor(private readonly faceCount: number) {}

  named(): FaceNumber[] {
    return [...this.#seen].sort((left, right) => left - right);
  }

  read(faces: unknown, path: string): Pick<Constraint, "selectionRef" | "selectionRefs"> {
    if (!Array.isArray(faces) || !faces.length) throw invalid(`${path}.faces`, "A support or load needs at least one face.");
    (faces as unknown[]).forEach((face, at) => {
      if (!isFaceNumber(face)) throw invalid(`${path}.faces[${at}]`, "A face has to be a whole number from 0.");
      if (face >= this.faceCount) throw fault("unknown-face", `The part has no face ${face}. Its faces are numbered from 0 to ${this.faceCount - 1}.`, { path: `${path}.faces[${at}]`, faces: [face] });
      this.#seen.add(face);
    });
    const [first, ...others] = [...new Set(faces as FaceNumber[])].map(faceId);
    return { selectionRef: first!, ...(others.length ? { selectionRefs: others } : {}) };
  }
}

function readMaterial(material: Material, needsDensity: boolean): CustomMaterial {
  const path = "material";
  if (material === null || typeof material !== "object") throw invalid(path, "The study needs a material.");
  const value = (property: keyof Material, words: string, isRight: (value: number) => boolean, range: string): number => {
    const given = material[property];
    if (given === undefined || given === null) throw fault("missing-material-value", `The material has no ${words}.`, { path: `${path}.${property}`, property });
    if (!Number.isFinite(given) || !isRight(given)) throw invalid(`${path}.${property}`, `The ${words} of the material has to be ${range}.`);
    return given;
  };
  const isPositive = (given: number) => given > 0;
  const hasDensity = needsDensity || (material.densityKgPerM3 !== undefined && material.densityKgPerM3 !== null);
  return {
    id: MATERIAL_ID,
    name: "Material",
    category: "metal",
    verification: "user_supplied_unverified",
    youngsModulus: value("youngsModulusMPa", "Young's modulus", isPositive, "above 0 MPa") * 1e6,
    poissonRatio: value("poissonsRatio", "Poisson's ratio", (given) => given >= 0 && given < 0.5, "from 0 to below 0.5"),
    yieldStrength: value("yieldStrengthMPa", "yield strength", isPositive, "above 0 MPa") * 1e6,
    ...(hasDensity ? { density: value("densityKgPerM3", "density", isPositive, "above 0 kg/m³") } : {})
  } as CustomMaterial;
}

const AXES: readonly Axis[] = ["x", "y", "z"];

function readSupport(support: Support, path: string, id: string, faces: FaceReader): Constraint {
  const entry = (type: Constraint["type"], parameters: Constraint["parameters"]): Constraint => ({ id, type, ...faces.read(support.faces, path), parameters, status: "complete" });
  switch (support?.type) {
    case "fixed": {
      const { directions } = support;
      if (directions !== undefined && !(Array.isArray(directions) && directions.length && directions.every((axis) => AXES.includes(axis)))) {
        throw invalid(`${path}.directions`, "The directions of a fixed support have to be one or more of x, y and z.");
      }
      return entry("fixed", directions ? { components: [...directions] } : {});
    }
    case "displacement":
      if (!AXES.includes(support.direction)) throw invalid(`${path}.direction`, "The direction of a displacement has to be x, y or z.");
      return entry("prescribed_displacement", { component: support.direction, value: finite(support.distanceMm, `${path}.distanceMm`, "distance"), units: "mm" });
    case "symmetry":
      return entry("symmetry", {});
    case "elastic": {
      const stiffness = (name: "normalStiffnessNPerMm3" | "tangentialStiffnessNPerMm3") => {
        const given = finite(support[name], `${path}.${name}`, "stiffness");
        if (given < 0) throw invalid(`${path}.${name}`, "The stiffness of an elastic support cannot be below 0.");
        return given * 1e9;
      };
      const normalStiffness = stiffness("normalStiffnessNPerMm3");
      const tangentialStiffness = stiffness("tangentialStiffnessNPerMm3");
      if (!normalStiffness && !tangentialStiffness) throw invalid(`${path}.normalStiffnessNPerMm3`, "An elastic support needs a stiffness above 0.");
      return entry("elastic_support", { normalStiffness, tangentialStiffness, units: "N/m^3" });
    }
    default:
      throw invalid(`${path}.type`, "This type of support is not known here.");
  }
}

/** Empty for a load of zero, which does nothing. */
function readLoad(load: Load, path: string, id: string, faces: FaceReader, { densityKgPerM3 }: Material): AppLoad[] {
  const entry = (type: AppLoad["type"], selection: Pick<AppLoad, "selectionRef" | "selectionRefs">, parameters: AppLoad["parameters"]): AppLoad[] =>
    parameters.value === 0 ? [] : [{ id, type, ...selection, parameters, status: "complete" }];
  switch (load?.type) {
    case "force": {
      const selection = faces.read(load.faces, path);
      const direction = vector(load.forceN, `${path}.forceN`, "force");
      return entry("force", selection, { value: Math.hypot(...direction), direction, units: "N" });
    }
    case "pressure": {
      const selection = faces.read(load.faces, path);
      const pressure = finite(load.pressureMPa, `${path}.pressureMPa`, "pressure");
      // Without a direction of its own it is at right angles to the faces everywhere, also on a whole bore.
      return entry("pressure", selection, { value: Math.abs(pressure), directionMode: pressure < 0 ? "Normal" : "Opposite normal", units: "MPa" });
    }
    case "payload": {
      const selection = faces.read(load.faces, path);
      const massKg = finite(load.massKg, `${path}.massKg`, "mass");
      if (massKg < 0) throw invalid(`${path}.massKg`, "The mass cannot be below 0.");
      return entry("gravity", selection, { value: massKg, direction: directionOf(load.direction, `${path}.direction`), units: "kg" });
    }
    case "weight":
      return entry("volume_force", { selectionRef: "body" }, { value: densityKgPerM3! * STANDARD_GRAVITY, direction: directionOf(load.direction, `${path}.direction`), units: "N/m^3" });
    default:
      throw invalid(`${path}.type`, "This type of load is not known here.");
  }
}

function finite(value: unknown, path: string, words: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(path, `The ${words} has to be a number.`);
  return value;
}

function vector(value: Vector, path: string, words: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((part) => typeof part === "number" && Number.isFinite(part))) throw invalid(path, `The ${words} has to be three numbers.`);
  return [value[0], value[1], value[2]];
}

/** At length 1, because the code of the app takes a very short vector for none. */
function directionOf(value: Vector, path: string): [number, number, number] {
  const direction = vector(value, path, "direction");
  const length = Math.hypot(...direction);
  if (!(length > 0)) throw invalid(path, "The direction cannot be zero.");
  return [direction[0] / length, direction[1] / length, direction[2] / length];
}
