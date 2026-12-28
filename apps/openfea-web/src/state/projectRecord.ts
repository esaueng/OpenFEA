import { projectForStorage, safeParseLocalProject } from "@openfea/schema";
import type { DisplayModel, Project } from "@openfea/schema";
import { parseDisplayModel, parseUiSnapshot, type AutosavedWorkspace, type WorkspaceUiSnapshot } from "../appPersistence";
import { resultBundlesByStudy, type LocalResultBundle } from "../projectFile";
import { withRunNumbers } from "../runHistory";
import { refreshSampleGeometry } from "../sampleGeometryMigration";
import { STEP_OF } from "./entryCommands";
import { navigateToEntry } from "./navigation";
import { HISTORY_LIMIT, resolveActiveStudyId, studyById, type HistoryEntry } from "./projectDocument";
import { resultSessionReducer, sessionRef, type ResultSessionRef, type ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { initialWorkspaceState, sessionOf, studyOf, withMessage, withoutComparison, type WorkspaceState } from "./workspaceState";

/** A project as the library stores it: everything but the result fields, which are stored per run. */
export interface ProjectRecord {
  version: 1;
  savedAt: string;
  project: Project;
  displayModel: DisplayModel;
  activeStudyId: string | null;
  undo: readonly HistoryEntry[];
  redo: readonly HistoryEntry[];
  /** Each study's last run, by study id. Studies in the history keep theirs, so undoing a deletion restores both. */
  results: Record<string, ResultSessionRef>;
  ui: WorkspaceUiSnapshot;
}

export function projectRecordOf(state: WorkspaceState, savedAt = new Date().toISOString()): ProjectRecord | null {
  const { project, displayModel, activeStudyId, undo, redo } = state.document;
  if (!project || !displayModel) return null;
  const studyIds = new Set([project, ...undo.map((entry) => entry.project), ...redo.map((entry) => entry.project)].flatMap((item) => item.studies.map((study) => study.id)));
  return {
    version: 1,
    savedAt,
    project: projectForStorage(project),
    displayModel,
    activeStudyId,
    undo,
    redo,
    results: Object.fromEntries(Object.entries(state.results).filter(([studyId]) => studyIds.has(studyId)).map(([studyId, session]) => [studyId, sessionRef(session)])),
    ui: workspaceUiSnapshot(state)
  };
}

/** How the workspace looked. Shared with the encrypted recovery backup, whose format has run and history fields of its own. */
export function workspaceUiSnapshot(shown: WorkspaceState): WorkspaceUiSnapshot {
  // A comparison is not stored, so neither is how it looked, nor the word that there is one.
  const state = withoutComparison(shown);
  const { navigation, selection, viewer, preferences, playback, drafts, messages } = state;
  const session = sessionOf(state);
  return {
    activeStep: navigation.activeStep,
    homeRequested: navigation.homeRequested,
    openEntry: navigation.openEntry,
    selectedFaceId: selection.primaryFaceId,
    selectedLoadPoint: selection.loadPoint,
    selectedPayloadObject: selection.payloadObject,
    themeMode: preferences.themeMode,
    projectionMode: viewer.projectionMode,
    resultMode: viewer.resultMode,
    selectedModeIndex: viewer.modeIndex,
    stressComponent: viewer.stressComponent,
    resultColorScaleSettings: viewer.colorScaleSettings,
    scaleToLimit: viewer.scaleToLimit,
    showDeformed: viewer.showDeformed,
    showDimensions: viewer.showDimensions,
    sectionPlane: viewer.sectionPlane,
    stressExaggeration: viewer.stressExaggeration,
    deformationScaleMode: viewer.deformationScaleMode,
    showElementEdges: viewer.showElementEdges,
    resultFrameIndex: playback.frameIndex,
    resultPlaybackFps: playback.fps,
    resultPlaybackReverseLoop: playback.reverseLoop,
    sampleModel: drafts.sampleModel,
    sampleAnalysisType: drafts.sampleAnalysisType,
    activeRunId: session?.runId ?? "",
    completedRunId: session?.runId ?? "",
    runProgress: session ? 100 : 0,
    resultsOutdatedBy: session?.outdatedBy ?? null,
    undoStack: [],
    redoStack: [],
    status: shown.comparison ? "Ready" : messages.status,
    logs: messages.logs
  };
}

/**
 * Checks a stored record, whichever version of the app wrote it. The parts of
 * the project may still be references; the display model's must be in place.
 */
export function parseProjectRecord(value: unknown): ProjectRecord | null {
  if (!isRecord(value) || value.version !== 1 || typeof value.savedAt !== "string") return null;
  const project = safeParseLocalProject(value.project);
  const displayModel = parseDisplayModel(value.displayModel);
  const ui = parseUiSnapshot(value.ui);
  if (!project.success || !displayModel || !ui) return null;
  return {
    version: 1,
    savedAt: value.savedAt,
    project: project.data,
    displayModel,
    activeStudyId: resolveActiveStudyId(project.data, typeof value.activeStudyId === "string" ? value.activeStudyId : null),
    undo: parseHistory(value.undo),
    redo: parseHistory(value.redo),
    results: parseResultRefs(value.results),
    ui
  };
}

/** Entries share unchanged objects, so a history of small edits to one project is checked quickly. */
function parseHistory(value: unknown): HistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): HistoryEntry[] => {
    if (!isRecord(item)) return [];
    const project = safeParseLocalProject(item.project);
    return project.success
      ? [{ label: typeof item.label === "string" ? item.label : EARLIER_CHANGE, project: project.data, activeStudyId: typeof item.activeStudyId === "string" ? item.activeStudyId : null }]
      : [];
  }).slice(-HISTORY_LIMIT);
}

