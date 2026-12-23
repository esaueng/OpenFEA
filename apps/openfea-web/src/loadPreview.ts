import type { DisplayFace, DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { STANDARD_GRAVITY } from "@openfea/units";
import * as THREE from "three";
import { runsAlongAxis } from "./bearingFaces";
import { modelDirectionToViewerSpace as importedModelDirectionToViewerSpace, viewerDirectionToModelSpace as importedViewerDirectionToModelSpace } from "./modelOrientation";
import type { PayloadObjectSelection, ViewerLoadMarker } from "./workspaceViewTypes";

export type { PayloadObjectSelection } from "./workspaceViewTypes";

export type LoadType = Load["type"];
export type LoadDirectionLabel = "-Y" | "+Y" | "+X" | "-X" | "+Z" | "-Z" | "Normal" | "Opposite normal";
export const LOAD_DIRECTION_LABELS = ["-Y", "+Y", "+X", "-X", "+Z", "-Z", "Normal", "Opposite normal"] as const satisfies readonly LoadDirectionLabel[];
export type LoadDirection = [number, number, number];
/** A named direction, or typed components along the global axes, of any length. */
export type LoadDirectionChoice = LoadDirectionLabel | LoadDirection;
export type LoadApplicationPoint = [number, number, number];
export type PayloadMassMode = "material" | "manual";
export interface PayloadLoadMetadata {
  payloadMaterialId?: string;
  payloadVolumeM3?: number;
  payloadMassMode?: PayloadMassMode;
  remotePoint?: LoadApplicationPoint;
  secondarySelectionRef?: string;
  /** Temperature loads: where the body is free of stress, and the thermal study its temperatures come from. */
  referenceTemperature?: number;
  sourceStudyId?: string;
  /** Multi-face loads (Decision 2): extra face selection ids sharing this load. */
  selectionRefs?: string[];
  /** The case the load joins; the first one when absent. */
  loadCaseId?: string;
}
export interface DraftLoadPreview {
  load: Load;
  selection?: Pick<Study["namedSelections"][number], "id" | "geometryRefs">;
}
export { STANDARD_GRAVITY };

export const AXIS_DIRECTION_VECTORS: Record<Exclude<LoadDirectionLabel, "Normal" | "Opposite normal">, LoadDirection> = {
  "-Y": [0, -1, 0],
  "+Y": [0, 1, 0],
  "+X": [1, 0, 0],
  "-X": [-1, 0, 0],
  "+Z": [0, 0, 1],
  "-Z": [0, 0, -1]
};

export function unitsForLoadType(type: LoadType) {
  return LOAD_DEFINITIONS[type].storedUnits ?? "";
}

/**
 * The editor-side mirror of the domain validator's load-magnitude rule.
 *
 * `validateStudy` rejects a non-positive structural magnitude and a zero or
 * non-finite thermal one, but it only runs at the Run gate. Without the same
 * rule at the point of entry, a -1 N load saved cleanly, read as ready, and was
 * only refused once the solver had already started. Returns the message to show
 * beside the field, or null when the magnitude is acceptable.
 *
 * Thermal flux is signed on purpose: a negative inward surface heat flux is
 * cooling, and rejecting it would refuse a legitimate model.
 */
export function loadMagnitudeError(valueSi: number, type: LoadType): string | null {
  const quantity = LOAD_DEFINITIONS[type].quantities[0];
  if (!quantity) return null;
  if (!Number.isFinite(valueSi)) return "Enter a number.";
  // 0 °C is a temperature like any other.
  if (quantity.kind === "temperature") return null;
  if (valueSi === 0) return "Magnitude cannot be zero.";
  if (!quantity.signed && valueSi < 0) return "Magnitude must be greater than zero. Use Direction to reverse the load.";
  return null;
}

export function equivalentForceForLoad(load: Pick<Load, "type" | "parameters">): number {
  const rawValue = Number(load.parameters.value);
  if (!Number.isFinite(rawValue) || rawValue <= 0) return 0;
  if (load.type === "gravity") return rawValue * STANDARD_GRAVITY;
  return rawValue;
}

/** Down first: most loads on a hole or pin are a weight. */
const DIRECTIONS_ACROSS_A_CYLINDER = ["-Z", "-Y", "+X"] as const satisfies readonly LoadDirectionLabel[];

/**
 * The direction left over from another load type, as this type can use it. A
 * pressure acts along the face normal, so an axis means its usual side: into the
 * face. A bearing load crosses the axis of its hole or pin, so a side of the
 * face, or the axis itself, becomes a global axis across it.
 */
export function directionForLoadType(type: LoadType, choice: LoadDirectionChoice, face?: DisplayFace | null, displayModel?: DisplayModel): LoadDirectionChoice {
  const { alongFaceNormal, acrossCylinder } = LOAD_DEFINITIONS[type];
  if (alongFaceNormal) return choice === "Normal" ? choice : "Opposite normal";
  if (!acrossCylinder || typeof choice !== "string") return choice;
  const isAxis = choice !== "Normal" && choice !== "Opposite normal";
  if (isAxis && axisCrossesFace(choice, face, displayModel)) return choice;
  return DIRECTIONS_ACROSS_A_CYLINDER.find((axis) => axisCrossesFace(axis, face, displayModel)) ?? (isAxis ? choice : "-Z");
}

/** False for a global axis that runs along the hole or pin of this face. */
export function axisCrossesFace(axis: keyof typeof AXIS_DIRECTION_VECTORS, face?: DisplayFace | null, displayModel?: DisplayModel): boolean {
  return !face?.surfaceAxis || !runsAlongAxis(directionVectorFor(axis, face, displayModel), face.surfaceAxis);
}

/** False for a closed bore: its normals cancel, and what is left of their mean is rounding noise. */
export function faceNormalIsUsable(face: Pick<DisplayFace, "normal">): boolean {
  return Math.hypot(...face.normal) > 0.01;
}

export function storedLoadDirectionVector(load: Pick<Load, "parameters">): LoadDirection | undefined {
  return isDirection(load.parameters.direction) ? load.parameters.direction : undefined;
}

/** The stored mode of typed components. Earlier versions do not know it and name the direction after the vector. */
const TYPED_DIRECTION_MODE = "XYZ";

/** The parameters that store a direction, and how it was chosen. */
export function directionParametersFor(choice: LoadDirectionChoice, face: DisplayFace, displayModel?: DisplayModel): { direction: LoadDirection; directionMode: LoadDirectionLabel | typeof TYPED_DIRECTION_MODE } {
  return {
    direction: directionVectorFor(choice, face, displayModel),
    directionMode: typeof choice === "string" ? choice : TYPED_DIRECTION_MODE
  };
}

/** The components of a direction that was typed, along the global axes. They stay typed when they happen to be square to the face. */
export function typedLoadDirection(load: Pick<Load, "parameters">, displayModel?: DisplayModel): LoadDirection | null {
  const direction = load.parameters.directionMode === TYPED_DIRECTION_MODE ? storedLoadDirectionVector(load) : undefined;
  return direction ? globalComponents(direction, displayModel) : null;
}

/** Components for the form's fields. A direction is stored at length 1; with the largest of them at 1, a typed 1, 0, -1 reads the same again. */
export function componentsForFields(direction: LoadDirection): LoadDirection {
  const largest = Math.max(...direction.map(Math.abs));
  return largest > 0 ? direction.map((component) => Number((component / largest).toFixed(4)) || 0) as LoadDirection : direction;
}

export function directionVectorFor(choice: LoadDirectionChoice, face: DisplayFace, displayModel?: DisplayModel): LoadDirection {
  if ((choice === "Normal" || choice === "Opposite normal") && !faceNormalIsUsable(face)) return [0, 0, 0];
  if (choice === "Normal") return [...face.normal] as LoadDirection;
  if (choice === "Opposite normal") return vectorToLoadDirection(new THREE.Vector3(...face.normal).negate());
  const viewerDirection = new THREE.Vector3(...(typeof choice === "string" ? AXIS_DIRECTION_VECTORS[choice] : choice));
  const modelDirection = displayModel ? viewerDirectionToModelSpace(viewerDirection, displayModel) : viewerDirection;
  return vectorToLoadDirection(modelDirection);
}

/** Null when no name fits: the direction is neither square to the face nor along a global axis. */
export function directionLabelForVector(direction: unknown, displayModel?: DisplayModel, face?: DisplayFace): LoadDirectionLabel | null {
  if (!isDirection(direction)) return "-Z";
  const modelDirection = new THREE.Vector3(...direction);
  // A closed bore has no direction of its own to store.
  if (modelDirection.lengthSq() === 0) return "Normal";
  if (face) {
    const faceNormal = new THREE.Vector3(...face.normal);
    if (vectorsPointTheSameWay(modelDirection, faceNormal)) return "Normal";
    if (vectorsPointTheSameWay(modelDirection, faceNormal.negate())) return "Opposite normal";
  }
  const viewerDirection = displayModel ? modelDirectionToViewerSpace(modelDirection, displayModel) : modelDirection;
  const [x, y, z] = vectorToLoadDirection(viewerDirection);
  if (x === 1 && y === 0 && z === 0) return "+X";
  if (x === -1 && y === 0 && z === 0) return "-X";
  if (x === 0 && y === 1 && z === 0) return "+Y";
  if (x === 0 && y === -1 && z === 0) return "-Y";
  if (x === 0 && y === 0 && z === 1) return "+Z";
  if (x === 0 && y === 0 && z === -1) return "-Z";
  return null;
}

/** The named direction of a stored vector, or its components along the global axes. */
export function directionChoiceForVector(direction: unknown, displayModel?: DisplayModel, face?: DisplayFace): LoadDirectionChoice {
  const label = directionLabelForVector(direction, displayModel, face);
  if (label || !isDirection(direction)) return label ?? "-Z";
  return globalComponents(direction, displayModel);
}

function globalComponents(direction: LoadDirection, displayModel?: DisplayModel): LoadDirection {
  const modelDirection = new THREE.Vector3(...direction);
  return vectorToLoadDirection(displayModel ? modelDirectionToViewerSpace(modelDirection, displayModel) : modelDirection);
}

/** "(0.71, 0, -0.71)" for typed components; a label as it is. */
export function directionChoiceText(choice: LoadDirectionChoice): string {
  if (typeof choice === "string") return choice;
  return `(${choice.map((component) => Number(component.toFixed(2)) || 0).join(", ")})`;
}

/** The direction of a stored load in one word or its components. On the wall of a whole hole a pressure stores no vector, and its side is in the mode alone. */
export function storedDirectionText({ parameters: { direction, directionMode } }: Pick<Load, "parameters">, displayModel?: DisplayModel, face?: DisplayFace): string {
  if (isDirection(direction) && direction.every((component) => component === 0)) return directionMode === "Normal" ? "Normal" : "Opposite normal";
  return directionChoiceText(directionChoiceForVector(direction, displayModel, face));
}

export function applicationPointForLoad(load: Load): LoadApplicationPoint | undefined {
  return isVector3(load.parameters.applicationPoint) ? load.parameters.applicationPoint : undefined;
}

export function payloadObjectForLoad(load: Load): PayloadObjectSelection | undefined {
  const value = load.parameters.payloadObject;
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.label !== "string" || !isVector3(value.center)) return undefined;
  if (value.id.length < 1 || value.id.length > 128 || value.label.length < 1 || value.label.length > 128) return undefined;
  return {
    id: value.id,
    label: value.label,
    center: value.center,
    ...(positiveNumber(value.volumeM3) ? { volumeM3: value.volumeM3 } : {}),
    ...(isVolumeSource(value.volumeSource) ? { volumeSource: value.volumeSource } : {}),
    ...(isVolumeStatus(value.volumeStatus) ? { volumeStatus: value.volumeStatus } : {})
  };
}

