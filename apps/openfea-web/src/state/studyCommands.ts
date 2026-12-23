import type { DisplayModel, Project, Study, SupportedStudyType } from "@openfea/schema";
import { createStudy, STUDY_TYPES } from "@openfea/study-core";
import { createLocalStudy } from "../localProjectFactory";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { loadsFor, supportsFor } from "../studyTypeSwitch";
import { commitProject, type DocumentState } from "./projectDocument";
import { meshInputsSignature } from "./runInputs";

export const MAX_STUDY_NAME_LENGTH = 80;

export function newStudyId(): string {
  return `study-${crypto.randomUUID()}`;
}

/** `Modal Analysis`, then `Modal Analysis 2`, for names already taken in the project. */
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
  return { ...createLocalStudy(type, project, displayModel, newStudyId()), name: uniqueStudyName(project, STUDY_TYPES[type].fullLabel) };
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
  const goal = type === "static_stress" && source.type === "static_stress" && source.goal ? { goal: source.goal } : {};
  const derived = {
    ...created,
    ...safetyFactorBasis,
    ...goal,
    materialAssignments: source.materialAssignments,
    contacts: source.contacts,
    meshSettings: source.meshSettings,
    ...boundariesFor(source, type),
    solverSettings: { ...created.solverSettings, ...(backend ? { backend } : {}), ...(fidelity ? { fidelity } : {}) }
  } as Study;
  // Both studies are of the same model, so only what they ask of it can differ.
  const sameModel = { geometryFiles: [] };
  return meshInputsSignature(sameModel, derived) === meshInputsSignature(sameModel, source)
    ? derived
    : { ...derived, meshSettings: meshSettingsWithoutMesh(source.meshSettings) };
}

/** The supports, loads and load cases of a study that an analysis of `type` can use. */
function boundariesFor(source: Study, type: SupportedStudyType) {
  const { usesLoadCases, usesLoadCombinations } = STUDY_TYPES[type];
  const loads = loadsFor(source, type);
  const loadIds = new Set(loads.map((load) => load.id));
  const loadCases = source.loadCases?.length
    ? source.loadCases.map((loadCase) => ({ ...loadCase, loadIds: loadCase.loadIds.filter((loadId) => loadIds.has(loadId)) }))
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: [...loadIds] }];
  return {
    constraints: supportsFor(source, type),
    loads,
    ...(usesLoadCases ? { loadCases, loadCombinations: usesLoadCombinations && loads.length === source.loads.length ? source.loadCombinations ?? [] : [] } : {})
  };
}

/** Whose supports and loads a study without any could take over: the first that has some this analysis can use. */
export function studyToTakeOver({ studies }: Pick<Project, "studies">, study: Study): Study | null {
  const { type } = study;
  if (type === "unsupported" || study.constraints.length || study.loads.length) return null;
  return studies.find((other) => other !== study && (supportsFor(other, type).length || loadsFor(other, type).length)) ?? null;
}

/** A study with the supports, loads and load cases of another one of the same part. */
export function withBoundariesOf(study: Study, source: Study, type: SupportedStudyType): Study {
  const known = new Set(source.namedSelections.map(({ id }) => id));
  return {
    ...study,
    namedSelections: [...study.namedSelections.filter(({ id }) => !known.has(id)), ...source.namedSelections],
    ...boundariesFor(source, type)
  } as Study;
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
