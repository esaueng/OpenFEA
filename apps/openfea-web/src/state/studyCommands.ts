import { DynamicSolverSettingsSchema, ModalSolverSettingsSchema } from "@openfea/schema";
import type { Project, Study } from "@openfea/schema";
import { commitProject, type DocumentState } from "./projectDocument";

export type StudyType = Study["type"];

export const STUDY_TYPES = ["static_stress", "dynamic_structural", "modal_analysis", "steady_state_thermal"] as const satisfies readonly StudyType[];

export const MAX_STUDY_NAME_LENGTH = 80;

export function defaultStudyName(type: StudyType): string {
  switch (type) {
    case "static_stress": return "Static Stress";
    case "dynamic_structural": return "Dynamic Structural";
    case "modal_analysis": return "Modal Analysis";
    case "steady_state_thermal": return "Steady-State Thermal";
  }
}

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
 * materials, named selections, connections and the mesh carry over. Supports
 * and loads carry over between the structural types only: a thermal study's
 * temperatures and heat loads mean nothing to a structural solve, and the
 * reverse.
 */
export function deriveStudyForType(source: Study, type: StudyType, identity: { id: string; name: string }): Study {
  const { backend, fidelity } = source.solverSettings;
  const carriedSettings = { ...(backend ? { backend } : {}), ...(fidelity ? { fidelity } : {}) };
  const keepsBoundaryConditions = (source.type === "steady_state_thermal") === (type === "steady_state_thermal");
  const base = {
    id: identity.id,
    projectId: source.projectId,
    name: identity.name,
    geometryScope: source.geometryScope,
    materialAssignments: source.materialAssignments,
    namedSelections: source.namedSelections,
    contacts: source.contacts,
    meshSettings: source.meshSettings,
    constraints: keepsBoundaryConditions ? source.constraints : [],
    loads: keepsBoundaryConditions ? source.loads : [],
    validation: [],
    runs: []
  };
  const loadCases = keepsBoundaryConditions && source.loadCases?.length
    ? source.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: base.loads.map((load) => load.id) }];
  const safetyFactorBasis = "safetyFactorBasis" in source && source.safetyFactorBasis ? { safetyFactorBasis: source.safetyFactorBasis } : {};
  switch (type) {
    case "static_stress":
      return { ...base, ...safetyFactorBasis, type, loadCases, loadCombinations: keepsBoundaryConditions ? source.loadCombinations ?? [] : [], solverSettings: carriedSettings };
    case "dynamic_structural":
      // The schema refuses combinations on a dynamic study, so a project that
      // carried them here could not be opened again.
      return { ...base, ...safetyFactorBasis, type, loadCases, loadCombinations: [], solverSettings: DynamicSolverSettingsSchema.parse(carriedSettings) };
    case "modal_analysis":
      return { ...base, type, loadCases, solverSettings: ModalSolverSettingsSchema.parse(carriedSettings) };
    case "steady_state_thermal":
      return { ...base, type, loadCases: [], loadCombinations: [], solverSettings: carriedSettings };
  }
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

/** Removes a study and its convergence records. The study next to it becomes active. */
export function deleteStudyFromDocument(document: DocumentState, studyId: string, now = new Date().toISOString()): DocumentState {
  const { project } = document;
  const index = project?.studies.findIndex((item) => item.id === studyId) ?? -1;
  if (!project || index < 0) return document;
  const studies = project.studies.filter((item) => item.id !== studyId);
  const neighbour = studies[Math.min(index, studies.length - 1)]?.id ?? null;
  const convergenceRecords = project.convergenceRecords?.filter((record) => record.studyId !== studyId);
  return commitProject(
    document,
    { label: "Delete study" },
    { ...withStudies(project, studies, now), ...(convergenceRecords ? { convergenceRecords } : {}) },
    document.activeStudyId === studyId ? neighbour : document.activeStudyId
  );
}
