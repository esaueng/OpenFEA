import { massKgForPayloadMaterial } from "@openfea/materials";
import type { Constraint, DisplayFace, DisplayModel, Load, LoadCase, Study, SupportComponent, SupportedConstraintType, SupportedLoadType } from "@openfea/schema";
import { boundaryDefinition, createLoad, LOAD_DEFINITIONS, missingQuantity, STUDY_TYPES, type QuantityInput } from "@openfea/study-core";
import { toDisplayUnit, displayUnit } from "@openfea/units";
import { bearingAxis, bearingProblem } from "../bearingFaces";
import { directionPhrase, directionProblem, loadDirectionOnFaces } from "../loadDirection";
import { AXIS_DIRECTION_VECTORS, directionForLoadType, directionParametersFor, directionVectorFor, loadMagnitudeError, payloadObjectForLoad, type LoadApplicationPoint, type LoadDirectionChoice, type LoadDirectionLabel, type PayloadObjectSelection } from "../loadPreview";
import { faceSelectionForFace, isManagedNamedSelection, namedSelectionAssignmentTarget, selectionFaceIds } from "../namedSelections";
import { displayFacesForEntry, facesInGlobalAxes, fixedSupportParameters, symmetryCheckForFaces } from "../supportDescriptions";
import { newSupport, supportOnFaces } from "../supportEntries";
import { loadDisplayLabels, nextLoadLabel, supportDisplayLabels } from "../supportLabels";
import { formatDisplayNumber, storedLoadValue, type UnitSystem } from "../unitDisplay";
import type { EntryKind } from "./outline";
import { additionalSelectionRefs, facesThatStay, patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

/** A support or a load. One is made and changed like the other. */
export type Entry = Constraint | Load;
export type EntryType = SupportedConstraintType | SupportedLoadType;
export interface EntryRef { kind: EntryKind; id: string }

/** A changed study, why it cannot be changed, or null when nothing changes. */
type Edit = StudyEdit | { rejected: string } | null;

export const DEFAULT_PAYLOAD_MATERIAL = "payload-steel";

/** The section where the entries of a kind are. */
export const STEP_OF = { support: "supports", load: "loads" } as const;

export function kindOfType(type: EntryType): EntryKind {
  return type in LOAD_DEFINITIONS ? "load" : "support";
}

export function entryOf(study: Study, { kind, id }: EntryRef): Entry | undefined {
  return (kind === "support" ? study.constraints : study.loads).find((entry) => entry.id === id);
}

/** L1 or FS 1, as it is written beside its arrow or symbol. */
export function entryName(study: Study, { kind, id }: EntryRef): string {
  return (kind === "support" ? supportDisplayLabels(study.constraints) : loadDisplayLabels(study.loads)).get(id) ?? id;
}

/** One of its numbers in the unit it is stored in today; older files hold loads in several. */
export function storedQuantity({ parameters }: Pick<Entry, "parameters">, key: string): number | undefined {
  const value = parameters[key];
  if (typeof value !== "number") return undefined;
  return key === "value" ? storedLoadValue(value, parameters.units) : value;
}

/** The number of an entry that is typed at its arrow: the first that it has none for. A body has no arrow, and the mass of a carried object may come from its material. */
export function quantityAtArrow(entry: Entry): QuantityInput | undefined {
  const { quantities, selection } = boundaryDefinition(entry.type);
  return selection === "body" || weighsItsMaterial(entry) ? undefined : missingQuantity(entry) ?? quantities[0];
}

/** The volume of a carried object. Some files hold it only with the object. */
export function payloadVolumeM3(load: Pick<Load, "parameters">): number | undefined {
  const { payloadVolumeM3: stored } = load.parameters;
  return typeof stored === "number" ? stored : payloadObjectForLoad(load as Load)?.volumeM3;
}

/** Whether a carried object gets its mass from its volume and material, which it does until someone types one. */
export function weighsItsMaterial(entry: Entry): boolean {
  return entry.type === "gravity" && Boolean(payloadVolumeM3(entry)) && entry.parameters.payloadMassMode !== "manual";
}

/** What is picked in the view when an entry is made. */
export interface EntryPlace {
  /** The one that was clicked first leads. */
  faces: readonly DisplayFace[];
  /** The name whose faces these are. */
  namedSelectionId: string | null;
  point: LoadApplicationPoint | null;
  payloadObject: PayloadObjectSelection | null;
}

/** Adds a support or load that has everything but the numbers only the user knows. `opens` names the one that waits there for its number already. */
export function addEntryToStudy(study: Study, type: EntryType, place: EntryPlace, displayModel: DisplayModel): (StudyEdit & { id: string }) | { opens: string } | { rejected: string } {
  const kind = kindOfType(type);
  const { controls, multiFace, noun, selection } = boundaryDefinition(type);
  const { payloadObject } = place;
  const faces = selection === "body" ? [] : type === "gravity" ? [place.faces[0] ?? faceForPayloadObject(payloadObject!)] : multiFace ? place.faces : place.faces.slice(0, 1);
  const targetCase = "loadCases" in study ? study.loadCases?.find(({ enabled, loadIds }) => enabled && !loadIds.length) ?? study.loadCases?.[0] : undefined;
  // Its size, or for a carried object its weight, would count twice.
  const there = (kind === "support" ? study.constraints : study.loads).find((entry) => entry.type === type && (type === "gravity"
    ? payloadObjectForLoad(entry as Load)?.id === payloadObject?.id && (!targetCase || targetCase.loadIds.includes(entry.id))
    : missingQuantity(entry) && sameFaces(facesOf(study, entry), faces)));
  if (there) return { opens: there.id };
  const body = selection === "body" ? study.namedSelections.find(({ entityType }) => entityType === "body") : undefined;
  if (selection === "body" && !body) return { rejected: `This part has no body for ${noun}.` };
  const faceIds = faces.map(({ id }) => id);
  const component = controls.includes("displacement_component") ? (["z", "x", "y"] as const).find((axis) => !supportOnFaces(study, faceIds, { type: "prescribed_displacement", component: axis })) ?? "z" : undefined;
  const problem = placeProblem(study, { type, parameters: { component } }, faces, displayModel);
  if (problem) return { rejected: problem };

  const opposing = controls.includes("opposing_face") ? place.faces[1] : undefined;
  const placed = [...faces, ...(opposing ? [opposing] : [])].reduce((next, face) => patchedStudy(next, { namedSelections: selectionPatchForFace(next, face).namedSelections }), study);
  const [firstRef = "", ...otherRefs] = body ? [body.id] : faceIds.map((id) => faceSelectionForFace(placed, id)!.id);
  const target = multiFace ? namedSelectionAssignmentTarget(placed, place.namedSelectionId, firstRef, otherRefs) : { selectionRef: firstRef, selectionRefs: [] };
  const named = target.selectionRef !== firstRef;
  const { selectionRef = firstRef } = target;
  const selectionRefs = additionalSelectionRefs(selectionRef, target.selectionRefs);
  const withFaces = named ? study : placed;
  if (kind === "support") {
    const { constraint, message } = newSupport(study.constraints, { type: type as SupportedConstraintType, ...(component ? { component } : {}) }, selectionRef, selectionRefs);
    return { study: patchedStudy(withFaces, { constraints: [...study.constraints, constraint] }), message, id: constraint.id };
  }
  const loadType = type as SupportedLoadType;
  // No axis asks for a face.
  const face = faces[0] ?? displayModel.faces[0]!;
  const point = payloadObject && type === "gravity" ? payloadObject.center : body ? null : place.point;
  const label = nextLoadLabel(study.loads);
  const load = createLoad(loadType, {
    id: `load-${crypto.randomUUID()}`,
    selectionRef,
    selectionRefs,
    label,
    parameters: {
      ...(controls.includes("direction") ? directionParametersFor(startDirection(loadType, faces, displayModel), face, displayModel) : {}),
      ...(point ? { applicationPoint: point } : {}),
      ...(type === "gravity" ? { payloadObject, ...payloadMass(DEFAULT_PAYLOAD_MATERIAL, payloadObject?.volumeM3) } : {}),
      ...(controls.includes("remote_point") ? { remotePoint: point ?? face.center } : {}),
      ...(opposing ? { secondarySelectionRef: faceSelectionForFace(placed, opposing.id)!.id } : {})
    }
  });
  return {
    study: patchedStudy(withFaces, {
      loads: [...study.loads, load],
      // A load goes to a case that waits for its first one.
      ...loadCasesPatch(study, (loadCases) => loadCases.map((loadCase) => (loadCase === (targetCase ?? loadCases[0]) ? { ...loadCase, loadIds: [...loadCase.loadIds, load.id] } : loadCase)))
    }),
    message: `${label} ${noun} added${faces.length > 1 ? ` on ${faces.length} faces` : ""}.`,
    id: load.id
  };
}

/** Down, unless that points away from the side of the hole or pin that was picked. */
function startDirection(type: SupportedLoadType, faces: readonly DisplayFace[], displayModel: DisplayModel): LoadDirectionChoice {
  const down = directionForLoadType(type, "-Z", faces[0], displayModel);
  if (!LOAD_DEFINITIONS[type].acrossCylinder) return down;
  const axes = [down, ...Object.keys(AXIS_DIRECTION_VECTORS) as LoadDirectionLabel[]];
  return axes.find((axis) => !bearingProblem(faces, directionVectorFor(axis, faces[0]!, displayModel), displayModel.faces)) ?? down;
}

/** A carried object weighs its volume times the density of its material. Without a volume its mass has to be typed. */
function payloadMass(payloadMaterialId: string, payloadVolumeM3: number | undefined): Record<string, unknown> {
  return payloadVolumeM3
    ? { payloadMaterialId, payloadVolumeM3, payloadMassMode: "material", value: massKgForPayloadMaterial(payloadMaterialId, payloadVolumeM3) }
    : { payloadMaterialId, payloadMassMode: "manual" };
}

/** Why a support or load cannot act on these faces, or null. */
export function placeProblem(study: Study, { type, parameters }: { type: Entry["type"]; parameters: Record<string, unknown> }, faces: readonly DisplayFace[], displayModel: DisplayModel, exceptId?: string): string | null {
  if (type in LOAD_DEFINITIONS) return LOAD_DEFINITIONS[type as Load["type"]].acrossCylinder && bearingAxis(faces) === null ? bearingProblem(faces, undefined) : null;
  const holder = supportOnFaces(study, faces.map(({ id }) => id), { ...parameters, type: type as SupportedConstraintType }, exceptId);
  if (holder) return `${entryName(study, { kind: "support", id: holder.id })} already acts here. Click it to change it.`;
  const symmetry = type === "symmetry" ? symmetryCheckForFaces(facesInGlobalAxes(faces, displayModel)) : undefined;
  return symmetry && !symmetry.ok ? symmetry.message : null;
}

/** Why the entry cannot have this number, or null. A number it still lacks is no fault of this one. */
export function quantityProblem(entry: Pick<Entry, "type" | "parameters">, name: string, key: string, stored: number): string | null {
  const definition = boundaryDefinition(entry.type);
  const magnitude = key === "value" && entry.type in LOAD_DEFINITIONS ? loadMagnitudeError(stored, entry.type as Load["type"]) : null;
  if (magnitude) return magnitude;
  const issuesOf = (parameters: Record<string, unknown>) => (definition.parameters?.safeParse(parameters).error?.issues ?? []).map(({ path }) => String(path[0])).filter((path) => parameters[path] !== undefined);
  const before = issuesOf(entry.parameters);
  const found = issuesOf({ ...entry.parameters, [key]: stored }).find((path) => path === key || !before.includes(path));
  return found ? definition.problems[found]?.message(name) ?? `${name} cannot have this value.` : null;
}

export function setEntryQuantity(study: Study, ref: EntryRef, key: string, stored: number, unitSystem: UnitSystem): Edit {
  const entry = entryOf(study, ref);
  const definition = entry && boundaryDefinition(entry.type);
  const quantity = definition?.quantities.find((candidate) => candidate.key === key);
  if (!entry || !quantity || storedQuantity(entry, key) === stored) return null;
  const name = entryName(study, ref);
  const problem = quantityProblem(entry, name, key, stored);
  if (problem) return { rejected: problem };
  const shown = `${formatDisplayNumber(toDisplayUnit(stored, quantity.kind, unitSystem))} ${displayUnit(quantity.kind, unitSystem).symbol}`;
  return editedEntry(study, ref, entry, { [key]: stored, ...(definition?.storedUnits ? { units: definition.storedUnits } : {}) }, `${name} ${quantity.label.toLowerCase()} set to ${shown}.`);
}

/** The mass of a carried object follows from its material, or is typed. */
export function setPayloadMass(study: Study, ref: EntryRef, payloadMaterialId: string, payloadMassMode: "material" | "manual"): Edit {
  const load = entryOf(study, ref) as Load | undefined;
  if (!load) return null;
  if (payloadMassMode === "manual") return setEntryParameters(study, ref, { payloadMaterialId, payloadMassMode }, "has a typed mass");
  const volume = payloadVolumeM3(load);
  return volume ? setEntryParameters(study, ref, { payloadMaterialId, payloadMassMode, value: massKgForPayloadMaterial(payloadMaterialId, volume) }, "weighs what its material does") : null;
}

/** Changes what an entry holds besides its numbers. Undefined takes a parameter away. */
export function setEntryParameters(study: Study, ref: EntryRef, patch: Record<string, unknown>, what: string): Edit {
  const entry = entryOf(study, ref);
  return entry ? editedEntry(study, ref, entry, patch, `${entryName(study, ref)} ${what}.`) : null;
}

export function setHeldComponents(study: Study, ref: EntryRef, components: readonly SupportComponent[], shown: string): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const { components: held } = fixedSupportParameters(entry.parameters, components);
  return editedEntry(study, ref, entry, { components: held }, `${entryName(study, ref)} holds ${shown}.`);
}