export function loadMarkerFromLoad(load: Load, study: Study, stackIndex: number, preview = false, displayModel?: DisplayModel): ViewerLoadMarker | null {
  const selection = study.namedSelections.find((item) => item.id === load.selectionRef);
  const faceId = selection?.geometryRefs[0]?.entityId;
  if (!faceId) return null;
  const face = LOAD_DEFINITIONS[load.type].acrossCylinder ? undefined : displayModel?.faces.find((candidate) => candidate.id === faceId);
  // Only an older load without any direction points down. One that is being typed and cannot be read, or is 0, 0, 0, has no arrow.
  const direction = load.parameters.direction ?? ([0, 0, -1] as LoadDirection);
  if (!isDirection(direction) || (load.parameters.directionMode === TYPED_DIRECTION_MODE && Math.hypot(...direction) === 0)) return null;
  const payloadObject = payloadObjectForLoad(load);
  return {
    id: load.id,
    faceId,
    point: load.type === "remote_force" && isVector3(load.parameters.remotePoint)
      ? load.parameters.remotePoint
      : applicationPointForLoad(load) ?? (load.type === "gravity" ? payloadObject?.center : undefined),
    payloadObject,
    type: load.type,
    ...(typeof load.parameters.value === "number" ? { value: load.parameters.value } : {}),
    units: String(load.parameters.units ?? unitsForLoadType(load.type)),
    direction,
    directionLabel: storedDirectionText(load, displayModel, face),
    ...(typeof load.parameters.sourceStudyId === "string" ? { fromStudy: true } : {}),
    labelIndex: stackIndex,
    stackIndex,
    ...(typeof load.parameters.label === "string" && load.parameters.label.trim() ? { label: load.parameters.label.trim() } : {}),
    ...(preview ? { preview: true } : {})
  };
}

