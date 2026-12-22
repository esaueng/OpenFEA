import { afterEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, RunEvent, Study } from "@openfea/schema";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { coreMeshStatisticsForStudy } from "../workers/openfeaCoreSolve";
import { addLoad, addSupport, assignMaterial, cancelRun, createProject, dynamicOutputFrameEstimate, generateMesh, geometryWithMeshPreset, getResults, importLocalProject, loadSampleProject, renameProject, runSimulation, subscribeToRun, updateStudy, uploadModel, withDerivedSafetyFactorSurfaceField, withFieldRunIds } from "./api";

const TestFile = globalThis.File ?? class extends Blob {
  name: string;
  lastModified: number;
  webkitRelativePath = "";

  constructor(bits: BlobPart[], name: string, options?: FilePropertyBag) {
    super(bits, options);
    this.name = name;
    this.lastModified = options?.lastModified ?? Date.now();
  }
};

const project = {
  id: "project-1",
  name: "Uploaded Project",
  schemaVersion: "0.1.0",
  unitSystem: "SI",
  geometryFiles: [{
    id: "geometry-1",
    projectId: "project-1",
    filename: "uploaded-bracket.stl",
    localPath: "uploads/uploaded-bracket.stl",
    artifactKey: "project-1/geometry/uploaded-display.json",
    status: "ready",
    metadata: { source: "local-upload" }
  }],
  studies: [],
  createdAt: "2026-04-24T12:00:00.000Z",
  updatedAt: "2026-04-24T12:00:00.000Z"
} satisfies Project;

const displayModel = {
  id: "display-1",
  name: "Display",
  bodyCount: 0,
  faces: []
} satisfies DisplayModel;

const coreDisplayModel = {
  ...displayModel,
  bodyCount: 1,
  dimensions: { x: 120, y: 40, z: 20, units: "mm" },
  faces: [
    { id: "selection-face-1", label: "Fixed", color: "#94a3b8", center: [0, 20, 10], normal: [-1, 0, 0], stressValue: 0 },
    { id: "selection-face-2", label: "Load", color: "#94a3b8", center: [120, 20, 10], normal: [1, 0, 0], stressValue: 0 }
  ]
} satisfies DisplayModel;

const study = {
  id: "study-1",
  projectId: "project-1",
  name: "Static Stress",
  type: "static_stress",
  geometryScope: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
  materialAssignments: [],
  namedSelections: [{
    id: "selection-body-1",
    name: "Imported body",
    entityType: "body",
    geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
    fingerprint: "body-1"
  }],
  contacts: [],
  constraints: [],
  loads: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
} satisfies Study;

const sizedAsciiStl = `
solid tray
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 268.8 0 0
vertex 0 289.9 246.05
endloop
endfacet
endsolid tray
`;

const apiSource = readFileSync(resolve(__dirname, "api.ts"), "utf8");