export function setDisplacementComponent(study: Study, ref: EntryRef, component: SupportComponent, displayModel: DisplayModel): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const problem = placeProblem(study, { type: entry.type, parameters: { component } }, displayFacesForEntry(study, displayModel, entry), displayModel, entry.id);
  return problem ? { rejected: problem } : editedEntry(study, ref, entry, { component }, `${entryName(study, ref)} acts along ${component.toUpperCase()}.`);
}

export function setLoadDirection(study: Study, ref: EntryRef, choice: LoadDirectionChoice, displayModel: DisplayModel): Edit {
  const load = entryOf(study, ref) as Load | undefined;
  if (!load) return null;
  const face = displayFacesForEntry(study, displayModel, load)[0] ?? displayModel.faces[0]!;
  const problem = directionProblem(load.type, choice, face);
  return problem ? { rejected: problem } : editedEntry(study, ref, load, directionParametersFor(choice, face, displayModel), `${entryName(study, ref)} acts ${directionPhrase(choice)}.`);
}

/** Puts an entry on another face, which takes the place of its first one. */
export function moveEntryToFace(study: Study, ref: EntryRef, face: DisplayFace, displayModel: DisplayModel): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const { selection, namedSelections } = selectionPatchForFace(study, face);
  // A bearing load cannot act on two holes, so the faces of the first one stay behind.
  const others = boundaryDefinition(entry.type).acrossCylinder ? [] : entry.selectionRefs ?? [];
  const stays = facesThatStay(entry);
  return onSelections(patchedStudy(study, { namedSelections }), ref, entry, [selection.id, ...others], displayModel, `${entryName(study, ref)} moved to ${face.label}${stays ? `; ${stays}` : ""}.`);
}

