import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { harmonicSummary } from "../newAnalysisFixtures";
import { selectedCanonicalResultFields, selectedResultExportFilename } from "../report/selectedResultExport";
import { createExportController, STALE_RESULTS_EXPORT_MESSAGE, nearestFrameIndex, selectedStateForExport } from "./exportController";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, settled, staticResults } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

const PNG = `data:image/png;base64,${btoa("png")}`;

async function workspace() {
  const opened = await sampleWorkspace("static_stress", { navigation: { activeStep: "results" }, viewer: { viewMode: "results" } });
  const study = studyOf(opened)!;
  const signature = runInputsSignature(opened.document.project!, study, opened.document.displayModel);
  const session = { runId: "run-1", elapsedMs: 900, inputsSignature: signature, outdatedBy: null };
  const referenced = resultSessionReducer({}, { type: "referenced", studyId: study.id, session, currentSignature: signature });
  const runtime = runtimeFor({ ...opened, results: resultSessionReducer(referenced, { type: "loaded", studyId: study.id, runId: "run-1", bundle: staticResults("run-1") }) });
  const saved: Array<{ name: string; blob: Blob }> = [];
  const services = {
    captureResultViews: vi.fn(async () => ({})),
    prepareBlobSaveToDisk: vi.fn(async (name: string) => ({ save: async (blob: Blob) => { saved.push({ name, blob }); } }))
  };
  const playback = { showFrame: vi.fn(), setPlaying: vi.fn() };
  return { ...runtime, services, saved, documents: createDocumentActions(runtime), exports: createExportController(runtime, services as never, playback) };
}

describe("exports", () => {
  test("outdated results never leave the app as a report or file", async () => {
    const { store, exports, services, documents } = await workspace();
    documents.assignMaterial("mat-steel");
    await exports.exportPng();
    await exports.exportHtml();
    await exports.exportData("csv");
    await exports.generateReport({} as never);
    const { png, html, data, report } = store.getState().exports;
    expect([png.error, html.error, data.error, report.error]).toEqual(Array.from({ length: 4 }, () => STALE_RESULTS_EXPORT_MESSAGE));
    expect(services.prepareBlobSaveToDisk).not.toHaveBeenCalled();
  });

  test("a PNG is the viewer's own picture under a name that says what it shows", async () => {
    const { store, exports, saved } = await workspace();
    exports.registerViewerCapture(async () => PNG);
    await exports.exportPng();
    expect(saved.map((file) => file.name)).toEqual([expect.stringMatching(/stress.*\.png$/)]);
    expect(store.getState().exports.png).toEqual({ busy: false, error: null });
  });

  test("without a drawn view the export fails with what to do", async () => {
    const { store, exports, saved } = await workspace();
    await exports.exportPng();
    expect(saved).toHaveLength(0);
    expect(store.getState().exports.png.error).toBe("The 3D result view is still loading. Wait for it to appear, then export again.");
  });

  test("a closed save picker is not an error", async () => {
    const { store, exports, services } = await workspace();
    services.prepareBlobSaveToDisk.mockResolvedValue("cancelled" as never);
    exports.registerViewerCapture(async () => PNG);
    await exports.exportPng();
    expect(store.getState().exports.png).toEqual({ busy: false, error: null });
  });
});

describe("the report", () => {
  test("photographs the current results when it is made, not before", async () => {
    const { store, exports, services, saved } = await workspace();
    const stop = exports.start();
    exports.registerViewerCapture(async () => PNG);
    await settled();
    expect(services.captureResultViews).not.toHaveBeenCalled();
    services.captureResultViews.mockImplementation(async () => {
      expect(store.getState().exports).toMatchObject({ capturing: true, report: { busy: true } });
      return {};
    });
    await exports.generateReport();
    expect(store.getState().exports.report).toEqual({ busy: false, error: null });
    expect(store.getState().exports.capturing).toBe(false);
    expect(saved.map((file) => file.name)).toEqual([expect.stringMatching(/\.pdf$/)]);
    stop();
  });

  test("waits with its own view until a PNG asked for before it is taken", async () => {
    const { store, exports, services } = await workspace();
    const takenWhileCapturing: boolean[] = [];
    let release = () => {};
    exports.registerViewerCapture(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      takenWhileCapturing.push(store.getState().exports.capturing);
      return PNG;
    });
    const png = exports.exportPng();
    const report = exports.generateReport();
    await vi.waitFor(() => expect(services.prepareBlobSaveToDisk).toHaveBeenCalledTimes(2));
    await settled();
    release();
    await Promise.all([png, report]);
    expect(takenWhileCapturing).toEqual([false]);
    expect(services.captureResultViews).toHaveBeenCalledOnce();
  });

  test("tells the capture when another study or run has taken the view, and gives the view back", async () => {
    const { store, exports, services, documents } = await workspace();
    const first = activeStudyOf({ store }).id;
    let options: { isCurrent: () => boolean } | undefined;
    let fail = (_error: Error) => {};
    services.captureResultViews.mockImplementation(((given: never) => {
      options = given;
      return new Promise((_resolve, reject) => { fail = reject; });
    }) as never);
    const report = exports.generateReport();
    await vi.waitFor(() => expect(options?.isCurrent()).toBe(true));
    store.update((state) => patchSlice(state, "viewer", { captureViewMode: "model" }));
    documents.duplicateStudy(first);
    expect(options?.isCurrent()).toBe(false);
    fail(new Error("The results changed while the report was made."));
    await report;
    expect(store.getState()).toMatchObject({ viewer: { captureViewMode: null }, exports: { capturing: false, report: { busy: false, error: "The results changed while the report was made." } } });
    expect(logOf({ store })[0]).toBe("The results changed while the report was made.");
  });
});

test("a frequency response exports its fields under the frequency they belong to", () => {
  const { fields } = staticResults("run-1");
  const state = selectedStateForExport(harmonicSummary, fields, 1, 0);
  expect(state).toEqual({ kind: "harmonic_frequency", frequencyHz: 120 });
  expect(selectedCanonicalResultFields({ state, fields })).toEqual(fields);
  expect(selectedResultExportFilename({ projectName: "Bracket", analysisType: "harmonic_response", state, model: {} as never }, "csv")).toContain("frequency-120-hz");
  expect(selectedStateForExport({ ...harmonicSummary, frequencyResponse: undefined }, fields, 1, 0)).toEqual({ kind: "static" });
});

test("a paused position between frames exports the nearest computed one", () => {
  expect(nearestFrameIndex([0, 5, 10], 7.4)).toBe(5);
  expect(nearestFrameIndex([0, 5, 10], 7.6)).toBe(10);
  expect(nearestFrameIndex([], 2.6)).toBe(3);
});
