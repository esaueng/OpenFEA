import { bodyLabelForId, manufacturingProcessForId, normalizeManufacturingParameters, resolveMaterial } from "@openfea/materials";
import type { DisplayModel, Load, LoadCase, LoadCombination, Project, RunHistoryRecord, RunSetupItem, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, loadProfileLabel, selectionRefsFor, STUDY_TYPES } from "@openfea/study-core";
import { storedDirectionText, unitsForLoadType } from "./loadPreview";
import { manufacturingSettingsLabel } from "./manufacturingText";
import { geometryInputs, inputsDigest, runInputsSignature, thermalStudiesRead } from "./state/runInputs";
import { displayFacesForEntry, supportDescription } from "./supportDescriptions";
import { storedEntryLabel, supportDisplayLabels } from "./supportLabels";
import { formatDisplayNumber, formatLength, loadValueForUnits, type UnitSystem } from "./unitDisplay";

/** Limits of `RunSetupItemSchema` and of the list in a run record. */
const MAX_TEXT = 300;
const MAX_ITEMS = 200;

interface RunSetupInputs {
  project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">;
  study: Study;
  displayModel: DisplayModel;
}

export type RunSetup = Pick<RunHistoryRecord, "studyId" | "setup" | "setupDigest">;

type SetupText = Pick<RunSetupItem, "key" | "label" | "parts"> & { source: unknown };

/** Setup items in the words of the setup panels, and a digest for the rest. */
export function describeRunSetup(inputs: RunSetupInputs): RunSetup {
  const metric = setupTexts(inputs, "SI");
  const imperial = setupTexts(inputs, "US");
  const items = metric.map(({ source, ...item }, index): RunSetupItem => {
    const parts = item.parts.map(shorten);
    const partsUS = imperial[index]!.parts.map(shorten);
    return {
      key: shorten(item.key),
      label: shorten(item.label),
      parts,
      ...(partsUS.some((part, partIndex) => part !== parts[partIndex]) ? { partsUS } : {}),
      digest: inputsDigest(source)
    };
  });
  return { studyId: inputs.study.id, setup: items.slice(0, MAX_ITEMS), setupDigest: setupDigest(inputs) };
}

/** Everything the solver reads except the finished mesh, which a run may build anew from the same settings. */
function setupDigest({ project, study, displayModel }: RunSetupInputs): string {
  const { meshRef: _meshRef, summary: _summary, ...meshSettings } = study.meshSettings;
  return inputsDigest(runInputsSignature(project, { ...study, meshSettings }, displayModel));
}