/** Adds faces to an entry. */
export function addFacesToEntry(study: Study, ref: EntryRef, faces: readonly DisplayFace[], displayModel: DisplayModel): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const placed = faces.reduce((next, face) => patchedStudy(next, { namedSelections: selectionPatchForFace(next, face).namedSelections }), study);
  const refs = faces.map(({ id }) => faceSelectionForFace(placed, id)!.id);
  const added = faces.length === 1 ? faces[0]!.label : `${faces.length} faces`;
  return onSelections(placed, ref, entry, [entry.selectionRef, ...(entry.selectionRefs ?? []), ...refs], displayModel, `${added} added to ${entryName(study, ref)}.`);
}

/** Takes a face off an entry. One that has it from a name goes on with the others by themselves. */
function takeFaceOff(study: Study, ref: EntryRef, entry: Entry, face: DisplayFace, displayModel: DisplayModel): Edit {
  const name = entryName(study, ref);
  let usedName = "";
  let next = study;
  const refs = [entry.selectionRef, ...(entry.selectionRefs ?? [])].flatMap((selectionRef) => {
    const faceIds = selectionFaceIds(study, selectionRef);
    if (!faceIds.includes(face.id)) return [selectionRef];
    const selection = study.namedSelections.find(({ id }) => id === selectionRef);
    if (isManagedNamedSelection(selection)) usedName = ` ${name} no longer uses the name ${selection?.name}.`;
    return faceIds.filter((id) => id !== face.id).flatMap((id) => {
      const other = displayModel.faces.find((candidate) => candidate.id === id);
      if (!other) return [];
      const placed = selectionPatchForFace(next, other);
      next = patchedStudy(next, { namedSelections: placed.namedSelections });
      return [placed.selection.id];
    });
  });
  if (!refs.length) return { rejected: `${name} needs at least one face. Remove ${name}, or click another face to move it there.` };
  return onSelections(next, ref, entry, refs, displayModel, `${face.label} taken off ${name}.${usedName}`);
}