export function createViewerLoadMarkers({ study, loadPreviews = [], draftLoadPreview, displayModel }: { study: Study | null; loadPreviews?: Load[]; draftLoadPreview?: DraftLoadPreview; displayModel?: DisplayModel }): ViewerLoadMarker[] {
  if (!study) return [];
  const previewsById = new Map(loadPreviews.map((load) => [load.id, load]));
  const faceCounts = new Map<string, number>();
  let labelIndex = 0;
  const markers = study.loads.flatMap((load) => {
    const marker = loadMarkerFromLoad(previewsById.get(load.id) ?? load, study, 0, false, displayModel);
    if (!marker) return [];
    const stackIndex = faceCounts.get(marker.faceId) ?? 0;
    faceCounts.set(marker.faceId, stackIndex + 1);
    return [{ ...marker, labelIndex: labelIndex++, stackIndex, ...(previewsById.has(load.id) && { edited: true }) }];
  });
  const draftMarker = markerFromDraftLoadPreview(draftLoadPreview, study, faceCounts, labelIndex, displayModel);
  return draftMarker ? [...markers, draftMarker] : markers;
}

function markerFromDraftLoadPreview(
  draftLoadPreview: DraftLoadPreview | undefined,
  study: Study,
  faceCounts: Map<string, number>,
  labelIndex: number,
  displayModel?: DisplayModel
): ViewerLoadMarker | null {
  if (!draftLoadPreview?.selection) return null;
  const draftStudy = study.namedSelections.some((selection) => selection.id === draftLoadPreview.selection?.id)
    ? study
    : { ...study, namedSelections: [...study.namedSelections, draftLoadPreview.selection as Study["namedSelections"][number]] };
  const marker = loadMarkerFromLoad(draftLoadPreview.load, draftStudy, 0, true, displayModel);
  if (!marker) return null;
  const stackIndex = faceCounts.get(marker.faceId) ?? 0;
  faceCounts.set(marker.faceId, stackIndex + 1);
  return { ...marker, labelIndex, stackIndex, preview: true };
}

