import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { staticImportsOf } from "./testing/staticImports";

const apiSource = readFileSync(resolve(__dirname, "lib/api.ts"), "utf8");
const coreAdapterSource = readFileSync(resolve(__dirname, "../../../libs/openfea-core-adapter/src/solve.ts"), "utf8");
const viteConfigSource = readFileSync(resolve(__dirname, "../vite.config.ts"), "utf8");
const packageJson = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const removedSolverPackage = ["@openfea", "solver-service"].join("/");
const removedWorkerSolver = ["solve", "Local", "Study", "In", "Worker"].join("");
const removedFallbackSolver = ["fallback", "Solve", "Local", "Study"].join("");

describe("Worker UI performance rewrite boundaries", () => {
  test("keeps the first app shell free of workspace, viewer, and solver imports", () => {
    const firstLoad = [...staticImportsOf("App.tsx")];

    expect(firstLoad).toContain("components/StartScreen.tsx");
    expect(firstLoad).not.toContain("WorkspaceApp.tsx");
    expect(firstLoad).not.toContain("components/CadViewer.tsx");
    expect(firstLoad).not.toContain("lib/api.ts");
    expect(firstLoad.filter((name) => name.startsWith("state/") || name.startsWith("workers/"))).toEqual([]);
    // Only React, the icons, the names of the analysis types and the page's styles: no three.js, no STEP writer, no schema, no registry, no solver.
    expect(firstLoad.filter((name) => !/\.tsx?$/u.test(name)).sort()).toEqual(["@openfea/schema/analysisTypes", "@openfea/study-core/studyTypeLabels", "lucide-react", "react", "react-dom", "styles/demo.css", "styles/gauge.css", "styles/slider.css", "styles/start.css"]);
  });

  test("loads the viewer through a lazy boundary inside the workspace", () => {
    const workspace = [...staticImportsOf("WorkspaceApp.tsx")];

    expect(workspace).toContain("components/workspace/ViewerPane.tsx");
    expect(workspace).not.toContain("components/CadViewer.tsx");
    expect(workspace).not.toContain("components/viewer/MarkedElementsOverlay.tsx");
    expect(workspace.filter((name) => name.startsWith("@react-three/"))).toEqual([]);
    // The report and export builders have a chunk of their own too.
    expect(workspace.filter((name) => ["report/reportData.ts", "report/reportPdf.ts", "report/selectedResultExport.ts", "resultViewerHtml.ts"].includes(name))).toEqual([]);
  });

  test("keeps the solvers out of the page: studies are described there and solved in the worker", () => {
    const solvers = /^@openfea\/(kernel|solver-cpu|solver-webgpu|solve-pipeline|core-adapter\/solve)$/u;

    expect([...staticImportsOf("WorkspaceApp.tsx")].filter((name) => solvers.test(name))).toEqual([]);
    expect([...staticImportsOf("workers/solveWorker.ts")].filter((name) => solvers.test(name)).sort()).toEqual(["@openfea/core-adapter/solve", "@openfea/kernel"]);
    // The study description itself must not reach them either.
    const description = ["index", "backend", "entryLabels", "faceMapping", "frames", "pressureAction", "studyConditions", "studyModel", "topology-policy", "unitLoads"]
      .map((name) => readFileSync(resolve(__dirname, `../../../libs/openfea-core-adapter/src/${name}.ts`), "utf8")).join("\n");
    expect(description).not.toMatch(/from "@openfea\/(kernel|solver-cpu|solver-webgpu|solve-pipeline)"/u);
    expect(description).not.toContain('from "./solve"');
  });

  test("keeps shared workspace view state out of the viewer component", () => {
    const persistenceSource = readFileSync(resolve(__dirname, "appPersistence.ts"), "utf8");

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

  test("keeps the solver runtime, the schemas and three.js out of the start of the shared performance worker", () => {
    // Solves run only on the dedicated solve worker. The performance worker
    // handles playback/STL/STEP work; importing the adapter or the study
    // registry here would have it load the solver or every schema at its start.
    // three.js is for the STL and STEP previews, which load it when asked for.
    const performanceProtocolSource = readFileSync(resolve(__dirname, "workers/performanceProtocol.ts"), "utf8");
    for (const entry of ["workers/performanceWorker.ts", "workers/performanceClient.ts"]) {
      const imports = [...staticImportsOf(entry)];
      expect(imports).toContain("workers/performanceProtocol.ts");
      expect(imports.filter((name) => /^@openfea\/(core-adapter|solve-pipeline|solver-cpu|solver-webgpu|study-core)\b|^@openfea\/schema$|^three\b/u.test(name))).toEqual([]);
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

  // How often playback commits to the store is pinned in state/playbackController.test.ts.
  test("keeps playback frames in packed arrays that are handed over, not copied", () => {
    const cacheSource = readFileSync(resolve(__dirname, "resultPlaybackCache.ts"), "utf8");
    const clientSource = readFileSync(resolve(__dirname, "workers/performanceClient.ts"), "utf8");
    const protocolSource = readFileSync(resolve(__dirname, "workers/performanceProtocol.ts"), "utf8");

    expect(cacheSource).toContain("values: Float32Array");
    expect(cacheSource).toContain("packResultFieldsForPlayback");
    expect(cacheSource).toContain("playbackFieldsForResultMode");
    expect(cacheSource).not.toContain("Array.from(field.values)");
    expect(clientSource).toContain("transferablesForPerformanceWorkerRequest(request)");
    expect(protocolSource).toContain("packedResultFieldsForPlaybackTransferables");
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