/** Adds a face to an entry, or takes it off again. For a bolt preload it becomes the face that is pulled against. */
export function toggleEntryFace(study: Study, ref: EntryRef, face: DisplayFace, displayModel: DisplayModel): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const { controls, multiFace } = boundaryDefinition(entry.type);
  const faces = displayFacesForEntry(study, displayModel, entry);
  const name = entryName(study, ref);
  if (controls.includes("opposing_face")) return setOpposingFace(study, ref, face);
  if (!multiFace) return { rejected: faces.length && entry.type !== "gravity" ? `${name} acts on one face. Click a face to move it there.` : `${name} acts on a whole body, not on a face.` };
  return faces.some(({ id }) => id === face.id) ? takeFaceOff(study, ref, entry, face, displayModel) : addFacesToEntry(study, ref, [face], displayModel);
}

export function setOpposingFace(study: Study, ref: EntryRef, face: DisplayFace): Edit {
  const entry = entryOf(study, ref);
  if (!entry) return null;
  const name = entryName(study, ref);
  if (facesOf(study, entry).includes(face.id)) return { rejected: `${name} already acts on ${face.label}. The opposing face has to be another one.` };
  const { selection, namedSelections } = selectionPatchForFace(study, face);
  return editedEntry(patchedStudy(study, { namedSelections }), ref, entry, { secondarySelectionRef: selection.id }, `${name} pulls against ${face.label}.`);
}