export function loadMarkerOrdinalLabel(marker: ViewerLoadMarker) {
  // A label stored at creation never renumbers (2026-09 review F2, stable ids);
  // legacy loads without one fall back to their position.
  return marker.label ?? `L${marker.labelIndex + 1}`;
}

function loadMarkerText(marker: ViewerLoadMarker) {
  const { controls, label: kindLabel } = LOAD_DEFINITIONS[marker.type];
  if (marker.fromStudy) return withFactor(`${kindLabel} from a thermal study`, marker.factor);
  if (marker.value === undefined) return `${kindLabel}, no size yet`;
  const size = `${formatLoadMarkerValue(marker.value)} ${marker.units}`;
  // On a result the arrow says the rest, and the label leaves the part in sight. The arrow of a
  // load with a negative factor is turned round, and a minus here would turn it back.
  if (marker.factor !== undefined) return marker.factor < 0 && hasArrow(marker) ? `${withFactor(size, -marker.factor)}, reversed` : withFactor(size, marker.factor);
  if (!controls.includes("direction")) return `${kindLabel} ${size}`;
  const kind = marker.type === "pressure" || marker.type === "surface_traction" ? "P" : "F";
  return `${kind} ${size} ${markerDirectionText(marker.directionLabel)}`;
}

function withFactor(text: string, factor = 1) {
  return factor === 1 ? text : `${text} × ${factor.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
}

/**
 * Scene wording for a stored direction. Display only: directionLabel keeps the stored
 * value. "Normal" is the face's outward normal, so "Opposite normal" pushes into it.
 */
function markerDirectionText(direction: string) {
  if (direction === "Opposite normal") return "into face";
  if (direction === "Normal") return "out of face";
  return direction;
}

function hasArrow({ type }: ViewerLoadMarker) {
  return type !== "gravity" && type !== "temperature";
}

export function loadMarkerViewportPresentation(marker: ViewerLoadMarker) {
  const payload = marker.type === "gravity";
  return {
    name: loadMarkerOrdinalLabel(marker),
    text: payload && marker.factor === undefined ? marker.payloadObject?.label?.trim() : loadMarkerText(marker),
    showArrow: hasArrow(marker),
    showRing: payload
  };
}

function formatLoadMarkerValue(value: number) {
  if (!Number.isFinite(value)) {
    return "--";
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: Math.abs(value) < 10 ? 3 : 1 });
}

function vectorsPointTheSameWay(left: THREE.Vector3, right: THREE.Vector3) {
  if (left.lengthSq() === 0 || right.lengthSq() === 0) return false;
  return left.clone().normalize().dot(right.clone().normalize()) > 1 - 1e-6;
}

function viewerDirectionToModelSpace(direction: THREE.Vector3, displayModel?: DisplayModel): THREE.Vector3 {
  return displayModel ? importedViewerDirectionToModelSpace(direction, displayModel) : direction;
}

function modelDirectionToViewerSpace(direction: THREE.Vector3, displayModel?: DisplayModel): THREE.Vector3 {
  return displayModel ? importedModelDirectionToViewerSpace(direction, displayModel) : direction;
}

function isDirection(value: unknown): value is LoadDirection {
  return isVector3(value);
}

function vectorToLoadDirection(vector: THREE.Vector3): LoadDirection {
  // The square of a very large or very small component is out of range.
  const largest = Math.max(Math.abs(vector.x), Math.abs(vector.y), Math.abs(vector.z));
  const normalized = largest > 0 ? new THREE.Vector3(vector.x / largest, vector.y / largest, vector.z / largest).normalize() : vector;
  return [
    normalizedAxisValue(normalized.x),
    normalizedAxisValue(normalized.y),
    normalizedAxisValue(normalized.z)
  ];
}

function normalizedAxisValue(value: number) {
  if (Math.abs(value) < 1e-10) return 0;
  if (Math.abs(value - 1) < 1e-10) return 1;
  if (Math.abs(value + 1) < 1e-10) return -1;
  return value;
}

function isVector3(value: unknown): value is LoadApplicationPoint {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isVolumeSource(value: unknown): value is NonNullable<PayloadObjectSelection["volumeSource"]> {
  return value === "mesh" || value === "step" || value === "bounds-fallback" || value === "manual";
}

function isVolumeStatus(value: unknown): value is NonNullable<PayloadObjectSelection["volumeStatus"]> {
  return value === "available" || value === "estimated" || value === "unknown";
}