describe("api", () => {
  test("rejects a compact batch of invalid studies through the File import boundary", async () => {
    const payload = JSON.stringify({ project: { ...project, geometryFiles: [], studies: Array.from({ length: 10_000 }, () => ({})) } });
    await expect(importLocalProject(new TestFile([payload], "invalid.openfea.json"))).rejects.toThrow("not a valid OpenFEA project JSON");
  });

  test("stamps completed fields with their owning run instead of preserving stale ids", () => {
    const results = withFieldRunIds("run-current", {
      summary: {} as never,
      fields: [{
        id: "mode-1-shape",
        runId: "run-stale",
        type: "mode_shape",
        location: "node",
        values: [0],
        min: 0,
        max: 0,
        units: "normalized"
      }]
    } as never);

    expect(results.fields[0]?.runId).toBe("run-current");
  });

  test("processes an imported result field above the browser ceiling without a spread RangeError", () => {
    const valueCount = 200_001;
    const values = new Array<number>(valueCount).fill(100);
    values[0] = 50;
    values[123_456] = Number.NaN;
    values[valueCount - 1] = 200;
    const results = withFieldRunIds("run-imported", {
      summary: { maxStress: 200, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm", safetyFactor: 2, reactionForce: 500, reactionForceUnits: "N" },
      surfaceMesh: { id: "surface", nodes: new Array(valueCount), triangles: [], nodeMap: [], coordinateSpace: "solver", source: "opencae_core_volume_mesh" },
      fields: [{ id: "stress", runId: "stale", type: "stress", location: "node", surfaceMeshRef: "surface", values, min: 50, max: 200, units: "MPa" }]
    } as never);

    const derived = results.fields.find((field) => field.type === "safety_factor");
    expect(derived?.values).toHaveLength(valueCount);
    expect(derived?.min).toBe(2);
    expect(derived?.max).toBe(8);
    expect(derived?.runId).toBe("run-imported");
  });

  test("leaves an imported all-nonfinite field unchanged", () => {
    const results = {
      summary: { maxStress: 200, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm", safetyFactor: 2, reactionForce: 500, reactionForceUnits: "N" },
      surfaceMesh: { id: "surface", nodes: new Array(1), triangles: [], nodeMap: [], coordinateSpace: "solver", source: "opencae_core_volume_mesh" },
      fields: [{ id: "stress", runId: "run", type: "stress", location: "node", surfaceMeshRef: "surface", values: [Number.NaN], min: 0, max: 0, units: "MPa" }]
    } as never;

    expect(withDerivedSafetyFactorSurfaceField(results).fields).toHaveLength(1);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("keeps uploaded model bytes on the project returned from upload", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const file = new TestFile([new Uint8Array([1, 2, 3])], "uploaded-bracket.stl", { type: "model/stl" });
    const response = await uploadModel("project-1", file, project);

    const expectedEmbeddedModel = {
      filename: "uploaded-bracket.stl",
      contentType: "model/stl",
      size: 3,
      contentBase64: "AQID"
    };

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.project.geometryFiles[0]?.metadata.embeddedModel).toEqual(expectedEmbeddedModel);
  });

  test("rejects unsupported upload extensions before embedding bytes", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const file = new TestFile([new Uint8Array([1, 2, 3])], "payload.exe", { type: "application/octet-stream" });
    await expect(uploadModel("project-1", file, project)).rejects.toThrow(/unsupported geometry format/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("accepts uppercase STEP extensions", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("NetworkError when attempting to fetch resource."))));

    const file = new TestFile(["ISO-10303-21"], "bracket.STEP", { type: "model/step" });
    const response = await uploadModel("project-1", file, project);

    expect(response.project.geometryFiles[0]?.filename).toBe("bracket.STEP");
  });

  test("does not persist a model upload after its workspace generation is superseded", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const file = new TestFile([sizedAsciiStl], "superseded.stl", { type: "model/stl" });
    await expect(uploadModel("project-1", file, project, {
      isCurrent: () => false
    })).rejects.toMatchObject({ name: "AbortError" });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("keeps guarded model uploads on the browser-local path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const file = new TestFile([sizedAsciiStl], "newer.stl", { type: "model/stl" });
    const response = await uploadModel("project-1", file, project, {
      clientId: "workspace-session",
      generation: 7,
      isCurrent: () => true
    });

    expect(response.project.geometryFiles[0]?.filename).toBe("newer.stl");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("does not write a local upload when its signal is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const file = new TestFile([sizedAsciiStl], "cancelled.stl", { type: "model/stl" });
    await expect(uploadModel("project-1", file, project, { signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("uploads a model locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("NetworkError when attempting to fetch resource."))));

    const file = new TestFile([sizedAsciiStl], "seed-tray.stl", { type: "model/stl" });
    const response = await uploadModel("project-1", file, project);

    expect(response.project.geometryFiles[0]?.filename).toBe("seed-tray.stl");
    expect(response.project.geometryFiles[0]?.metadata.previewFormat).toBe("stl");
    expect(response.project.geometryFiles[0]?.metadata.embeddedModel).toMatchObject({
      filename: "seed-tray.stl",
      contentType: "model/stl",
      size: sizedAsciiStl.length
    });
    expect(response.displayModel.visualMesh?.filename).toBe("seed-tray.stl");
    expect(response.displayModel.dimensions).toEqual({ x: 268.8, y: 246.1, z: 289.9, units: "mm" });
    expect(response.message).toContain("Previewing the uploaded mesh");
  });

  test("uploads STEP locally without placeholder dimensions before browser measurement", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("NetworkError when attempting to fetch resource."))));

    const file = new TestFile(["ISO-10303-21"], "seed-tray.step", { type: "model/step" });
    const response = await uploadModel("project-1", file, project);

    expect(response.project.geometryFiles[0]?.filename).toBe("seed-tray.step");
    expect(response.project.geometryFiles[0]?.metadata.previewFormat).toBe("step");
    expect(response.displayModel.nativeCad?.filename).toBe("seed-tray.step");
    expect(response.displayModel.dimensions).toBeUndefined();
    expect(response.message).toContain("Previewing a selectable STEP import body");
  });

  test("loads the sample project locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await loadSampleProject("bracket");

    expect(response.project.name).toBe("Bracket Demo");
    expect(response.displayModel.name).toBe("bracket demo body");
    expect(response.message).toBe("Bracket Demo loaded.");
  });

  test("loads seeded dynamic sample projects without a network request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const sample of ["bracket", "plate", "cantilever"] as const) {
      const response = await loadSampleProject(sample, "dynamic_structural");

      expect(response.project.studies[0]?.type).toBe("dynamic_structural");
      expect(response.project.studies[0]?.loads[0]?.parameters.direction).toEqual([0, -1, 0]);
      expect(response.project.studies[0]?.runs[0]?.id).toBe(`run-${sample}-dynamic-seeded`);
      expect(response.results).toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("loads modal and thermal sample projects without a network request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const analysisType of ["modal_analysis", "steady_state_thermal"] as const) {
      const response = await loadSampleProject("bracket", analysisType);

      expect(response.project.studies[0]?.type).toBe(analysisType);
      expect(response.project.geometryFiles[0]?.metadata.sampleAnalysisType).toBe(analysisType);
      expect(response.results).toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("loads the beam sample locally with a payload mass sitting on the free end", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await loadSampleProject("plate");
    const load = response.project.studies[0]?.loads[0];

    expect(response.project.name).toBe("Beam Demo");
    expect(response.project.geometryFiles[0]?.filename).toBe("end-loaded-beam.step");
    expect(response.displayModel.name).toBe("end loaded beam assembly");
    expect(response.displayModel.dimensions?.x).toBe(160);
    expect(response.displayModel.dimensions?.y).toBeCloseTo(160 * (0.28 / 3.8), 9);
    expect(response.displayModel.dimensions?.z).toBeCloseTo(160 * (0.36 / 3.8), 9);
    expect(response.displayModel.coreCloudGeometry?.descriptor).toMatchObject({
      length: 160,
      height: 160 * (0.28 / 3.8),
      width: 160 * (0.36 / 3.8)
    });
    expect(response.displayModel.faces.map((face) => face.label)).toEqual([
      "Fixed end face",
      "End payload mass",
      "Beam top face",
      "Beam body"
    ]);
    expect(response.displayModel.faces[0]?.center).toEqual([-1.9, 0.14, 0]);
    expect(load).toMatchObject({
      type: "gravity",
      selectionRef: "selection-load-face",
      parameters: {
        value: 0.497664,
        units: "kg",
        direction: [0, -1, 0],
        applicationPoint: [1.48, 0.49, 0],
        payloadMaterialId: "payload-aluminum-6061",
        payloadVolumeM3: 0.00018432,
        payloadMassMode: "material",
        payloadObject: {
          id: "payload-display-plate",
          label: "end payload mass",
          center: [1.48, 0.49, 0],
          volumeM3: 0.00018432,
          volumeSource: "bounds-fallback",
          volumeStatus: "estimated"
        }
      }
    });
  });

  test("loads the cantilever sample with markers anchored on the beam end faces", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await loadSampleProject("cantilever");
    const load = response.project.studies[0]?.loads[0];

    expect(response.project.name).toBe("Cantilever Demo");
    expect(response.displayModel.faces.find((face) => face.id === "face-base-left")?.center).toEqual([-1.9, 0.18, 0]);
    expect(response.displayModel.faces.find((face) => face.id === "face-load-top")?.center).toEqual([1.9, 0.18, 0]);
    expect(load).toMatchObject({
      type: "force",
      selectionRef: "selection-load-face",
      parameters: {
        value: 500,
        units: "N",
        direction: [0, -1, 0],
        applicationPoint: [1.9, 0.18, 0]
      }
    });
  });

  test("creates a blank project locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));

    const response = await createProject();

    expect(response.project.name).toBe("Untitled Project");
    expect(response.project.geometryFiles).toHaveLength(0);
    expect(response.displayModel.name).toBe("No model loaded");
  });

  test("renames a project locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await renameProject("project-1", "Fixture Analysis", project);

    expect(response.project.name).toBe("Fixture Analysis");
    expect(response.project.id).toBe("project-1");
    expect(response.project.studies).toBe(project.studies);
    expect(response.project.updatedAt).not.toBe(project.updatedAt);
    expect(response.message).toBe("Project renamed locally.");
  });

  test("assigns material locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await assignMaterial("study-1", "mat-pla", { printed: true, infillDensity: 35 }, study);

    expect(response.study.materialAssignments).toEqual([{
      id: "assign-material-current",
      materialId: "mat-pla",
      selectionRef: "selection-body-1",
      parameters: { printed: true, infillDensity: 35 },
      status: "complete"
    }]);
    expect(response.message).toBe("Material assigned to Imported body.");
  });

  test("assigns a material to one body, keeps the others, and discards a mesh without body identity", async () => {
    const meshed: Study = {
      ...study,
      meshSettings: { preset: "medium", status: "complete", meshRef: "mesh", summary: { nodes: 10, elements: 4, warnings: [] } }
    };
    const whole = await assignMaterial("study-1", "mat-steel", {}, meshed);
    const response = await assignMaterial("study-1", "mat-pla", { infillDensity: 35 }, whole.study, [], { bodyId: "step-object-2" });

    expect(response.study.materialAssignments).toEqual([
      whole.study.materialAssignments[0],
      { id: "assign-material-step-object-2", materialId: "mat-pla", selectionRef: "selection-body-1", bodyId: "step-object-2", parameters: { infillDensity: 35 }, status: "complete" }
    ]);
    expect(response.study.meshSettings.status).toBe("not_started");
    expect(response.study.meshSettings.summary).toBeUndefined();
    expect(response.message).toBe("Material assigned to Body 2. Regenerate the mesh so each body keeps its own material.");

    const again = await assignMaterial("study-1", "mat-abs", {}, response.study, [], { bodyId: "step-object-2" });
    expect(again.study.materialAssignments.map((assignment) => [assignment.bodyId, assignment.materialId])).toEqual([[undefined, "mat-steel"], ["step-object-2", "mat-abs"]]);

    const reset = await assignMaterial("study-1", "mat-steel", {}, again.study);
    expect(reset.study.materialAssignments).toHaveLength(1);
    expect(reset.study.materialAssignments[0]?.bodyId).toBeUndefined();
  });

  test("keeps a mesh that already carries body identity when a body's material changes", async () => {
    const meshed: Study = {
      ...study,
      meshSettings: {
        preset: "medium",
        status: "complete",
        meshRef: "mesh",
        summary: { nodes: 10, elements: 4, warnings: [], artifacts: { actualCoreModel: { model: { elementBlocks: [{ name: "body:step-object-1" }, { name: "body:step-object-2" }] } } } }
      } as Study["meshSettings"]
    };
    const response = await assignMaterial("study-1", "mat-pla", {}, meshed, [], { bodyId: "step-object-1" });
    expect(response.study.meshSettings).toBe(meshed.meshSettings);
    expect(response.message).toBe("Material assigned to Body 1.");
  });

  test("rejects an incompatible explicit material and manufacturing process before calling the API", async () => {
    const fetchMock = vi.fn(async () => new Response("missing", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(assignMaterial(
      "study-1",
      "mat-abs",
      { manufacturingProcessId: "sla" },
      study
    )).rejects.toThrow(/SLA printing.*not compatible with ABS/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("persists a compatible explicit material and manufacturing process locally", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const parameters = {
      manufacturingProcessId: "fdm",
      printed: true,
      infillDensity: 35,
      wallCount: 3,
      layerOrientation: "z"
    };

    const response = await assignMaterial("study-1", "mat-abs", parameters, study);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.study.materialAssignments[0]).toMatchObject({
      materialId: "mat-abs",
      parameters
    });
  });

  test("adds supports locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await addSupport("study-1", "selection-face-1", study);

    expect(response.study.constraints).toHaveLength(1);
    expect(response.study.constraints[0]).toMatchObject({
      type: "fixed",
      selectionRef: "selection-face-1",
      parameters: {},
      status: "complete"
    });
    expect(response.message).toBe("Fixed support added.");
  });

  test("adds loads locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await addLoad("study-1", "force", 500, "selection-face-1", [0, 0, -1], [1, 2, 3], null, study);

    expect(response.study.loads).toHaveLength(1);
    expect(response.study.loads[0]).toMatchObject({
      type: "force",
      selectionRef: "selection-face-1",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: [1, 2, 3] },
      status: "complete"
    });
    expect(response.study.type === "modal_analysis" ? undefined : response.study.loadCases).toEqual([{
      id: "case-default",
      name: "Default",
      enabled: true,
      loadIds: [response.study.loads[0]?.id]
    }]);
    expect(response.message).toBe("Load added.");
  });

  test("preserves the selected face-relative direction mode when adding locally", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await addLoad("study-1", "force", 500, "selection-face-1", [0, 0, -1], [1, 2, 3], null, study, {}, "Opposite normal");

    expect(response.study.loads[0]?.parameters.directionMode).toBe("Opposite normal");
  });

  test("preserves advanced load metadata and canonical units when adding locally", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const remote = await addLoad("study-1", "remote_force", 500, "selection-face-1", [0, 0, -1], null, null, study, { remotePoint: [4, 5, 6] });
    const volume = await addLoad("study-1", "volume_force", 1200, "selection-body-1", [0, -1, 0], null, null, study);

    expect(remote.study.loads[0]?.parameters).toMatchObject({ units: "N", remotePoint: [4, 5, 6] });
    expect(volume.study.loads[0]?.parameters).toMatchObject({ units: "N/m^3" });
  });

  test("adds payload material metadata locally while preserving value as mass", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await addLoad(
      "study-1",
      "gravity",
      2.7,
      "selection-face-1",
      [0, 0, -1],
      [1, 2, 3],
      { id: "payload-1", label: "Payload part", center: [1, 2, 3], volumeM3: 0.001, volumeSource: "mesh", volumeStatus: "available" },
      study,
      { payloadMaterialId: "payload-aluminum-6061", payloadVolumeM3: 0.001, payloadMassMode: "material" }
    );

    expect(response.study.loads[0]?.parameters).toMatchObject({
      value: 2.7,
      units: "kg",
      payloadMaterialId: "payload-aluminum-6061",
      payloadVolumeM3: 0.001,
      payloadMassMode: "material",
      payloadObject: {
        id: "payload-1",
        label: "Payload part",
        volumeM3: 0.001,
        volumeSource: "mesh",
        volumeStatus: "available"
      }
    });
  });

  test.each(["coarse", "medium", "fine", "ultra"] as const)("generates the cantilever's real %s structured mesh without estimate opt-in or workers", async (preset) => {
    vi.stubGlobal("Worker", undefined);
    vi.stubEnv("VITE_WASM_MESHING", "0");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const sample = await loadSampleProject("cantilever");
    const original = structuredClone(sample.project.studies[0]!);
    const response = await generateMesh(original.id, preset, original, sample.displayModel);
    const actual = coreMeshStatisticsForStudy(response.study, sample.displayModel);

    expect(response.study.meshSettings).toMatchObject({
      preset,
      status: "complete",
      summary: { nodes: actual.nodes, elements: actual.elements, source: "core_solver", quality: preset, warnings: [] }
    });
    expect(actual.nodes).toBeGreaterThan(0);
    expect(actual.elements).toBeGreaterThan(0);
    expect(response.message).toContain("Tet10");
    expect(sample.project.studies[0]).toEqual(original);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("regenerates structured counts when the mesh preset changes", async () => {
    const sample = await loadSampleProject("cantilever");
    const coarse = await generateMesh(sample.project.studies[0]!.id, "coarse", sample.project.studies[0]!, sample.displayModel);
    const fine = await generateMesh(coarse.study.id, "fine", coarse.study, sample.displayModel);
    expect(fine.study.meshSettings.summary!.nodes).toBeGreaterThan(coarse.study.meshSettings.summary!.nodes);
    expect(fine.study.meshSettings.summary!.elements).toBeGreaterThan(coarse.study.meshSettings.summary!.elements);
  });

  test.each(["static_stress", "dynamic_structural", "modal_analysis", "steady_state_thermal"] as const)("meshes the beam sample for %s without a completed physics setup", async (analysisType) => {
    const sample = await loadSampleProject("plate", analysisType);
    const unconfigured: Study = { ...sample.project.studies[0]!, materialAssignments: [], constraints: [], loads: [] };
    const response = await generateMesh(unconfigured.id, "coarse", unconfigured, sample.displayModel);
    const configured = { ...sample.project.studies[0]!, meshSettings: response.study.meshSettings };
    const actual = coreMeshStatisticsForStudy(configured, sample.displayModel);
    expect(response.study.meshSettings.summary).toMatchObject({ nodes: actual.nodes, elements: actual.elements, source: "core_solver" });
    expect(response.study.type).toBe(analysisType);
    expect(response.study.runs).toEqual(unconfigured.runs);
  });

  test("generates mesh locally when the API does not know the restored study", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Study not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })));

    // Estimate fallback is quarantined: callers opt in explicitly for
    // preview/sample geometry; STEP uploads always throw instead.
    const response = await generateMesh("study-1", "fine", study, undefined, undefined, undefined, { allowEstimateFallback: true });

    expect(response.study.meshSettings).toEqual({
      preset: "fine",
      status: "complete",
      meshRef: "project-1/mesh/mesh-summary.json",
      summary: {
        nodes: 88420,
        elements: 57102,
        analysisSampleCount: 19200,
        quality: "fine",
        source: "preset_estimate",
        warnings: [
          "Node and element counts are preset planning estimates, not a generated finite-element mesh. Surface analysis samples are heuristic; the solver reports actual mesh statistics with computed FEA results.",
          "Fine heuristic surface-sample density selected."
        ]
      }
    });
    expect(response.message).toBe("Mesh generated locally.");
  });

  test("keeps isolated mesh generation off the project API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await generateMesh("study-1", "coarse", study, undefined, undefined, undefined, { localOnly: true, allowEstimateFallback: true });

    expect(response.study.meshSettings.preset).toBe("coarse");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("refuses estimate fallback for production STEP meshing without opt-in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("NetworkError when attempting to fetch resource."); }));
    await expect(generateMesh("study-1", "coarse", study)).rejects.toThrow(/unavailable for this geometry/);
  });

  test.each([
    ["the mesher rejects the solid", true, { name: "StepGeometryError", message: "STEP geometry has open surfaces." }],
    ["its faces cannot be read", false, { message: "The faces of this STEP file could not be read, so materials, supports and loads cannot be placed on a mesh: STEP display import failed." }]
  ])("does not mask a STEP failure with a completed preset estimate when %s", async (_case, facesReadable, expected) => {
    const occt = await (await import("occt-import-js")).default();
    const stepText = readFileSync(resolve(__dirname, "../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step"), "utf8");
    const progress: string[] = [];
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    class FailingStepWorker {
      private listeners = new Map<string, (event: MessageEvent | ErrorEvent) => void>();
      onmessage: ((event: MessageEvent) => void) | null = null;

      addEventListener(type: string, listener: (event: MessageEvent | ErrorEvent) => void) {
        this.listeners.set(type, listener);
      }

      postMessage(request: { id: string | number; operation?: string; content?: ArrayBuffer }) {
        queueMicrotask(() => {
          const event = {
            data: typeof request.id === "number"
              ? facesReadable ? displayWorkerReply(request.id, request.content!) : { id: request.id, ok: false, message: "STEP display import failed." }
              : {
                  id: request.id,
                  operation: request.operation,
                  ok: false,
                  error: { name: "StepGeometryError", message: "STEP geometry has open surfaces." }
                }
          } as MessageEvent;
          if (typeof request.id === "number") this.onmessage?.(event);
          else this.listeners.get("message")?.(event);
        });
      }

      terminate() {}
    }
    vi.stubGlobal("Worker", FailingStepWorker);
    function displayWorkerReply(id: number, content: ArrayBuffer) {
      const { success, meshes } = readStepFileForDisplay(occt, new Uint8Array(content));
      return { id, ok: true, success, meshes: meshes!.map((mesh) => ({ positions: Float32Array.from(mesh.attributes!.position!.array), normals: new Float32Array(), indices: Uint32Array.from(mesh.index!.array), faces: mesh.brep_faces })) };
    }
    const uploadedStepDisplay = {
      ...coreDisplayModel,
      id: "display-uploaded-step",
      nativeCad: {
        format: "step" as const,
        filename: "open-part.step",
        // Read registries are cached by content.
        contentBase64: Buffer.from(facesReadable ? stepText : `${stepText}\n`).toString("base64")
      }
    } satisfies DisplayModel;

    await expect(generateMesh("study-1", "medium", study, uploadedStepDisplay, (message) => progress.push(message)))
      .rejects.toMatchObject(expected);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(progress.some((message) => message.includes("Falling back to preset estimates"))).toBe(false);
  });

  test("runs explicit OpenFEA Core Local static solves without local estimate fallback", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Study not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })));
    const readyStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "fine", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: { backend: "opencae_core_local", fidelity: "standard" }
    } as unknown as Study;

    const response = await runSimulation("study-1", readyStudy, coreDisplayModel);
    const completed = await new Promise<RunEvent>((resolve) => {
      const source = subscribeToRun(response.run.id, (event) => {
        if (event.type === "complete") {
          source.close();
          resolve(event);
        }
      });
    });
    const results = await getResults(response.run.id);

    expect(response.message).toContain("OpenFEA Core Local");
    expect((response.run as { solverBackend?: string }).solverBackend).toBe("opencae-core-sparse-tet");
    expect(completed.progress).toBe(100);
    // Structural contract: displacement, von Mises, three tensor-derived
    // principal measures, element stress, and two safety-factor fields.
    expect(results.fields).toHaveLength(8);
    expect(results.fields.map((field) => field.component)).toEqual(expect.arrayContaining(["von_mises", "principal_max", "principal_min", "max_shear"]));
    expect(results.fields.every((field) => field.runId === response.run.id)).toBe(true);
    expect(results.summary.provenance?.solver).toBe("opencae-core-sparse-tet");
    expect((results.summary.provenance as { runnerVersion?: string })?.runnerVersion).toBe("browser-0.1.0");
    if (!isStructuralResultSummary(results.summary)) throw new Error("Expected structural results.");
    expect(results.summary.maxStress).toBeGreaterThanOrEqual(0);
  });

  test("runs studies with a retired legacy cloud backend locally without touching cloud routes", async () => {
    // B4a: "opencae_core_cloud" is a retired alias. Old projects that saved it
    // must still run — locally, with zero requests to the removed client
    // cloud endpoints.
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => Promise.reject(new TypeError("retired cloud backend must not touch the network")));
    vi.stubGlobal("fetch", fetchMock);
    const readyStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "fine", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      // Retired cloud choice from an old save: treated as never-chose (auto).
      solverSettings: { backend: "opencae_core_cloud", fidelity: "standard" }
    } as unknown as Study;

    const response = await runSimulation("study-1", readyStudy, coreDisplayModel);
    const completed = await new Promise<RunEvent>((resolve) => {
      const source = subscribeToRun(response.run.id, (event) => {
        if (event.type === "complete" || event.type === "error") {
          source.close();
          resolve(event);
        }
      });
    });
    const results = await getResults(response.run.id);

    expect(response.run.id).toMatch(/^run-local-/);
    expect(response).not.toHaveProperty("streamUrl");
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes("/api/cloud-core"))).toBe(true);
    expect(completed.type).toBe("complete");
    // The migration alias dispatches to the actual in-browser CPU solver and
    // remains a real computed FEA result, not a preview estimate.
    expect(results.summary.provenance?.solver).toBe("opencae-core-sparse-tet");
    expect((results.summary.provenance as { runnerVersion?: string })?.runnerVersion).toBe("browser-0.1.0");
    expect(results.summary.provenance?.resultSource).toBe("computed");
  });

  test("does not route explicit local sample static solves through legacy beam estimates", { timeout: 60000 }, async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Study not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })));
    const sample = await loadSampleProject("plate");
    const beamStudy = {
      ...sample.project.studies[0]!,
      solverSettings: { ...sample.project.studies[0]!.solverSettings, backend: "opencae_core_local" }
    } as Study;

    const response = await runSimulation(beamStudy.id, beamStudy, sample.displayModel);
    const terminal = await new Promise<RunEvent>((resolve) => {
      const source = subscribeToRun(response.run.id, (event) => {
        if (event.type === "complete" || event.type === "error") {
          source.close();
          resolve(event);
        }
      });
    });

    expect(terminal.progress).toBe(100);
    expect((response.run as { solverBackend?: string }).solverBackend).not.toBe("local-beam-demo-euler-bernoulli");
    expect(terminal.message).not.toContain("Euler-Bernoulli");
  });

  test.each(["static_stress", "modal_analysis", "steady_state_thermal"] as const)("stamps a %s run with the solver its results name", { timeout: 60000 }, async (analysisType) => {
    const sample = await loadSampleProject("cantilever", analysisType);
    const base = sample.project.studies[0]!;
    const study = { ...base, meshSettings: { preset: "coarse", status: "complete", meshRef: "mesh.json" } } as Study;
    const response = await runSimulation(study.id, study, sample.displayModel);
    const terminal = await new Promise<RunEvent>((resolve) => {
      const source = subscribeToRun(response.run.id, (event) => {
        if (event.type === "complete" || event.type === "error") {
          source.close();
          resolve(event);
        }
      });
    });
    expect(terminal.type, terminal.message).toBe("complete");
    const results = await getResults(response.run.id);
    expect(results.summary.provenance?.solver).toBeTruthy();
    expect((response.run as { solverBackend?: string }).solverBackend).toBe(results.summary.provenance?.solver);
  });

  test("runs explicit local backend selections in browser OpenFEA Core without cloud route calls", { timeout: 60000 }, async () => {
    const coreDisplayModel: DisplayModel = {
      ...displayModel,
      bodyCount: 1,
      dimensions: { x: 0.12, y: 0.04, z: 0.02, units: "m" },
      // The local model builder maps selections onto real display
      // faces (no silent nearest-node fallback), so the fixture carries them.
      faces: [
        { id: "selection-face-1", label: "Fixed", color: "#94a3b8", center: [0, 0.02, 0.01], normal: [-1, 0, 0], stressValue: 0 },
        { id: "selection-face-2", label: "Load", color: "#94a3b8", center: [0.12, 0.02, 0.01], normal: [1, 0, 0], stressValue: 0 }
      ]
    };
    const coreStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      // Medium keeps the structured grid solveable in
      // seconds for this test; density is preset-driven, not backend-driven.
      meshSettings: { preset: "medium", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: { backend: "opencae_core_local", fidelity: "standard" }
    } as unknown as Study;
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => Promise.reject(new TypeError("API unavailable")));
    vi.stubGlobal("fetch", fetchMock);
    const healthLogs: string[] = [];

    const response = await runSimulation("study-1", coreStudy, coreDisplayModel, { onRunStatus: (message) => healthLogs.push(message) });
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.some((event) => event.type === "complete")).toBe(true), { timeout: 45000 });
    source.close();
    const results = await getResults(response.run.id);

    expect(healthLogs).toEqual([]);
    expect(response.run.id).toMatch(/^run-local-/);
    expect(response).not.toHaveProperty("streamUrl");
    expect((response.run as { solverBackend?: string }).solverBackend).toBe("opencae-core-sparse-tet");
    expect(seen.map((event) => event.message).join(" ")).toContain("OpenFEA Core");
    expect(results.summary.provenance?.solver).toBe("opencae-core-sparse-tet");
    expect((results.summary.provenance as { runnerVersion?: string })?.runnerVersion).toBe("browser-0.1.0");
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes("/api/cloud-fea"))).toBe(true);
  });

  test("fails bracket runs honestly when meshing on demand is unavailable, without cloud calls", async () => {
    // Complex geometry without a stored mesh artifact meshes in-browser first
    // (A-M4). This vitest environment has no Worker, so the run must FAIL
    // with the actionable mesh-required reason -- never dispatch to the
    // retired cloud endpoints and never estimate.
    const sample = await loadSampleProject("bracket");
    const bracketStudy = sample.project.studies[0]!;
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => Promise.reject(new TypeError("local-only runs must not touch the network")));
    vi.stubGlobal("fetch", fetchMock);

    const response = await runSimulation(bracketStudy.id, bracketStudy, sample.displayModel);

    expect((response.run as { status?: string }).status).toBe("failed");
    expect(response.message).toMatch(/needs a volume mesh|in-browser meshing is unavailable/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("auto-routes eligible studies to the local browser solver without any network calls", { timeout: 60000 }, async () => {
    const eligibleDisplayModel: DisplayModel = {
      ...displayModel,
      bodyCount: 1,
      dimensions: { x: 0.12, y: 0.04, z: 0.02, units: "m" },
      faces: [
        { id: "selection-face-1", label: "Fixed", color: "#94a3b8", center: [0, 0.02, 0.01], normal: [-1, 0, 0], stressValue: 0 },
        { id: "selection-face-2", label: "Load", color: "#94a3b8", center: [0.12, 0.02, 0.01], normal: [1, 0, 0], stressValue: 0 }
      ]
    };
    const autoStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "medium", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      // No explicit backend: per-model routing solves eligible studies locally.
      solverSettings: { fidelity: "standard" }
    } as unknown as Study;
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => Promise.reject(new TypeError("auto-local runs must not touch the network")));
    vi.stubGlobal("fetch", fetchMock);

    const response = await runSimulation("study-1", autoStudy, eligibleDisplayModel);
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.some((event) => event.type === "complete")).toBe(true), { timeout: 45000 });
    source.close();

    expect(response.run.id).toMatch(/^run-local-/);
    expect(response).not.toHaveProperty("streamUrl");
    expect((response.run as { solverBackend?: string }).solverBackend).toBe("opencae-core-sparse-tet");
    expect(fetchMock).not.toHaveBeenCalled();
    // The persisted study keeps its non-choice; only the run's dispatch copy is stamped local.
    expect(autoStudy.solverSettings.backend).toBeUndefined();
  });

  test("fails explicit local OpenFEA Core runs for complex geometry instead of falling back silently", async () => {
    const complexDisplayModel: DisplayModel = {
      ...coreDisplayModel,
      id: "display-bracket-demo",
      name: "Bracket demo body",
      faces: [
        { id: "selection-face-1", label: "Base mounting holes", color: "#94a3b8", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 },
        { id: "selection-face-2", label: "Rib side face", color: "#94a3b8", center: [1, 1, 0], normal: [0, 0, 1], stressValue: 0 }
      ]
    };
    const coreStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-2", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "medium", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: { backend: "opencae_core_local", fidelity: "standard" }
    } as unknown as Study;
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("API unavailable"))));

    const response = await runSimulation("study-1", coreStudy, complexDisplayModel);
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.some((event) => event.type === "error")).toBe(true), { timeout: 1000 });
    source.close();

    expect((response.run as { status?: string }).status).toBe("failed");
    expect(response.message).toMatch(/needs a volume mesh|in-browser meshing is unavailable/i);
    expect(seen.map((event) => event.message).join(" ")).toMatch(/needs a volume mesh|in-browser meshing is unavailable/i);
  });

  test("routes explicit local dynamic studies to OpenFEA Core dynamic locally", { timeout: 60000 }, async () => {
    const dynamicStudy = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      // This checks routing and the result contract, not mesh density. The ultra
      // preset (~24k DOFs, 100 Newmark steps) took ~43 s and timed out under CI
      // load; the coarse grid runs the same real local dynamic path end to end,
      // with the same 100 steps and 21 output frames, in a few seconds.
      meshSettings: { preset: "coarse", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: {
        backend: "opencae_core_local",
        fidelity: "ultra",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.001,
        outputInterval: 0.001,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    } as unknown as Study;
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => Promise.reject(new TypeError("API unavailable")));
    vi.stubGlobal("fetch", fetchMock);

    const response = await runSimulation("study-1", dynamicStudy, coreDisplayModel);
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.some((event) => event.type === "complete")).toBe(true), { timeout: 45000 });
    source.close();
    const results = await getResults(response.run.id);

    expect((response.run as { solverBackend?: string }).solverBackend).toBe("opencae-core-mdof-tet");
    expect(response.message).toContain("OpenFEA Core Local simulation running");
    expect(seen.map((event) => event.message).join(" ")).toContain("OpenFEA Core dynamic");
    if (!isStructuralResultSummary(results.summary)) throw new Error("Expected dynamic structural results.");
    expect(results.summary.transient?.frameCount).toBe(21);
    expect(results.fields.some((field) => field.type === "stress" && field.frameIndex === 20)).toBe(true);
    expect(results.summary.provenance?.solver).toBe("opencae-core-mdof-tet");
    expect((results.summary.provenance as { runnerVersion?: string })?.runnerVersion).toBe("browser-0.1.0");
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes("/api/cloud-fea"))).toBe(true);
  });

  test("estimates fine dynamic OpenFEA Core fallback output frames from requested output interval", () => {
    const dynamicStudy = {
      ...study,
      type: "dynamic_structural",
      solverSettings: {
        backend: "opencae_core_local",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.001,
        outputInterval: 0.001,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    } as Study;

    expect(dynamicOutputFrameEstimate(dynamicStudy, { backend: "opencae_core_local" })).toBe(21);
  });

  test("rejects a second local solve while one is running", () => {
    // Single-flight mirrors the run-button UX string exactly.
    expect(apiSource).toContain("if (activeLocalRun()) throw new Error(\"Simulation is already running.\");");
  });

  test("fails the run instead of hanging when the local solver rejects", () => {
    expect(apiSource).toContain('messageFromUnknownError(error) || "Local solve failed."');
    expect(apiSource).toContain('finishLocalRun(record, "failed"');
  });

  test("persists completed local results and surfaces storage failures visibly", () => {
    expect(apiSource).toContain("persistLocalRunResults");
    expect(apiSource).toContain("local-results-persistence");
    expect(apiSource).toContain("restoreLocalRunResults");
    expect(apiSource).toContain("saveLocalRunVariantResult");
    expect(apiSource).toContain("loadLocalRunVariantResult");
    expect(apiSource).toContain("deleteLocalRunVariantResults");
    expect(apiSource).toContain("dynamic-case-persistence");
  });

  test("reports real dynamic frame-writing progress with a derivable ETA before completion", { timeout: 60000 }, async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Study not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })));
    const readyStudy = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "coarse", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: {
        backend: "opencae_core_local",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.001,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    } as Study;

    const response = await runSimulation("study-1", readyStudy, coreDisplayModel);
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.some((event) => event.type === "complete")).toBe(true), { timeout: 45000 });
    source.close();

    const writeEvents = seen.filter((event) => event.message.includes("Writing dynamic result frames"));
    expect(writeEvents.length).toBeGreaterThan(1);
    // Real frame counter from the solver's frames-phase hook (21 output frames
    // at endTime 0.1 s / 0.005 s output interval).
    expect(writeEvents.at(-1)?.message).toMatch(/Writing dynamic result frames 21 \/ \d+\./);
    // Frame progress lives in the 30-90% band; postprocess owns 90-100%.
    expect(writeEvents.every((event) => (event.progress ?? 0) <= 90)).toBe(true);
    expect(Math.max(...writeEvents.map((event) => event.progress ?? 0))).toBeGreaterThanOrEqual(80);
    // estimatedRemainingMs only exists where derivable (dynamic frames), and
    // trends downward as frames complete.
    expect(writeEvents.slice(1).every((event) => typeof event.estimatedRemainingMs === "number")).toBe(true);
    expect(writeEvents.at(-1)?.estimatedRemainingMs).toBeLessThanOrEqual(writeEvents[1]?.estimatedRemainingMs ?? 0);
    // Elapsed time is real wall clock, not a pre-scripted estimate.
    expect(writeEvents.every((event) => typeof event.elapsedMs === "number")).toBe(true);
    expect(seen.at(-1)?.type).toBe("complete");
    expect(seen.at(-1)?.progress).toBe(100);
  });

  test("cancels a local run so pending local run events stop", async () => {
    // Reject fetch outright: the whole flow then runs on microtasks only, so
    // the deferred inline solve cannot start before the cancel below.
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("API unavailable"))));
    const readyStudy = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-face-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "fine", status: "complete", meshRef: "project-1/mesh/mesh-summary.json" },
      solverSettings: { backend: "opencae_core_local", fidelity: "standard" }
    } as Study;

    const response = await runSimulation("study-1", readyStudy, coreDisplayModel);
    const seen: RunEvent[] = [];
    const source = subscribeToRun(response.run.id, (event) => seen.push(event));

    // Single-flight: a second local solve is rejected while the first runs.
    await expect(runSimulation("study-1", readyStudy, coreDisplayModel)).rejects.toThrow("Simulation is already running.");

    const cancelled = await cancelRun(response.run.id);
    await vi.waitFor(() => expect(seen.some((event) => event.type === "cancelled")).toBe(true), { timeout: 2000 });
    source.close();

    expect(cancelled.run.status).toBe("cancelled");
    expect(cancelled.message).toBe("Simulation cancelled.");
    // Exactly one terminal event, and it is the cancellation.
    const terminalEvents = seen.filter((event) => event.type === "cancelled" || event.type === "complete" || event.type === "error");
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]?.type).toBe("cancelled");

    // A new run may start after cancellation.
    const rerun = await runSimulation("study-1", readyStudy, coreDisplayModel);
    expect(rerun.run.id).not.toBe(response.run.id);
    await cancelRun(rerun.run.id);
  });

  test("updates studies locally when the API is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));

    const response = await updateStudy("study-1", { constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-face-1", parameters: {}, status: "complete" }] }, "Support added.", study);

    expect(response.study.constraints).toHaveLength(1);
    expect(response.study.loads).toHaveLength(0);
    expect(response.message).toBe("Support added.");
  });

  test("still refuses a caller that omits the open study", async () => {
    // `currentStudy` was optional in the signature but mandatory at runtime, so
    // undo/redo's three-argument call compiled and then threw on every
    // invocation. The parameter is required now — `pnpm typecheck` is the real
    // guard — and this pins the runtime check that backs it for untyped
    // callers rather than letting a missing study through silently.
    await expect(updateStudy("study-1", {}, "Study updated.", undefined as unknown as Study))
      .rejects.toThrow("Could not update study without an open study.");
  });

  test("opens a local project file without requiring the API", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    const file = new TestFile([JSON.stringify({ project, displayModel })], "project.openfea.json", { type: "application/json" });

    const response = await importLocalProject(file);

    expect(response.project.name).toBe("Uploaded Project");
    expect(response.displayModel.name).toBe("Display");
    expect(response.message).toBe("Uploaded Project opened from local file.");
  });

  test("rejects project files that are not JSON with a friendly import error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    const file = new TestFile(["this is not json"], "broken.openfea.json", { type: "application/json" });

    await expect(importLocalProject(file)).rejects.toThrow("The selected file is not a valid OpenFEA project file.");
  });

  test("carries no client cloud-solve plumbing (retired in B4a)", () => {
    // Token headers, cloud cancel-URL derivation, and cloud run dispatch all
    // left with the client cloud path; only historical run-id recognition stays.
    expect(apiSource).not.toContain("x-opencae-run-token");
    expect(apiSource).not.toContain("/api/cloud-core");
    expect(apiSource).not.toContain("cloudResultsUrlByRunId");
    expect(apiSource).not.toContain("fetchJsonWithFallback");
    expect(apiSource).not.toContain("/api/");
    expect(apiSource).toContain("run-cloud-core-");
  });
});

