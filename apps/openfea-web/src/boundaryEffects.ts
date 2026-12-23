import { pressureActionForLoad, type PressureAction, type PressureFacet } from "@openfea/core-adapter";
import { elasticSupportStiffness, fixedSupportComponents, SUPPORT_COMPONENTS, type Constraint, type DisplayFace, type DisplayModel, type Load, type SupportComponent } from "@openfea/schema";
import { LOAD_DEFINITIONS, missingQuantity } from "@openfea/study-core";
import { displayUnit, MM_PER_INCH, NEWTONS_PER_LBF, toDisplayUnit, type UnitKind } from "@openfea/units";
import { bearingPeakPressureMpa } from "./bearingFaces";
import { directionChoiceForVector, directionChoiceText, faceNormalIsUsable, storedLoadDirectionVector } from "./loadPreview";
import { facesInGlobalAxes, supportInGlobalAxes, symmetryCheckForFaces } from "./supportDescriptions";
import { formatArea, formatDisplayNumber, formatVolume, storedLoadValue, type UnitSystem } from "./unitDisplay";

/**
 * What the solver does with one support or load, in one line: the total force
 * of a pressure, the average pressure of a force, the directions a support
 * holds. Null when the entry says it all or a face area is not known.
 */

type LoadEntry = Pick<Load, "type" | "parameters">;

/** A curved face stands for two facets that lean apart: the direction rules only look at whether a face is flat. */
function facetsOf(face: DisplayFace): PressureFacet[] {
  if (!isCurved(face)) return [{ normal: face.normal }];
  const [x, y, z] = face.normal;
  const length = Math.hypot(x, y, z);
  if (!faceNormalIsUsable(face)) return [{ normal: [1, 0, 0] }, { normal: [-1, 0, 0] }];
  const across: [number, number, number] = Math.hypot(x, y) > 0.1 * length ? [-y, x, 0] : [0, -z, y];
  const acrossLength = Math.hypot(...across);
  return ([1, -1] as const).map((side) => ({
    normal: ([x, y, z] as const).map((component, axis) => Math.SQRT1_2 * (component / length + side * across[axis]! / acrossLength)) as [number, number, number]
  }));
}

/** A face imported before its surface type was stored still shows it: the mean of different normals is shorter than 1. */
function isCurved(face: Pick<DisplayFace, "surfaceType" | "normal">): boolean {
  return face.surfaceType === "cylindrical" || face.surfaceType === "curved" || Math.hypot(...face.normal) < 0.999;
}

/** How the solver will read a pressure's stored direction on these faces (the adapter's own rule). */
export function pressureActionOnFaces(load: LoadEntry, faces: readonly DisplayFace[]): PressureAction {
  return pressureActionForLoad({
    direction: storedLoadDirectionVector(load) ?? null,
    directionMode: load.parameters.directionMode,
    facets: faces.flatMap(facetsOf),
    primaryFacets: faces[0] ? facetsOf(faces[0]) : []
  });
}

/** "into the face", or the fixed direction an older study stored. */
export function pressureDirectionText(load: LoadEntry, faces: readonly DisplayFace[], displayModel: DisplayModel): string {
  const action = pressureActionOnFaces(load, faces);
  if (action.kind === "normal") return action.sense > 0 ? "into the face" : "out of the face (suction)";
  return `in the fixed direction ${fixedDirectionText(action.direction, displayModel)}`;
}

function fixedDirectionText(direction: readonly [number, number, number], displayModel: DisplayModel): string {
  return directionChoiceText(directionChoiceForVector(direction, displayModel));
}

export function facesAreaMm2(faces: readonly Pick<DisplayFace, "area">[]): number | undefined {
  if (!faces.length || !faces.every(({ area }) => area !== undefined && area > 0)) return undefined;
  return faces.reduce((total, face) => total + face.area!, 0);
}

export function loadEffect(load: LoadEntry, faces: readonly DisplayFace[], unitSystem: UnitSystem, bodyVolumeMm3?: number, partFaces?: readonly DisplayFace[]): string | null {
  const value = storedLoadValue(Number(load.parameters.value), load.parameters.units);
  if (!Number.isFinite(value) || value === 0) return null;
  const shown = (stored: number, kind: UnitKind) => `${formatDisplayNumber(toDisplayUnit(stored, kind, unitSystem))} ${displayUnit(kind, unitSystem).symbol}`;
  const kind = LOAD_DEFINITIONS[load.type].quantities[0]?.kind;

  if (LOAD_DEFINITIONS[load.type].selection === "body") {
    if (!bodyVolumeMm3) return null;
    const total = value * bodyVolumeMm3 * 1e-9;
    if (kind === "force_density") return `Total force ${shown(total, "force")} on ${formatVolume(bodyVolumeMm3, "mm^3", unitSystem)}.`;
    if (kind === "heat_generation") return `Total heat ${shown(total, "heat_rate")} in ${formatVolume(bodyVolumeMm3, "mm^3", unitSystem)}.`;
    return null;
  }
  if (load.type === "bolt_preload") return load.parameters.secondarySelectionRef ? `Pulls the two faces together with ${shown(value, "force")} on each.` : null;

  const areaMm2 = facesAreaMm2(faces);
  if (areaMm2 === undefined) return null;
  const over = formatArea(areaMm2, "mm^2", unitSystem);
  switch (load.type) {
    case "bearing_load": {
      const direction = storedLoadDirectionVector(load);
      const peak = direction && bearingPeakPressureMpa(faces, direction, value, partFaces);
      return peak ? `Pressure up to ${shown(peak * 1000, "pressure")} in line with the load, fading to zero at its sides.` : null;
    }
    case "force":
      return `Spread over ${over}, ${shown(value / areaMm2 * 1000, "pressure")} on average.`;
    case "surface_traction":
      return `Total force ${shown(value * areaMm2 / 1000, "force")} over ${over}.`;
    case "heat_flux":
      return `Total heat ${shown(Math.abs(value) * areaMm2 * 1e-6, "heat_rate")} ${value > 0 ? "into" : "out of"} the part over ${over}.`;
    case "pressure": {
      const { newtons, kind: sum } = pressureForce(load, value, faces)!;
      const force = `${shown(newtons, "force")} over ${over}`;
      if (sum === "total") return `Total force ${force}.`;
      if (sum === "net") return `Net force ${force}, because ${faces.length > 1 ? "the faces point different ways" : "the face is curved"}.`;
      return `Adds up to ${force}. The net force is ${sum === "cancels" ? "zero, because opposite sides cancel" : "smaller, because the face is curved"}.`;
    }
    default:
      return null;
  }
}

