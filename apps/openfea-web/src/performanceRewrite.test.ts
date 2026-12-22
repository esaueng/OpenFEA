import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const appSource = readFileSync(resolve(__dirname, "App.tsx"), "utf8");
const apiSource = readFileSync(resolve(__dirname, "lib/api.ts"), "utf8");
const coreAdapterSource = readFileSync(resolve(__dirname, "../../../libs/openfea-core-adapter/src/index.ts"), "utf8");
const viteConfigSource = readFileSync(resolve(__dirname, "../vite.config.ts"), "utf8");
const packageJson = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const removedSolverPackage = ["@openfea", "solver-service"].join("/");
const removedWorkerSolver = ["solve", "Local", "Study", "In", "Worker"].join("");
const removedFallbackSolver = ["fallback", "Solve", "Local", "Study"].join("");

describe("Worker UI performance rewrite boundaries", () => {
  test("keeps the first app shell free of workspace, viewer, and solver imports", () => {
    expect(appSource).toContain("lazyWorkspaceImport");
    expect(appSource).toContain('import("./WorkspaceApp")');
    expect(appSource).toContain('from "./autosaveStorage"');
    expect(appSource).not.toContain('from "./WorkspaceApp"');
    expect(appSource).not.toContain('from "./components/CadViewer"');
    expect(appSource).not.toContain('from "./lib/api"');
    expect(appSource).not.toContain("window.localStorage");
    expect(appSource).not.toContain("@react-three");
    expect(appSource).not.toContain("three");
    expect(appSource).not.toContain(removedSolverPackage);
  });

  test("loads the viewer through a lazy boundary inside the workspace", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");

    expect(workspaceSource).toContain("lazyCadViewerImport");
    expect(workspaceSource).toContain('import("./components/CadViewer")');
    expect(workspaceSource).not.toContain('import { CadViewer');
  });

  test("keeps shared workspace view state out of the viewer component", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");
    const persistenceSource = readFileSync(resolve(__dirname, "appPersistence.ts"), "utf8");

    expect(workspaceSource).toContain('from "./workspaceViewTypes"');
    expect(persistenceSource).toContain('from "./workspaceViewTypes"');
    expect(persistenceSource).not.toContain('from "./components/CadViewer"');
  });

  test("keeps browser API solves on the dedicated solve worker without detailed local fallback imports", () => {
    expect(apiSource).not.toContain(`from "${removedSolverPackage}"`);
    // Local solves go through the dedicated solve worker client (real solver
    // progress + cancellation), never the shared performance worker op or the
    // legacy in-thread fallback solver.
    expect(apiSource).toContain("startLocalSolve");
    expect(apiSource).toContain('from "../workers/solveWorkerClient"');
    expect(apiSource).not.toContain(removedWorkerSolver);
    expect(apiSource).not.toContain(removedFallbackSolver);
  });

  test("keeps the solver runtime out of the shared performance worker bundle", () => {
    // Solves run only on the dedicated solve worker. The performance worker
    // handles playback/STL/STEP work; importing the adapter here would bundle a
    // second full copy of the solver into its chunk (~65 KB gzip).
    const performanceWorkerSource = readFileSync(resolve(__dirname, "workers/performanceWorker.ts"), "utf8");
    const performanceClientSource = readFileSync(resolve(__dirname, "workers/performanceClient.ts"), "utf8");
    const performanceProtocolSource = readFileSync(resolve(__dirname, "workers/performanceProtocol.ts"), "utf8");
    for (const source of [performanceWorkerSource, performanceClientSource, performanceProtocolSource]) {
      expect(source).not.toContain("openfeaCoreSolve");
      expect(source).not.toContain("@openfea/core-adapter");
      expect(source).not.toContain("@openfea/solve-pipeline");
      expect(source).not.toContain("@openfea/solver-cpu");
      expect(source).not.toContain(removedFallbackSolver);
      expect(source).not.toContain(removedWorkerSolver);
    }
    expect(performanceProtocolSource).not.toContain("solveLocalStudy");
  });

  test("keeps OpenFEA Core dynamic integration in the Core solver package", () => {
    // The adapter delegates solving to the local Core pipeline, which
    // calls the Core solver package's solveCoreStatic/solveCoreDynamic; no
    // hand-rolled integration lives in the web/adapter layer.
    expect(coreAdapterSource).toContain("solveStudyModelWithCorePipeline");
    expect(coreAdapterSource).not.toContain("integrateDynamicFrames");
    expect(coreAdapterSource).not.toContain("function loadScaleAt");
    expect(coreAdapterSource).not.toContain("Newmark");
    const solvePipelineSource = readFileSync(resolve(__dirname, "../../../libs/openfea-solve-pipeline/src/index.ts"), "utf8");
    expect(solvePipelineSource).toContain("solveCoreStatic");
    expect(solvePipelineSource).toContain("solveCoreDynamic");
    expect(solvePipelineSource).not.toContain("integrateDynamicFrames");
  });

  test("declares explicit chunks and a bundle budget command", () => {
    expect(viteConfigSource).toContain("codeSplitting");
    expect(viteConfigSource).toContain("maxSize: 400 * 1024");
    expect(viteConfigSource).toContain("modulePreload: false");
    expect(viteConfigSource).toContain("viewer-three");
    expect(viteConfigSource).toContain("cad-import");
    expect(packageJson.scripts["check:bundle"]).toBe("node ../../scripts/check-web-bundle-budget.mjs");
  });

  test("bounds playback commits to React", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");

    expect(workspaceSource).toContain("PLAYBACK_UI_COMMIT_INTERVAL_MS = 250");
    expect(workspaceSource).not.toContain("PLAYBACK_STATE_COMMIT_INTERVAL_MS = 1000 / 60");
  });

  test("keeps playback frame delivery out of React subscriptions and hydrated result arrays", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");
    const cacheSource = readFileSync(resolve(__dirname, "resultPlaybackCache.ts"), "utf8");
    const clientSource = readFileSync(resolve(__dirname, "workers/performanceClient.ts"), "utf8");
    const protocolSource = readFileSync(resolve(__dirname, "workers/performanceProtocol.ts"), "utf8");

    expect(workspaceSource).toContain("createResultPlaybackFrameController");
    expect(workspaceSource).toContain("setPackedFrame(cache.packed");
    expect(workspaceSource).toContain("playbackFieldsForResultMode(resultFieldsForUi, resultMode, stressComponent)");
    expect(workspaceSource).toContain("packResultFieldsForPlayback(playbackFieldsForSelectedMode)");
    expect(workspaceSource).toContain("...(packedFields ? { packedFields } : { fields: playbackFieldsForSelectedMode })");
    // Every resultFields prop handed to the viewer must come from the
    // unit-converted memo chain (resultFieldsForUi and the frame caches derived
    // from it), never from the raw resultFields state — that is the boundary
    // this test defends. Assert that shape rather than one literal expression:
    // pinning the literal made a conditional prop
    // (`resultDisplayEligible ? resultFieldsForUi : []`) read as a regression
    // and left this suite red on main.
    const resultFieldsProps = [...workspaceSource.matchAll(/resultFields=\{([^}]*)\}/gu)].map((match) => match[1]);
    expect(resultFieldsProps.length).toBeGreaterThan(0);
    for (const expression of resultFieldsProps) {
      expect(expression, `resultFields={${expression}} bypasses the resultFieldsForUi memo chain`)
        .toMatch(/\bresultFieldsForUi\b|\bvisibleResultFieldsForUi\b/u);
    }
    expect(cacheSource).toContain("values: Float32Array");
    expect(cacheSource).toContain("packResultFieldsForPlayback");
    expect(cacheSource).toContain("playbackFieldsForResultMode");
    expect(cacheSource).not.toContain("Array.from(field.values)");
    expect(clientSource).toContain("transferablesForPerformanceWorkerRequest(request)");
    expect(protocolSource).toContain("packedResultFieldsForPlaybackTransferables");
  });

  test("keeps packed playback animation out of per-frame React result snapshots", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");
    const callbackStart = workspaceSource.indexOf("const commitPlaybackViewerFrame = useCallback((framePosition: number) => {");
    const callbackEnd = workspaceSource.indexOf("  const solverRunning", callbackStart);
    const playbackCommitCallback = workspaceSource.slice(callbackStart, callbackEnd);
    const loopStart = workspaceSource.indexOf("const advancePlaybackFrame = (timestamp: number) => {");
    const loopEnd = workspaceSource.indexOf("animationFrameId = window.requestAnimationFrame(advancePlaybackFrame);", loopStart);
    const playbackLoop = workspaceSource.slice(loopStart, loopEnd);

    expect(callbackStart).toBeGreaterThan(-1);
    expect(loopStart).toBeGreaterThan(-1);
    expect(playbackCommitCallback).toContain("setPackedFrame(cache.packed");
    expect(workspaceSource).toContain("resultPlaybackBufferCache={resultPlaybackBufferCacheForViewer}");
    expect(playbackLoop).toContain("commitPlaybackViewerFrame(framePosition)");
    expect(playbackLoop).not.toContain("setResultFields");
    expect(playbackLoop).not.toContain("setSnapshot");
    expect(playbackLoop).not.toContain("fieldsForFramePosition");
    expect(playbackLoop).not.toContain("hydratePreparedPlaybackFrame");
    expect(playbackLoop).not.toContain("Array.from");
  });

  test("preserves throttled React playback labels", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");

    expect(workspaceSource).toContain("PLAYBACK_UI_COMMIT_INTERVAL_MS = 250");
    expect(workspaceSource).toContain("setPackedFrame(cache.packed, framePosition)");
  });

  test("idle-schedules autosave instead of writing localStorage synchronously from workspace renders", () => {
    const workspaceSource = readFileSync(resolve(__dirname, "WorkspaceApp.tsx"), "utf8");
    const persistenceSource = readFileSync(resolve(__dirname, "appPersistence.ts"), "utf8");

    expect(workspaceSource).toContain("scheduleAutosavedUiSnapshotWrite(");
    expect(workspaceSource).toContain("buildAutosavedWorkspaceUiSnapshot");
    expect(workspaceSource).toContain("scheduleAutosavedWorkspaceWrite(() => buildAutosavedWorkspace");
    expect(workspaceSource).not.toContain("writeAutosavedWorkspace(buildAutosavedWorkspace");
    expect(workspaceSource).toContain("AUTOSAVE_HEAVY_WRITE_DELAY_MS");
    expect(workspaceSource).toContain("AUTOSAVE_UI_WRITE_DELAY_MS");
    expect(workspaceSource).not.toMatch(/scheduleAutosavedWorkspaceWrite\(buildAutosavedWorkspace\([\s\S]*status,[\s\S]*logs[\s\S]*\),/);
    expect(persistenceSource).toContain("requestIdleCallback");
    expect(persistenceSource).toContain("AUTOSAVE_UI_STORAGE_KEY");
  });

  test("keeps imported CAD edge overlays optional", () => {
    const stepPreviewSource = readFileSync(resolve(__dirname, "stepPreview.ts"), "utf8");
    const workerSource = readFileSync(resolve(__dirname, "workers/performanceWorker.ts"), "utf8");

    expect(stepPreviewSource).toContain("includeEdges?: boolean");
    expect(stepPreviewSource).toContain("if (includeEdges)");
    expect(stepPreviewSource).toContain("shareMaterials?: boolean");
    expect(stepPreviewSource).toContain("lod?: StepDisplayLod");
    expect(workerSource).toMatch(/stepPreviewFromBase64\(request\.payload\.contentBase64, request\.payload\.color, \{[\s\S]*?includeEdges: false,[\s\S]*?shareMaterials: true,[\s\S]*?lod: "balanced"[\s\S]*?\}\)/);
  });
});
