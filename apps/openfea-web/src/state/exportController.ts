import { isModalResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, Study } from "@openfea/schema";
import { trackDetail, trackUsage } from "../analytics";
import { createCaptureQueue, reportCapturesAreCurrent } from "../report/captureResultViews";
import { pngDataUrlToBlob, suggestedResultPngFilename } from "../report/resultPngExport";
import type { SelectedResultExportFormat, SelectedResultExportInput, SelectedResultState } from "../report/selectedResultExport";
import { resolvedDeformation } from "../resultDeformation";
import { rebaseSafetyFactorSummary } from "../safetyFactorBasis";
import { buildOpenFeaCoreModelForStudy } from "../workers/openfeaCoreSolve";
import type { PlaybackController } from "./playbackController";
import { resultSessionReducer, type ResultData, type ResultSession } from "./resultSession";
import { errorMessage, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { shallowEqual, watch } from "./store";
import { isSolverRunning, patchSlice, sessionOf, studyOf, withMessage, type ExportState, type WorkspaceState } from "./workspaceState";

/** Outdated results stay viewable but never leave the app as a report or export. */
export const STALE_RESULTS_EXPORT_MESSAGE = "These results are outdated: the study changed since the last run. Re-run the simulation before generating a report or export.";
const LARGE_VIEWER_BYTES = 50 * 1024 * 1024;
const BOUNDARY_VIEW_TIMEOUT_MS = 10_000;
const exportTools = () => import("./exportTools");

export type ExportController = ReturnType<typeof createExportController>;

type ExportServices = Pick<WorkspaceServices, "captureResultViews" | "saveRunReportCaptures" | "prepareBlobSaveToDisk">;
type ViewerCapture = () => Promise<string>;

interface ShownResult {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  session: ResultSession;
  data: ResultData;
}

export function createExportController(runtime: WorkspaceRuntime, services: ExportServices, playback: Pick<PlaybackController, "showFrame" | "setPlaying">) {
  const { store, select } = runtime;
  // Report figures and PNG exports read the same canvas, one at a time.
  const captureQueue = createCaptureQueue();
  let viewerCapture: ViewerCapture | null = null;
  let boundaryViewWaiters: Array<() => void> = [];

  type ExportKind = "report" | "png" | "html" | "data";

  function patchExport<Kind extends ExportKind>(kind: Kind, patch: Partial<ExportState[Kind]>): void {
    store.update((state) => patchSlice(state, "exports", { [kind]: { ...state.exports[kind], ...patch } }));
  }

  /** The active study's results, or null after saying why they cannot be exported. */
  function exportable(kind: ExportKind, missingMessage: string): ShownResult | null {
    const state = store.getState();
    const { project, displayModel } = state.document;
    const study = studyOf(state);
    const session = sessionOf(state);
    if (!project || !displayModel || !study || !session?.data?.fields.length) {
      patchExport(kind, { error: missingMessage });
      return null;
    }
    if (session.outdatedBy) {
      patchExport(kind, { error: STALE_RESULTS_EXPORT_MESSAGE });
      return null;
    }
    return { project, study, displayModel, session, data: session.data };
  }

  /** The export's busy flag, failure text and usage events around `work`, which returns the message for a saved file. */
  async function runExport<Kind extends ExportKind>(kind: Kind, busy: ExportState[Kind]["busy"], idle: ExportState[Kind]["busy"], failureMessage: string, work: () => Promise<string | null>): Promise<void> {
    patchExport(kind, { busy, error: null } as Partial<ExportState[Kind]>);
    try {
      const message = await work();
      if (message === null) return;
      trackUsage("export_completed");
      say(runtime, message);
    } catch (error) {
      const message = errorMessage(error, failureMessage);
      trackUsage("export_failed");
      trackDetail("error_export");
      patchExport(kind, { error: message } as Partial<ExportState[Kind]>);
      say(runtime, message);
    } finally {
      patchExport(kind, { busy: idle } as Partial<ExportState[Kind]>);
    }
  }

  return {
    /** The viewer offers its canvas once it can draw, and withdraws it with null. */
    registerViewerCapture(capture: ViewerCapture | null): void {
      viewerCapture = capture;
      if (capture) store.update((state) => patchSlice(state, "exports", { viewerRevision: state.exports.viewerRevision + 1 }));
    },

    /** The viewer has drawn the model itself, so a boundary-conditions figure can be taken. */
    modelViewReady(): void {
      const waiters = boundaryViewWaiters;
      boundaryViewWaiters = [];
      waiters.forEach((resolve) => resolve());
    },

    async exportPng(): Promise<void> {
      const state = store.getState();
      const field = select.activeResultSelection(state).scalarField;
      const missingMessage = "Open a rendered result field before exporting a PNG.";
      if (!field || state.viewer.viewMode !== "results") return patchExport("png", { error: missingMessage });
      const shown = exportable("png", missingMessage);
      if (!shown) return;
      const { resultMode, stressComponent } = state.viewer;
      const suggestedName = suggestedResultPngFilename({ projectName: shown.project.name, resultMode, stressComponent: resultMode === "stress" ? stressComponent : undefined, field });
      await runExport("png", true, false, "Could not export the current result image.", async () => {
        // The save picker needs the click that started this, so it opens before the capture is queued.
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "PNG result image", accept: { "image/png": [".png"] } });
        if (target === "cancelled") return null;
        const png = await captureQueue.enqueue(async () => {
          if (!viewerCapture) throw new Error("The 3D result view is still loading. Wait for it to appear, then export again.");
          return viewerCapture();
        });
        await target.save(pngDataUrlToBlob(png));
        return `Exported ${suggestedName}.`;
      });
    },

    async exportHtml(): Promise<void> {
      const shown = exportable("html", "Run a result with a solver surface mesh before exporting the offline viewer.");
      if (!shown) return;
      const { surfaceMesh } = shown.data;
      if (!surfaceMesh) return patchExport("html", { error: "Run a result with a solver surface mesh before exporting the offline viewer." });
      const state = store.getState();
      await runExport("html", true, false, "Could not export the offline result viewer.", async () => {
        const { buildResultViewerHtml, suggestedResultHtmlFilename } = await exportTools();
        const suggestedName = suggestedResultHtmlFilename(shown.project.name);
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "Self-contained OpenFEA result viewer", accept: { "text/html": [".html"] } });
        if (target === "cancelled") return null;
        const html = buildResultViewerHtml({
          project: shown.project,
          study: shown.study,
          displayModel: shown.displayModel,
          summary: select.basisSummary(state) ?? shown.data.summary,
          fields: select.basisFields(state),
          surfaceMesh,
          ...(isStructuralResultSummary(shown.data.summary) ? { safetyFactorBasis: select.safetyFactorBasis(state).shortLabel } : {})
        });
        const blob = new Blob([html], { type: "text/html;charset=utf-8" });
        if (blob.size > LARGE_VIEWER_BYTES && !window.confirm(`The offline viewer is ${(blob.size / 1024 / 1024).toFixed(1)} MB. Save it anyway?`)) return null;
        await target.save(blob);
        return `Exported ${suggestedName}.`;
      });
    },

    async exportData(format: SelectedResultExportFormat): Promise<void> {
      const missingMessage = "Run an analysis with a canonical solver mesh before exporting raw result data.";
      const shown = exportable("data", missingMessage);
      if (!shown) return;
      const { surfaceMesh } = shown.data;
      if (!surfaceMesh) return patchExport("data", { error: missingMessage });
      const state = store.getState();
      await runExport("data", format, null, `Could not export the selected result as ${format.toUpperCase()}.`, async () => {
        const variant = shown.data.variantRefs.find((reference) => reference.id === shown.data.activeVariantId);
        const input: SelectedResultExportInput = {
          projectName: shown.project.name,
          projectSchemaVersion: shown.project.schemaVersion,
          analysisType: shown.study.type,
          ...(variant ? { variant: { id: variant.id, name: variant.name } } : {}),
          state: selectedStateForExport(shown.data.summary, shown.data.fields, state.viewer.modeIndex, shownFrameIndex(state)),
          model: buildOpenFeaCoreModelForStudy(shown.study, shown.displayModel, shown.project.customMaterials).model,
          surfaceMesh,
          fields: select.basisFields(state),
          ...(isStructuralResultSummary(shown.data.summary) ? { safetyFactorBasis: select.safetyFactorBasis(state).description } : {})
        };
        const { buildSelectedResultExport, selectedResultExportFilename } = await exportTools();
        const suggestedName = selectedResultExportFilename(input, format);
        const target = await services.prepareBlobSaveToDisk(suggestedName, format === "csv"
          ? { description: "OpenFEA selected-state result CSV", accept: { "text/csv": [".csv"] } }
          : { description: "VTK XML unstructured-grid result", accept: { "application/vnd.vtk.vtu+xml": [".vtu"] } });
        if (target === "cancelled") return null;
        const exported = buildSelectedResultExport(input, format);
        await target.save(new Blob(exported.parts, { type: exported.mimeType }));
        return `Exported ${suggestedName} (${exported.selectedFields.length} canonical fields, selected state only).`;
      });
    },

    async generateReport(options?: { targetSafetyFactor?: number }): Promise<void> {
      if (isSolverRunning(store.getState())) return patchExport("report", { error: "Wait for the active solve to finish before generating a report." });
      const shown = exportable("report", "Run a simulation before generating a report.");
      if (!shown) return;
      const { project, study, displayModel, session, data } = shown;
      const { captures } = data;
      if (!captures || !reportCapturesAreCurrent(captures, data.fields, boundaryConditionCount(study) > 0)) {
        return patchExport("report", { error: "Report images are still being saved with this simulation. Wait for image preparation to finish, then generate the report again." });
      }
      const state = store.getState();
      const generatedAt = new Date();
      await runExport("report", true, false, "Could not generate the simulation report.", async () => {
        const { buildReportData, suggestedReportFilename } = await exportTools();
        const suggestedName = suggestedReportFilename(project.name, generatedAt);
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "PDF report", accept: { "application/pdf": [".pdf"] } });
        if (target === "cancelled") return null;
        const safetyFactorBasis = select.safetyFactorBasis(state);
        const reportData = buildReportData({
          project,
          study,
          displayModel,
          bodyIds: select.modelBodyIds(state),
          resultSummary: rebaseSafetyFactorSummary(data.summary, safetyFactorBasis.factor),
          resultFields: select.basisFields(state),
          safetyFactorBasis,
          solverMeshSummary: data.solverMeshSummary,
          convergenceRecords: project.convergenceRecords?.filter((record) => record.studyId === study.id),
          runTiming: session.elapsedMs === null ? null : { elapsedMs: session.elapsedMs },
          unitSystem: select.unitSystem(state),
          captures,
          generatedAt,
          exaggeration: state.viewer.stressExaggeration,
          // The slider multiplies an automatic fit, so the caption needs the
          // factor the viewer applied, not the slider's value.
          resolvedDeformation: resolvedDeformation({
            surfaceMesh: data.surfaceMesh,
            resultFields: data.fields,
            resultMode: state.viewer.resultMode,
            deformationScale: state.viewer.stressExaggeration,
            showDeformed: state.viewer.showDeformed
          }),
          showDeformed: state.viewer.showDeformed,
          targetSafetyFactor: options?.targetSafetyFactor
        });
        const { renderReportPdf } = await import("../report/reportPdf");
        await target.save(await renderReportPdf(reportData));
        return `Exported ${suggestedName}.`;
      });
    },

    /** Captures the report's figures through the viewer once results are on screen. */
    start(): () => void {
      const stopCapturing = watch(store, captureInputs, (inputs) => (inputs.ready && viewerCapture ? captureFigures(inputs, viewerCapture) : undefined), shallowEqual);
      // The save picker must open while the click still counts, so an export cannot wait for the download then.
      const stopPreparing = watch(store, (state) => Boolean(sessionOf(state)?.data), (ready) => { if (ready) void exportTools().catch(() => undefined); });
      return () => {
        stopPreparing();
        stopCapturing();
      };
    }
  };

  /** The frame on screen, rounded to a computed one while playback is between two. */
  function shownFrameIndex(state: WorkspaceState): number {
    return state.playback.playing ? nearestFrameIndex(select.frameIndexes(state), select.visualFramePosition(state)) : state.playback.frameIndex;
  }

  function captureInputs(state: WorkspaceState) {
    const session = sessionOf(state);
    const data = session?.data ?? null;
    const captureBoundaryView = boundaryConditionCount(studyOf(state)) > 0;
    return {
      // Results solved before a figure was added gain it when they are next shown.
      ready: Boolean(data?.fields.length) && state.viewer.viewMode === "results" && !(data?.captures && reportCapturesAreCurrent(data.captures, data.fields, captureBoundaryView)),
      studyId: state.document.activeStudyId,
      runId: session?.runId ?? "",
      summary: data?.summary ?? null,
      fields: data?.fields ?? null,
      surfaceMeshRef: data?.surfaceMesh?.id,
      captureBoundaryView,
      nativeCad: Boolean(state.document.displayModel?.nativeCad),
      viewerRevision: state.exports.viewerRevision
    };
  }

  function captureFigures({ studyId, runId, summary, fields, surfaceMeshRef, captureBoundaryView, nativeCad }: ReturnType<typeof captureInputs>, capture: ViewerCapture): () => void {
    if (!studyId || !summary || !fields) return () => undefined;
    let cancelled = false;
    const isCurrent = () => !cancelled && sessionOf(store.getState())?.data?.summary === summary && store.getState().document.activeStudyId === studyId;
    const setViewer = (patch: Partial<WorkspaceState["viewer"]>) => store.update((state) => patchSlice(state, "viewer", patch));
    store.update((state) => patchSlice(state, "exports", { capturing: true }));
    void captureQueue.enqueue(() => services.captureResultViews({
      getViewMode: () => store.getState().viewer.viewMode,
      getResultMode: () => store.getState().viewer.resultMode,
      setResultMode: (resultMode) => setViewer({ resultMode }),
      getStressComponent: () => store.getState().viewer.stressComponent,
      setStressComponent: (stressComponent) => setViewer({ stressComponent }),
      getResultFrameIndex: () => store.getState().playback.frameIndex,
      setResultFrameIndex: playback.showFrame,
      getPlaybackPlaying: () => store.getState().playback.playing,
      setPlaybackPlaying: playback.setPlaying,
      resultFields: fields,
      surfaceMeshRef,
      capture,
      isCurrent,
      setCaptureViewMode: (captureViewMode) => setViewer({ captureViewMode }),
      captureBoundaryView,
      // A STEP model is tessellated again when the viewer leaves the results
      // view, so the figure waits for it, for a limited time.
      ...(nativeCad ? { waitForBoundaryViewReady } : {})
    })).then(async (captures) => {
      if (!isCurrent()) return;
      store.update((state) => ({ ...state, results: resultSessionReducer(state.results, { type: "captured", studyId, runId, captures }) }));
      patchExport("report", { error: null });
      const session = store.getState().results[studyId];
      // Results that came with a file are stored again whole (state/persistence.ts).
      if (!session?.data || session.storedAs || session.data.activeVariantId !== session.data.storedVariantId) return;
      try {
        await services.saveRunReportCaptures(runId, captures);
        if (isCurrentRun(studyId, runId)) say(runtime, "Report images saved with simulation results.");
      } catch {
        // The figures are in memory even when this browser could not store the
        // run, so the report still works.
        if (isCurrentRun(studyId, runId)) say(runtime, "Report images are ready in this session. Save the project file to keep them.");
      }
    }).catch((error: unknown) => {
      if (cancelled) return;
      const message = errorMessage(error, "Could not save report images with the simulation results.");
      store.update((state) => withMessage(patchSlice(state, "exports", { report: { ...state.exports.report, error: message } }), message));
    }).finally(() => {
      if (!cancelled) store.update((state) => patchSlice(state, "exports", { capturing: false }));
    });
    return () => {
      cancelled = true;
      store.update((state) => patchSlice(patchSlice(state, "exports", { capturing: false }), "viewer", { captureViewMode: null }));
    };
  }

  function isCurrentRun(studyId: string, runId: string): boolean {
    return store.getState().results[studyId]?.runId === runId;
  }

  function waitForBoundaryViewReady(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, BOUNDARY_VIEW_TIMEOUT_MS);
      boundaryViewWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