/** The types an entry can become where it is: same kind of place, and no object to pick first. */
export function entryTypeOptions(study: Study, ref: EntryRef, displayModel: DisplayModel): EntryType[] {
  const entry = entryOf(study, ref);
  if (!entry || entry.type === "unsupported") return [];
  const { constraintTypes, loadTypes } = STUDY_TYPES[study.type];
  const offered: readonly EntryType[] = ref.kind === "support" ? constraintTypes : loadTypes;
  const { selection } = boundaryDefinition(entry.type);
  const faces = displayFacesForEntry(study, displayModel, entry);
  const types = offered.filter((type) => {
    const definition = boundaryDefinition(type);
    return type === entry.type || (definition.selection === selection && !definition.controls.includes("payload_object") && !(definition.acrossCylinder && bearingAxis(faces) === null));
  });
  return types.includes(entry.type) ? types : [entry.type, ...types];
}

/** Makes another type of an entry. Its number stays when it means the same: 500 N is not 500 kPa. */
export function changeEntryType(study: Study, ref: EntryRef, type: EntryType, displayModel: DisplayModel): Edit {
  const entry = entryOf(study, ref);
  if (!entry || entry.type === type) return null;
  const [was, is] = [boundaryDefinition(entry.type), boundaryDefinition(type)];
  const faces = displayFacesForEntry(study, displayModel, entry);
  const face = faces[0] ?? displayModel.faces[0]!;
  const { label, applicationPoint } = entry.parameters;
  const kept = Object.fromEntries(is.quantities.flatMap(({ key, kind }) => {
    const stored = was.quantities.some((quantity) => quantity.key === key && quantity.kind === kind) ? storedQuantity(entry, key) : undefined;
    return stored === undefined ? [] : [[key, stored]];
  }));
  const directed = is.controls.includes("direction");
  const direction = directed ? directionForLoadType(type as SupportedLoadType, loadDirectionOnFaces(entry as Load, study, displayModel).choice ?? "Opposite normal", face, displayModel) : null;
  const parameters = {
    ...(label === undefined ? {} : { label }),
    ...(applicationPoint === undefined ? {} : { applicationPoint }),
    ...is.defaultParameters(),
    ...kept,
    ...(direction ? directionParametersFor(direction, face, displayModel) : {}),
    ...(is.controls.includes("remote_point") ? { remotePoint: applicationPoint ?? face.center } : {})
  };
  const problem = placeProblem(study, { type, parameters }, faces, displayModel, entry.id) ?? (direction && directionProblem(type as SupportedLoadType, direction, face));
  if (problem) return { rejected: problem };
  const changed = { ...entry, type, parameters } as Entry;
  const placed = is.multiFace || !faces.length ? { study, entry: changed } : { study: patchedStudy(study, { namedSelections: selectionPatchForFace(study, face).namedSelections }), entry: withSelections(changed, [selectionPatchForFace(study, face).selection.id]) };
  const missing = missingQuantity(changed);
  const takenOff = is.multiFace ? [] : faces.slice(1);
  const loss = takenOff.length ? ` It acts on one face, so ${takenOff.length === 1 ? `${takenOff[0]!.label} was` : `${takenOff.length} others were`} taken off.` : "";
  return replacedEntry(placed.study, ref, entry, placed.entry, `${entryName(study, ref)} changed to ${is.noun}.${loss}${missing ? ` Type its ${missing.label.toLowerCase()}.` : ""}`);
}

