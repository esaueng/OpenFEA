import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { bucklingSummary, harmonicSummary, nonlinearSummary } from "../newAnalysisFixtures";
import type { ResultSummary, Study, StudyAnalysisType, StudyGoal } from "@openfea/schema";
import type { LocalResultBundle } from "../projectFile";
import { captureResultViews } from "../report/captureResultViews";
import { selectedCanonicalResultFields, selectedResultExportFilename } from "../report/selectedResultExport";
import { createExportController, STALE_RESULTS_EXPORT_MESSAGE, nearestFrameIndex, selectedStateForExport } from "./exportController";
import { buildReportData } from "./exportTools";
import { withPlainView } from "./navigation";
import { amendProject, replaceStudy } from "./projectDocument";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, computedResults, dynamicResults, logOf, runtimeFor, sampleWorkspace, settled, staticResults } from "./testSupport";
import { patchSlice, reasonAfterMeshing, sessionOf, studyOf, type WorkspaceState } from "./workspaceState";

vi.mock("./exportTools", async (importOriginal) => {
  const tools = await importOriginal<typeof import("./exportTools")>();
  return { ...tools, buildReportData: vi.fn(tools.buildReportData) };
});

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmOQz7/wHwAEbQJe8AlDgQAAAABJRU5ErkJggg==";

type Mesher = "wasm_openfea" | "wasm_gmsh";

/** The open study with the mesh that this mesher makes of it, as meshing stores it. */
function withMeshBy(state: WorkspaceState, source: Mesher): WorkspaceState {
  const study = studyOf(state)!;
  const summary = { nodes: source === "wasm_openfea" ? 2_053 : 1_700, elements: 1_000, warnings: [], source };
  return { ...state, document: amendProject(state.document, reasonAfterMeshing(state, study.id), (project) => replaceStudy(project, { ...study, meshSettings: { ...study.meshSettings, status: "complete", summary } } as Study)) };
}

async function workspace({ dynamic = false, type = dynamic ? "dynamic_structural" : "static_stress", bundle = dynamic ? dynamicResults("run-1") : staticResults("run-1"), goal, meshedBy }: { dynamic?: boolean; type?: StudyAnalysisType; bundle?: LocalResultBundle; goal?: StudyGoal; meshedBy?: Mesher } = {}) {
  const sample = await sampleWorkspace(type, { navigation: { activeStep: "results" } });
  const meshed = meshedBy ? withMeshBy(sample, meshedBy) : sample;
  const opened = goal ? patchSlice(meshed, "document", { project: replaceStudy(meshed.document.project!, { ...studyOf(meshed)!, goal } as Study) }) : meshed;
  const study = studyOf(opened)!;
  const signature = runInputsSignature(opened.document.project!, study, opened.document.displayModel);
  const session = { runId: "run-1", elapsedMs: 900, inputsSignature: signature, outdatedBy: null };
  const referenced = resultSessionReducer({}, { type: "referenced", studyId: study.id, session, currentSignature: signature });
  const runtime = runtimeFor({ ...opened, results: resultSessionReducer(referenced, { type: "loaded", studyId: study.id, runId: "run-1", bundle }) });
  const saved: Array<{ name: string; blob: Blob }> = [];
  const services = {
    captureResultViews: vi.fn(async () => ({})),
    getRunVariant: vi.fn(async () => { throw new Error("not stored"); }),
    prepareBlobSaveToDisk: vi.fn(async (name: string) => ({ save: async (blob: Blob) => { saved.push({ name, blob }); } }))
  };
  const playback = { showFrame: vi.fn(), setPlaying: vi.fn((playing: boolean) => runtime.store.update((state) => patchSlice(state, "playback", { playing }))) };
  const exports = createExportController(runtime, services as never, playback);
  exports.viewReady("results");
  return { ...runtime, services, saved, documents: createDocumentActions(runtime), exports };
}

