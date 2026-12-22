import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createExportController, STALE_RESULTS_EXPORT_MESSAGE, nearestFrameIndex } from "./exportController";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, sessionFor, settled, staticResults } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

const PNG = `data:image/png;base64,${btoa("png")}`;

async function workspace({ storedAs }: { storedAs?: string } = {}) {
  const opened = await sampleWorkspace("static_stress", { navigation: { activeStep: "results" }, viewer: { viewMode: "results" } });
  const study = studyOf(opened)!;
  const signature = runInputsSignature(opened.document.project!, study, opened.document.displayModel);
  const session = { runId: "run-1", ...(storedAs ? { storedAs } : {}), elapsedMs: 900, inputsSignature: signature, outdatedBy: null };
  const referenced = resultSessionReducer({}, { type: "referenced", studyId: study.id, session, currentSignature: signature });
  const runtime = runtimeFor({ ...opened, results: resultSessionReducer(referenced, { type: "loaded", studyId: study.id, runId: "run-1", bundle: staticResults("run-1") }) });
  const saved: Array<{ name: string; blob: Blob }> = [];
  const services = {
    captureResultViews: vi.fn(async () => ({ stress: PNG })),
    saveRunReportCaptures: vi.fn(async () => undefined),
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

describe("report figures", () => {
  test("are taken once the viewer can draw, kept with the results and stored with the run", async () => {
    const { store, exports, services } = await workspace();
    const stop = exports.start();
    expect(services.captureResultViews).not.toHaveBeenCalled();
    exports.registerViewerCapture(async () => PNG);
    expect(store.getState().exports.capturing).toBe(true);
    await settled();
    expect(sessionFor({ store })?.data?.captures).toEqual({ stress: PNG });
    expect(services.saveRunReportCaptures).toHaveBeenCalledWith("run-1", { stress: PNG });
    expect(store.getState().exports.capturing).toBe(false);
    stop();
  });

  test("of results that came with a file are not written to a run this browser never had", async () => {
    const { store, exports, services } = await workspace({ storedAs: "file-1" });
    const stop = exports.start();
    exports.registerViewerCapture(async () => PNG);
    await settled();
    expect(sessionFor({ store })?.data?.captures).toEqual({ stress: PNG });
    expect(services.saveRunReportCaptures).not.toHaveBeenCalled();
    stop();
  });

  test("a capture overtaken by another study is dropped and the view goes back to normal", async () => {
    const { store, exports, services, documents } = await workspace();
    const first = activeStudyOf({ store }).id;
    let finish = (_captures: unknown) => {};
    services.captureResultViews.mockImplementation(() => new Promise((resolve) => { finish = resolve as never; }));
    const stop = exports.start();
    exports.registerViewerCapture(async () => PNG);
    await settled();
    store.update((state) => patchSlice(state, "viewer", { captureViewMode: "model" }));
    documents.duplicateStudy(first);
    expect(store.getState()).toMatchObject({ viewer: { captureViewMode: null }, exports: { capturing: false } });
    finish({ stress: PNG });
    await settled();
    expect(sessionFor({ store }, first)?.data?.captures).toBeNull();
    stop();
  });

  test("a capture that fails is reported", async () => {
    const { store, exports, services } = await workspace();
    services.captureResultViews.mockRejectedValue(new Error("The canvas was lost."));
    const stop = exports.start();
    exports.registerViewerCapture(async () => PNG);
    await settled();
    expect(store.getState().exports.report.error).toBe("The canvas was lost.");
    expect(logOf({ store })[0]).toBe("The canvas was lost.");
    stop();
  });
});

test("a paused position between frames exports the nearest computed one", () => {
  expect(nearestFrameIndex([0, 5, 10], 7.4)).toBe(5);
  expect(nearestFrameIndex([0, 5, 10], 7.6)).toBe(10);
  expect(nearestFrameIndex([], 2.6)).toBe(3);
});