/** What a pressure comes to: the net force where it is known and not the total. Null without the area of its faces. */
export function pressureForce(load: LoadEntry, valueKpa: number, faces: readonly DisplayFace[]): { newtons: number; kind: "total" | "net" | "cancels" | "curved" } | null {
  const area = facesAreaMm2(faces);
  if (area === undefined) return null;
  const net = pressureActionOnFaces(load, faces).kind === "traction" ? area : netAreaMm2(faces);
  const kind = net === undefined ? "curved" : net > area * 0.999 ? "total" : net < area * 0.001 ? "cancels" : "net";
  return { newtons: valueKpa * (kind === "net" ? net! : area) / 1000, kind };
}

/**
 * The area a uniform pressure pushes on in one direction: |Σ Aᵢ nᵢ|. A curved
 * face stores the mean of its normals, shorter than 1; a unit vector there is a
 * direction someone chose, which says nothing about the net force.
 */
function netAreaMm2(faces: readonly DisplayFace[]): number | undefined {
  if (faces.some((face) => isCurved(face) && Math.hypot(...face.normal) > 0.9999)) return undefined;
  return Math.hypot(...[0, 1, 2].map((axis) => faces.reduce((total, face) => total + face.area! * face.normal[axis]!, 0)));
}

export function supportEffect(support: Pick<Constraint, "type" | "parameters">, faces: readonly DisplayFace[], displayModel: DisplayModel, unitSystem: UnitSystem): string | null {
  const area = facesAreaMm2(faces);
  switch (support.type) {
    case "fixed": {
      // An empty list is a choice still to be made.
      if (Array.isArray(support.parameters.components) && !support.parameters.components.length) return null;
      const held = fixedSupportComponents(supportInGlobalAxes(support, displayModel));
      return held.length === SUPPORT_COMPONENTS.length ? "The face cannot move or turn." : heldText(held);
    }
    case "prescribed_displacement": {
      const component = SUPPORT_COMPONENTS.find((candidate) => candidate === support.parameters.component);
      if (!component) return null;
      if (typeof support.parameters.value !== "number") return null;
      return support.parameters.value === 0 ? heldText([component]) : `Sets ${component.toUpperCase()}. ${freeText([component])}`;
    }
    case "symmetry": {
      const check = symmetryCheckForFaces(facesInGlobalAxes(faces, displayModel));
      return check?.ok ? heldText([check.component]) : null;
    }
    case "elastic_support": {
      if (area === undefined || missingQuantity(support)) return null;
      const { normal, tangential } = elasticSupportStiffness(support);
      const spring = (modulus: number) => springText(modulus * area * 1e-9, unitSystem);
      return `Over ${formatArea(area, "mm^2", unitSystem)}: ${spring(normal)} square to the face, ${spring(tangential)} along it.`;
    }
    case "convection": {
      const coefficient = Number(support.parameters.coefficient);
      if (area === undefined || !(coefficient > 0)) return null;
      const perKelvin = coefficient * area * 1e-6;
      const rate = unitSystem === "US" ? toDisplayUnit(perKelvin, "heat_rate", "US") * 5 / 9 : perKelvin;
      return `Takes out ${formatDisplayNumber(rate)} ${displayUnit("heat_rate", unitSystem).symbol} for each ${displayUnit("temperature", unitSystem).symbol} the face is warmer than the fluid.`;
    }
    default:
      return null;
  }
}

function heldText(held: readonly SupportComponent[]): string | null {
  return held.length ? `Holds ${axisList(held)}. ${freeText(held)}` : null;
}

function freeText(taken: readonly SupportComponent[]): string {
  const free = SUPPORT_COMPONENTS.filter((component) => !taken.includes(component));
  return `${axisList(free)} ${free.length === 1 ? "stays" : "stay"} free.`;
}

function axisList(components: readonly SupportComponent[]): string {
  return components.map((component) => component.toUpperCase()).join(" and ");
}

/** N/mm, or lbf/in. */
function springText(newtonsPerMm: number, unitSystem: UnitSystem): string {
  return unitSystem === "US"
    ? `${formatDisplayNumber(newtonsPerMm * MM_PER_INCH / NEWTONS_PER_LBF)} lbf/in`
    : `${formatDisplayNumber(newtonsPerMm)} N/mm`;
}