function parseResultRefs(value: unknown): Record<string, ResultSessionRef> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([studyId, ref]): Array<[string, ResultSessionRef]> => {
    if (!isRecord(ref) || typeof ref.runId !== "string") return [];
    return [[studyId, {
      runId: ref.runId,
      ...(typeof ref.storedAs === "string" ? { storedAs: ref.storedAs } : {}),
      ...(typeof ref.activeVariantId === "string" ? { activeVariantId: ref.activeVariantId } : {}),
      elapsedMs: typeof ref.elapsedMs === "number" ? ref.elapsedMs : null,
      inputsSignature: typeof ref.inputsSignature === "string" ? ref.inputsSignature : null,
      outdatedBy: typeof ref.outdatedBy === "string" ? ref.outdatedBy : null
    }]];
  }));
}

/** Projects saved before edits were named. */
const EARLIER_CHANGE = "Earlier change";

/** The one project an earlier version kept in localStorage, with the results stored inside it. */
export function recordFromAutosave(workspace: AutosavedWorkspace): { record: ProjectRecord; bundles: Record<string, LocalResultBundle> } {
  const { projectFile, ui, savedAt } = workspace;
  const { project, displayModel } = projectFile;
  const study = project.studies[0];
  const bundles = resultBundlesByStudy(projectFile);
  const history = (projects: Project[]): HistoryEntry[] => projects.map((item) => ({ label: EARLIER_CHANGE, project: item, activeStudyId: null }));
  const results: Record<string, ResultSessionRef> = {};
  for (const [studyId, bundle] of Object.entries(bundles)) {
    results[studyId] = {
      runId: bundle.completedRunId ?? bundle.activeRunId ?? "",
      elapsedMs: null,
      inputsSignature: null,
      outdatedBy: studyId === study?.id ? ui.resultsOutdatedBy ?? null : null
    };
  }
  const runId = ui.completedRunId || ui.activeRunId;
  if (study && !results[study.id] && runId.startsWith("run-local-")) {
    results[study.id] = { runId, elapsedMs: null, inputsSignature: null, outdatedBy: ui.resultsOutdatedBy ?? null };
  }
  return {
    record: { version: 1, savedAt, project, displayModel, activeStudyId: resolveActiveStudyId(project, projectFile.activeStudyId), undo: history(ui.undoStack), redo: history(ui.redoStack), results, ui },
    bundles
  };
}

