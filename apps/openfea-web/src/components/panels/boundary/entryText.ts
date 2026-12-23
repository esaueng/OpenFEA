/* What the list, the form and the box at the arrow say of a support or load. */
import { payloadMaterialForId } from "@openfea/materials";
import type { Constraint, DisplayFace, DisplayModel, Load, Study } from "@openfea/schema";
import { boundaryDefinition, CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, loadColumns, missingQuantity, selectionRefsFor } from "@openfea/study-core";
import { displayUnit, toDisplayUnit } from "@openfea/units";
import { otherFacesOfCylinder } from "../../../bearingFaces";
import { facesAreaMm2, loadEffect, pressureActionOnFaces, pressureDirectionText, pressureForce, supportEffect } from "../../../boundaryEffects";
import { loadDirectionDescription, loadPlaceProblem } from "../../../loadDirection";
import { equivalentForceForLoad, payloadObjectForLoad, STANDARD_GRAVITY } from "../../../loadPreview";
import { sampleSolidVolumeMm3 } from "../../../modelPanelState";
import { isManagedNamedSelection } from "../../../namedSelections";
import { entryName, sameLoadAs, storedQuantity, type Entry, type EntryRef } from "../../../state/entryCommands";
import { OPPOSING_FACE_TASK } from "../../../state/gaps";
import { isOnePlainCase, loadTableRules } from "../../../state/loadTable";
import { inStoredUnit } from "../../../state/outline";
import { stepFaceLabelForUnits } from "../../../stepFaceLabels";
import { displayFacesForEntry, supportDescriptionInGlobalAxes } from "../../../supportDescriptions";
import { formatDisplayNumber, formatMass, temperatureForUnits, type UnitSystem } from "../../../unitDisplay";
import { formatEquivalentForce } from "../PanelChrome";

export interface EntryContext { study: Study; displayModel: DisplayModel; unitSystem: UnitSystem }

export function faceText(face: Pick<DisplayFace, "label" | "area">, unitSystem: UnitSystem): string {
  return stepFaceLabelForUnits(face.label, face.area, unitSystem);
}

/** The names the user gave that an entry acts on. */
export function usedNames(study: Study, entry: Entry): string[] {
  return selectionRefsFor(entry).flatMap((ref) => {
    const selection = study.namedSelections.find(({ id }) => id === ref);
    return selection && isManagedNamedSelection(selection) ? [selection.name] : [];
  });
}

/** The entry with a number that is only typed so far. NaN stands for text that cannot be read. */
export function withTyped<Item extends Entry>(entry: Item, key: string, typed: number | undefined): Item {
  const { storedUnits } = boundaryDefinition(entry.type);
  return { ...entry, parameters: { ...entry.parameters, [key]: Number.isNaN(typed) ? undefined : typed, ...(storedUnits ? { units: storedUnits } : {}) } };
}

/** What a force weighs. */
export function forceAsWeight(load: Load, unitSystem: UnitSystem): string | null {
  const value = storedQuantity(load, "value");
  return LOAD_DEFINITIONS[load.type].quantities[0]?.kind === "force" && value !== undefined && value > 0 ? `about ${formatMass(value / STANDARD_GRAVITY, "kg", unitSystem)}` : null;
}

/** What the size means, short enough to stand beside it at the arrow. */
export function sizeMeaning(load: Load, { study, displayModel, unitSystem }: EntryContext): string | null {
  const value = storedQuantity(load, "value");
  if (value === undefined || value <= 0 || LOAD_DEFINITIONS[load.type].quantities[0]?.kind !== "pressure") return forceAsWeight(load, unitSystem);
  const force = pressureForce(load, value, displayFacesForEntry(study, displayModel, load));
  return force && `${force.kind === "net" ? "net force" : "adds up to"} ${formatDisplayNumber(toDisplayUnit(force.newtons, "force", unitSystem))} ${displayUnit("force", unitSystem).symbol}`;
}

/** What the solver does with an entry, in one line, when it can be known. */
export function entryEffect({ kind }: Pick<EntryRef, "kind">, entry: Entry, { study, displayModel, unitSystem }: EntryContext): string | null {
  const faces = displayFacesForEntry(study, displayModel, entry);
  return kind === "support"
    ? supportEffect(entry as Constraint, faces, displayModel, unitSystem)
    : loadEffect(entry as Load, faces, unitSystem, sampleSolidVolumeMm3(displayModel.coreCloudGeometry), displayModel.faces);
}

/** Why the effect of an entry that has its numbers is not known. */
export function unknownEffect(entry: Entry, { study, displayModel }: EntryContext): string | null {
  if (missingQuantity(entry) || facesAreaMm2(displayFacesForEntry(study, displayModel, entry)) !== undefined) return null;
  const unknown = { force: "average pressure", bearing_load: "highest pressure", pressure: "total force", surface_traction: "total force", heat_flux: "total heat", elastic_support: "total stiffness", convection: "heat loss" }[entry.type as string];
  return unknown ? `This model does not give the face area, so the ${unknown} is not shown.` : null;
}

