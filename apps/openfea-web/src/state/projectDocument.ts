import type { DisplayModel, Project, Study } from "@openfea/schema";

export const HISTORY_LIMIT = 30;

/** One undoable state of the project, with the name of the edit that leads away from it. */
export interface HistoryEntry {
  label: string;
  project: Project;
  activeStudyId: string | null;
}

/**
 * The open project. Every object reachable from here is treated as immutable:
 * edits build new objects, so history entries share unchanged parts (embedded
 * CAD files, meshes) with the current project instead of copying them.
 */
export interface DocumentState {
  project: Project | null;
  displayModel: DisplayModel | null;
  activeStudyId: string | null;
  undo: readonly HistoryEntry[];
  redo: readonly HistoryEntry[];
  /** What the last change to `project` was, in the words shown when it outdates results. */
  lastChange: string;
}

export const EMPTY_DOCUMENT: DocumentState = { project: null, displayModel: null, activeStudyId: null, undo: [], redo: [], lastChange: "" };

export function openDocument(project: Project, displayModel: DisplayModel, activeStudyId?: string | null): DocumentState {
  return { project, displayModel, activeStudyId: resolveActiveStudyId(project, activeStudyId), undo: [], redo: [], lastChange: "" };
}

/** The requested study when the project has it, otherwise its first study. */
export function resolveActiveStudyId(project: Project | null, requested: string | null | undefined): string | null {
  if (!project) return null;
  return project.studies.find((study) => study.id === requested)?.id ?? project.studies[0]?.id ?? null;
}

export function activeStudy(document: Pick<DocumentState, "project" | "activeStudyId">): Study | null {
  return document.project?.studies.find((study) => study.id === document.activeStudyId) ?? null;
}

export function studyById(project: Project | null, studyId: string | null | undefined): Study | null {
  return project?.studies.find((study) => study.id === studyId) ?? null;
}

/** An undoable edit. `label` names it in the Undo and Redo tooltips; `change` says what happened. */
export function commitProject(
  document: DocumentState,
  { label, change = `${label}.` }: { label: string; change?: string },
  project: Project,
  activeStudyId: string | null = document.activeStudyId
): DocumentState {
  if (!document.project || project === document.project) return document;
  return {
    ...document,
    project,
    activeStudyId: resolveActiveStudyId(project, activeStudyId),
    undo: [...document.undo, { label, project: document.project, activeStudyId: document.activeStudyId }].slice(-HISTORY_LIMIT),
    redo: [],
    lastChange: change
  };
}

/**
 * A change the user did not make as an edit (a mesh built by a run, a repaired
 * face reference). It takes effect without an undo step of its own.
 */
export function amendProject(document: DocumentState, change: string, amend: (project: Project) => Project): DocumentState {
  if (!document.project) return document;
  const project = amend(document.project);
  if (project === document.project) return document;
  return { ...document, project, activeStudyId: resolveActiveStudyId(project, document.activeStudyId), lastChange: change };
}

export function undoDocument(document: DocumentState): DocumentState {
  const entry = document.undo.at(-1);
  if (!entry || !document.project) return document;
  return {
    ...document,
    project: withConvergenceRecords(entry.project, document.project),
    activeStudyId: resolveActiveStudyId(entry.project, entry.activeStudyId),
    undo: document.undo.slice(0, -1),
    redo: [...document.redo, { label: entry.label, project: document.project, activeStudyId: document.activeStudyId }],
    lastChange: `Undid: ${entry.label}.`
  };
}

export function redoDocument(document: DocumentState): DocumentState {
  const entry = document.redo.at(-1);
  if (!entry || !document.project) return document;
  return {
    ...document,
    project: withConvergenceRecords(entry.project, document.project),
    activeStudyId: resolveActiveStudyId(entry.project, entry.activeStudyId),
    undo: [...document.undo, { label: entry.label, project: document.project, activeStudyId: document.activeStudyId }].slice(-HISTORY_LIMIT),
    redo: document.redo.slice(0, -1),
    lastChange: `Redid: ${entry.label}.`
  };
}

/** A convergence record is a finished computation, not an edit, so stepping through history keeps it. */
function withConvergenceRecords(restored: Project, current: Project): Project {
  const known = new Set(restored.convergenceRecords?.map((record) => record.id));
  const later = current.convergenceRecords?.filter((record) => !known.has(record.id) && restored.studies.some((study) => study.id === record.studyId)) ?? [];
  return later.length ? { ...restored, convergenceRecords: [...(restored.convergenceRecords ?? []), ...later] } : restored;
}

export function replaceStudy(project: Project, study: Study): Project {
  return { ...project, studies: project.studies.map((item) => (item.id === study.id ? study : item)) };
}