describe("exports", () => {
  test("outdated results never leave the app as a report or file", async () => {
    const { store, exports, services, documents } = await workspace();
    documents.assignMaterial("mat-steel");
    await exports.exportPng();
    await exports.exportHtml();
    await exports.exportData("csv");
    await exports.generateReport();
    const { png, html, data, report } = store.getState().exports;
    expect([png.error, html.error, data.error, report.error]).toEqual(Array.from({ length: 4 }, () => STALE_RESULTS_EXPORT_MESSAGE));
    expect(services.prepareBlobSaveToDisk).not.toHaveBeenCalled();
  });

  test("nor do results of a mesh that another one has taken the place of, at the same settings", async () => {
    const { store, exports, services } = await workspace({ meshedBy: "wasm_openfea" });
    expect(sessionOf(store.getState())?.outdatedBy).toBeNull();
    store.update((state) => withMeshBy(state, "wasm_gmsh"));
    await exports.exportData("csv");
    await exports.generateReport();
    const { data, report } = store.getState().exports;
    expect([data.error, report.error]).toEqual([STALE_RESULTS_EXPORT_MESSAGE, STALE_RESULTS_EXPORT_MESSAGE]);
    expect(services.prepareBlobSaveToDisk).not.toHaveBeenCalled();
  });

  test("values without the mesh they belong to, which a project file does not keep, take a new run", async () => {
    const { store, exports, services } = await workspace();
    await exports.exportData("csv");
    expect(store.getState().exports.data.error).toBe("The mesh of this result is not here, because a project file does not keep it. Run the simulation again, then download the values.");
    expect(services.prepareBlobSaveToDisk).not.toHaveBeenCalled();
  });

  test("a PNG is the viewer's own picture under a name that says what it shows", async () => {
    const { store, exports, saved } = await workspace();
    exports.registerViewerCapture(async () => PNG);
    await exports.exportPng();
    expect(saved.map((file) => file.name)).toEqual([expect.stringMatching(/stress.*\.png$/)]);
    expect(store.getState().exports.png).toEqual({ busy: false, error: null });
  });

  describe("while the part is shown without its result", () => {
    /** The view follows the store some frames later, as the 3D scene does. */
    async function hidden(follows = true) {
      const context = await workspace();
      const { store, exports, select } = context;
      store.update((state) => withPlainView(state, "model"));
      exports.viewReady("model");
      let inScene = "model";
      let frames = 0;
      vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
        frames += 1;
        if (follows && frames === 5) exports.viewReady(inScene = select.drawnView(store.getState()));
        setTimeout(callback);
      });
      const taken: string[] = [];
      exports.registerViewerCapture(async () => { taken.push(inScene); return PNG; });
      return { ...context, taken };
    }

    test("a PNG shows the result for as long as it takes, once it is in the scene", async () => {
      const { store, select, exports, saved, taken } = await hidden();
      await exports.exportPng();
      expect([select.viewMode(store.getState()), select.drawnView(store.getState())]).toEqual(["model", "model"]);
      expect(store.getState().exports.png.error).toBeNull();
      expect(taken).toEqual(["results"]);
      expect(saved).toHaveLength(1);
      vi.unstubAllGlobals();
    });

    test("so does a report", async () => {
      const { store, select, exports, services } = await hidden();
      let viewMode: string | undefined;
      services.captureResultViews.mockImplementation(async () => { viewMode = select.drawnView(store.getState()); return {}; });
      await exports.generateReport();
      expect(store.getState().exports.report.error).toBeNull();
      expect(viewMode).toBe("results");
      expect(Object.values(store.getState().viewer.plainViews)).toEqual(["model"]);
      expect(select.drawnView(store.getState())).toBe("model");
      vi.unstubAllGlobals();
    });

    test("a scene that was still on its way to the part gives no picture", async () => {
      const { store, exports, saved } = await workspace();
      exports.registerViewerCapture(async () => { exports.viewReady("model"); return PNG; });
      await exports.exportPng();
      expect(saved).toEqual([]);
      expect(store.getState().exports.png.error).toBe("The 3D view changed before the image was taken. Export it again.");
    });

    test("a view that does not follow gives no picture of the bare part", async () => {
      const { store, exports, saved, taken } = await hidden(false);
      await exports.exportPng();
      expect(taken).toEqual([]);
      expect(saved).toEqual([]);
      expect(store.getState().exports.png.error).toContain("did not switch to the result");
      vi.unstubAllGlobals();
    });
  });

  test("without a drawn view the export fails with what to do", async () => {
    const { store, exports, saved } = await workspace();
    await exports.exportPng();
    expect(saved).toHaveLength(0);
    expect(store.getState().exports.png.error).toBe("The 3D result view is still loading. Wait for it to appear, then export again.");
  });

  describe("while the place for a PNG is chosen", () => {
    /** The name is chosen first. What the viewer showed once the place was chosen used to go into that file. */
    async function exporting(meanwhile: (context: Awaited<ReturnType<typeof workspace>>) => void) {
      const context = await workspace({ dynamic: true });
      const { store, exports, services, saved } = context;
      store.update((state) => patchSlice(state, "playback", { playing: true, frameIndex: 1, framePosition: 1.4 }));
      vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback));
      const drawn: unknown[] = [];
      exports.registerViewerCapture(async () => {
        const { playback } = store.getState();
        drawn.push({ playing: playback.playing, frameIndex: playback.frameIndex });
        return PNG;
      });
      services.prepareBlobSaveToDisk.mockImplementation(async (name) => {
        meanwhile(context);
        return { save: async (blob: Blob) => { saved.push({ name, blob }); } };
      });
      await exports.exportPng();
      vi.unstubAllGlobals();
      return { ...context, drawn };
    }

    test("an animation waits at the frame in the name", async () => {
      const { store, saved, drawn } = await exporting(({ store: { getState } }) => expect(getState().playback.playing).toBe(false));
      expect(saved.map(({ name }) => name)).toEqual([expect.stringContaining("frame-0001_t-0p005s")]);
      expect(drawn).toEqual([{ playing: false, frameIndex: 1 }]);
      expect(store.getState().playback.playing).toBe(true);
    });

    test.each<[string, Parameters<typeof exporting>[0]]>([
      ["another result", ({ store }) => store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement" }))],
      ["another frame", ({ store }) => store.update((state) => patchSlice(state, "playback", { frameIndex: 3, framePosition: 3 }))],
      ["the model", ({ store }) => store.update((state) => withPlainView(state, "model"))],
      ["a new run", ({ store }) => {
        const studyId = activeStudyOf({ store }).id;
        store.update((state) => ({ ...state, results: resultSessionReducer(state.results, { type: "completed", studyId, runId: "run-2", bundle: dynamicResults("run-2"), inputsSignature: "A", currentSignature: "A", elapsedMs: 1 }) }));
      }]
    ])("no picture of %s is saved under the name", async (_name, change) => {
      const { store, saved } = await exporting(change);
      expect(saved).toEqual([]);
      expect(store.getState().exports.png).toEqual({ busy: false, error: "The 3D view changed before the image was taken. Export it again." });
    });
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

  test("knows the limit a figure's colors end at by name", async () => {
    const { store, exports, services } = await workspace();
    exports.registerViewerCapture(async () => PNG);
    const settings: unknown[] = [];
    services.captureResultViews.mockImplementation((async ({ getFigureSettings, setResultMode }: { getFigureSettings: () => unknown; setResultMode: (mode: string) => void }) => {
      settings.push(getFigureSettings());
      setResultMode("displacement");
      settings.push(getFigureSettings());
      return {};
    }) as never);
    store.update((state) => patchSlice(state, "viewer", { scaleToLimit: true }));
    await exports.generateReport();
    expect(settings).toEqual([expect.objectContaining({ limitName: "Goal", colorScale: expect.objectContaining({ max: 138 }) }), expect.not.objectContaining({ limitName: expect.anything() })]);
  });

  test("states the safety factor as it was asked for, also when another strength is chosen while it is made", async () => {
    // The new strength was applied to the results, next to the setup the report was asked for.
    const { store, select, exports, services, documents } = await workspace();
    exports.registerViewerCapture(async () => PNG);
    services.captureResultViews.mockImplementation(async () => {
      documents.setSafetyFactorBasis({ strength: "allowable", allowableStress: 1e8 });
      return {};
    });
    await exports.generateReport();
    expect(select.safetyFactorBasis(store.getState()).strength).toBe("allowable");
    expect(vi.mocked(buildReportData).mock.lastCall?.[0]).toMatchObject({ safetyFactorBasis: { strength: "yield", factor: 1 }, resultSummary: { safetyFactor: 92 } });
  });

  describe("with another load case open than the one that decides", () => {
    /** Three times the stress decides in "Side", and the user looks at "Down". */
    async function twoCases() {
      const variantOf = (id: string, maxStress: number) => ({ ...computedResults("run-1", maxStress), id, name: id, kind: "case" as const, caseId: id });
      const variants = [variantOf("Down", 50), variantOf("Side", 150)];
      const variantRefs = variants.map(({ id, name, kind, caseId }) => ({ id, name, kind, caseId }));
      const context = await workspace({ bundle: { ...computedResults("run-1", 50), variants, variantRefs, activeVariantId: "Down" } as never });
      const { store, services, select } = context;
      store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement", stressComponent: "principal_max" }));
      vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback));
      services.captureResultViews.mockImplementation(captureResultViews as never);
      const view = () => {
        const { viewer: { resultMode, stressComponent, captureViewMode }, exports: { marks, capturing } } = store.getState();
        return { variant: Object.values(store.getState().results)[0]!.data!.activeVariantId, resultMode, stressComponent, viewMode: select.viewMode(store.getState()), captureViewMode, marks, capturing };
      };
      return { ...context, view, before: view() };
    }

    test("photographs the deciding one, says so, and gives the view back", async () => {
      const { store, exports, view, before } = await twoCases();
      const drawn: Array<ReturnType<typeof view>> = [];
      exports.registerViewerCapture(async () => { drawn.push(view()); return PNG; });
      await exports.generateReport();
      expect(store.getState().exports.report.error).toBeNull();
      expect(drawn.map(({ variant, resultMode, captureViewMode }) => [variant, captureViewMode === "model" ? "model" : resultMode])).toEqual([["Side", "stress"], ["Side", "displacement"], ["Side", "model"]]);
      expect(view()).toEqual(before);
      const input = vi.mocked(buildReportData).mock.lastCall![0];
      expect(input).toMatchObject({ variant: { id: "Side" }, openCase: { id: "Down" }, resultSummary: { maxStress: 150 } });
      expect(input.cases!.map(({ id, summary }) => [id, summary && "maxStress" in summary && summary.maxStress])).toEqual([["Down", 50], ["Side", 150]]);
      vi.unstubAllGlobals();
    });

    test("gives the view back when a picture fails", async () => {
      const { store, exports, view, before } = await twoCases();
      let pictures = 0;
      exports.registerViewerCapture(async () => {
        pictures += 1;
        if (pictures === 2) throw new Error("The graphics card gave up.");
        return PNG;
      });
      await exports.generateReport();
      expect(store.getState().exports.report.error).toBe("The graphics card gave up.");
      expect(view()).toEqual(before);
      vi.unstubAllGlobals();
    });

    test("leaves the case alone that the user opens meanwhile", async () => {
      const { store, exports, view } = await twoCases();
      exports.registerViewerCapture(async () => {
        store.update((state) => withPlainView(state, "model"));
        return PNG;
      });
      await exports.generateReport();
      expect(store.getState().exports.report.error).not.toBeNull();
      // The run shows the case it had, in the view the user went to.
      expect(view()).toMatchObject({ variant: "Down", viewMode: "model" });
      vi.unstubAllGlobals();
    });

    test("a case that can no longer be read has no values", async () => {
      const { store, exports } = await twoCases();
      exports.registerViewerCapture(async () => PNG);
      const [studyId] = Object.keys(store.getState().results);
      store.update((state) => {
        const session = state.results[studyId!]!;
        return { ...state, results: { ...state.results, [studyId!]: { ...session, data: { ...session.data!, variantRefs: [...session.data!.variantRefs, { id: "Lost", name: "Lost", kind: "case" as const, caseId: "Lost" }] } } } };
      });
      await exports.generateReport();
      expect(vi.mocked(buildReportData).mock.lastCall![0].cases!.at(-1)).toEqual({ id: "Lost", name: "Lost", kind: "case", caseId: "Lost" });
      vi.unstubAllGlobals();
    });
  });

  test.each<[string, Record<string, unknown>]>([
    ["Estimate, not FEA", { kind: "local_estimate" }],
    ["Preview (coarse proxy)", { meshSource: "display_bounds_proxy" }]
  ])("is not made of a result with the label %s, and says what to do", async (label, only) => {
    const { summary, ...bundle } = computedResults("run-1");
    const { store, exports, services } = await workspace({ bundle: { ...bundle, summary: { ...summary, provenance: { ...summary.provenance, ...only } } } as never });
    await exports.generateReport();
    expect(store.getState().exports.report).toEqual({ busy: false, error: `${label}: no report is made of this result. Run the simulation first.` });
    expect(services.prepareBlobSaveToDisk).not.toHaveBeenCalled();
  });

  const { summary: computed, ...bundle } = computedResults("run-1", 60);
  const { provenance } = computed;
  const solvedWith = (regions: object, preset = "fine") => ({ ...computed, solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 900, elements: 500, totalDofs: 2700, freeDofs: 2600, preset }, equations: {}, stress: { elementPeak: 60, regions } } });
  const at = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] });
  test.each<[string, StudyAnalysisType, object, string | undefined]>([
    ["a goal that is probably met", "static_stress", solvedWith({ rest: at(60) }), "probable"],
    ["a goal that is missed", "static_stress", { ...solvedWith({ rest: at(200) }), maxStress: 200, safetyFactor: 1.38 }, "missed"],
    ["an open point", "static_stress", solvedWith({ corner: { ...at(60), bandMm: 5 }, rest: at(40) }), "undecided"],
    ["contact and yielding", "static_stress", nonlinearSummary, "undecided"],
    ["results of a file", "static_stress", { ...computed, provenance: { ...provenance, importedFromFile: true } }, "probable"],
    ["a benchmark", "static_stress", { ...computed, provenance: { ...provenance, kind: "analytical_benchmark" } }, undefined],
    ["a dynamic run", "dynamic_structural", dynamicResults("run-1").summary, undefined],
    ["a frequency response", "harmonic_response", harmonicSummary, undefined],
    ["natural frequencies", "modal_analysis", { analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ modeIndex: 1, frequencyHz: 60, eigenvalue: 142_122, scaledResidual: 1e-9, fieldId: "mode-1" }], provenance }, undefined],
    ["buckling", "linear_buckling", bucklingSummary, "undecided"],
    ["temperatures", "steady_state_thermal", { analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 24, temperatureUnits: "°C", maxHeatFlux: 10, heatFluxUnits: "W/m^2", appliedHeat: 8, generatedHeat: 0, reactionHeat: -8, heatRateUnits: "W", energyBalanceRelativeError: 0, provenance }, undefined]
  ])("says of %s what the strip above the part says, letter for letter", async (_name, type, summary, sign) => {
    const { store, select, exports } = await workspace({ type, bundle: { ...bundle, summary: summary as ResultSummary } });
    const strip = select.strip(store.getState())!;
    await exports.generateReport();
    expect(store.getState().exports.report.error).toBeNull();
    const { statement } = vi.mocked(buildReportData).mock.results.at(-1)!.value as ReturnType<typeof buildReportData>;
    expect(statement).toMatchObject({ sign: strip.sign, word: strip.word, sentence: strip.sentence });
    expect(strip.sign).toBe(sign);
  });

  test("pictures the shape that decides, whichever one is shown", async () => {
    const modes = [40, 60].map((frequencyHz, index) => ({ modeIndex: index + 1, frequencyHz, eigenvalue: (2 * Math.PI * frequencyHz) ** 2, scaledResidual: 1e-9, fieldId: `mode-${index + 1}` }));
    const { exports, services, store, select } = await workspace({ type: "modal_analysis", goal: { clearBandHz: [55, 65] }, bundle: { ...bundle, summary: { analysisType: "modal_analysis", requestedModeCount: 2, convergedModeCount: 2, modes, provenance } as ResultSummary } });
    expect(select.strip(store.getState())!.sentence).toContain("60 Hz");
    await exports.generateReport();
    expect(services.captureResultViews).toHaveBeenCalledWith(expect.objectContaining({ decidingMode: 2 }));
  });

  test("has the surface that a load over time draws its curve from", async () => {
    const results = dynamicResults("run-1");
    const { exports } = await workspace({ dynamic: true, bundle: results });
    await exports.generateReport();
    expect(results.surfaceMesh).toBeDefined();
    expect(vi.mocked(buildReportData).mock.lastCall![0].surfaceMesh).toBe(results.surfaceMesh);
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
  const named = (frequencyHz: number) => selectedResultExportFilename({ projectName: "Bracket", analysisType: "harmonic_response", state: { kind: "harmonic_frequency", frequencyHz }, model: {} as never }, "csv");
  // With a dash for the decimal point this read as 812 to 91776 Hz.
  expect(named(812.9177621)).toContain("frequency-812p918-hz");
  expect(named(0.5)).toContain("frequency-0p5-hz");
  expect(selectedStateForExport({ ...harmonicSummary, frequencyResponse: undefined }, fields, 1, 0)).toEqual({ kind: "static" });
});

test("a paused position between frames exports the nearest computed one", () => {
  expect(nearestFrameIndex([0, 5, 10], 7.4)).toBe(5);
  expect(nearestFrameIndex([0, 5, 10], 7.6)).toBe(10);
  expect(nearestFrameIndex([], 2.6)).toBe(3);
});