/** What is not right about where a load acts, though it can be stored so. */
export function loadWarnings(load: Load, { study, displayModel }: EntryContext): string[] {
  const twin = sameLoadAs(study, load);
  const place = loadPlaceProblem(load, study, displayModel);
  const fixed = LOAD_DEFINITIONS[load.type].alongFaceNormal && pressureActionOnFaces(load, displayFacesForEntry(study, displayModel, load)).kind === "traction";
  return [
    ...(fixed ? [`This pressure acts ${pressureDirectionText(load, displayFacesForEntry(study, displayModel, load), displayModel)}, which is not square to its face, so the solver applies it as a traction. Choose a side to make it act square to the face.`] : []),
    ...(place ? [place] : []),
    ...(load.type === "bolt_preload" && !load.parameters.secondarySelectionRef ? [`${OPPOSING_FACE_TASK}.`] : []),
    ...(twin ? [`${entryName(study, { kind: "load", id: twin.id })} is the same load on the same ${displayFacesForEntry(study, displayModel, load).length > 1 ? "faces" : "face"}. Both count.`] : [])
  ];
}

/** The faces that complete the hole or pin of a bearing load. */
export function restOfHole(load: Load, { study, displayModel }: EntryContext): DisplayFace[] {
  return LOAD_DEFINITIONS[load.type].acrossCylinder ? otherFacesOfCylinder(displayFacesForEntry(study, displayModel, load), displayModel.faces) : [];
}

/** The two lines of an entry in its list. */
export function entryLines({ kind }: Pick<EntryRef, "kind">, entry: Entry, context: EntryContext): { title: string; detail: string } {
  const { study, displayModel, unitSystem } = context;
  const faces = displayFacesForEntry(study, displayModel, entry);
  const [name] = usedNames(study, entry);
  const [first, ...others] = faces;
  const where = name ? `${name} (${faces.length} ${faces.length === 1 ? "face" : "faces"})` : first ? `${faceText(first, unitSystem)}${others.length ? ` +${others.length} ${others.length === 1 ? "face" : "faces"}` : ""}` : "";
  const waits = missingQuantity(entry) !== undefined;
  if (kind === "support") return { title: waits ? entryTitle(entry.type) : supportDescriptionInGlobalAxes(entry as Constraint, faces, displayModel, unitSystem), detail: where };
  const load = entry as Load;
  const { alongFaceNormal, acrossCylinder, controls, describe, selection } = LOAD_DEFINITIONS[load.type];
  const payload = payloadObjectForLoad(load);
  return {
    title: waits ? entryTitle(load.type) : describe(inStoredUnit(load), { unitSystem, formatNumber: formatDisplayNumber }),
    detail: [
      payload ? payload.label : selection === "body" ? "Whole part" : where,
      ...(payload && typeof load.parameters.payloadMaterialId === "string" ? [payloadMaterialForId(load.parameters.payloadMaterialId).name] : []),
      ...(controls.includes("remote_point") ? ["via remote point"] : []),
      ...(alongFaceNormal ? [pressureDirectionText(load, faces, displayModel)] : controls.includes("direction") ? [loadDirectionDescription(load, displayModel, acrossCylinder ? undefined : first)] : []),
      ...(payload && !waits ? [`${formatEquivalentForce(equivalentForceForLoad(load), unitSystem)} weight`] : [])
    ].filter(Boolean).join(" · ")
  };
}

/** What a factor makes of a temperature, which is not the factor times its number: 140 °C for × 2 of 80 °C over 20 °C. Null for other loads. */
export function temperatureTimes({ type, parameters }: Load, factor: number, unitSystem: UnitSystem): string | null {
  if (type !== "temperature" || factor === 0 || factor === 1) return null;
  const reference = Number(parameters.referenceTemperature);
  const text = (celsius: number) => {
    const { value, units } = temperatureForUnits(celsius, "°C", unitSystem);
    return `${formatDisplayNumber(value)} ${units}`;
  };
  const times = `${formatDisplayNumber(factor)} times the difference from ${text(reference)}`;
  return typeof parameters.sourceStudyId === "string" || typeof parameters.value !== "number" ? times : `${text(reference + factor * (parameters.value - reference))}, ${times}`;
}

/** The load cases a load is in, such as "Pull, Wind (× 1.5)". Empty while there is nothing to say of load cases. */
export function casesText(study: Study, load: Load, unitSystem: UnitSystem): string {
  if (!loadTableRules(study).hasColumns || isOnePlainCase(study)) return "";
  const cases = loadColumns(study).flatMap(({ name, factors }) => {
    const factor = factors.get(load.id);
    if (factor === undefined) return [];
    const temperature = temperatureTimes(load, factor, unitSystem);
    return [factor === 1 ? name : `${name} (× ${formatDisplayNumber(factor)}${temperature ? `: ${temperature}` : ""})`];
  });
  return cases.join(", ") || "In no load case, so no run solves it";
}

export function entryTitle(type: Entry["type"]): string {
  return type in LOAD_DEFINITIONS ? LOAD_DEFINITIONS[type as Load["type"]].label : CONSTRAINT_DEFINITIONS[type as Constraint["type"]].label;
}
