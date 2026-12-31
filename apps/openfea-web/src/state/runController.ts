import { isBucklingResultSummary, isModeShapeResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, RunEvent, RunTimingEstimate, Study } from "@openfea/schema";
import { columnOfResult, loadColumns, missingQuantity } from "@openfea/study-core";
import { STUDY_TYPE_LABELS } from "@openfea/study-core/studyTypeLabels";
import { durationBucket, isAnalyticsEnabled, trackDetail, trackUsage } from "../analytics";
import type { RunSubscription } from "../lib/api";
import type { LocalResultBundle } from "../projectFile";
import { matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { hasDynamicPlaybackFrames } from "../resultFields";
import { resultModesForSummary } from "../resultModes";
import { createRunRecord, withRunRecord } from "../runHistory";
import { describeRunFailure } from "../runFailure";
import { formatResultNumber } from "../unitDisplay";
import { entryOf } from "./entryCommands";
import { missingText } from "./gaps";
import { setMeshSizingInStudy, type MeshSizing } from "./meshCommands";
import { navigateToStep, withPlainView } from "./navigation";
import { ALL_FIELDS, OUTSIDE_SHEET } from "./openEdits";
import { amendProject, commitProject, replaceStudy, studyById, type DocumentState } from "./projectDocument";
import { firstModeIndex, isUnstoredRun, resultsCameWithFile, resultSessionReducer, type ResultData } from "./resultSession";
import { meshFits, meshInputsSignature, runInputsSignature } from "./runInputs";
import { errorMessage, log, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { IDLE_RUN, patchSlice, reasonAfterMeshing, sessionOf, studyOf, withMessage, withNews, type WorkspaceState } from "./workspaceState";

export type RunController = ReturnType<typeof createRunController>;

type RunServices = Pick<WorkspaceServices, "runSimulation" | "subscribeToRun" | "getResults" | "getRunVariant" | "cancelRun">;

/** What one run solves, fixed when it starts so edits made meanwhile are noticed. */
interface RunInputs {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  /** For a run on another mesh than the study has: the mesh settings of the study itself, which takes that mesh only once it is solved. */
  unsized?: Study["meshSettings"];
}

export interface FinishedRun extends RunInputs {
  runId: string;
  bundle: LocalResultBundle;
}

export function createRunController(runtime: WorkspaceRuntime, services: RunServices, hooks: { onResultsNotStored?: () => void; onFinished?: (run: FinishedRun, before: WorkspaceState) => void } = {}) {
  const { store, select, edits } = runtime;
  let subscription: RunSubscription | null = null;
  // Each start, stop or project change takes a new number; work holding an old one is ignored.
  let generation = 0;
  let variantGeneration = 0;

  function detach(): void {
    generation += 1;
    subscription?.close();
    subscription = null;
  }

  function fail(studyId: string, reason: string, code?: string): void {
    trackUsage("solver_failed");
    trackDetail("error_solver");
    store.update((state) => {
      const study = studyById(state.document.project, studyId);
      const failure = study ? describeRunFailure(study, reason, code) : { message: reason };
      return withMessage({ ...state, run: { ...IDLE_RUN, failure: { studyId, ...failure } } }, `The run failed: ${reason}`);
    });
  }

  function whyNotReady(state: WorkspaceState): string {
    const gaps = select.gaps(state);
    if (!gaps.length) return state.mesh.convergence ? "The mesh check is still running. Stop it first." : "Simulation is already running.";
    return `Missing before it can run: ${missingText(gaps)}`;
  }

  /**
   * Without `commits` what somebody types at the moment stays in its field: for a run that no press of theirs started.
   * With a `sizing` it solves the study on that mesh. The study takes the mesh and the results together at the end,
   * so until then, and wherever the run does not come to its end, nothing of the project is changed.
   */
  async function start({ commits = true, sizing }: { commits?: boolean; sizing?: MeshSizing } = {}): Promise<void> {
    if (commits && !edits.commit()) return;
    const state = store.getState();
    const { project, displayModel } = state.document;
    const own = studyOf(state);
    if (!project || !displayModel || !own) return;
    const resized = sizing && setMeshSizingInStudy(own, sizing, project.unitSystem)?.study;
    const study = resized ?? own;
    if (!select.canSolve(state)) return say(runtime, whyNotReady(state));
    // Solver eligibility reads the display dimensions, which the viewer
    // measures after its first frame.
    if (!displayModel.dimensions) {
      const message = "The part is still being measured. Wait until it appears, then run again.";
      store.update((current) => withMessage(patchSlice(current, "run", { failure: { studyId: study.id, message } }), message));
      return;
    }
    detach();
    const run = generation;
    const inputs: RunInputs = resized
      ? { project: replaceStudy(project, study), study, displayModel, unsized: own.meshSettings }
      : { project, study, displayModel };
    const startedAt = isAnalyticsEnabled() ? performance.now() : null;
    trackDetail("feature_category", "solve");
    store.update((current) => withMessage(withMessage({
      ...current,
      playback: { ...current.playback, playing: false },
      // Dismissing the notice for an earlier run was not about this one.
      notices: { ...current.notices, failed: null },
      answerRule: { ...current.answerRule, failed: false },
      run: { ...IDLE_RUN, active: { studyId: study.id, runId: null }, phase: "The run is starting." }
    }, "The run is starting."), runSetupMessage(study)));

    let runId: string;
    try {
      const response = await services.runSimulation(study.id, study, displayModel, {
        onRunStatus: (message) => log(runtime, message),
        resultRenderBounds: state.viewer.renderBounds,
        customMaterials: project.customMaterials,
        projectStudies: project.studies,
        onStudyMeshed: (meshed) => {
          if (run === generation) keepRunMesh(inputs, meshed);
        }
      });
      runId = response.run.id;
      if (run !== generation) {
        // Stopped before the solver had answered.
        await services.cancelRun(runId).catch(() => undefined);
        return;
      }
      store.update((current) => withMessage(patchSlice(current, "run", { active: { studyId: study.id, runId } }), response.message));
    } catch (error) {
      if (run === generation) fail(study.id, errorMessage(error, "The simulation could not start."));
      return;
    }

    subscription = services.subscribeToRun(runId, (event) => {
      if (run !== generation) return;
      void handleEvent(run, runId, inputs, event, startedAt);
    });
  }

  /**
   * The mesh a run built for itself is worth keeping while it still fits the
   * study. Only the mesh is taken: the run's study copy also carries solver
   * routing, and lacks edits made since it started.
   */
  function keepRunMesh(inputs: RunInputs, meshed: Study): void {
    const before = inputs.study;
    inputs.study = { ...before, meshSettings: meshed.meshSettings };
    store.update((state) => ({
      ...state,
      document: amendProject(state.document, reasonAfterMeshing(state, before.id), (project) => {
        const current = studyById(project, before.id);
        return current && meshFits(meshed.meshSettings, { project: inputs.project, study: before }, { project, study: current })
          ? replaceStudy(project, { ...current, meshSettings: meshed.meshSettings })
          : project;
      })
    }));
  }

  async function handleEvent(run: number, runId: string, inputs: RunInputs, event: RunEvent, startedAt: number | null): Promise<void> {
    const studyId = inputs.study.id;
    const timing = timingFromRunEvent(event);
    store.update((state) => withMessage(patchSlice(state, "run", {
      timing,
      ...(typeof event.progress === "number" ? { progress: event.progress } : {}),
      ...(event.message ? { phase: event.message } : {})
    }), messageWithEta(event)));
    if (event.type === "cancelled" || event.type === "error") {
      detach();
      if (event.type === "error") fail(studyId, event.message || "The solver gave no reason.", event.code);
      else store.update((state) => ({ ...state, run: { ...IDLE_RUN, stoppedStudyId: studyId } }));
      return;
    }
    if (event.type !== "complete") return;
    trackUsage("solver_completed");
    if (startedAt !== null) {
      trackUsage("operation_latency", performance.now() - startedAt);
      const bucket = durationBucket(performance.now() - startedAt);
      if (bucket) trackDetail("solver_latency", bucket);
    }
    subscription?.close();
    subscription = null;
    let bundle: LocalResultBundle;
    try {
      bundle = await services.getResults(runId, { projectId: inputs.study.projectId, studyId });
    } catch (error) {
      if (run === generation) fail(studyId, errorMessage(error, "The results could not be loaded."));
      return;
    }
    if (run !== generation) return;
    generation += 1;
    if (inputs.study.type === "dynamic_structural" && (!isStructuralResultSummary(bundle.summary) || !hasDynamicPlaybackFrames(bundle.summary, bundle.fields))) {
      fail(studyId, "The results over time hold no saved moments.");
      return;
    }
    if (isBucklingResultSummary(bundle.summary) && !bundle.summary.modes.length) {
      const { warning, reference: { yieldLoadFactor } } = bundle.summary;
      fail(studyId, [warning ?? "No buckling shape was found.", yieldLoadFactor === undefined ? "" : `The material yields at ${formatResultNumber(yieldLoadFactor)} times the load.`].filter(Boolean).join(" "), "no-buckling-shape");
      return;
    }
    // An open table stays beside the results, except in one column.
    const stay = edits.any(matchesMedia(ONE_COLUMN_QUERY) ? ALL_FIELDS : OUTSIDE_SHEET) || asksForNumber(store.getState());
    const before = store.getState();
    store.update((state) => completeRun(state, { runId, inputs, bundle, elapsedMs: timing?.elapsedMs ?? null, stay }, select));
    if (inputs.unsized !== undefined && store.getState().results[studyId]?.runId !== runId) return;
    hooks.onFinished?.({ ...inputs, runId, bundle }, before);
    if (isUnstoredRun(bundle)) {
      trackDetail("error_storage");
      say(runtime, "These results are too large for this browser's storage. They are lost when you close this page or open another project. Save the project to a file to keep them.");
      hooks.onResultsNotStored?.();
    }
    const truncation = truncationMessageForDiagnostics(bundle.summary.diagnostics);
    if (truncation) say(runtime, truncation);
  }

  return {
    start,

    /** Stops the active run. The study keeps the results it had before. */
    async stop(): Promise<void> {
      const { active } = store.getState().run;
      if (!active) return;
      detach();
      store.update((state) => ({ ...state, run: { ...IDLE_RUN, stoppedStudyId: active.studyId }, playback: { ...state.playback, playing: false } }));
      if (!active.runId) {
        log(runtime, "Simulation stopped.");
        return;
      }
      try {
        const response = await services.cancelRun(active.runId);
        log(runtime, response.message);
      } catch (error) {
        say(runtime, errorMessage(error, "Simulation stopped."));
      }
    },

    /** Forgets the active run because its project was closed. The solver is told to stop. */
    abandon(): void {
      const { active } = store.getState().run;
      detach();
      variantGeneration += 1;
      if (active?.runId) void services.cancelRun(active.runId).catch(() => undefined);
      store.update((state) => (state.run === IDLE_RUN ? state : { ...state, run: IDLE_RUN }));
    },

    /** Shows another load case, combination or envelope of the active study's run. */
    async showVariant(variantId: string): Promise<void> {
      const state = store.getState();
      const session = sessionOf(state);
      const studyId = state.document.activeStudyId;
      if (!session?.data || !studyId || variantId === session.data.activeVariantId) return;
      const { runId } = session;
      const request = ++variantGeneration;
      try {
        const held = session.data.variants.find((candidate) => candidate.id === variantId);
        // A run of this browser can have the id that the file names, but its results did not come with the file.
        if (!held && resultsCameWithFile(session)) throw new Error("The project file does not hold the results of this load case, so run the simulation to see them.");
        const variant = held ?? await services.getRunVariant(runId, variantId);
        if (request !== variantGeneration) return;
        store.update((current) => {
          const next = {
            ...current,
            results: resultSessionReducer(current.results, { type: "variantShown", studyId, runId, variant }),
            run: { ...current.run, failure: null },
            notices: { ...current.notices, failed: null },
            playback: { ...current.playback, frameIndex: 0, framePosition: 0, ordinalPosition: 0, playing: false }
          };
          return withMessage(next, `Showing ${session.data!.variantRefs.find(({ id }) => id === variantId)?.name ?? variant.name}.`);
        });
      } catch (error) {
        if (request !== variantGeneration) return;
        const message = errorMessage(error, "The results of this load case could not be loaded.");
        store.update((current) => withMessage(patchSlice(current, "notices", { failed: { title: "Load case not shown", message }, dismissedKey: null }), message));
      }
    }
  };
}

/** Whether the open support or load still waits for a number. */
function asksForNumber(state: WorkspaceState): boolean {
  const { openEntry } = state.navigation;
  const study = studyOf(state);
  const entry = openEntry && study && entryOf(study, openEntry);
  return Boolean(entry && missingQuantity(entry));
}

/**
 * The document once its study has the mesh it was solved on. That is one undo step, and only while nobody touched
 * the mesh settings since the run started: a size that was chosen again is a choice too, although it is the one from before.
 * Somebody who chose the solved size made that step already. Null where the study was changed otherwise:
 * what was solved is neither the study before the change nor the one after it.
 */
function withSolvedMesh(state: WorkspaceState, { project: solvedProject, study: solved, displayModel, unsized }: RunInputs): DocumentState | null {
  const { document } = state;
  const { project } = document;
  const study = studyById(project, solved.id);
  if (!project || !study) return null;
  const meshed = replaceStudy(project, { ...study, meshSettings: solved.meshSettings });
  if (runInputsSignature(meshed, studyById(meshed, solved.id)!, document.displayModel) !== runInputsSignature(solvedProject, solved, displayModel)) return null;
  if (study.meshSettings === unsized) return commitProject(document, { label: "Edit mesh size", byCheck: true }, meshed);
  const isChosen = meshInputsSignature(project, study) === meshInputsSignature(solvedProject, solved);
  return isChosen ? amendProject(document, reasonAfterMeshing(state, study.id), () => meshed) : null;
}

/** With `stay`, a form is in use in the open step, so the results are only announced. */
function completeRun(state: WorkspaceState, { runId, inputs, bundle, elapsedMs, stay }: { runId: string; inputs: RunInputs; bundle: LocalResultBundle; elapsedMs: number | null; stay: boolean }, select: WorkspaceRuntime["select"]): WorkspaceState {
  const before = studyById(state.document.project, inputs.study.id);
  if (!before || before.type !== inputs.study.type) {
    return withNews({ ...state, run: IDLE_RUN }, "The run is done, but its study was deleted meanwhile, so its results are not kept.");
  }
  const solvedDocument = inputs.unsized === undefined ? state.document : withSolvedMesh(state, inputs);
  const study = studyById(solvedDocument?.project ?? null, inputs.study.id);
  if (!solvedDocument?.project || !study) {
    return withNews({ ...state, run: IDLE_RUN }, "The finer mesh is solved, but the study was changed meanwhile, so its results are not kept.");
  }
  const { project, displayModel, activeStudyId } = solvedDocument;
  const results = resultSessionReducer(state.results, {
    type: "completed",
    studyId: study.id,
    runId,
    bundle,
    inputsSignature: runInputsSignature(inputs.project, inputs.study, inputs.displayModel),
    currentSignature: runInputsSignature(project, study, displayModel),
    elapsedMs
  });
  const record = createRunRecord({ runId, project: inputs.project, study: inputs.study, displayModel: inputs.displayModel, bundle });
  const document = record ? { ...solvedDocument, project: withRunRecord(withCopyKey(project, study.id, state.results[study.id]), record) } : solvedDocument;
  const finished = withPlainView({ ...state, document, results, run: IDLE_RUN }, null, study.id);
  if (study.id !== activeStudyId) return withNews(finished, `Results for ${study.name} are ready.`);
  const data = results[study.id]?.data ?? null;
  const shownId = data && (variantLookedAt(state, study, data) ?? select.cases(finished).find(({ worst }) => worst)?.id);
  const shownVariant = data && shownId !== data.activeVariantId ? data.variants.find(({ id }) => id === shownId) : undefined;
  const shown: WorkspaceState = {
    ...finished,
    ...(shownVariant ? { results: resultSessionReducer(results, { type: "variantShown", studyId: study.id, runId, variant: shownVariant }) } : {}),
    viewer: { ...finished.viewer, ...resultViewAfterRun(data), opensOnGoal: true },
    playback: { ...finished.playback, frameIndex: 0, framePosition: 0, ordinalPosition: 0, playing: false }
  };
  if (!stay || state.navigation.activeStep === "results") return navigateToStep(shown, "results");
  return withMessage(patchSlice(shown, "notices", { readyRunId: runId }), "Go to Results to see the finished run.");
}

/** The result of the load case, or the envelope, that the part showed before the run. */
function variantLookedAt(state: WorkspaceState, study: Study, { variantRefs }: ResultData): string | undefined {
  const before = sessionOf(state)?.data;
  const last = before?.variantRefs.find(({ id }) => id === before.activeVariantId);
  const columns = loadColumns(study);
  const columnId = state.viewer.shownCaseId ?? (last && columnOfResult(columns, last)?.id);
  return variantRefs.find((variant) => (columnId === undefined ? last?.kind === "envelope" && variant.kind === "envelope" : columnOfResult(columns, variant)?.id === columnId))?.id;
}

/** The results of a file go when a run replaces them, and leave a light copy under the key they were stored by. */
function withCopyKey(project: Project, studyId: string, replaced: WorkspaceState["results"][string] | undefined): Project {
  if (!replaced?.data || !resultsCameWithFile(replaced)) return project;
  return { ...project, runHistory: project.runHistory?.map((record) => (record.studyId === studyId && record.runId === replaced.runId && record.importedFromFile ? { ...record, keptAs: replaced.storedAs } : record)) };
}

/** A finished run opens on the result its analysis is about. */
function resultViewAfterRun(data: ResultData | null): Partial<WorkspaceState["viewer"]> {
  if (!data) return {};
  const [resultMode] = resultModesForSummary(data.summary);
  return {
    ...(resultMode ? { resultMode } : {}),
    ...(isModeShapeResultSummary(data.summary) ? { modeIndex: firstModeIndex(data) } : {})
  };
}

/** What goes into the run, for the log. */
function runSetupMessage(study: Study): string {
  const counted = (list: readonly unknown[], noun: string) => `${list.length} ${noun}${list.length === 1 ? "" : "s"}`;
  return `${STUDY_TYPE_LABELS[study.type].label}: ${counted(study.materialAssignments, "material")}, ${counted(study.constraints, "support")}, ${counted(study.loads, "load")}.`;
}

/**
 * What the solver reduced to fit browser memory, or null when it ran as asked.
 * The pipeline records `{ requested, applied }` for each reduced setting.
 */
export function truncationMessageForDiagnostics(diagnostics: unknown): string | null {
  if (!Array.isArray(diagnostics)) return null;
  for (const diagnostic of diagnostics) {
    if (!diagnostic || typeof diagnostic !== "object") continue;
    const record = diagnostic as { id?: unknown; truncation?: unknown };
    if (record.id !== "core-local-resource-limits" && record.id !== "core-cloud-resource-limits") continue;
    const truncation = record.truncation as Record<string, { requested?: unknown; applied?: unknown }> | undefined;
    if (!truncation || typeof truncation !== "object") continue;
    const parts: string[] = [];
    const describe = (label: string, key: string, format: (value: number) => string) => {
      const entry = truncation[key];
      if (typeof entry?.requested !== "number" || typeof entry.applied !== "number") return;
      parts.push(`${label} ${format(entry.applied)} instead of ${format(entry.requested)}`);
    };
    const seconds = (value: number) => `${Number(value.toPrecision(3))} s`;
    describe("saved moments", "maxFrames", (value) => `${Math.round(value)}`);
    describe("end time", "endTime", seconds);
    describe("time step", "timeStep", seconds);
    describe("output interval", "outputInterval", seconds);
    describe("tolerance", "tolerance", (value) => `${value}`);
    if (parts.length) return `Adjusted to what this browser can solve: ${parts.join(", ")}.`;
  }
  return null;
}

export function timingFromRunEvent(event: RunEvent): RunTimingEstimate | null {
  const timing: RunTimingEstimate = {};
  if (Number.isFinite(event.elapsedMs)) timing.elapsedMs = event.elapsedMs;
  if (Number.isFinite(event.estimatedDurationMs)) timing.estimatedDurationMs = event.estimatedDurationMs;
  if (Number.isFinite(event.estimatedRemainingMs)) timing.estimatedRemainingMs = event.estimatedRemainingMs;
  return Object.keys(timing).length ? timing : null;
}

export function messageWithEta(event: RunEvent): string {
  if (event.type === "complete" || event.type === "cancelled" || event.type === "error") return event.message;
  const remainingMs = event.estimatedRemainingMs;
  if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs)) return event.message;
  return remainingMs <= 1500 ? `${event.message} Almost done.` : `${event.message} About ${formatLogDuration(remainingMs)} remaining.`;
}

function formatLogDuration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const remainder = seconds % 60;
  return remainder ? `${Math.floor(seconds / 60)}m ${remainder}s` : `${Math.floor(seconds / 60)}m`;
}