/** The workspace as it was when the record was saved. Result fields that are not in `bundles` are read back separately. */
export function restoredWorkspaceState(record: ProjectRecord, bundles: Record<string, LocalResultBundle> = {}): WorkspaceState {
  const { ui } = record;
  const refreshed = refreshSampleGeometry(record.project, record.displayModel);
  const { project, correction } = refreshed;
  const states = withRunNumbers([...record.undo.map((entry) => entry.project), project, ...[...record.redo].reverse().map((entry) => entry.project)]);
  const [undone, current, redone] = [states.slice(0, record.undo.length), states[record.undo.length]!, states.slice(record.undo.length + 1).reverse()];
  const refreshHistory = (entries: readonly HistoryEntry[], projects: readonly Project[]) => entries.map((entry, index) => ({ ...entry, project: refreshSampleGeometry(projects[index]!).project }));
  const displayModel = refreshed.displayModel ?? record.displayModel;
  const state = initialWorkspaceState({
    document: { project: current, displayModel, activeStudyId: record.activeStudyId, undo: refreshHistory(record.undo, undone), redo: refreshHistory(record.redo, redone), lastChange: "" },
    navigation: { homeRequested: ui.homeRequested, activeStep: ui.activeStep, openEntry: null },
    selection: { primaryFaceId: ui.selectedFaceId, loadPoint: ui.selectedLoadPoint, payloadObject: ui.selectedPayloadObject },
    drafts: { sampleModel: ui.sampleModel, sampleAnalysisType: ui.sampleAnalysisType },
    viewer: {
      resultMode: ui.resultMode,
      showDeformed: ui.showDeformed,
      showDimensions: ui.showDimensions,
      stressExaggeration: ui.stressExaggeration,
      ...definedOnly({
        projectionMode: ui.projectionMode,
        modeIndex: ui.selectedModeIndex,
        stressComponent: ui.stressComponent,
        colorScaleSettings: ui.resultColorScaleSettings,
        scaleToLimit: ui.scaleToLimit,
        sectionPlane: ui.sectionPlane,
        deformationScaleMode: ui.deformationScaleMode,
        showElementEdges: ui.showElementEdges
      })
    },
    playback: { ...framePosition(ui.resultFrameIndex ?? 0), ...definedOnly({ fps: ui.resultPlaybackFps, reverseLoop: ui.resultPlaybackReverseLoop }) },
    messages: { status: ui.status, logs: ui.logs },
    preferences: { themeMode: ui.themeMode },
    results: withBundles(referencedSessions(record.results, project, displayModel, correction?.resultsOutdatedBy ?? null), bundles)
  });
  const study = studyOf(state);
  const opened = study && ui.openEntry && STEP_OF[ui.openEntry.kind] === ui.activeStep ? navigateToEntry(state, study, ui.openEntry.kind, ui.openEntry.id) : state;
  return correction ? withMessage(opened, correction.note) : opened;
}

function referencedSessions(refs: Record<string, ResultSessionRef>, project: Project, displayModel: DisplayModel, outdatedBy: string | null): ResultSessions {
  return Object.entries(refs).reduce<ResultSessions>((sessions, [studyId, ref]) => {
    const study = studyById(project, studyId);
    return resultSessionReducer(sessions, {
      type: "referenced",
      studyId,
      session: outdatedBy ? { ...ref, outdatedBy: ref.outdatedBy ?? outdatedBy } : ref,
      // A study that only the history still has is compared once it is back.
      currentSignature: study ? runInputsSignature(project, study, displayModel) : ref.inputsSignature ?? ""
    });
  }, {});
}

function withBundles(referenced: ResultSessions, bundles: Record<string, LocalResultBundle>): ResultSessions {
  return Object.entries(bundles).reduce((sessions, [studyId, bundle]) => resultSessionReducer(sessions, { type: "loaded", studyId, runId: sessions[studyId]?.runId ?? "", bundle }), referenced);
}

function framePosition(frameIndex: number) {
  return { frameIndex, framePosition: frameIndex, ordinalPosition: 0 };
}

function definedOnly<Value extends object>(value: Value): { [Key in keyof Value]?: Exclude<Value[Key], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [Key in keyof Value]?: Exclude<Value[Key], undefined> };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
