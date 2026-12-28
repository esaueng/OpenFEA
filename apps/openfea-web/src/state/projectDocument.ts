import type { DisplayModel, Project, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { withRunHistory, withRunNumbers } from "../runHistory";
import { studyHasGeneratedMesh } from "../runReadiness";
import { meshInputsSignature } from "./runInputs";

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
  return { project: withRunNumbers([project])[0]!, displayModel, activeStudyId: resolveActiveStudyId(project, activeStudyId), undo: [], redo: [], lastChange: "" };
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

/** Another name for the project, which undo does not take back: earlier states that share the name get it too. */
export function withProjectName<Document extends Pick<DocumentState, "undo" | "redo"> & { project: Project }>(document: Document, name: string): Document {
  const renamed = (project: Project) => (project.name === document.project.name ? { ...project, name } : project);
  const history = (entries: readonly HistoryEntry[]) => entries.map((entry) => ({ ...entry, project: renamed(entry.project) }));
  return { ...document, project: renamed(document.project), undo: history(document.undo), redo: history(document.redo) };
}

export function undoDocument(document: DocumentState): DocumentState {
  const entry = document.undo.at(-1);
  if (!entry || !document.project) return document;
  return {
    ...document,
    project: withLaterResults(entry.project, document.project),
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
    project: withLaterResults(entry.project, document.project),
    activeStudyId: resolveActiveStudyId(entry.project, entry.activeStudyId),
    undo: [...document.undo, { label: entry.label, project: document.project, activeStudyId: document.activeStudyId }].slice(-HISTORY_LIMIT),
    redo: document.redo.slice(0, -1),
    lastChange: `Redid: ${entry.label}.`
  };
}

/**
 * The document as if the edit behind `entry`, which only gave the study another mesh size, had never been made.
 * Later edits stay, and so does a size chosen after it. The mesh from before returns where it still fits.
 */
export function withoutMeshSizeEdit(document: DocumentState, entry: HistoryEntry, studyId: string): DocumentState {
  // A new name for the project makes other entries of the same studies. Edits before this one, such as of the units, can share them too.
  const index = document.undo.findLastIndex(({ project }) => project.studies === entry.project.studies);
  const before = studyById(entry.project, studyId);
  const after = studyById(document.undo[index + 1]?.project ?? document.project, studyId);
  if (index < 0 || !before || !after || !document.project) return document;
  const { preset, targetSizeMm } = before.meshSettings;
  const restored = (project: Project): Project => {
    const study = studyById(project, studyId);
    if (!study || study.meshSettings.preset !== after.meshSettings.preset || study.meshSettings.targetSizeMm !== after.meshSettings.targetSizeMm) return project;
    const resized = { ...study, meshSettings: meshSettingsWithoutMesh({ ...study.meshSettings, preset, targetSizeMm }) };
    const fits = meshInputsSignature(project, resized) === meshInputsSignature(entry.project, before);
    return replaceStudy(project, fits ? { ...resized, meshSettings: before.meshSettings } : resized);
  };
  return {
    ...document,
    project: restored(document.project),
    undo: document.undo.flatMap((item, position) => (position < index ? [item] : position === index ? [] : [{ ...item, project: restored(item.project) }]))
  };
}

/** What was computed since is not an edit, so stepping through history keeps it: the records, and every mesh that still fits its study. */
function withLaterResults(restored: Project, current: Project): Project {
  const convergence = recordsMissingFrom(restored, restored.convergenceRecords, current.convergenceRecords, (record) => record.id);
  const runs = recordsMissingFrom(restored, restored.runHistory, current.runHistory, (record) => record.runId);
  // A run that both know is as the later state has it.
  const latest = new Map(current.runHistory?.map((record) => [record.runId, record]));
  const known = (restored.runHistory ?? []).map((record) => latest.get(record.runId) ?? record);
  const meshed = { ...restored, studies: restored.studies.map((study) => withLaterMesh(restored, study, current)) };
  const project = convergence.length ? { ...meshed, convergenceRecords: [...(restored.convergenceRecords ?? []), ...convergence] } : meshed;
  return current.runHistory?.length ? withRunHistory(project, [...known, ...runs]) : project;
}

function withLaterMesh(restored: Project, study: Study, current: Project): Study {
  const later = studyById(current, study.id);
  if (!later || later.meshSettings === study.meshSettings || !studyHasGeneratedMesh(later)) return study;
  return meshInputsSignature(restored, study) === meshInputsSignature(current, later) ? { ...study, meshSettings: later.meshSettings } : study;
}

function recordsMissingFrom<Entry extends { studyId: string }>(project: Project, known: readonly Entry[] = [], current: readonly Entry[] = [], idOf: (record: Entry) => string): Entry[] {
  const ids = new Set(known.map(idOf));
  return current.filter((record) => !ids.has(idOf(record)) && project.studies.some((study) => study.id === record.studyId));
}

export function replaceStudy(project: Project, study: Study): Project {
  return { ...project, studies: project.studies.map((item) => (item.id === study.id ? study : item)) };
}
