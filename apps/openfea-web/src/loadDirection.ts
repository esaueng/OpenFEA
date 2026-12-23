import type { DisplayFace, DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { bearingProblem } from "./bearingFaces";
import { pressureActionOnFaces } from "./boundaryEffects";
import { AXIS_DIRECTION_VECTORS, componentsForFields, directionChoiceForVector, directionChoiceText, directionLabelForVector, directionVectorFor, faceNormalIsUsable, LOAD_DIRECTION_LABELS, storedLoadDirectionVector, typedLoadDirection, type LoadDirection, type LoadDirectionChoice, type LoadDirectionLabel, type LoadType } from "./loadPreview";
import { displayFacesForEntry } from "./supportDescriptions";

const AXIS_DIRECTION_LABELS: readonly LoadDirectionLabel[] = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];

function isLoadDirectionLabel(value: unknown): value is LoadDirectionLabel {
  return typeof value === "string" && (LOAD_DIRECTION_LABELS as readonly string[]).includes(value);
}

function sameDirection(left: readonly number[], right: readonly number[]): boolean {
  const leftLength = Math.hypot(...left);
  const rightLength = Math.hypot(...right);
  if (!(leftLength > 0) || !(rightLength > 0)) return false;
  return (left[0]! * right[0]! + left[1]! * right[1]! + left[2]! * right[2]!) / (leftLength * rightLength) > 0.999;
}

/**
 * The direction the user chose for a load: the components that were typed, or
 * its stored directionMode when that still matches the stored vector, else the
 * label derived from the vector (legacy loads carry no mode). Deriving alone
 * named a load made with "Global -Z" as "into the face" whenever -Z was also
 * the face's inward normal, contradicting the form that made it.
 */
export function storedLoadDirection(load: Load, displayModel: DisplayModel, face?: DisplayFace): LoadDirectionChoice {
  const typed = typedLoadDirection(load, displayModel);
  if (typed) return typed;
  const mode = load.parameters.directionMode;
  const vector = load.parameters.direction;
  const derived = directionChoiceForVector(vector, displayModel, face);
  if (!isLoadDirectionLabel(mode)) return derived;
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every((component) => typeof component === "number")) return mode;
  if ((mode === "Normal" || mode === "Opposite normal") && !face) return mode;
  const expectedFace: DisplayFace = face ?? { id: "direction-check", label: "", color: "#fff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 };
  return sameDirection(directionVectorFor(mode, expectedFace, displayModel), vector as number[]) ? mode : derived;
}

/** A load's direction as its form shows it, and whether it turns with the face. Null for an older pressure that keeps a fixed direction. */
export function loadDirectionOnFaces(load: Load, study: Study, displayModel: DisplayModel): { choice: LoadDirectionChoice | null; followsFace: boolean } {
  const faces = displayFacesForEntry(study, displayModel, load);
  const { alongFaceNormal, acrossCylinder } = LOAD_DEFINITIONS[load.type];
  if (alongFaceNormal) {
    const action = pressureActionOnFaces(load, faces);
    return action.kind === "traction" ? { choice: null, followsFace: false } : { choice: action.sense > 0 ? "Opposite normal" : "Normal", followsFace: true };
  }
  const choice = storedLoadDirection(load, displayModel, acrossCylinder ? undefined : faces[0]);
  return { choice, followsFace: choice === "Normal" || choice === "Opposite normal" };
}

/** Why a load cannot have this direction, or null. */
export function directionProblem(type: LoadType, choice: LoadDirectionChoice, face: DisplayFace): string | null {
  if (typeof choice !== "string") return Math.hypot(...choice) > 0 ? null : "X, Y and Z cannot all be zero.";
  if (LOAD_DEFINITIONS[type].alongFaceNormal || (choice !== "Normal" && choice !== "Opposite normal") || faceNormalIsUsable(face)) return null;
  return "The sides of this face point different ways and cancel out, so it has no single direction. Choose a global axis.";
}

/** What is wrong with where a bearing load presses. Its faces and direction can be changed one after the other, so this is said and not refused. */
export function loadPlaceProblem(load: Load, study: Study, displayModel: DisplayModel): string | null {
  return LOAD_DEFINITIONS[load.type].acrossCylinder ? bearingProblem(displayFacesForEntry(study, displayModel, load), storedLoadDirectionVector(load), displayModel.faces) : null;
}

/** "Normal" is the face's outward normal, so "Opposite normal" pushes into the face. */
export function directionOptionLabel(direction: LoadDirectionLabel): string {
  if (direction === "Normal") return "Out of face";
  if (direction === "Opposite normal") return "Into face";
  return `Global ${direction}`;
}

/** The same direction as a phrase for a load's summary line. */
export function directionPhrase(direction: LoadDirectionChoice): string {
  if (direction === "Normal") return "out of the face";
  if (direction === "Opposite normal") return "into the face";
  if (typeof direction !== "string") return `along ${directionChoiceText(direction)}`;
  return `along global ${direction}`;
}

/**
 * Row text for a load's direction, led by the chosen label. When the vector is
 * both a global axis and the face's normal (or its opposite) the other reading
 * follows in brackets, so "along global -Z" and "into the face" never disagree.
 */
export function loadDirectionDescription(load: Load, displayModel: DisplayModel, face?: DisplayFace): string {
  const primary = storedLoadDirection(load, displayModel, face);
  if (typeof primary !== "string") return directionPhrase(primary);
  const faceRelative = face ? directionLabelForVector(load.parameters.direction, displayModel, face) : undefined;
  const axis = directionLabelForVector(load.parameters.direction, displayModel);
  const alternative = AXIS_DIRECTION_LABELS.includes(primary)
    ? faceRelative === "Normal" || faceRelative === "Opposite normal" ? faceRelative : undefined
    : axis && AXIS_DIRECTION_LABELS.includes(axis) ? axis : undefined;
  return alternative && alternative !== primary ? `${directionPhrase(primary)} (${directionPhrase(alternative)})` : directionPhrase(primary);
}

/** The components of a load's direction along the global axes, as its fields show them. */
export function directionComponents(load: Pick<Load, "parameters">, displayModel: DisplayModel): LoadDirection {
  const choice = typedLoadDirection(load, displayModel) ?? directionChoiceForVector(load.parameters.direction, displayModel);
  if (typeof choice !== "string") return componentsForFields(choice);
  return choice === "Normal" || choice === "Opposite normal" ? AXIS_DIRECTION_VECTORS["-Z"] : AXIS_DIRECTION_VECTORS[choice];
}
