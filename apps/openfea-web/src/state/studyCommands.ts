import type { Constraint, DisplayModel, Load, Project, Study, SupportedStudyType } from "@openfea/schema";
import { createStudy, STUDY_TYPES } from "@openfea/study-core";
import { createLocalStudy } from "../localProjectFactory";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { selectionFaceIds } from "../namedSelections";
import { boundariesFor } from "../studyTypeSwitch";
import { capitalize, joinWords } from "../textCase";
import { commitProject, type DocumentState } from "./projectDocument";
import { meshFits } from "./runInputs";
import type { StudyEdit } from "./studyEdit";

export const MAX_STUDY_NAME_LENGTH = 80;

export function newStudyId(): string {
  return `study-${crypto.randomUUID()}`;
}

/** `Vibration`, then `Vibration 2`, for names already taken in the project. */
export function uniqueStudyName(project: Pick<Project, "studies">, base: string, exceptId?: string): string {
  const taken = new Set(project.studies.filter((study) => study.id !== exceptId).map((study) => study.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** An empty study of `type`, under a name the project does not have yet. */
export function newStudy(type: SupportedStudyType, project: Project, displayModel: DisplayModel): Study {
  return { ...createLocalStudy(type, project, displayModel, newStudyId()), name: uniqueStudyName(project, STUDY_TYPES[type].label) };
}

/** Why a study cannot take this name, or null when it can. */
export function studyNameError(project: Pick<Project, "studies">, name: string, exceptId?: string): string | null {
  const trimmed = normalizedStudyName(name);
  if (!trimmed) return "Enter a study name.";
  if (trimmed.length > MAX_STUDY_NAME_LENGTH) return `Use ${MAX_STUDY_NAME_LENGTH} characters or fewer.`;
  if (project.studies.some((study) => study.id !== exceptId && study.name.toLowerCase() === trimmed.toLowerCase())) return "Another study already has this name.";
  return null;
}

export function normalizedStudyName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * A study of another analysis type set up from an existing one. Geometry,
 * materials, named selections, connections and the mesh sizes carry over, and
 * so do the supports and loads the other type can use. The mesh itself comes
 * along while it fits: without some of the loads or supports, other bodies can
 * be meshed. The solver backend and simulation level survive; other solver
 * settings start at the type's defaults.
 */
export function deriveStudyForType(source: Study, type: SupportedStudyType, { id, name }: { id: string; name: string }): Study {
  const { physics } = STUDY_TYPES[type];
  const created = createStudy(type, { id, projectId: source.projectId, name, geometryScope: source.geometryScope, namedSelections: source.namedSelections });
  const { backend, fidelity } = source.solverSettings as { backend?: unknown; fidelity?: unknown };
  const safetyFactorBasis = physics === "structural" && "safetyFactorBasis" in source && source.safetyFactorBasis ? { safetyFactorBasis: source.safetyFactorBasis } : {};
  const goal = type === source.type && source.goal ? { goal: source.goal } : {};
  const judgedFromMm = type === "static_stress" && source.type === "static_stress" && source.judgedFromMm ? { judgedFromMm: source.judgedFromMm } : {};
  const derived = {
    ...created,
    ...safetyFactorBasis,
    ...goal,
    ...judgedFromMm,
    materialAssignments: source.materialAssignments,
    contacts: source.contacts,
    meshSettings: source.meshSettings,
    ...boundariesFor(source, type).boundaries,
    solverSettings: { ...created.solverSettings, ...(backend ? { backend } : {}), ...(fidelity ? { fidelity } : {}) }
  } as Study;
  // Both studies are of the same model, so only what they ask of it can differ.
  const sameModel = { geometryFiles: [] };
  return meshFits(source.meshSettings, { project: sameModel, study: source }, { project: sameModel, study: derived })
    ? derived
    : { ...derived, meshSettings: meshSettingsWithoutMesh(source.meshSettings) };
}

/** Whose supports and loads a study without any could take over: rather a study that has both. */
export function studyToTakeOver({ studies }: Pick<Project, "studies">, study: Study): Study | null {
  const { type } = study;
  if (type === "unsupported" || study.constraints.length || study.loads.length) return null;
  const offered = studies.filter((other) => other !== study).map((other) => {
    const { constraints, loads } = boundariesFor(other, type).boundaries;
    return { other, constraints: constraints.length, loads: loads.length };
  });
  return (offered.find(({ constraints, loads }) => constraints && loads) ?? offered.find(({ constraints, loads }) => constraints || loads))?.other ?? null;
}

/** A study with the supports, loads and load cases of another one of the same part, and with its connections where it has none. */
export function withBoundariesOf(study: Study, source: Study, type: SupportedStudyType): StudyEdit {
  const { boundaries, notes } = boundariesFor(source, type);
  const contacts = study.contacts.length ? [] : source.contacts;
  const namedSelections = [...study.namedSelections];
  const taken = new Map<string, string>();
  /** The selection of the same faces in this study. */
  const own = (ref: string): string => {
    const selection = source.namedSelections.find(({ id }) => id === ref);
    if (!selection || taken.has(ref)) return taken.get(ref) ?? ref;
    const same = namedSelections.find(({ id }) => id === ref);
    const facesOf = (owner: Pick<Study, "namedSelections">) => String(selectionFaceIds(owner, ref).toSorted());
    const id = same && facesOf(study) !== facesOf(source) ? `selection-${crypto.randomUUID()}` : ref;
    if (!same || id !== ref) namedSelections.push({ ...selection, id });
    taken.set(ref, id);
    return id;
  };
  const moved = <Entry extends Constraint | Load>(entry: Entry): Entry => ({
    ...entry,
    selectionRef: own(entry.selectionRef),
    ...(entry.selectionRefs ? { selectionRefs: entry.selectionRefs.map(own) } : {}),
    ...(typeof entry.parameters.secondarySelectionRef === "string" ? { parameters: { ...entry.parameters, secondarySelectionRef: own(entry.parameters.secondarySelectionRef) } } : {})
  });
  const constraints = boundaries.constraints.map(moved);
  const loads = boundaries.loads.map(moved);
  const joined = contacts.map((contact) => ({ ...contact, source: own(contact.source), target: own(contact.target) }));
  const { terms } = STUDY_TYPES[type];
  const parts = [...(constraints.length ? [terms.supports] : []), ...(loads.length ? [terms.loads] : []), ...(joined.length ? ["connections"] : [])];
  return {
    study: { ...study, ...boundaries, constraints, loads, namedSelections, ...(joined.length ? { contacts: joined } : {}) } as Study,
    message: [`${capitalize(joinWords(parts))} taken over from ${source.name}.`, ...notes].join(" "),
    tells: notes.length > 0
  };
}

export function duplicateOfStudy(project: Pick<Project, "studies">, source: Study, id: string): Study {
  return { ...source, id, name: uniqueStudyName(project, `${source.name} copy`), runs: [], validation: [] };
}

function withStudies(project: Project, studies: Study[], now: string): Project {
  return { ...project, studies, updatedAt: now };
}

export function addStudyToDocument(document: DocumentState, study: Study, label: string, now = new Date().toISOString()): DocumentState {
  if (!document.project) return document;
  return commitProject(document, { label }, withStudies(document.project, [...document.project.studies, study], now), study.id);
}

export function renameStudyInDocument(document: DocumentState, studyId: string, name: string, now = new Date().toISOString()): DocumentState {
  const { project } = document;
  const nextName = normalizedStudyName(name);
  if (!project || studyNameError(project, nextName, studyId)) return document;
  const study = project.studies.find((item) => item.id === studyId);
  if (!study || study.name === nextName) return document;
  return commitProject(document, { label: "Rename study" }, withStudies(project, project.studies.map((item) => item.id === studyId ? { ...item, name: nextName } : item), now));
}

/** Removes a study and the records of its runs. The study next to it becomes active. */
export function deleteStudyFromDocument(document: DocumentState, studyId: string, now = new Date().toISOString()): DocumentState {
  const { project } = document;
  const index = project?.studies.findIndex((item) => item.id === studyId) ?? -1;
  if (!project || index < 0) return document;
  const studies = project.studies.filter((item) => item.id !== studyId);
  const neighbour = studies[Math.min(index, studies.length - 1)]?.id ?? null;
  const ofOtherStudies = (record: { studyId: string }) => record.studyId !== studyId;
  return commitProject(
    document,
    { label: "Delete study" },
    {
      ...withStudies(project, studies, now),
      ...(project.convergenceRecords ? { convergenceRecords: project.convergenceRecords.filter(ofOtherStudies) } : {}),
      ...(project.runHistory ? { runHistory: project.runHistory.filter(ofOtherStudies) } : {})
    },
    document.activeStudyId === studyId ? neighbour : document.activeStudyId
  );
}