function shorten(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function setupTexts(inputs: RunSetupInputs, unitSystem: UnitSystem): SetupText[] {
  return [
    geometryText(inputs, unitSystem),
    ...materialTexts(inputs),
    ...supportTexts(inputs, unitSystem),
    ...(STUDY_TYPES[inputs.study.type].usesLoads ? [...loadTexts(inputs, unitSystem), ...loadCaseTexts(inputs.study)] : []),
    ...connectionTexts(inputs.study),
    ...solverTexts(inputs.study),
    ...meshTexts(inputs, unitSystem)
  ];
}

function geometryText({ project, displayModel }: RunSetupInputs, unitSystem: UnitSystem): SetupText {
  const { dimensions } = displayModel;
  const size = dimensions
    ? [dimensions.x, dimensions.y, dimensions.z].map((value) => formatLength(value, dimensions.units, unitSystem)).join(" × ")
    : "";
  return {
    key: "geometry",
    label: "Geometry",
    parts: [project.geometryFiles.map((file) => file.filename).join(", ") || displayModel.name, size],
    source: geometryInputs(project, displayModel)
  };
}

function materialTexts({ project, study }: RunSetupInputs): SetupText[] {
  const perBody = study.materialAssignments.some((assignment) => assignment.bodyId);
  return study.materialAssignments.map((assignment) => {
    const material = resolveMaterial(assignment.materialId, project.customMaterials);
    const body = assignment.bodyId ? bodyLabelForId(assignment.bodyId) : "other bodies";
    const parameters = normalizeManufacturingParameters(material, assignment.parameters ?? {});
    const process = parameters.manufacturingProcessId ? manufacturingProcessForId(parameters.manufacturingProcessId) : undefined;
    return {
      key: `material:${assignment.bodyId ?? ""}`,
      label: perBody ? `Material of ${body}` : "Material",
      parts: [material.name, process ? `${process.label}, ${manufacturingSettingsLabel(process, parameters)}` : ""],
      source: { material, parameters: assignment.parameters }
    };
  });
}

function supportTexts({ study, displayModel }: RunSetupInputs, unitSystem: UnitSystem): SetupText[] {
  const labels = supportDisplayLabels(study.constraints);
  return study.constraints.map((support) => ({
    key: `support:${support.id}`,
    label: labels.get(support.id) ?? support.id,
    parts: [supportDescription(support, displayFacesForEntry(study, displayModel, support), unitSystem), selectionNames(study, support)],
    source: entrySource(study, support)
  }));
}

function loadTexts(inputs: RunSetupInputs, unitSystem: UnitSystem): SetupText[] {
  const { project, study, displayModel } = inputs;
  const thermalStudies = thermalStudiesRead(project, study);
  return study.loads.map((load, index) => {
    const thermalStudy = thermalStudies.find((candidate) => candidate.id === load.parameters.sourceStudyId);
    const face = LOAD_DEFINITIONS[load.type].acrossCylinder ? undefined : displayFacesForEntry(study, displayModel, load)[0];
    return {
      key: `load:${load.id}`,
      label: storedEntryLabel(load) ?? `L${index + 1}`,
      parts: [
        loadText(load, unitSystem),
        LOAD_DEFINITIONS[load.type].controls.includes("direction") ? directionText(storedDirectionText(load, displayModel, face)) : "",
        thermalStudy ? thermalStudy.name : selectionNames(study, load)
      ],
      source: {
        ...entrySource(study, load),
        ...(thermalStudy ? { thermalStudy: setupDigest({ project, study: thermalStudy, displayModel }) } : {})
      }
    };
  });
}

/** A single magnitude is read in the unit the file stores it in; older files hold several. */
function loadText(load: Load, unitSystem: UnitSystem): string {
  const definition = LOAD_DEFINITIONS[load.type];
  const stored = load.parameters.value;
  if (definition.quantities.length !== 1 || typeof stored !== "number") {
    return definition.describe(load, { unitSystem, formatNumber: formatDisplayNumber });
  }
  const { value, units } = loadValueForUnits(stored, typeof load.parameters.units === "string" ? load.parameters.units : unitsForLoadType(load.type), unitSystem);
  return `${definition.label} ${formatDisplayNumber(value)} ${units}`;
}

function directionText(label: string): string {
  if (label === "Normal") return "out of the face";
  return label === "Opposite normal" ? "into the face" : label;
}

function loadCaseTexts(study: Study): SetupText[] {
  const cases = "loadCases" in study ? study.loadCases ?? [] : [];
  const combinations = "loadCombinations" in study ? study.loadCombinations ?? [] : [];
  const [first] = cases;
  const allLoadsTogether = cases.length === 1 && combinations.length === 0 && first!.enabled && study.loads.every((load) => first!.loadIds.includes(load.id));
  if (allLoadsTogether) return [];
  return [
    ...cases.map((loadCase) => wordsOnly(`case:${loadCase.id}`, `Load case "${loadCase.name}"`, [loadCaseLoads(study, loadCase), loadCase.enabled ? "" : "not solved"])),
    ...combinations.map((combination) => wordsOnly(
      `combination:${combination.id}`,
      `Combination "${combination.name}"`,
      [combinedCases(cases, combination), combination.enabled ? "" : "not solved"]
    ))
  ];
}

/** An entry whose words say all there is to it. Its ids differ from study to study and are no change. */
function wordsOnly(key: string, label: string, parts: string[]): SetupText {
  return { key, label, parts, source: parts };
}

export function combinedCases(cases: readonly LoadCase[], { factors }: LoadCombination): string {
  return factors.map(({ caseId, factor }) => `${factor} × ${cases.find(({ id }) => id === caseId)?.name ?? caseId}`).join(" + ");
}

export function loadCaseLoads(study: Study, { loadIds }: LoadCase): string {
  const labels = study.loads.flatMap((load, index) => loadIds.includes(load.id) ? [storedEntryLabel(load) ?? `L${index + 1}`] : []);
  return labels.join(", ") || "no loads";
}

const CONNECTION_LABELS: Record<Study["contacts"][number]["type"], string> = { tie: "tied", contact: "contact", fuse: "fused" };

function connectionTexts(study: Study): SetupText[] {
  return study.contacts.map((contact) => ({
    key: `connection:${contact.id}`,
    label: `Connection ${selectionName(study, contact.source)} to ${selectionName(study, contact.target)}`,
    parts: [
      CONNECTION_LABELS[contact.type],
      contact.separation ? "may come apart" : "",
      contact.frictionCoefficient === undefined ? "" : `friction ${contact.frictionCoefficient}`
    ],
    source: { ...contact, id: undefined, source: selectionFaces(study, contact.source), target: selectionFaces(study, contact.target) }
  }));
}

const seconds = (value: number) => `${formatDisplayNumber(value)} s`;
const hertz = (value: number) => `${formatDisplayNumber(value)} Hz`;

/** Solver settings by the key they are stored under. One not listed here still counts, without its value. */
const SOLVER_SETTINGS: Record<string, { label: string; text: (value: never) => string; whenAbsent?: string }> = {
  yielding: { label: "Yielding", text: (value: boolean) => (value ? "on" : "off"), whenAbsent: "off" },
  loadSteps: { label: "Load steps", text: String, whenAbsent: "automatic" },
  modeCount: { label: "Modes", text: String },
  minimumFrequency: { label: "Lowest frequency", text: hertz },
  maximumFrequency: { label: "Highest frequency", text: hertz },
  frequencyCount: { label: "Frequencies in the sweep", text: String },
  dampingRatio: { label: "Damping ratio", text: formatDisplayNumber },
  startTime: { label: "Start time", text: seconds },
  endTime: { label: "End time", text: seconds },
  timeStep: { label: "Time step", text: seconds },
  outputInterval: { label: "Output interval", text: seconds },
  loadProfile: { label: "Load profile", text: loadProfileLabel }
};

function solverTexts(study: Study): SetupText[] {
  const settings = study.solverSettings as Record<string, unknown>;
  const offered = { ...STUDY_TYPES[study.type].defaultSettings(), ...(study.type === "static_stress" ? { yielding: undefined, loadSteps: undefined } : {}) };
  return Object.entries(SOLVER_SETTINGS).flatMap(([key, { label, text, whenAbsent = "" }]) => {
    if (!(key in offered) && settings[key] === undefined) return [];
    const value = settings[key];
    const words = value === undefined ? whenAbsent : text(value as never);
    return [{ key: `setting:${key}`, label, parts: [words], source: typeof value === "number" ? value : words }];
  });
}

function meshTexts({ study, displayModel }: RunSetupInputs, unitSystem: UnitSystem): SetupText[] {
  const { preset, targetSizeMm, localSizing } = study.meshSettings;
  return [
    {
      key: "mesh",
      label: "Mesh",
      parts: [targetSizeMm === undefined ? preset : `element size ${formatLength(targetSizeMm, "mm", unitSystem)}`],
      source: { preset, targetSizeMm }
    },
    ...(localSizing ?? []).map((rule) => ({
      key: `mesh:${rule.faceId}`,
      label: `Mesh on ${displayModel.faces.find((face) => face.id === rule.faceId)?.label ?? rule.label ?? rule.faceId}`,
      parts: [`element size ${formatLength(rule.sizeMm, "mm", unitSystem)}`],
      source: rule.sizeMm
    }))
  ];
}

/** An entry with the faces it acts on, so that a selection moved to another face counts as a change. */
function entrySource<Entry extends { parameters: Record<string, unknown>; selectionRef: string; selectionRefs?: string[] }>(study: Study, entry: Entry) {
  return {
    parameters: { ...entry.parameters, label: undefined },
    faces: selectionRefsFor(entry).map((ref) => selectionFaces(study, ref))
  };
}

function selectionFaces(study: Study, ref: string) {
  return study.namedSelections.find((selection) => selection.id === ref)?.geometryRefs.map(({ bodyId, entityType, entityId }) => ({ bodyId, entityType, entityId }));
}

function selectionNames(study: Study, entry: { selectionRef: string; selectionRefs?: string[] }): string {
  return [...new Set(selectionRefsFor(entry))].map((ref) => selectionName(study, ref)).join(" + ");
}

function selectionName(study: Study, ref: string): string {
  return study.namedSelections.find((selection) => selection.id === ref)?.name ?? ref;
}

/** What a run's setup did differently from an earlier one, in plain words. */
export const runSetupChanges = (...compared: Parameters<typeof setupChangesBetween>) => setupChangesBetween(...compared).map(({ text }) => text);

/** One thing that differs, and what each setup has of it, where there are words for that. */
export interface SetupChange {
  text: string;
  before?: string;
  after?: string;
}

export function setupChangesBetween(before: RunSetup, after: RunSetup, unitSystem: UnitSystem): SetupChange[] {
  const remaining = [...before.setup];
  const take = (match: (item: RunSetupItem) => boolean) => {
    const index = remaining.findIndex(match);
    return index < 0 ? undefined : remaining.splice(index, 1)[0];
  };
  const byKey = after.setup.map((item) => take((candidate) => candidate.key === item.key));
  const changes = after.setup.flatMap((item, index) => {
    // Studies set up separately give the same support or load another id.
    const earlier = byKey[index] ?? take((candidate) => candidate.label === item.label);
    if (!earlier) return [{ text: withDetail(`${item.label} added`, item, unitSystem), before: `without ${item.label}`, after: `with ${item.label}` }];
    const change = itemChange(earlier, item, unitSystem);
    return change ? [change] : [];
  });
  const removed = remaining.map((item) => ({ text: withDetail(`${item.label} removed`, item, unitSystem), before: `with ${item.label}`, after: `without ${item.label}` }));
  const listed = [...changes, ...removed];
  // The digest covers entry ids, which differ between studies whatever they hold.
  if (listed.length || before.setupDigest === after.setupDigest || before.studyId !== after.studyId) return listed;
  return [{ text: "A setting that is not listed here changed" }];
}

function itemChange(before: RunSetupItem, after: RunSetupItem, unitSystem: UnitSystem): SetupChange | null {
  const earlier = partsFor(before, unitSystem);
  const later = partsFor(after, unitSystem);
  const changed = later.map((_part, index) => index).filter((index) => later[index] !== earlier[index]);
  if (changed.length) {
    const words = (parts: readonly string[]) => changed.map((index) => parts[index]).filter(Boolean).join(", ") || "none";
    // A part and a material are known by their names alone.
    const label = ["Geometry", "Material"].includes(after.label) ? "" : `${after.label} `;
    const own = (parts: readonly string[]) => `${label}${parts[changed[0]!] || "none"}`;
    return { text: `${after.label}: ${words(earlier)} → ${words(later)}`, before: own(earlier), after: own(later) };
  }
  return before.digest === after.digest ? null : { text: `${after.label} changed` };
}

function partsFor(item: RunSetupItem, unitSystem: UnitSystem): readonly string[] {
  return (unitSystem === "US" && item.partsUS) || item.parts;
}

function withDetail(text: string, item: RunSetupItem, unitSystem: UnitSystem): string {
  const detail = partsFor(item, unitSystem).filter(Boolean).join(", ");
  return detail ? `${text} (${detail})` : text;
}