// Ported from the retired api.cloudSolveRequest.test.ts (B4a): mesh preset
// sizing on procedural geometry now feeds the in-browser wasm mesher.
describe("mesh preset sizing for procedural geometry", () => {
  test("applies the study mesh preset to procedural bracket geometry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    const sample = await loadSampleProject("bracket");
    const bracketStudy = sample.project.studies[0]!;
    const { geometrySourceForStudy } = await import("../workers/openfeaCoreSolve");
    const geometry = geometrySourceForStudy(bracketStudy, sample.displayModel);
    expect(geometry).not.toBeNull();

    const medium = geometryWithMeshPreset(geometry!, bracketStudy);
    expect((medium.descriptor as { meshSize?: number }).meshSize).toBe(12);

    const fineStudy = { ...bracketStudy, meshSettings: { ...bracketStudy.meshSettings, preset: "fine" as const } };
    expect((geometryWithMeshPreset(geometry!, fineStudy).descriptor as { meshSize?: number }).meshSize).toBe(8);

    const coarseStudy = { ...bracketStudy, meshSettings: { ...bracketStudy.meshSettings, preset: "coarse" as const } };
    expect((geometryWithMeshPreset(geometry!, coarseStudy).descriptor as { meshSize?: number }).meshSize).toBe(18);
  });
});