export function removeEntryFromStudy(study: Study, ref: EntryRef): Edit {
  if (!entryOf(study, ref)) return null;
  const message = `${entryName(study, ref)} removed.`;
  if (ref.kind === "support") return { study: patchedStudy(study, { constraints: study.constraints.filter(({ id }) => id !== ref.id) }), message };
  return {
    study: patchedStudy(study, {
      loads: study.loads.filter(({ id }) => id !== ref.id),
      ...loadCasesPatch(study, (loadCases) => loadCases.map((loadCase) => ({ ...loadCase, loadIds: loadCase.loadIds.filter((id) => id !== ref.id) })))
    }),
    message
  };
}

/** A load is in exactly one load case. */
export function moveLoadToCase(study: Study, loadId: string, caseId: string): Edit {
  const target = "loadCases" in study ? study.loadCases?.find(({ id }) => id === caseId) : undefined;
  if (!target || target.loadIds.includes(loadId)) return null;
  return {
    study: patchedStudy(study, loadCasesPatch(study, (loadCases) => loadCases.map((loadCase) => ({ ...loadCase, loadIds: [...loadCase.loadIds.filter((id) => id !== loadId), ...(loadCase === target ? [loadId] : [])] })))),
    message: `${entryName(study, { kind: "load", id: loadId })} moved to ${target.name}.`
  };
}

/** A study with load cases keeps every load in exactly one of them. */
function loadCasesPatch(study: Study, update: (loadCases: LoadCase[]) => LoadCase[]): { loadCases?: LoadCase[] } {
  if (!STUDY_TYPES[study.type].usesLoadCases) return {};
  const loadCases = study.loadCases?.length
    ? study.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
  return { loadCases: update(loadCases) };
}

/** The face that stands for a carried object which was picked as a whole. */
function faceForPayloadObject(payloadObject: PayloadObjectSelection): DisplayFace {
  return {
    id: `payload-face-${payloadObject.id}`,
    label: payloadObject.label,
    color: "#4da3ff",
    center: payloadObject.center,
    normal: [0, 0, 1],
    stressValue: 0
  };
}