function boundaryConditionCount(study: Study | null): number {
  return (study?.constraints.length ?? 0) + (study?.loads.length ?? 0);
}

function selectedStateForExport(summary: ResultSummary, fields: readonly ResultField[], modeIndex: number, frameIndex: number): SelectedResultState {
  if (isModalResultSummary(summary)) {
    const mode = summary.modes.find((candidate) => candidate.modeIndex === modeIndex) ?? summary.modes[0];
    if (!mode) throw new Error("The selected modal result has no converged mode to export.");
    return { kind: "modal_mode", modeIndex: mode.modeIndex, frequencyHz: mode.frequencyHz };
  }
  if (isStructuralResultSummary(summary) && summary.transient) {
    const timeSeconds = fields.find((field) => field.frameIndex === frameIndex && field.timeSeconds !== undefined)?.timeSeconds;
    return { kind: "dynamic_frame", frameIndex, ...(timeSeconds === undefined ? {} : { timeSeconds }) };
  }
  return { kind: "static" };
}

export function nearestFrameIndex(frameIndexes: readonly number[], framePosition: number): number {
  if (!frameIndexes.length) return Math.max(0, Math.round(framePosition));
  return frameIndexes.reduce((nearest, candidate) => (Math.abs(candidate - framePosition) < Math.abs(nearest - framePosition) ? candidate : nearest));
}

