import type { Project } from "@openfea/schema";
import { durationBucket, isAnalyticsEnabled, trackDetail, trackParts, trackSize, trackUsage } from "../analytics";
import type { StepId } from "./steps";
import { sampleOptionFor } from "../components/sampleOptions";
import { geometryReplacementLosses } from "../geometryReplacement";
import { MAX_LOCAL_PROJECT_FILE_BYTES, type SampleAnalysisType, type SampleModelId, type SampleProjectResponse } from "../lib/api";
import { buildLocalProjectFile, portableResultBundle, projectFileResults, resultBundlesByStudy, suggestedProjectFilename, type LocalProjectFile, type LocalResultBundle } from "../projectFile";
import type { MeshController } from "./meshController";
import { withoutVolume } from "../resultVolume";
import { openStep, withDefaultView } from "./navigation";
import type { PersistenceController } from "./persistence";
import { openDocument, studyById } from "./projectDocument";
import { restoredWorkspaceState } from "./projectRecord";
import type { OpenedProject, ProjectStorage } from "./projectStorage";
import type { ResultLoader } from "./resultLoader";
import { firstModeIndex, resultBundleForSession, resultSessionReducer, type ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import type { RunController } from "./runController";
import { errorMessage, isAbortError, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { watch } from "./store";
import { EMPTY_SELECTION, IDLE_MESH, initialWorkspaceState, patchSlice, withMessage, type WorkspaceState } from "./workspaceState";

/** Long enough to read, so a small file does not flash the import card. */
const MIN_IMPORT_INDICATOR_MS = 500;

export type ProjectActions = ReturnType<typeof createProjectActions>;

type ProjectServices = Pick<WorkspaceServices, "loadSampleProject" | "createProject" | "importLocalProject" | "uploadModel" | "repairUploadedStepModel" | "getRunVariant" | "prepareBlobSaveToDisk">;

export interface ProjectCollaborators {
  runs: Pick<RunController, "abandon">;
  meshes: Pick<MeshController, "abandon">;
  persistence: PersistenceController;
  storage: Pick<ProjectStorage, "open">;
  results: Pick<ResultLoader, "read">;
}

/** What an opened project replaces: the project itself, or only its geometry. */
type Replacement = "new project" | "geometry";

/** Everything that puts another project, or another model, into the workspace. */
export function createProjectActions(runtime: WorkspaceRuntime, services: ProjectServices, { runs, meshes, persistence, storage, results }: ProjectCollaborators) {
  const { store } = runtime;
  let current: AbortController | null = null;
  let importSequence = 0;

  /**
   * Runs one replacement. It is dropped when another starts or the project is
   * edited before it finishes, so late work never overwrites newer work.
   */
  async function replace(load: (signal: AbortSignal, isCurrent: () => boolean) => Promise<SampleProjectResponse>, show: (response: SampleProjectResponse) => void): Promise<"shown" | "superseded"> {
    current?.abort();
    if (store.getState().notices.startError) store.update((state) => patchSlice(state, "notices", { startError: null }));
    const controller = new AbortController();
    current = controller;
    const source = store.getState().document.project;
    const isCurrent = () => current === controller && !controller.signal.aborted && store.getState().document.project === source;
    const stopWatching = watch(store, (state) => state.document.project, (project) => {
      if (project !== source) controller.abort();
    });
    try {
      const response = await load(controller.signal, isCurrent);
      if (!isCurrent()) return "superseded";
      stopWatching();
      show(response);
      return "shown";
    } finally {
      stopWatching();
      if (current === controller) current = null;
    }
  }

  function show(response: SampleProjectResponse, { replaces, step, untouched = false }: { replaces: Replacement; step?: StepId; untouched?: boolean }): void {
    // A run of the replaced project must not report into this one.
    runs.abandon();
    meshes.abandon("The project was replaced.");
    if (replaces === "new project") void persistence.leaveProject();
    store.update((state) => workspaceForProject(state, response, step));
    if (replaces === "new project") persistence.enterNewProject({ untouched });
  }

  function showStored(opened: OpenedProject): void {
    runs.abandon();
    meshes.abandon("The project was closed.");
    void persistence.leaveProject();
    const restored = restoredWorkspaceState(opened.record);
    store.update((state) => withMessage(withDefaultView({
      ...restored,
      navigation: { ...restored.navigation, homeRequested: false },
      // The viewer stays mounted between projects and keeps counting from here.
      viewer: { ...restored.viewer, fitSignal: state.viewer.fitSignal, viewAxisSignal: state.viewer.viewAxisSignal },
      exports: state.exports,
      storage: state.storage,
      preferences: state.preferences
    }), `${opened.record.project.name} opened.`));
    persistence.adopt(opened);
  }

  function confirmReplacement(actionLabel: string, proceed: () => void): void {
    const { document, results: sessions, navigation } = store.getState();
    const studies = document.project?.studies ?? [];
    const losses = navigation.homeRequested ? [] : geometryReplacementLosses(studies, studies.filter((study) => sessions[study.id]).length);
    if (!losses.length) return proceed();
    store.update((state) => patchSlice(state, "imports", { pendingReplacement: { actionLabel, losses, proceed } }));
  }

  async function openSample(sample: SampleModelId, analysisType: SampleAnalysisType): Promise<void> {
    try {
      const outcome = await replace(() => services.loadSampleProject(sample, analysisType), (response) => show(response, { replaces: "new project", step: "model", untouched: true }));
      if (outcome === "shown") store.update((state) => patchSlice(state, "drafts", { sampleModel: sample, sampleAnalysisType: analysisType }));
    } catch (error) {
      if (!isAbortError(error)) failToOpen(errorMessage(error, "Could not open the sample."));
    }
  }

  async function importModel(file: File): Promise<void> {
    const { project } = store.getState().document;
    if (!project) return;
    const id = ++importSequence;
    const startedAt = Date.now();
    const extension = file.name.trim().split(".").pop()?.toLowerCase();
    store.update((state) => withMessage(
      patchSlice(patchSlice(state, "notices", { importError: null, dismissedKey: null }), "imports", { active: { id, filename: file.name } }),
      extension === "step" || extension === "stp" ? "Uploading model and checking STEP topology..." : "Uploading model..."
    ));
    try {
      await replace((signal, isCurrent) => services.uploadModel(project.id, file, project, { signal, isCurrent }), (response) => show(response, { replaces: "geometry" }));
    } catch (error) {
      if (isAbortError(error) || store.getState().document.project !== project) return;
      trackDetail("error_import");
      const message = errorMessage(error, "Could not upload model.");
      store.update((state) => withMessage(patchSlice(state, "notices", { importError: `${message} The current model, study, and results were kept.` }), message));
    } finally {
      setTimeout(() => {
        store.update((state) => (state.imports.active?.id === id ? patchSlice(state, "imports", { active: null }) : state));
      }, Math.max(0, MIN_IMPORT_INDICATOR_MS - (Date.now() - startedAt)));
    }
  }

  /** The start screen has no status bar, so it shows the reason itself. */
  function failToOpen(message: string): void {
    store.update((state) => withMessage(patchSlice(state, "notices", { startError: message }), message));
  }

  /** Every study's current results, and the names of the studies whose results are missing. Outdated ones stay out: a file has no way to say that they are. */
  async function resultsForFile(state: WorkspaceState): Promise<{ bundles: Record<string, LocalResultBundle>; outdated: string[]; unreadable: string[] }> {
    const bundles: Record<string, LocalResultBundle> = {};
    const outdated: string[] = [];
    const unreadable: string[] = [];
    for (const [studyId, session] of Object.entries(state.results)) {
      const study = studyById(state.document.project, studyId);
      if (!study) continue;
      if (session.outdatedBy) {
        outdated.push(study.name);
        continue;
      }
      try {
        const bundle = resultBundleForSession(session) ?? await results.read(studyId);
        if (!bundle?.fields.length) throw new Error("The stored results are empty.");
        bundles[studyId] = await portableResultBundle(bundle, services.getRunVariant);
      } catch {
        unreadable.push(study.name);
      }
    }
    return { bundles, outdated, unreadable };
  }

  return {
    showStored,

    async loadSample(sample = store.getState().drafts.sampleModel, analysisType = store.getState().drafts.sampleAnalysisType): Promise<void> {
      // The open project stays in the library, so it is only at risk when
      // this browser could not store it.
      if (store.getState().storage.saveFailed) confirmReplacement(`Loading the ${sampleOptionFor(sample).title} sample`, () => void openSample(sample, analysisType));
      else await openSample(sample, analysisType);
    },

    async create(): Promise<void> {
      trackDetail("feature_category", "create");
      await replace(() => services.createProject(), (response) => show(response, { replaces: "new project", untouched: true }));
    },

    async openFile(file: File): Promise<void> {
      trackDetail("feature_category", "import");
      try {
        await replace(() => services.importLocalProject(file), (response) => show(response, { replaces: "new project" }));
      } catch (error) {
        if (isAbortError(error)) return;
        trackDetail("error_import");
        failToOpen(errorMessage(error, "Could not open the project file."));
      }
    },

    async openStored(id: string): Promise<void> {
      if (id === persistence.openProjectId() && store.getState().document.project) {
        store.update((state) => patchSlice(state, "navigation", { homeRequested: false }));
        return;
      }
      try {
        // A project this tab just left may still be being written.
        await persistence.flush();
        const opened = await storage.open(id);
        if (!opened) throw new Error("This project could not be read from browser storage.");
        current?.abort();
        showStored(opened);
      } catch (error) {
        failToOpen(errorMessage(error, "Could not open the project."));
      }
    },

    uploadModel(file: File): void {
      confirmReplacement(`Replacing the model with ${file.name}`, () => void importModel(file));
    },

    async repairModel(): Promise<void> {
      const { document, imports } = store.getState();
      const { project } = document;
      if (!project || imports.repairing) return;
      store.update((state) => withMessage(patchSlice(state, "imports", { repairing: true }), "Repairing open STEP surfaces..."));
      try {
        const outcome = await replace((signal, isCurrent) => services.repairUploadedStepModel(project.id, project, { signal, isCurrent }), (response) => show(response, { replaces: "geometry", step: "model" }));
        if (outcome === "superseded") say(runtime, "The repaired model was not applied because the workspace changed during repair.");
      } catch (error) {
        say(runtime, isAbortError(error) ? "Model repair stopped because the workspace changed." : `Model repair failed: ${errorMessage(error, "Unknown error.")}`);
      } finally {
        store.update((state) => patchSlice(state, "imports", { repairing: false }));
      }
    },

    confirmPending(): void {
      const { pendingReplacement } = store.getState().imports;
      store.update((state) => patchSlice(state, "imports", { pendingReplacement: null }));
      pendingReplacement?.proceed();
    },

    cancelPending(): void {
      store.update((state) => withMessage(patchSlice(state, "imports", { pendingReplacement: null }), "Kept the current model."));
    },

    async saveToFile(): Promise<void> {
      const state = store.getState();
      const { project, displayModel, activeStudyId } = state.document;
      if (!project || !displayModel) return;
      try {
        // The picker needs the click or key press that started this, so it opens before anything is read.
        const target = await services.prepareBlobSaveToDisk(suggestedProjectFilename(project.name), {
          description: "OpenFEA project",
          accept: { "application/json": [".json", ".openfea", ".opencae"] }
        });
        if (target === "cancelled") return;
        const startedAt = isAnalyticsEnabled() ? performance.now() : null;
        const savedAt = new Date().toISOString();
        const { bundles, outdated, unreadable } = await resultsForFile(state);
        const { results: firstResults, studyResults } = projectFileResults(project, bundles);
        const { blob, resultsIncluded, volumeCount } = projectFileBlob(buildLocalProjectFile(project, displayModel, savedAt, firstResults, { activeStudyId: activeStudyId ?? undefined, studyResults, volumes: "include" }));
        await target.save(blob);
        const bucket = startedAt === null ? null : durationBucket(performance.now() - startedAt);
        if (bucket) trackDetail("export_latency", bucket);
        trackSize("project_size", blob.size);
        trackParts(displayModel.bodyCount);
        trackDetail("feature_category", "export");
        trackUsage("export_completed");
        const volumesLeftOut = volumeCount < Object.values(bundles).filter((bundle) => bundle.volumeMesh).length;
        say(runtime, [
          resultsIncluded
            ? "Project saved to local disk."
            : `Project setup saved to local disk without its results: with them the file would exceed the ${MAX_LOCAL_PROJECT_FILE_BYTES / 1024 / 1024} MiB that OpenFEA can open.`,
          resultsIncluded && volumesLeftOut && "The values inside the parts were too large for the file. After opening it, run the simulation again to see contours on a section.",
          outdated.length > 0 && resultsLeftOut(outdated, "they are outdated"),
          unreadable.length > 0 && resultsLeftOut(unreadable, "they could not be read from this browser")
        ].filter(Boolean).join(" "));
      } catch (error) {
        if (isAbortError(error)) return;
        trackDetail("error_storage");
        say(runtime, errorMessage(error, "Could not save project."));
      }
    },

    /** Closes the open project and deletes it from the library. */
    async deleteOpenProject(): Promise<void> {
      current?.abort();
      runs.abandon();
      meshes.abandon("The project was deleted.");
      const removed = persistence.discardProject();
      store.update((state) => {
        const empty = initialWorkspaceState();
        return { ...empty, viewer: { ...empty.viewer, fitSignal: state.viewer.fitSignal, viewAxisSignal: state.viewer.viewAxisSignal }, storage: { ...state.storage, recoveryNeeded: false }, preferences: state.preferences };
      });
      await removed;
    },

    showStart(): void {
      store.update((state) => ({ ...patchSlice(patchSlice(state, "navigation", { homeRequested: true }), "notices", { startError: null }), popover: null }));
    },

    returnToWorkspace(): void {
      store.update((state) => patchSlice(state, "navigation", { homeRequested: false }));
    }
  };
}

/** The workspace as it opens on a project that was just created, read from a file or given another model. */
function workspaceForProject(state: WorkspaceState, response: SampleProjectResponse, step?: StepId): WorkspaceState {
  const { project, displayModel } = response;
  const document = openDocument(project, displayModel, response.activeStudyId);
  const results = importedSessions(project, response);
  const data = document.activeStudyId ? results[document.activeStudyId]?.data ?? null : null;
  const fresh = initialWorkspaceState();
  const opened = withDefaultView({
    ...state,
    document,
    results,
    navigation: { homeRequested: false, activeStep: "model", openEntry: null },
    selection: EMPTY_SELECTION,
    drafts: { ...state.drafts, payloadPreview: null, loadEdit: null, printLayerOrientation: undefined },
    viewer: { ...state.viewer, viewMode: "model", captureViewMode: null, renderBounds: null, probes: [], probeLimitReached: false, showWorstMeshElements: false, highlightedBodyId: null, modeIndex: firstModeIndex(data) },
    playback: { ...fresh.playback, fps: state.playback.fps, reverseLoop: state.playback.reverseLoop },
    mesh: IDLE_MESH,
    notices: { ...fresh.notices, openNote: response.notice ?? null },
    storage: { ...state.storage, recoveryNeeded: false }
  });
  return withMessage(openStep(opened, step ?? (data ? "results" : "model")), response.message ?? "Project opened.");
}

function importedSessions(project: Project, response: SampleProjectResponse): ResultSessions {
  return Object.entries(resultBundlesByStudy({ ...response, project })).reduce<ResultSessions>((sessions, [studyId, bundle]) => {
    const study = studyById(project, studyId);
    if (!study || !bundle.fields.length) return sessions;
    const runId = bundle.completedRunId ?? bundle.activeRunId ?? "";
    const session = { runId, storedAs: `file-${crypto.randomUUID()}`, elapsedMs: null, inputsSignature: null, outdatedBy: response.resultsOutdatedBy ?? null };
    const referenced = resultSessionReducer(sessions, { type: "referenced", studyId, session, currentSignature: runInputsSignature(project, study, response.displayModel) });
    return resultSessionReducer(referenced, { type: "loaded", studyId, runId, bundle });
  }, {});
}

function resultsLeftOut(studyNames: readonly string[], reason: string): string {
  return `The results of ${studyNames.join(", ")} are not in the file because ${reason}. Run the simulation again, then save again to include them.`;
}

/** The largest form of the file that OpenFEA can open again: indented, then compact, then without values inside the parts, then without results. */
export function projectFileBlob(file: LocalProjectFile, limit = MAX_LOCAL_PROJECT_FILE_BYTES): { blob: Blob; resultsIncluded: boolean; volumeCount: number } {
  const asBlob = (content: LocalProjectFile, indent?: number) => new Blob([JSON.stringify(content, null, indent)], { type: "application/json" });
  const { results, studyResults, ...setup } = file;
  const volumeCount = [results, ...(studyResults ?? [])].filter((bundle) => bundle?.volume).length;
  const surfaceOnly = () => ({
    ...file,
    ...(results ? { results: withoutVolume(results) } : {}),
    ...(studyResults ? { studyResults: studyResults.map(withoutVolume) } : {})
  });
  const attempts = [
    { write: () => asBlob(file, 2), volumeCount },
    { write: () => asBlob(file), volumeCount },
    ...(volumeCount ? [{ write: () => asBlob(surfaceOnly()), volumeCount: 0 }] : [])
  ];
  for (const attempt of attempts) {
    try {
      const blob = attempt.write();
      if (blob.size <= limit) return { blob, resultsIncluded: true, volumeCount: attempt.volumeCount };
    } catch (error) {
      // A string longer than the engine allows is certainly over the limit.
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return { blob: asBlob(setup, 2), resultsIncluded: !results && !studyResults, volumeCount: 0 };
}
