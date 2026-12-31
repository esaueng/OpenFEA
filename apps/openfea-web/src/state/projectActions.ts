import type { Project, SupportedStudyType } from "@openfea/schema";
import { durationBucket, isAnalyticsEnabled, trackDetail, trackParts, trackSize, trackUsage } from "../analytics";
import type { StepId } from "./steps";
import { FIRST_SAMPLE, sampleOptionFor } from "../components/sampleOptions";
import { geometryReplacementLosses } from "../geometryReplacement";
import { MAX_LOCAL_PROJECT_FILE_BYTES, type SampleAnalysisType, type SampleModelId, type SampleProjectResponse } from "../lib/api";
import { buildLocalProjectFile, portableResultBundle, projectFileResults, resultBundlesByStudy, suggestedProjectFilename, type LocalProjectFile, type LocalResultBundle } from "../projectFile";
import type { MeshController } from "./meshController";
import { withoutVolume } from "../resultVolume";
import { navigateToEntry, withDefaultView } from "./navigation";
import type { PersistenceController } from "./persistence";
import { openDocument, studyById } from "./projectDocument";
import { restoredWorkspaceState } from "./projectRecord";
import type { OpenedProject, ProjectStorage } from "./projectStorage";
import type { ResultLoader } from "./resultLoader";
import { firstModeIndex, newFileResultsKey, resultBundleForSession, resultSessionReducer, type ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import type { RunController } from "./runController";
import { ALL_FIELDS, sayBefore } from "./openEdits";
import { errorMessage, isAbortError, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { watch } from "./store";
import { newStudy } from "./studyCommands";
import { EMPTY_SELECTION, IDLE_MESH, initialWorkspaceState, patchSlice, studyOf, withMessage, withNews, type ImportState, type PendingReplacement, type WorkspaceState } from "./workspaceState";

/** Long enough to read, so a small file does not flash the import card. */
const MIN_IMPORT_INDICATOR_MS = 500;

export type ProjectActions = ReturnType<typeof createProjectActions>;

type ProjectServices = Pick<WorkspaceServices, "loadSampleProject" | "createProject" | "importLocalProject" | "uploadModel" | "repairUploadedStepModel" | "getRunVariant" | "prepareBlobSaveToDisk">;

export interface ProjectCollaborators {
  runs: Pick<RunController, "abandon">;
  meshes: Pick<MeshController, "abandon" | "prepare">;
  persistence: PersistenceController;
  storage: Pick<ProjectStorage, "open">;
  results: Pick<ResultLoader, "read">;
}

/** What an opened project replaces: the project itself, or only its geometry. */
type Replacement = "new project" | "geometry";

/** "edited": the user changed the project first. "overtaken": another replacement started, or the project was deleted. */
type ReplacementOutcome = "shown" | "edited" | "overtaken";

/** Everything that puts another project, or another model, into the workspace. */
export function createProjectActions(runtime: WorkspaceRuntime, services: ProjectServices, { runs, meshes, persistence, storage, results }: ProjectCollaborators) {
  const { store, edits } = runtime;
  let current: AbortController | null = null;
  let importSequence = 0;

  /**
   * Runs one replacement. It is dropped when another starts or the user edits
   * the project before it finishes, so late work never overwrites newer work.
   * What a run, the mesher or the check of the answer writes into the project meanwhile goes with it.
   */
  async function replace<Loaded>(load: (signal: AbortSignal, isCurrent: () => boolean) => Promise<Loaded>, show: (loaded: Loaded) => void, startingFrom: ImportState["startingFrom"] = null): Promise<ReplacementOutcome> {
    current?.abort();
    store.update((state) => patchSlice(patchSlice(state, "notices", { startError: null }), "imports", { startingFrom }));
    const controller = new AbortController();
    current = controller;
    const edits = (state: WorkspaceState) => state.document.undo;
    let source = edits(store.getState());
    /** Without a project there is nothing to overwrite: the open one was deleted meanwhile. */
    const isUnedited = (state: WorkspaceState) => !state.document.project || edits(state) === source;
    const isCurrent = () => current === controller && !controller.signal.aborted && isUnedited(store.getState());
    const dropped = () => (current === controller && store.getState().document.project ? "edited" : "overtaken");
    const stopWatching = watch(store, edits, () => {
      const now = edits(store.getState());
      // The check of the answer took a finer mesh, which is no edit of the user's.
      if (now.at(-1)?.byCheck && now.at(-2) === source.at(-1)) source = now;
      if (!isUnedited(store.getState())) controller.abort();
    });
    try {
      const loaded = await load(controller.signal, isCurrent);
      if (!isCurrent()) return dropped();
      stopWatching();
      show(loaded);
      return "shown";
    } catch (error) {
      if (isCurrent()) throw error;
      return dropped();
    } finally {
      stopWatching();
      if (current === controller) endReplacement();
    }
  }

  function askSize(): void {
    store.update((state) => patchSlice(state, "imports", { sizeQuestion: "asked", drawsSize: true }));
  }

  function endReplacement(): void {
    current = null;
    store.update((state) => patchSlice(state, "imports", { startingFrom: null }));
  }

  function show(response: SampleProjectResponse, { replaces, step, untouched = false }: { replaces: Replacement; step?: StepId; untouched?: boolean }): void {
    // A run of the replaced project must not report into this one.
    runs.abandon();
    meshes.abandon("The project was replaced.");
    if (replaces === "new project") void persistence.leaveProject();
    store.update((state) => workspaceForProject(state, response, replaces, step));
    if (replaces === "new project") persistence.enterNewProject({ untouched });
  }

  function showStored(opened: OpenedProject): void {
    runs.abandon();
    meshes.abandon("The project was closed.");
    void persistence.leaveProject();
    const restored = restoredWorkspaceState(opened.record, opened.bundles);
    store.update((state) => withMessage(withDefaultView({
      ...restored,
      navigation: { ...restored.navigation, homeRequested: false },
      // The viewer stays mounted between projects and keeps counting from here.
      viewer: { ...restored.viewer, fitSignal: state.viewer.fitSignal, viewAxisSignal: state.viewer.viewAxisSignal },
      exports: state.exports,
      storage: state.storage,
      preferences: state.preferences,
      sheet: state.sheet
    }), `${opened.record.project.name} opened.`));
    persistence.adopt(opened);
  }

  function confirmReplacement(actionLabel: string, proceed: () => void): void {
    const { document, results: sessions } = store.getState();
    const studies = document.project?.studies ?? [];
    const losses = geometryReplacementLosses(studies, studies.filter((study) => sessions[study.id]).length);
    if (!losses.length) return proceed();
    ask({ actionLabel, losses, proceed });
  }

  function ask(pendingReplacement: PendingReplacement): void {
    store.update((state) => patchSlice(state, "imports", { pendingReplacement }));
  }

  /**
   * Opens another project. The open one stays in the library, so it is only at
   * risk when this browser could not store all of it; then the user decides first.
   */
  async function leaveFor(actionLabel: string, proceed: () => Promise<void>): Promise<void> {
    // What is typed belongs to the project that is left.
    const note = edits.untaken();
    const go = async () => {
      const { status } = store.getState().messages;
      await proceed();
      if (note) sayBefore(runtime, note, status);
    };
    const unsaved = await persistence.unsavedWork();
    if (!unsaved) return go();
    ask({ actionLabel, losses: [], unsavedProject: store.getState().document.project?.name, unsaved, proceed: () => void go() });
  }

  async function openSample(sample: SampleModelId, analysisType: SampleAnalysisType, load?: number): Promise<void> {
    try {
      const outcome = await replace(async () => {
        const response = await services.loadSampleProject(sample, analysisType);
        return load === undefined ? response : { ...response, project: withFirstLoad(response.project, load) };
      }, (response) => show(response, { replaces: "new project", step: "model", untouched: true }));
      if (outcome === "shown") {
        store.update((state) => patchSlice(state, "drafts", { sampleModel: sample, sampleAnalysisType: analysisType }));
        const isFirst = sample === FIRST_SAMPLE.id && analysisType === FIRST_SAMPLE.analysisType;
        if (isFirst || (load !== undefined && analysisType === "static_stress")) store.update(withLoadToPull);
        if (analysisType === "static_stress") void meshes.prepare();
      }
      if (outcome === "edited") failToOpen(notOpened("The sample"));
    } catch (error) {
      failToOpen(errorMessage(error, "Could not open the sample."));
    }
  }

  /** The studies are made before the part is read, which then goes into each of them. */
  async function createFrom(file: File, analysisTypes: readonly SupportedStudyType[]): Promise<void> {
    trackDetail("feature_category", "create");
    // Reading the part takes the same worker, where it would wait for them until it runs out of time.
    const { run, mesh } = store.getState();
    const task = run.active ? "simulation" : mesh.active ? "mesh generation" : mesh.convergence ? "mesh check" : null;
    runs.abandon();
    meshes.abandon(`Mesh generation stopped: ${file.name} is being read.`);
    if (run.active) say(runtime, `The simulation was stopped: ${file.name} is being read.`);
    const isForeign = isStepOfAnotherProgram(file);
    try {
      const outcome = await replace(async (signal, isCurrent) => {
        const { project: blank, displayModel } = await services.createProject();
        const project = analysisTypes.reduce((next, type) => ({ ...next, studies: [...next.studies, newStudy(type, next, displayModel)] }), blank);
        return services.uploadModel(project.id, file, project, { signal, isCurrent });
      }, (response) => show(response, { replaces: "new project", step: "model" }), { kind: "part", name: file.name });
      if (outcome === "shown" && await isForeign) askSize();
      if (outcome === "edited") failToOpen(notOpened(file.name));
    } catch (error) {
      trackDetail("error_import");
      failToOpen(`${errorMessage(error, `Could not open ${file.name}.`)}${task ? ` The ${task} of the open project was stopped.` : ""}`);
    }
  }

  async function openFileNow(file: File): Promise<void> {
    trackDetail("feature_category", "import");
    try {
      const outcome = await replace(() => services.importLocalProject(file), (response) => {
        show(response, { replaces: "new project" });
        persistence.noteFile(store.getState());
      }, { kind: "project", name: file.name });
      if (outcome === "edited") failToOpen(notOpened(file.name));
    } catch (error) {
      trackDetail("error_import");
      failToOpen(errorMessage(error, "Could not open the project file."));
    }
  }

  async function openStoredNow(id: string): Promise<void> {
    try {
      const outcome = await replace(async () => {
        const opened = await storage.open(id);
        if (!opened) throw new Error("This project could not be read from browser storage.");
        return opened;
      }, showStored);
      if (outcome === "edited") failToOpen(notOpened("The other project"));
    } catch (error) {
      failToOpen(errorMessage(error, "Could not open the project."));
    }
  }

  async function importModel(file: File): Promise<void> {
    const { document: { project }, run } = store.getState();
    if (!project) return;
    // Both work on the model that goes, and a solve would only slow the import down.
    runs.abandon();
    meshes.abandon("Mesh generation stopped: the part is being replaced.");
    const id = ++importSequence;
    const startedAt = Date.now();
    store.update((state) => withMessage(
      patchSlice(patchSlice(state, "notices", { importError: null, dismissedKey: null }), "imports", { active: { id, filename: file.name } }),
      "Reading the part…"
    ));
    const stopped = run.active ? " The simulation that was running was stopped." : "";
    const fail = (message: string, kept = "") => store.update((state) => withMessage(patchSlice(state, "notices", { importError: `${message}${kept}${stopped}` }), `${message}${kept}${stopped}`));
    const isForeign = isStepOfAnotherProgram(file);
    try {
      const outcome = await replace((signal, isCurrent) => services.uploadModel(project.id, file, project, { signal, isCurrent }), (response) => show(response, { replaces: "geometry" }));
      if (outcome === "shown" && await isForeign) askSize();
      if (outcome === "edited") fail(`${file.name} was not loaded because the project was edited while the file was being read. Import the file again.`);
      if (outcome === "overtaken") say(runtime, `${file.name} was not loaded because its project was closed or given another part.`);
    } catch (error) {
      trackDetail("error_import");
      fail(errorMessage(error, "Could not read the part."), " Your project is unchanged.");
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
        const bundle = resultBundleForSession(session) ?? await results.read(studyId, state);
        if (!bundle?.fields.length) throw new Error("The stored results are empty.");
        bundles[studyId] = await portableResultBundle(bundle, services.getRunVariant);
      } catch {
        unreadable.push(study.name);
      }
    }
    return { bundles, outdated, unreadable };
  }

  /** Says how it went; null when the user closed the file picker. A file can be written without everything the project has. */
  async function writeProjectFile(): Promise<{ saved: "all" | "part" | "nothing"; message: string } | null> {
    const state = store.getState();
    const { project, displayModel, activeStudyId } = state.document;
    if (!project || !displayModel) return null;
    const projectId = persistence.openProjectId();
    try {
      // The picker needs the click or key press that started this, so it opens before anything is read.
      const target = await services.prepareBlobSaveToDisk(suggestedProjectFilename(project.name), {
        description: "OpenFEA project",
        accept: { "application/json": [".json", ".openfea", ".opencae"] }
      });
      if (target === "cancelled") return null;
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
      const [headline, ...leftOut] = [
        resultsIncluded
          ? "Project saved to a file."
          : `Project saved to a file without its results. With them it would be larger than the ${MAX_LOCAL_PROJECT_FILE_BYTES / 1024 / 1024} MiB that OpenFEA can open.`,
        resultsIncluded && volumesLeftOut && "The values inside the parts were too large for the file. After opening it, run the simulation again to see colors on a section.",
        outdated.length > 0 && resultsLeftOut(outdated, "they are outdated"),
        unreadable.length > 0 && resultsLeftOut(unreadable, "they could not be read from this browser")
      ].filter((sentence) => sentence !== false);
      const complete = resultsIncluded && !leftOut.length;
      // Another project may have been opened since.
      if (complete && persistence.openProjectId() === projectId) persistence.noteFile(state);
      return { saved: complete ? "all" : "part", message: [headline, ...leftOut].join(" ") };
    } catch (error) {
      if (isAbortError(error)) return null;
      trackDetail("error_storage");
      return { saved: "nothing", message: errorMessage(error, "The project could not be saved.") };
    }
  }

  function confirmPending(): void {
    const { pendingReplacement } = store.getState().imports;
    store.update((state) => patchSlice(state, "imports", { pendingReplacement: null }));
    pendingReplacement?.proceed();
  }

  /** Whether what is being read is another model for the open project. */
  function readsForOpenProject(): boolean {
    const { active, repairing } = store.getState().imports;
    return active !== null || repairing;
  }

  /** Back to the open project. Another one that is still being read does not replace it; a model that is read for it does. */
  function returnToWorkspace(): void {
    if (!readsForOpenProject()) {
      current?.abort();
      endReplacement();
    }
    store.update((state) => patchSlice(state, "navigation", { homeRequested: false }));
  }

  return {
    showStored,

    /** A load takes the place of the one the sample has, in the same unit. */
    loadSample: (sample = store.getState().drafts.sampleModel, analysisType = store.getState().drafts.sampleAnalysisType, load?: number): Promise<void> =>
      leaveFor(`Loading the ${sampleOptionFor(sample).title} sample`, () => openSample(sample, analysisType, load)),

    /** A new project of the part in this file, with one study for each analysis, of which the first is open. */
    create: (file: File, analysisTypes: readonly SupportedStudyType[]): Promise<void> => leaveFor("Starting a new project", () => createFrom(file, analysisTypes)),

    openFile: (file: File): Promise<void> => leaveFor(`Opening ${file.name}`, () => openFileNow(file)),

    async openStored(id: string): Promise<void> {
      if (id === persistence.openProjectId() && store.getState().document.project) return returnToWorkspace();
      await leaveFor("Opening another project", () => openStoredNow(id));
    },

    uploadModel(file: File): void {
      confirmReplacement(`Replacing the part with ${file.name}`, () => void importModel(file));
    },

    async repairModel(): Promise<void> {
      const { document, imports } = store.getState();
      const { project } = document;
      if (!project || imports.repairing) return;
      store.update((state) => withMessage(patchSlice(state, "imports", { repairing: true }), "Closing the gaps…"));
      try {
        const outcome = await replace((signal, isCurrent) => services.repairUploadedStepModel(project.id, project, { signal, isCurrent }), (response) => show(response, { replaces: "geometry", step: "model" }));
        if (outcome === "edited") say(runtime, "The gaps were not closed because the project was edited meanwhile. Close them again.");
        if (outcome === "overtaken") say(runtime, "The gaps were not closed because the project was closed or given another part.");
      } catch (error) {
        say(runtime, `The gaps could not be closed: ${errorMessage(error, "Unknown error.")}`);
      } finally {
        store.update((state) => patchSlice(state, "imports", { repairing: false }));
      }
    },

    confirmPending,

    /** Writes the unsaved project to a file, then goes on. The question stays while the file does not hold all of it. */
    async savePendingFirst(): Promise<void> {
      const pending = store.getState().imports.pendingReplacement;
      const outcome = pending && await writeProjectFile();
      if (!outcome || store.getState().imports.pendingReplacement !== pending) return;
      say(runtime, outcome.message);
      if (outcome.saved !== "all") return ask({ ...pending, problem: undefined, ...(outcome.saved === "part" ? { incompleteFile: outcome.message, changedSinceFile: false } : { problem: outcome.message }) });
      // A run may have finished since the file was begun.
      const unsaved = await persistence.unsavedWork();
      if (store.getState().imports.pendingReplacement !== pending) return;
      if (unsaved) ask({ ...pending, unsaved, problem: undefined, incompleteFile: "The project changed while the file was being written.", changedSinceFile: true });
      else confirmPending();
    },

    cancelPending(): void {
      const { pendingReplacement } = store.getState().imports;
      store.update((state) => withMessage(patchSlice(state, "imports", { pendingReplacement: null }), pendingReplacement?.unsavedProject === undefined ? "Kept the part." : "Kept the open project."));
    },

    async saveToFile(): Promise<void> {
      const note = edits.untaken();
      const outcome = await writeProjectFile();
      if (outcome) say(runtime, note ? `${note} ${outcome.message}` : outcome.message);
    },

    /** Closes the open project and deletes it from the library. Another one that is being read still opens. */
    async deleteOpenProject(): Promise<void> {
      if (readsForOpenProject()) current?.abort();
      runs.abandon();
      meshes.abandon("The project was deleted.");
      const removed = persistence.discardProject();
      store.update((state) => {
        const empty = initialWorkspaceState();
        return { ...empty, viewer: { ...empty.viewer, fitSignal: state.viewer.fitSignal, viewAxisSignal: state.viewer.viewAxisSignal }, imports: { ...empty.imports, startingFrom: state.imports.startingFrom }, storage: { ...state.storage, recoveryNeeded: false }, preferences: state.preferences };
      });
      await removed;
    },

    showStart(): void {
      // The start screen takes the open forms off the page.
      edits.leave(() => store.update((state) => ({ ...patchSlice(patchSlice(state, "navigation", { homeRequested: true }), "notices", { startError: null }), popover: null })), ALL_FIELDS);
    },

    returnToWorkspace
  };
}

/** Such a file may have been written in the wrong unit. The parts that are built here were not. */
async function isStepOfAnotherProgram(file: File): Promise<boolean> {
  return /\.ste?p$/iu.test(file.name.trim()) && !(await file.slice(0, 2000).text()).includes("OpenFEA STEP writer");
}

/** The project of a sample, which has one study, with another size of its load. */
function withFirstLoad(project: Project, value: number): Project {
  return {
    ...project,
    studies: project.studies.map((study) => ({
      ...study,
      loads: study.loads.map((load, index) => (index === 0 ? { ...load, parameters: { ...load.parameters, value } } : load))
    }) as typeof study)
  };
}

/** Opens the load of a sample, so that its arrow has its handle. */
function withLoadToPull(state: WorkspaceState): WorkspaceState {
  const study = studyOf(state);
  const load = study?.loads[0];
  return study && load ? withNews(navigateToEntry(state, study, "load", load.id), "Pull the arrow on the part to change the load, then press Run simulation.") : state;
}

/** The workspace as it opens on a project that was just created, read from a file or given another part. */
function workspaceForProject(state: WorkspaceState, response: SampleProjectResponse, replaces: Replacement, step?: StepId): WorkspaceState {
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
    drafts: {
      ...state.drafts,
      // What was typed for another project is no default for this one. The sample picked on the start screen is not about a project.
      ...(replaces === "new project" ? { ...fresh.drafts, sampleModel: state.drafts.sampleModel, sampleAnalysisType: state.drafts.sampleAnalysisType } : {}),
      printLayerOrientation: undefined
    },
    viewer: { ...state.viewer, plainViews: {}, captureViewMode: null, renderBounds: null, sectionPlane: fresh.viewer.sectionPlane, probes: [], probeLimitReached: false, judgeLine: null, pulled: null, markedElements: null, highlightedBodyId: null, modeIndex: firstModeIndex(data) },
    playback: { ...fresh.playback, fps: state.playback.fps, reverseLoop: state.playback.reverseLoop },
    mesh: IDLE_MESH,
    imports: { ...state.imports, sizeQuestion: null },
    notices: fresh.notices,
    messages: { ...state.messages, news: null },
    storage: { ...state.storage, recoveryNeeded: false }
  });
  return withMessage(patchSlice(opened, "navigation", { activeStep: step ?? (data ? "results" : "model") }), response.message ?? "Project opened.");
}

function importedSessions(project: Project, response: SampleProjectResponse): ResultSessions {
  return Object.entries(resultBundlesByStudy({ ...response, project })).reduce<ResultSessions>((sessions, [studyId, bundle]) => {
    const study = studyById(project, studyId);
    if (!study || !bundle.fields.length) return sessions;
    const runId = bundle.completedRunId ?? bundle.activeRunId ?? "";
    const session = { runId, storedAs: newFileResultsKey(), elapsedMs: null, inputsSignature: null, outdatedBy: response.resultsOutdatedBy ?? null };
    const referenced = resultSessionReducer(sessions, { type: "referenced", studyId, session, currentSignature: runInputsSignature(project, study, response.displayModel) });
    return resultSessionReducer(referenced, { type: "loaded", studyId, runId, bundle });
  }, {});
}

function notOpened(name: string): string {
  return `${name} was not opened because the project was edited meanwhile. Open it again.`;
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