function facesOf(study: Study, { selectionRef, selectionRefs = [] }: Entry): string[] {
  return [selectionRef, ...selectionRefs].flatMap((ref) => selectionFaceIds(study, ref));
}

function sameFaces(left: readonly string[], right: readonly DisplayFace[]): boolean {
  const ids = new Set(left);
  return ids.size === right.length && right.every(({ id }) => ids.has(id));
}

/** Another load that puts the same on the same faces in the same case, so that all of it counts twice. */
export function sameLoadAs(study: Study, load: Load): Load | undefined {
  if (missingQuantity(load)) return undefined;
  const caseOf = ({ id }: Load) => ("loadCases" in study ? study.loadCases?.find(({ loadIds }) => loadIds.includes(id)) : undefined);
  const said = (other: Load) => {
    // How the direction was chosen and where the arrow stands change nothing about it.
    const { label: _label, directionMode: _mode, applicationPoint: _point, units: _units, value: _value, ...parameters } = other.parameters;
    return JSON.stringify([other.type, facesOf(study, other).sort(), storedQuantity(other, "value"), Object.entries(parameters).sort(([left], [right]) => left.localeCompare(right))]);
  };
  return study.loads.find((other) => other.id !== load.id && other.type === load.type && caseOf(other) === caseOf(load) && said(other) === said(load));
}

function withSelections({ selectionRefs: _before, ...entry }: Entry, [selectionRef = "", ...others]: readonly string[]): Entry {
  const selectionRefs = additionalSelectionRefs(selectionRef, others);
  return { ...entry, selectionRef, ...(selectionRefs.length ? { selectionRefs } : {}) } as Entry;
}

/** Puts an entry on other selections. Its arrow and a direction that follows the face go with its first face. */
function onSelections(study: Study, ref: EntryRef, entry: Entry, refs: readonly string[], displayModel: DisplayModel, message: string): Edit {
  const placed = withSelections(entry, refs);
  const faces = displayFacesForEntry(study, displayModel, placed);
  const [face] = faces;
  const problem = placeProblem(study, entry, faces, displayModel, entry.id);
  if (problem) return { rejected: problem };
  if (ref.kind === "support" || !face || face.id === displayFacesForEntry(study, displayModel, entry)[0]?.id) return replacedEntry(study, ref, entry, placed, message);
  const load = entry as Load;
  const { controls, acrossCylinder } = LOAD_DEFINITIONS[load.type];
  const { choice, followsFace } = loadDirectionOnFaces(load, study, displayModel);
  const next = choice && (followsFace || acrossCylinder) ? directionForLoadType(load.type, choice, face, displayModel) : choice;
  const turned = controls.includes("direction") && next && (followsFace || next !== choice);
  const turnedProblem = turned && directionProblem(load.type, next, face);
  if (turnedProblem) return { rejected: turnedProblem };
  const parameters = {
    ...placed.parameters,
    ...(load.parameters.applicationPoint === undefined ? {} : { applicationPoint: face.center }),
    ...(turned ? directionParametersFor(next, face, displayModel) : {})
  };
  return replacedEntry(study, ref, entry, { ...placed, parameters }, message);
}

function editedEntry(study: Study, ref: EntryRef, entry: Entry, patch: Record<string, unknown>, message: string): Edit {
  const parameters = Object.fromEntries(Object.entries({ ...entry.parameters, ...patch }).filter(([, value]) => value !== undefined));
  return replacedEntry(study, ref, entry, { ...entry, parameters }, message);
}

/** Null when it is the same entry, so that nothing is outdated by it and undo has no empty step. */
function replacedEntry(study: Study, { kind }: EntryRef, entry: Entry, next: Entry, message: string): Edit {
  if (JSON.stringify(next) === JSON.stringify(entry)) return null;
  const replace = <Item extends Entry>(items: Item[]) => items.map((item) => (item.id === entry.id ? next as Item : item));
  return { study: patchedStudy(study, kind === "support" ? { constraints: replace(study.constraints) } : { loads: replace(study.loads) }), message };
}
