import { isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, Study } from "@openfea/schema";
import { trackDetail, trackUsage } from "../analytics";
import { createCaptureQueue, nextAnimationFrame } from "../report/captureQueue";
import type { ResultViewCaptures } from "../report/captureResultViews";
import { pngDataUrlToBlob, suggestedComparisonPngFilename, suggestedResultPngFilename } from "../report/resultPngExport";
import type { SelectedResultExportFormat, SelectedResultExportInput, SelectedResultState } from "../report/selectedResultExport";
import { resultTierChip } from "../resultProvenance";
import { rebaseSafetyFactorFields, rebaseSafetyFactorSummary } from "../safetyFactorBasis";
import { buildOpenFeaCoreModelForStudy, hasActualCoreVolumeMesh, isComplexGeometry } from "@openfea/core-adapter";
import type { ResultMark, ViewMode } from "../workspaceViewTypes";
import { resultStatement } from "./answerStrip";
import type { PlaybackController } from "./playbackController";
import { withPlainView } from "./navigation";
import type { ShownComparison } from "./readComparison";
import { caseSummaries, resultsCameWithFile, type ResultData, type ResultSession } from "./resultSession";
import { errorMessage, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { watch } from "./store";
import { isSolverRunning, patchSlice, sessionOf, studyOf, type ExportState, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

/** Outdated results stay viewable but never leave the app as a report or export. */
export const STALE_RESULTS_EXPORT_MESSAGE = "These results are outdated: the study changed since the last run. Run the simulation again, then download.";
const LARGE_VIEWER_BYTES = 50 * 1024 * 1024;
const BOUNDARY_VIEW_TIMEOUT_MS = 10_000;
const MAX_FRAMES_TO_SHOW_RESULT = 120;
const exportTools = () => loadModule(() => import("./exportTools"));

export type ExportController = ReturnType<typeof createExportController>;

type ExportServices = Pick<WorkspaceServices, "captureResultViews" | "getRunVariant" | "prepareBlobSaveToDisk">;
type ViewerCapture = () => Promise<string>;
type ReportInput = Parameters<typeof import("../report/reportData").buildReportData>[0];

interface ShownResult {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  session: ResultSession;
  data: ResultData;
  /** What the user looked at when the export began. */
  view: ViewMode;
}

export function createExportController(runtime: WorkspaceRuntime, services: ExportServices, playback: Pick<PlaybackController, "showFrame" | "setPlaying">) {
  const { store, select } = runtime;
  // Report figures and PNG exports read the same canvas, one at a time.
  const captureQueue = createCaptureQueue();
  let viewerCapture: ViewerCapture | null = null;
  let viewInScene: ViewMode | null = null;
  /** The STEP part the viewer has read. It keeps it behind a result. */
  let partInViewer: string | undefined;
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
    const chip = resultTierChip(session.data.summary.provenance);
    if (kind === "report" && chip.tone === "approximation") {
      patchExport(kind, { error: `${chip.label}: no report is made of this result. Run the simulation first.` });
      return null;
    }
    if (select.awaitsRule(state)) {
      patchExport(kind, { error: state.answerRule.failed ? "The answer could not be loaded. Reload the page to try again. The results are kept." : "The answer of this result is not there yet. Try again in a moment." });
      return null;
    }
    if (kind !== "report" && select.figuresAreUnreal(state)) {
      patchExport(kind, { error: "This run did not carry the whole load, so its figures are those of no real state and are not exported. The report says how far it got." });
      return null;
    }
    return { project, study, displayModel, session, data: session.data, view: select.viewMode(state) };
  }

  /** Whether the viewer still draws the results of this run. */
  function isOpenRun({ study, session }: ShownResult): boolean {
    const state = store.getState();
    return state.document.activeStudyId === study.id && sessionOf(state)?.runId === session.runId;
  }

  const isOnScreen = (shown: ShownResult) => isOpenRun(shown) && sessionOf(store.getState())?.data?.summary === shown.data.summary;

  function isSameView({ view }: ShownResult): boolean {
    return select.viewMode(store.getState()) === view;
  }

  const setCapture = (captureViewMode: ViewMode | null, reportMarks: readonly ResultMark[] | null) => store.update((state) => patchSlice(patchSlice(state, "exports", { capturing: reportMarks !== null, marks: reportMarks ?? [] }), "viewer", { captureViewMode }));

  /** Has the view draw the result while its pictures are taken, also for a user who looks at the part or its mesh. */
  const photographResult = <Pictures>(photograph: () => Promise<Pictures>, reportMarks: readonly ResultMark[] | null = null): Promise<Pictures> => captureQueue.enqueue(async () => {
    setCapture("results", reportMarks);
    try {
      if (viewerCapture) await resultInScene();
      return await photograph();
    } finally {
      setCapture(null, null);
    }
  });

  /** The scene follows the store some frames later. A picture taken before shows the part alone. */
  async function resultInScene(): Promise<void> {
    for (let frame = 0; viewInScene !== "results" && select.drawnView(store.getState()) === "results"; frame += 1) {
      if (frame === MAX_FRAMES_TO_SHOW_RESULT) throw new Error("The 3D view did not switch to the result. Wait for it to respond, then export again.");
      await nextAnimationFrame();
    }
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

  /** Both pictures of a comparison with their names and the one scale, as the viewer puts them together. */
  async function exportComparedPng(projectName: string, { mode, left, right }: ShownComparison): Promise<void> {
    if (!left.picture && !right.picture) return patchExport("png", { error: "Neither of the two has a picture any more." });
    const name = suggestedComparisonPngFilename({ projectName, resultMode: mode, names: [left.name, right.name] });
    await runExport("png", true, false, "Could not export the comparison.", async () => {
      const target = await services.prepareBlobSaveToDisk(name, { description: "PNG image of the comparison", accept: { "image/png": [".png"] } });
      if (target === "cancelled") return null;
      const png = await photographResult(async () => {
        if (!viewerCapture || !store.getState().comparison) throw new Error("The comparison was closed before the image was taken.");
        return viewerCapture();
      });
      await target.save(pngDataUrlToBlob(png));
      return `Exported ${name}.`;
    });
  }

  return {
    /** The viewer offers its canvas once it can draw, and withdraws it with null. */
    registerViewerCapture(capture: ViewerCapture | null): void {
      viewerCapture = capture;
      if (!capture) partInViewer = undefined;
    },

    /** The scene of the viewer holds what this view shows. */
    viewReady(viewMode: ViewMode): void {
      viewInScene = viewMode;
    },

    /** The viewer can draw the part itself, so a boundary-conditions figure can be taken. */
    modelViewReady(): void {
      partInViewer = store.getState().document.displayModel?.nativeCad?.contentBase64;
      const waiters = boundaryViewWaiters;
      boundaryViewWaiters = [];
      waiters.forEach((resolve) => resolve());
    },

    async exportPng(): Promise<void> {
      const before = store.getState();
      if (before.comparison) return exportComparedPng(before.document.project!.name, before.comparison.shown);
      const missingMessage = "Open a rendered result field before exporting a PNG.";
      if (!select.activeResultSelection(before).scalarField || select.viewMode(withPlainView(before, null)) !== "results") return patchExport("png", { error: missingMessage });
      const shown = exportable("png", missingMessage);
      if (!shown) return;
      const nameOfView = () => {
        const state = store.getState();
        const { resultMode, stressComponent } = state.viewer;
        return suggestedResultPngFilename({ projectName: shown.project.name, resultMode, stressComponent: resultMode === "stress" ? stressComponent : undefined, field: select.activeResultSelection(state).scalarField });
      };
      // An animation would have moved on from the frame in the name.
      const { playing } = before.playback;
      if (playing) playback.setPlaying(false);
      const suggestedName = nameOfView();
      await runExport("png", true, false, "Could not export the current result image.", async () => {
        // The save picker needs the click that started this, so it opens before the capture is queued.
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "PNG result image", accept: { "image/png": [".png"] } });
        if (target === "cancelled") return null;
        const png = await photographResult(async () => {
          if (!viewerCapture) throw new Error("The 3D result view is still loading. Wait for it to appear, then export again.");
          if (playing) {
            // One frame commits the paused scene, the next has it drawn.
            await nextAnimationFrame();
            await nextAnimationFrame();
          }
          const isView = isOnScreen(shown) && isSameView(shown) && nameOfView() === suggestedName;
          const png = isView ? await viewerCapture() : null;
          // The scene can still have been on its way to another view.
          if (!png || viewInScene !== "results") throw new Error("The 3D view changed before the image was taken. Export it again.");
          return png;
        });
        await target.save(pngDataUrlToBlob(png));
        return `Exported ${suggestedName}.`;
      });
      if (playing && isOnScreen(shown)) playback.setPlaying(true);
    },

    async exportHtml(): Promise<void> {
      const shown = exportable("html", "This result has no stored surface. Run the simulation, then export again.");
      if (!shown) return;
      const { surfaceMesh } = shown.data;
      if (!surfaceMesh) return patchExport("html", { error: "This result has no stored surface. Run the simulation, then export again." });
      const state = store.getState();
      await runExport("html", true, false, "The offline file could not be made.", async () => {
        const { buildReportData, buildResultViewerHtml, suggestedResultHtmlFilename } = await exportTools();
        const suggestedName = suggestedResultHtmlFilename(shown.project.name);
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "OpenFEA result, opens in any browser", accept: { "text/html": [".html"] } });
        if (target === "cancelled") return null;
        const html = buildResultViewerHtml({
          project: shown.project,
          study: shown.study,
          displayModel: shown.displayModel,
          summary: select.basisSummary(state) ?? shown.data.summary,
          statement: buildReportData(reportInput(shown, state, {}, new Date())),
          unitSystem: select.unitSystem(state),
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
      const missingMessage = "There are no values to export yet. Run the simulation first.";
      const shown = exportable("data", missingMessage);
      if (!shown) return;
      const { surfaceMesh } = shown.data;
      if (!surfaceMesh) return patchExport("data", { error: missingMessage });
      // Making the mesh anew would only make the result outdated.
      if (isComplexGeometry(shown.displayModel, shown.study) && !hasActualCoreVolumeMesh(shown.study, shown.displayModel)) {
        return patchExport("data", { error: "The mesh of this result is not here, because a project file does not keep it. Run the simulation again, then download the values." });
      }
      const state = store.getState();
      await runExport("data", format, null, `The ${format.toUpperCase()} file could not be made.`, async () => {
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
          provenance: shown.data.summary.provenance,
          ...(isStructuralResultSummary(shown.data.summary) ? { safetyFactorBasis: select.safetyFactorBasis(state).description } : {})
        };
        const { buildSelectedResultExport, selectedResultExportFilename } = await exportTools();
        const suggestedName = selectedResultExportFilename(input, format);
        const target = await services.prepareBlobSaveToDisk(suggestedName, format === "csv"
          ? { description: "Values of the result shown", accept: { "text/csv": [".csv"] } }
          : { description: "VTK result file", accept: { "application/vnd.vtk.vtu+xml": [".vtu"] } });
        if (target === "cancelled") return null;
        const exported = buildSelectedResultExport(input, format);
        await target.save(new Blob(exported.parts, { type: exported.mimeType }));
        return `Exported ${suggestedName} (${exported.selectedFields.length} ${exported.selectedFields.length === 1 ? "quantity" : "quantities"} of the result shown).`;
      });
    },

    async generateReport(): Promise<void> {
      const state = store.getState();
      if (isSolverRunning(state)) return patchExport("report", { error: "Wait until the run is done, then download the report." });
      const shown = exportable("report", "There is nothing to report yet. Run the simulation first.");
      if (!shown) return;
      const generatedAt = new Date();
      await runExport("report", true, false, "The report could not be made.", async () => {
        const { buildReportData, decidingData, decidingMarks, decidingMode, suggestedReportFilename } = await exportTools();
        const suggestedName = suggestedReportFilename(shown.project.name, generatedAt);
        const target = await services.prepareBlobSaveToDisk(suggestedName, { description: "PDF report", accept: { "application/pdf": [".pdf"] } });
        if (target === "cancelled") return null;
        const answer = select.answer(state);
        const reported = { ...shown, data: await decidingData(shown.data, answer, (id) => services.getRunVariant(shown.session.runId, id)) };
        const cases = await casesOf(shown);
        const marks = decidingMarks(reported.data, answer);
        const captures = await captureFigures(shown, reported.data, marks, decidingMode(reported.data.summary, answer));
        const reportData = buildReportData({ ...reportInput(reported, state, captures, generatedAt), cases, openCase: shownCaseOf(shown), openMode: state.viewer.modeIndex, marks });
        const { renderReportPdf } = await loadModule(() => import("../report/reportPdf"));
        await target.save(await renderReportPdf(reportData));
        return `Exported ${suggestedName}.`;
      });
    },

    /** Loads the export code once there are results to export. */
    start(): () => void {
      // The save picker must open while the click still counts, so an export cannot wait for the download then.
      return watch(store, (state) => Boolean(sessionOf(state)?.data), (ready) => { if (ready) void exportTools().catch(() => undefined); });
    }
  };

  /** The load cases of the run with their values. One that can no longer be read has none. */
  async function casesOf({ session, data }: ShownResult): Promise<NonNullable<ReportInput["cases"]>> {
    const cases: Array<NonNullable<ReportInput["cases"]>[number]> = [];
    for (const reference of caseSummaries(data)) {
      const isUnread = !reference.summary && !resultsCameWithFile(session);
      const summary = isUnread ? (await services.getRunVariant(session.runId, reference.id).catch(() => undefined))?.summary : reference.summary;
      cases.push({ ...reference, ...(summary ? { summary } : {}) });
    }
    return cases;
  }

  function shownCaseOf({ data }: ShownResult) {
    return data.variantRefs.find((variant) => variant.id === data.activeVariantId);
  }

  /** What the report and the offline viewer state about a result. */
  function reportInput(shown: ShownResult, state: WorkspaceState, captures: ResultViewCaptures, generatedAt: Date): ReportInput {
    const { project, study, displayModel, session, data } = shown;
    const safetyFactorBasis = select.safetyFactorBasis(state);
    const answer = select.answer(state);
    return {
      project,
      study,
      displayModel,
      bodyIds: select.modelBodyIds(state),
      resultSummary: rebaseSafetyFactorSummary(data.summary, safetyFactorBasis.factor),
      resultFields: rebaseSafetyFactorFields(data.fields, safetyFactorBasis.factor, safetyFactorBasis.strengthPascals),
      variant: shownCaseOf(shown),
      safetyFactorBasis,
      answer,
      statement: resultStatement({ answer }),
      solverMeshSummary: data.solverMeshSummary,
      surfaceMesh: data.surfaceMesh,
      runTiming: session.elapsedMs === null ? null : { elapsedMs: session.elapsedMs },
      unitSystem: select.unitSystem(state),
      captures,
      generatedAt
    };
  }

  /** The frame on screen, rounded to a computed one while playback is between two. */
  function shownFrameIndex(state: WorkspaceState): number {
    return state.playback.playing ? nearestFrameIndex(select.frameIndexes(state), select.visualFramePosition(state)) : state.playback.frameIndex;
  }

  /** The figures a report shows, photographed from the load case it is about. The view returns to what the user had. */
  async function captureFigures(shown: ShownResult, data: ResultData, marks: readonly ResultMark[], decidingMode: number | undefined): Promise<ResultViewCaptures> {
    const { study, displayModel, session: { runId } } = shown;
    const setViewer = (patch: Partial<WorkspaceState["viewer"]>) => store.update((state) => patchSlice(state, "viewer", patch));
    return photographResult(() => services.captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => store.getState().viewer.resultMode,
      setResultMode: (resultMode) => setViewer({ resultMode }),
      getStressComponent: () => store.getState().viewer.stressComponent,
      setStressComponent: (stressComponent) => setViewer({ stressComponent }),
      getResultFrameIndex: () => store.getState().playback.frameIndex,
      setResultFrameIndex: playback.showFrame,
      getPlaybackPlaying: () => store.getState().playback.playing,
      setPlaybackPlaying: playback.setPlaying,
      getFigureSettings: () => {
        const state = store.getState();
        const { scale, control } = select.colorScale(state);
        return {
          showDeformed: select.drawnBent(state),
          emphasis: state.viewer.stressExaggeration,
          deformationScaleMode: state.viewer.deformationScaleMode,
          colorScale: scale,
          ...(control?.limit && control.range === "limit" ? { limitName: control.limit.name } : {})
        };
      },
      loadCase: {
        wanted: data,
        get: () => store.getState().results[study.id]?.data ?? null,
        set: (next) => store.update((state) => {
          const session = state.results[study.id];
          return next && session?.runId === runId ? { ...state, results: { ...state.results, [study.id]: { ...session, activeVariantId: next.activeVariantId, data: next } } } : state;
        })
      },
      resultFields: data.fields,
      surfaceMesh: data.surfaceMesh,
      decidingMode,
      openMode: { get: () => store.getState().viewer.modeIndex, set: (modeIndex) => setViewer({ modeIndex }) },
      capture: viewerCapture,
      isCurrent: () => isOpenRun(shown) && isSameView(shown),
      setCaptureViewMode: (captureViewMode) => setViewer({ captureViewMode: captureViewMode ?? "results" }),
      getCaptureViewMode: () => store.getState().viewer.captureViewMode,
      captureBoundaryView: study.constraints.length + study.loads.length > 0,
      // The viewer may still be reading a STEP part, so the figure waits for it, for a limited time.
      ...(displayModel.nativeCad && displayModel.nativeCad.contentBase64 !== partInViewer ? { waitForBoundaryViewReady } : {})
    }), marks);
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

export function selectedStateForExport(summary: ResultSummary, fields: readonly ResultField[], modeIndex: number, frameIndex: number): SelectedResultState {
  if (isModalResultSummary(summary)) {
    const mode = summary.modes.find((candidate) => candidate.modeIndex === modeIndex) ?? summary.modes[0];
    if (!mode) throw new Error("The selected vibration result has no shape to export.");
    return { kind: "modal_mode", modeIndex: mode.modeIndex, frequencyHz: mode.frequencyHz };
  }
  if (isBucklingResultSummary(summary)) {
    const mode = summary.modes.find((candidate) => candidate.modeIndex === modeIndex) ?? summary.modes[0];
    if (!mode) throw new Error("The selected buckling result has no shape to export.");
    return { kind: "buckling_mode", modeIndex: mode.modeIndex, loadFactor: mode.loadFactor };
  }
  if (isStructuralResultSummary(summary) && summary.transient) {
    const timeSeconds = fields.find((field) => field.frameIndex === frameIndex && field.timeSeconds !== undefined)?.timeSeconds;
    return { kind: "dynamic_frame", frameIndex, ...(timeSeconds === undefined ? {} : { timeSeconds }) };
  }
  if (isStructuralResultSummary(summary) && summary.frequencyResponse) return { kind: "harmonic_frequency", frequencyHz: summary.frequencyResponse.peakFrequencyHz };
  return { kind: "static" };
}

export function nearestFrameIndex(frameIndexes: readonly number[], framePosition: number): number {
  if (!frameIndexes.length) return Math.max(0, Math.round(framePosition));
  return frameIndexes.reduce((nearest, candidate) => (Math.abs(candidate - framePosition) < Math.abs(nearest - framePosition) ? candidate : nearest));
}

