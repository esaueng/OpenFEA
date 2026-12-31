import { createKernelSync, KernelMemoryError } from "@openfea/kernel";
import { describe, expect, test, vi } from "vitest";
import { MAX_CORE_MODEL_ELEMENTS, solverSurfaceMeshFromModel, type OpenFEAModelJson, type SolverSurfaceMesh, type SurfaceFacetJson, type SurfaceSetJson } from "@openfea/core";
import { solveCoreStatic } from "@openfea/solver-cpu";
import { createStructuredCantileverModel } from "../../../packages/solver-cpu/tests/helpers";
import { MAX_RESULT_FIELD_VALUES, ResultSummarySchema, StudySchema, type DisplayModel, type Load, type RunVariantResult, type StructuralResultSummary, type Study } from "@openfea/schema";
import { autoSolverBackend, bracketMeshSizeMmForPreset, buildOpenFeaCoreModelForStudy, geometrySourceForStudy, displayComponentToSolverFrame, displayPointToSolverFrame, displayDirectionToSolverFrame, explicitSolverBackend, openFeaCoreEligibility, resolveSolverBackend, topologySpanIsUsable, type CoreMeshStatistics } from "./index";
import { solverWarnings, staticEnvelopeVariant, trySolveOpenFeaCoreStudy } from "./solve";

function studyFixture(overrides: Partial<Study> = {}): Study {
  return {
    id: "study-1",
    projectId: "project-1",
    name: "Static Stress",
    type: "static_stress",
    geometryScope: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Cantilever" }],
    materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body-1", parameters: {}, status: "complete" }],
    namedSelections: [
      {
        id: "selection-fixed-face",
        name: "Fixed end face",
        entityType: "face",
        geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-base-left", label: "Fixed end face" }],
        fingerprint: "fixed-face"
      },
      {
        id: "selection-load-face",
        name: "Free end load face",
        entityType: "face",
        geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-load-top", label: "Free end load face" }],
        fingerprint: "load-face"
      }
    ],
    contacts: [],
    constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }],
    loads: [{ id: "load-1", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, units: "N", direction: [0, 0, -1] }, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: { backend: "opencae_core_local" },
    validation: [],
    runs: [],
    ...overrides
  } as Study;
}

function cantileverDisplayModel(): DisplayModel {
  return {
    id: "display-cantilever",
    name: "cantilever demo body",
    bodyCount: 1,
    dimensions: { x: 180, y: 24, z: 24, units: "mm" },
    faces: [
      { id: "face-base-left", label: "Fixed end face", color: "#4da3ff", center: [-1.9, 0.18, 0], normal: [-1, 0, 0], stressValue: 132 },
      { id: "face-load-top", label: "Free end load face", color: "#f59e0b", center: [1.9, 0.18, 0], normal: [1, 0, 0], stressValue: 96 },
      { id: "face-beam-top", label: "Top beam face", color: "#22c55e", center: [0, 0.42, 0], normal: [0, 1, 0], stressValue: 74 },
      { id: "face-base-bottom", label: "Beam bottom face", color: "#8b949e", center: [0, -0.08, 0], normal: [0, -1, 0], stressValue: 46 }
    ]
  };
}

function bracketDisplayModelFixture(): DisplayModel {
  return {
    id: "display-bracket",
    name: "bracket demo body",
    bodyCount: 1,
    dimensions: { x: 120, y: 88, z: 34, units: "mm" },
    faces: [
      { id: "face-base-left", label: "Base mounting holes", color: "#4da3ff", center: [0.65, 0.02, 0.58], normal: [0, 0, 1], stressValue: 36 },
      { id: "face-load-top", label: "Top load face", color: "#f59e0b", center: [-1.18, 2.53, 0], normal: [0, 1, 0], stressValue: 142 },
      { id: "face-web-front", label: "Gusset face", color: "#22c55e", center: [-0.38, 0.86, 0.42], normal: [0, 0, 1], stressValue: 96 }
    ]
  };
}

describe("topology mapping tolerance policy", () => {
  test("uses machine precision only to reject numerically collapsed spans", () => {
    expect(topologySpanIsUsable(0, 1)).toBe(false);
    expect(topologySpanIsUsable(32 * Number.EPSILON, 1)).toBe(false);
    expect(topologySpanIsUsable(128 * Number.EPSILON, 1)).toBe(true);
  });
});

describe("bracket mesh preset sizing", () => {
  test("maps each mesh preset to a distinct gmsh characteristic size", () => {
    expect(bracketMeshSizeMmForPreset("coarse")).toBe(18);
    expect(bracketMeshSizeMmForPreset("medium")).toBe(12);
    expect(bracketMeshSizeMmForPreset("fine")).toBe(9);
    expect(bracketMeshSizeMmForPreset("ultra")).toBe(7);
    expect(new Set([
      bracketMeshSizeMmForPreset("coarse"),
      bracketMeshSizeMmForPreset("medium"),
      bracketMeshSizeMmForPreset("fine"),
      bracketMeshSizeMmForPreset("ultra")
    ]).size).toBe(4);
  });

  test("applies the study mesh preset to the procedural bracket descriptor", () => {
    const study = studyFixture({ meshSettings: { preset: "fine", status: "complete" } });
    const geometry = geometrySourceForStudy(study, bracketDisplayModelFixture());
    expect(geometry?.kind).toBe("sample_procedural");
    expect(geometry?.sampleId).toBe("bracket");
    expect(geometry?.descriptor?.meshSize).toBe(9);
  });

  test("overrides the static meshSize on explicit bracket geometry artifacts", () => {
    const study = studyFixture({ meshSettings: { preset: "ultra", status: "complete" } });
    const displayModel = {
      ...bracketDisplayModelFixture(),
      coreCloudGeometry: {
        kind: "sample_procedural",
        sampleId: "bracket",
        units: "mm",
        descriptor: { base: { length: 120, width: 34, height: 10 }, meshSize: 18 }
      }
    } as DisplayModel;
    const geometry = geometrySourceForStudy(study, displayModel);
    expect(geometry?.descriptor?.meshSize).toBe(7);
    expect(geometry?.descriptor?.base).toEqual({ length: 120, width: 34, height: 10 });
  });

  test("leaves non-bracket geometry descriptors untouched", () => {
    const study = studyFixture({ meshSettings: { preset: "ultra", status: "complete" } });
    const geometry = geometrySourceForStudy(study, cantileverDisplayModel());
    expect(geometry?.kind).toBe("structured_block");
    expect(geometry?.descriptor?.meshSize).toBeUndefined();
  });
});

describe("display to solver frame conversion", () => {
  test("rotates sample display directions into the upright solver frame", () => {
    const displayModel = cantileverDisplayModel();
    // Viewer "-Z" (down) is stored as display -Y and must become solver -Z (down).
    expect(displayDirectionToSolverFrame([0, -1, 0], displayModel)).toEqual([0, 0, -1]);
    // Viewer "+Y" (sideways) is stored as display -Z and must become solver +Y.
    expect(displayDirectionToSolverFrame([0, 0, -1], displayModel)).toEqual([0, 1, 0]);
    expect(displayDirectionToSolverFrame([1, 0, 0], displayModel)).toEqual([1, 0, 0]);
  });

  test("keeps uploaded geometry directions in file coordinates", () => {
    const uploaded: DisplayModel = {
      ...cantileverDisplayModel(),
      id: "display-uploaded",
      visualMesh: { format: "stl", filename: "part.stl", contentBase64: "" }
    };
    expect(displayDirectionToSolverFrame([0, -1, 0], uploaded)).toEqual([0, -1, 0]);
    expect(displayDirectionToSolverFrame([0, -1, 0], undefined)).toEqual([0, -1, 0]);
  });

  test("applies display-frame load directions in the solver frame", () => {
    const study = studyFixture({
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }]
    });
    const { model } = buildOpenFeaCoreModelForStudy(study, cantileverDisplayModel());
    expect(model.loads.map((load) => load.type === "surfaceForce" ? load.totalForce.map((value) => value + 0) : load.type)).toEqual([[0, 0, -500]]);
    // The study itself stays in display space for the viewer.
    expect(study.loads[0]?.parameters.direction).toEqual([0, -1, 0]);
  });

  test("maps per-component fixed supports into the solver frame like load directions (plan 036 R1.4)", () => {
    const sample = cantileverDisplayModel();
    expect(["x", "y", "z"].map((component) => displayComponentToSolverFrame(component as "x" | "y" | "z", sample))).toEqual(["x", "z", "y"]);
    expect(displayComponentToSolverFrame("y", { ...sample, id: "display-uploaded" })).toBe("y");

    const study = studyFixture({
      constraints: [
        { id: "partial", type: "fixed", selectionRef: "selection-fixed-face", parameters: { components: ["y"] }, status: "complete" },
        { id: "all", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }
      ]
    });
    const { model } = buildOpenFeaCoreModelForStudy(study, sample);
    expect(model.boundaryConditions.map((condition) => "components" in condition ? condition.components : undefined)).toEqual([["z"], ["x", "y", "z"]]);
  });
});

describe("core cloud structured block model frame", () => {
  function downLoadedStudy(): Study {
    return studyFixture({
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }]
    });
  }

  test("builds the structured block mesh upright with solver-frame load vectors", () => {
    // Non-square section so a height/width axis swap cannot hide: display y (height)
    // is 24 mm and display z (width) is 36 mm.
    const displayModel: DisplayModel = {
      ...cantileverDisplayModel(),
      dimensions: { x: 180, y: 24, z: 36, units: "mm" }
    };
    const coreBuild = buildOpenFeaCoreModelForStudy(downLoadedStudy(), displayModel);
    const spans = coordinateSpans(coreBuild.model.nodes.coordinates);
    expect(spans.x).toBeCloseTo(0.18, 9);
    expect(spans.y).toBeCloseTo(0.036, 9);
    expect(spans.z).toBeCloseTo(0.024, 9);
    expect(coreBuild.model.coordinateSystem?.renderCoordinateSpace).toBe("solver");
    expect(coreBuild.meshSource).toBe("structured_block_core");

    const force = coreBuild.model.loads.find((load) => load.type === "surfaceForce");
    expect(force?.type === "surfaceForce" ? force.totalForce : undefined).toEqual([0, 0, -500]);
  });

  test("solves the cantilever with the tip deflecting along the applied -Z load", () => {
    const coreBuild = buildOpenFeaCoreModelForStudy(downLoadedStudy(), cantileverDisplayModel());
    const solved = solveCoreStatic(coreBuild.model, { method: "sparse", solverMode: "sparse" });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;

    const surfaceMesh = solved.result.surfaceMesh ?? solverSurfaceMeshFromModel(coreBuild.model);
    const displacement = solved.result.fields.find((field) => field.type === "displacement" && field.surfaceMeshRef === surfaceMesh.id);
    expect(displacement?.vectors?.length).toBe(surfaceMesh.nodes.length);

    const tipX = Math.max(...surfaceMesh.nodes.map((node) => node[0]));
    let tipY = 0;
    let tipZ = 0;
    let tipCount = 0;
    surfaceMesh.nodes.forEach((node, index) => {
      if (Math.abs(node[0] - tipX) > 1e-9) return;
      const vector = displacement?.vectors?.[index] ?? [0, 0, 0];
      tipY += vector[1];
      tipZ += vector[2];
      tipCount += 1;
    });
    expect(tipCount).toBeGreaterThan(0);
    const meanTipZ = tipZ / tipCount;
    const meanTipY = tipY / tipCount;
    // The free end must deflect downward (solver -Z), matching the viewer load arrow,
    // and must not bend sideways across the beam width.
    expect(meanTipZ).toBeLessThan(0);
    expect(Math.abs(meanTipZ)).toBeGreaterThan(Math.abs(meanTipY) * 10);
  });

  test("compares FDM build direction in the same global frame used by sample loads", () => {
    const displayModel: DisplayModel = {
      ...cantileverDisplayModel(),
      faces: [
        { id: "face-base-left", label: "Fixed face", color: "#4da3ff", center: [0, -1.9, 0], normal: [0, -1, 0], stressValue: 0 },
        { id: "face-load-top", label: "Load face", color: "#f59e0b", center: [0, 1.9, 0], normal: [0, 1, 0], stressValue: 0 }
      ]
    };
    const printedStudy = (layerOrientation: "y" | "z"): Study => studyFixture({
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, units: "N", direction: [1, 0, 0] }, status: "complete" }],
      materialAssignments: [{
        id: "assign-1",
        materialId: "mat-pla",
        selectionRef: "selection-body-1",
        parameters: { manufacturingProcessId: "fdm", infillDensity: 100, wallCount: 3, layerOrientation },
        status: "complete"
      }]
    });

    const globalYBuild = buildOpenFeaCoreModelForStudy(printedStudy("y"), displayModel);
    const globalZBuild = buildOpenFeaCoreModelForStudy(printedStudy("z"), displayModel);

    // Raw sample-model Y becomes global Z after the legacy base rotation, so Z
    // must receive the interlayer penalty and Y remains an in-layer direction.
    expect(globalZBuild.model.materials[0]!.yieldStrength).toBeLessThan(globalYBuild.model.materials[0]!.yieldStrength!);
    expect(globalZBuild.model.materials[0]!.youngModulus).toBeLessThan(globalYBuild.model.materials[0]!.youngModulus);

    const rotatedDisplayModel = { ...displayModel, orientation: { x: 90, y: 0, z: 0 } };
    const rotatedGlobalYBuild = buildOpenFeaCoreModelForStudy(printedStudy("y"), rotatedDisplayModel);
    const rotatedGlobalZBuild = buildOpenFeaCoreModelForStudy(printedStudy("z"), rotatedDisplayModel);
    expect(rotatedGlobalYBuild.model.materials[0]!.yieldStrength).toBeLessThan(rotatedGlobalZBuild.model.materials[0]!.yieldStrength!);
    expect(rotatedGlobalYBuild.model.materials[0]!.youngModulus).toBeLessThan(rotatedGlobalZBuild.model.materials[0]!.youngModulus);
  });

  test("local solver-cpu builders emit render-ready surface node fields including safety factor", () => {
    // Parity with the cloud container: the same @openfea/solver-cpu builders back both, so a
    // local solveCoreStatic result must carry the surface mesh plus node-located
    // stress/displacement/safety-factor fields aligned 1:1 with surfaceMesh.nodes — the exact
    // contract the web surface render path (solverSurfaceResultFields) consumes.
    const coreBuild = buildOpenFeaCoreModelForStudy(downLoadedStudy(), cantileverDisplayModel());
    const solved = solveCoreStatic(coreBuild.model, { method: "sparse", solverMode: "sparse" });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;

    const surfaceMesh = solved.result.surfaceMesh ?? solverSurfaceMeshFromModel(coreBuild.model);
    for (const type of ["stress", "displacement", "safety_factor"] as const) {
      const field = solved.result.fields.find((candidate) => candidate.type === type && candidate.surfaceMeshRef === surfaceMesh.id);
      expect(field, `missing surface node field for ${type}`).toBeDefined();
      expect(field?.location).toBe("node");
      expect(field?.values.length).toBe(surfaceMesh.nodes.length);
    }
    const safetyField = solved.result.fields.find((candidate) => candidate.type === "safety_factor" && candidate.surfaceMeshRef === surfaceMesh.id);
    expect(safetyField?.id).toBe("safety-factor-surface");
    expect(safetyField?.units).toBe("ratio");
  });
});

describe("advanced load adapter contracts", () => {
  function withBodySelection(study: Study): Study {
    return {
      ...study,
      namedSelections: [{
        id: "selection-body-1",
        name: "Cantilever body",
        entityType: "body",
        geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Cantilever body" }],
        fingerprint: "body-1"
      }, ...study.namedSelections]
    };
  }

  test("maps traction and volume-force density into canonical solver units", () => {
    const study = withBodySelection(studyFixture({
      loads: [
        { id: "traction", type: "surface_traction", selectionRef: "selection-load-face", parameters: { value: 125, units: "kPa", direction: [0, -1, 0] }, status: "complete" },
        { id: "volume", type: "volume_force", selectionRef: "selection-body-1", parameters: { value: 2.5, units: "kN/m^3", direction: [0, -1, 0] }, status: "complete" }
      ]
    }));

    const model = buildOpenFeaCoreModelForStudy(study, cantileverDisplayModel()).model;
    const traction = model.loads.find((load) => load.type === "surfaceTraction");
    const volume = model.loads.find((load) => load.type === "bodyForceDensity");

    expect(traction).toMatchObject({ type: "surfaceTraction", traction: [0, 0, -125_000] });
    expect(volume).toMatchObject({ type: "bodyForceDensity", elementSet: "allElements", forceDensity: [0, 0, -2_500] });
  });

  test("maps remote force point and records distributed-wrench diagnostics", () => {
    const study = studyFixture({
      loads: [{
        id: "remote",
        type: "remote_force",
        selectionRef: "selection-load-face",
        parameters: { value: 200, units: "N", direction: [0, -1, 0], remotePoint: [2.4, 0.8, 0] },
        status: "complete"
      }]
    });

    const coreBuild = buildOpenFeaCoreModelForStudy(study, cantileverDisplayModel());
    const remote = coreBuild.model.loads.find((load) => load.type === "remoteForce");
    expect(remote).toMatchObject({ type: "remoteForce", totalForce: [0, 0, -200] });
    // The beam is drawn 3.8 units long, from x = -1.9 and with its underside at y = -0.08.
    const metres = 0.18 / 3.8;
    if (remote?.type !== "remoteForce") throw new Error("Expected a remote force.");
    [(2.4 + 1.9) * metres, 0.012, (0.8 + 0.08) * metres].forEach((value, axis) => expect(remote.remotePoint[axis]).toBeCloseTo(value, 12));
    // Without its low end the scale comes from the top and the underside; with one side only there is none.
    const { faces } = cantileverDisplayModel();
    const facesWithout = (axis: number, sign: number) => faces.filter(({ normal }) => normal[axis] !== sign);
    expect(displayPointToSolverFrame([0, 0, 0], { ...cantileverDisplayModel(), faces: facesWithout(0, -1) })![0]).toBeCloseTo(0.09, 2);
    expect(displayPointToSolverFrame([0, 0, 0], { ...cantileverDisplayModel(), faces: facesWithout(0, -1).filter(({ normal }) => normal[1] !== -1) })).toBeNull();
    const solved = solveCoreStatic(coreBuild.model, { method: "sparse", solverMode: "sparse" });
    expect(solved.ok, solved.ok ? undefined : solved.error.message).toBe(true);
    if (!solved.ok) return;
    const loadAssembly = solved.diagnostics.loadAssembly;
    expect(loadAssembly?.perLoad[0]).toMatchObject({
      distribution: "area_weighted_minimum_norm",
      approximation: expect.stringMatching(/no rigid MPC coupling/i)
    });
    expect(loadAssembly?.perLoad[0]?.forceBalanceError).toBeLessThan(1e-9);
    expect(loadAssembly?.perLoad[0]?.momentBalanceError).toBeLessThan(1e-9);
  });

  test("maps a static equivalent preload and rejects it for dynamic studies", () => {
    const preload = {
      id: "preload",
      type: "bolt_preload" as const,
      selectionRef: "selection-fixed-face",
      parameters: { value: 1_200, units: "N", direction: [1, 0, 0], secondarySelectionRef: "selection-load-face" },
      status: "complete" as const
    };
    const staticStudy = studyFixture({ loads: [preload] });
    const model = buildOpenFeaCoreModelForStudy(staticStudy, cantileverDisplayModel()).model;
    expect(model.loads[0]).toMatchObject({
      type: "equivalentBoltPreload",
      axis: [1, 0, 0],
      preloadForce: 1_200
    });
    const dynamicStudy = studyFixture({
      name: "Dynamic",
      type: "dynamic_structural",
      loads: [preload],
      solverSettings: {
        backend: "opencae_core_local",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.01,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    });
    expect(openFeaCoreEligibility(dynamicStudy, cantileverDisplayModel())).toEqual({
      ok: false,
      reason: "A bolt preload applies to static stress and buckling studies only."
    });
  });

  test("refuses entries and studies this version cannot solve", () => {
    const study = StudySchema.parse({
      ...studyFixture(),
      loads: [{ id: "conv", type: "convection", selectionRef: "selection-load", parameters: {}, status: "complete" }]
    });
    const eligibility = openFeaCoreEligibility(study, cantileverDisplayModel());
    expect(eligibility.ok ? "" : eligibility.reason).toMatch(/newer version of OpenFEA/);
    const buckling = StudySchema.parse({ ...studyFixture(), type: "fatigue_v9" });
    expect(openFeaCoreEligibility(buckling, cantileverDisplayModel()).ok).toBe(false);
    expect(() => buildOpenFeaCoreModelForStudy(buckling, cantileverDisplayModel())).toThrow(/This version cannot solve the study/);
  });
});

function coordinateSpans(coordinates: number[]): { x: number; y: number; z: number } {
  const min = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let index = 0; index < coordinates.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, coordinates[index + axis] ?? 0);
      max[axis] = Math.max(max[axis]!, coordinates[index + axis] ?? 0);
    }
  }
  return { x: max[0]! - min[0]!, y: max[1]! - min[1]!, z: max[2]! - min[2]! };
}

describe("local core solve mesh statistics", () => {
  test("reports the actual solver mesh node and element counts as artifacts", () => {
    const solved = trySolveOpenFeaCoreStudy({
      study: studyFixture(),
      runId: "run-test",
      displayModel: cantileverDisplayModel()
    });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    // The solve outcome keeps artifacts as an open record; the local adapter
    // writes meshStatistics as CoreMeshStatistics.
    const stats = solved.result.artifacts?.meshStatistics as CoreMeshStatistics | undefined;
    expect(stats).toBeDefined();
    expect(stats!.nodes).toBeGreaterThan(0);
    expect(stats!.elements).toBeGreaterThan(0);
    // Medium preset structured block proxy for this 180x24x24 mm cantilever:
    // 3 cells across the 24 mm minimum dimension (distinct coarse/medium/fine/ultra
    // densities {2,3,4,5}) gives a 23x3x3 grid elevated from Tet4 to Tet10 with
    // shared midside nodes: (2*23+1)*(2*3+1)*(2*3+1) = 2303 nodes.
    expect(stats!.nodes).toBe(2303);
    expect(stats!.elements).toBe(23 * 3 * 3 * 6);
    expect(stats!.totalDofs).toBe(stats!.nodes * 3);
    expect(stats!.freeDofs).toBeLessThan(stats!.totalDofs);
    expect(stats!.constrainedDofs).toBe(stats!.totalDofs - stats!.freeDofs);
    expect(stats!.representativeElementSizeMm).toBeGreaterThan(0);
  });
});

describe("the force a static result was loaded with", () => {
  const tip = (id: string, type: Load["type"], parameters: Record<string, unknown>) => ({ id, type, selectionRef: "selection-load-face", parameters, status: "complete" }) as Load;
  const force = (id: string, value: number, direction: number[]) => tip(id, "force", { value, units: "N", direction });
  const down = [0, -1, 0];
  const up = [0, 1, 0];

  function variantsOf(overrides: Partial<Study>) {
    const solved = trySolveOpenFeaCoreStudy({ study: studyFixture({ meshSettings: { preset: "coarse", status: "complete" }, ...overrides } as Partial<Study>), runId: "run", displayModel: cantileverDisplayModel() });
    if (!solved.ok) throw new Error(solved.reason);
    return solved.result.variants!.map((variant) => variant.summary as StructuralResultSummary);
  }

  test("adds up the magnitudes of the applied forces, also where they cancel in the reaction", () => {
    const [balanced] = variantsOf({ loads: [force("a", 1000, down), force("b", 950, up)] });
    expect(balanced!.reactionForce).toBeCloseTo(50, 3);
    expect(balanced!.loadSummary?.appliedLoadMagnitude).toBeCloseTo(1950, 6);
    const [aligned] = variantsOf({ loads: [force("a", 1000, down), force("b", 950, down)] });
    expect(aligned!.loadSummary?.appliedLoadMagnitude).toBeCloseTo(aligned!.reactionForce, 3);
    // A pressure counts with its area: 2 MPa on the 24 x 24 mm end face.
    const [pressed] = variantsOf({ loads: [tip("p", "pressure", { value: 2, units: "MPa" })] });
    expect(pressed!.loadSummary?.appliedLoadMagnitude).toBeCloseTo(1152, 6);
  });

  test("scales each case of a combination with its factor", () => {
    const [, , combined, envelope] = variantsOf({
      loads: [force("a", 500, down), force("b", 250, down)],
      loadCases: [{ id: "a", name: "A", enabled: true, loadIds: ["a"] }, { id: "b", name: "B", enabled: true, loadIds: ["b"] }],
      loadCombinations: [{ id: "c", name: "C", enabled: true, factors: [{ caseId: "a", factor: 1 }, { caseId: "b", factor: -0.5 }] }]
    });
    expect(combined!.reactionForce).toBeCloseTo(375, 3);
    expect(combined!.loadSummary?.appliedLoadMagnitude).toBeCloseTo(625, 6);
    expect(envelope!.loadSummary).toBeUndefined();
  });

  test("names no force where something else loads the part too", () => {
    const [heated] = variantsOf({ loads: [force("a", 500, down), tip("t", "temperature", { value: 80, referenceTemperature: 20, units: "degC" })] });
    expect(heated!.loadSummary).toBeUndefined();
    const study = studyFixture();
    const [moved] = variantsOf({
      loads: [force("a", 500, down)],
      constraints: [...study.constraints, { id: "pd", type: "prescribed_displacement", selectionRef: "selection-load-face", parameters: { value: 0.5, units: "mm", component: "x" }, status: "complete" }]
    } as Partial<Study>);
    expect(moved!.loadSummary).toBeUndefined();
  });
});

describe("load-case run variants", () => {
  test("ignores disabled empty cases without invalidating the enabled solve", () => {
    const study = studyFixture({
      loadCases: [
        { id: "service", name: "Service", enabled: true, loadIds: ["load-1"] },
        { id: "draft", name: "Draft", enabled: false, loadIds: [] }
      ],
      loadCombinations: []
    });

    const solved = trySolveOpenFeaCoreStudy({ study, runId: "run-disabled-case", displayModel: cantileverDisplayModel() });

    expect(solved.ok, solved.ok ? undefined : solved.reason).toBe(true);
    if (!solved.ok) return;
    expect(solved.result.variants?.map((variant) => variant.id)).toEqual(["case:service"]);
  });

  test("solves enabled cases and signed combinations, then creates a governing envelope", () => {
    const study = studyFixture({
      loads: [
        { id: "load-down", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" },
        { id: "load-side", type: "force", selectionRef: "selection-load-face", parameters: { value: 250, units: "N", direction: [0, 0, -1] }, status: "complete" }
      ],
      loadCases: [
        { id: "down", name: "Down", enabled: true, loadIds: ["load-down"] },
        { id: "side", name: "Side", enabled: true, loadIds: ["load-side"] }
      ],
      loadCombinations: [{
        id: "down-minus-side",
        name: "Down - 0.5 Side",
        enabled: true,
        factors: [{ caseId: "down", factor: 1 }, { caseId: "side", factor: -0.5 }]
      }]
    });
    const solved = trySolveOpenFeaCoreStudy({ study, runId: "run-cases", displayModel: cantileverDisplayModel() });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    expect(solved.result.variants?.map((variant) => [variant.id, variant.kind])).toEqual([
      ["case:down", "case"],
      ["case:side", "case"],
      ["combination:down-minus-side", "combination"],
      ["envelope", "envelope"]
    ]);
    expect(solved.result.activeVariantId).toBe("case:down");
    expect(solved.result.fields.every((field) => field.runId === "run-cases" && field.variantId === "case:down")).toBe(true);
    const envelope = solved.result.variants?.at(-1);
    expect(envelope?.governingVariantIndices?.variantIds).toEqual([
      "case:down",
      "case:side",
      "combination:down-minus-side"
    ]);
    // The outcome types surfaceMesh as unknown; the local Core solve returns the solver surface mesh.
    const surfaceNodeCount = (solved.result.surfaceMesh as SolverSurfaceMesh | undefined)?.nodes.length;
    expect(surfaceNodeCount).toBeGreaterThan(0);
    expect(envelope?.governingVariantIndices?.stress.length).toBe(surfaceNodeCount);
    expect(envelope?.governingVariantIndices?.displacement.length).toBe(surfaceNodeCount);
    // Each principal measure takes its own worst case per node: none of them follows from one case's tensor.
    const cases = solved.result.variants!.slice(0, -1);
    const measure = (variant: RunVariantResult, component: string) => variant.fields.find((field) => field.location === "node" && field.component === component)!;
    for (const [component, worst] of [["principal_max", Math.max], ["principal_min", Math.min], ["max_shear", Math.max]] as const) {
      const fields = cases.map((variant) => measure(variant, component));
      const shown = measure(envelope!, component);
      expect(shown.values).toEqual(fields[0]!.values.map((_, node) => worst(...fields.map((field) => field.values[node]!))));
      expect(shown).toMatchObject({ variantId: "envelope", min: Math.min(...shown.values), max: Math.max(...shown.values), units: "MPa" });
    }
    expect(envelope?.fields.some((field) => field.tensorValues)).toBe(false);
  });

  test("streams dynamic cases separately and retains only the active transient payload", () => {
    const loads = [
      { id: "load-down", type: "force" as const, selectionRef: "selection-load-face", parameters: { value: 40, units: "N", direction: [0, -1, 0] }, status: "complete" as const },
      { id: "load-side", type: "force" as const, selectionRef: "selection-load-face", parameters: { value: 20, units: "N", direction: [0, 0, -1] }, status: "complete" as const }
    ];
    const study = studyFixture({
      name: "Dynamic cases",
      type: "dynamic_structural",
      loads,
      loadCases: [
        { id: "down", name: "Down", enabled: true, loadIds: ["load-down"] },
        { id: "side", name: "Side", enabled: true, loadIds: ["load-side"] }
      ],
      loadCombinations: [],
      meshSettings: {
        preset: "coarse",
        status: "complete",
        meshRef: "actual-core-model",
        summary: {
          nodes: 4,
          elements: 1,
          warnings: [],
          artifacts: { actualCoreModel: { model: actualCoreModelFixture() } }
        }
      },
      solverSettings: {
        backend: "opencae_core_local",
        startTime: 0,
        endTime: 0.01,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    });
    const streamed: Array<{ id: string; frameCount: number }> = [];

    const solved = trySolveOpenFeaCoreStudy({
      study,
      runId: "run-dynamic-cases",
      displayModel: cantileverDisplayModel(),
      onVariantComplete: (variant) => streamed.push({
        id: variant.id,
        frameCount: variant.fields.filter((field) => field.type === "displacement").length
      })
    });

    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    expect(streamed.map((variant) => variant.id)).toEqual(["case:down", "case:side"]);
    expect(streamed.every((variant) => variant.frameCount === 3)).toBe(true);
    expect(solved.result.variants?.map((variant) => variant.id)).toEqual(["case:down"]);
    expect(solved.result.variantRefs).toEqual([
      { id: "case:down", name: "Down", kind: "case", caseId: "down", persistedSeparately: true },
      { id: "case:side", name: "Side", kind: "case", caseId: "side", persistedSeparately: true }
    ]);
    expect(solved.result.activeVariantId).toBe("case:down");
  });
});

describe("per-model solver backend resolution", () => {
  // Injects the static solver settings shape, so overrides are static-study fields only.
  function autoStudy(overrides: Partial<Extract<Study, { type: "static_stress" }>> = {}): Study {
    return studyFixture({ solverSettings: {}, ...overrides });
  }

  function actualMeshSettings(model: OpenFEAModelJson = actualCoreModelFixture()): Study["meshSettings"] {
    return {
      preset: "medium",
      status: "complete",
      meshRef: "project-1/mesh/core-volume-model.json",
      summary: {
        nodes: 4,
        elements: 1,
        warnings: [],
        source: "actual_volume_mesh",
        artifacts: {
          meshConnectivity: { connectedComponents: 1 },
          actualCoreModel: { model }
        }
      }
    } as Study["meshSettings"];
  }

  test("warns about partial convergence only when the residual is large enough to matter", () => {
    const entry = (trueRelativeResidual?: number) => ({ partialConvergenceWarning: "partially converged", ...(trueRelativeResidual === undefined ? {} : { trueRelativeResidual }) });
    expect(solverWarnings([entry(1.17e-10)])).toEqual([]);
    expect(solverWarnings([entry(1e-6)])).toEqual([]);
    expect(solverWarnings([entry(1.17e-10), entry(3e-5)])).toEqual([expect.objectContaining({ id: "partial-convergence", severity: "warning" })]);
    // An unmeasured residual is not assumed to be small.
    expect(solverWarnings([entry()])).toHaveLength(1);
  });

  test("keeps a slender static solve's harmless residual in the diagnostics, not in a warning", () => {
    const displayModel = cantileverDisplayModel();
    const model = createStructuredCantileverModel({ length: 40, width: 1, height: 1, force: 100, xDivisions: 40, yDivisions: 1, zDivisions: 1 });
    for (const [surfaceIndex, sourceSelectionRef, sourceFaceId] of [
      [0, "selection-fixed-face", "face-base-left"],
      [1, "selection-load-face", "face-load-top"]
    ] as const) {
      for (const id of model.surfaceSets![surfaceIndex]!.facets) {
        const facet = model.surfaceFacets!.find((entry) => entry.id === id)!;
        Object.assign(facet, { sourceSelectionRef, sourceFaceId });
      }
    }
    const study = autoStudy({
      meshSettings: actualMeshSettings(model),
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-load-face", parameters: { value: 100, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      loadCases: [{ id: "case-default", name: "Default", enabled: false, loadIds: ["load-1"] }],
      loadCombinations: [{ id: "combination", name: "Combination", enabled: true, factors: [{ caseId: "case-default", factor: 2 }] }]
    });

    // Conjugate gradients stall on this beam. They are only used when the factor does not fit.
    const kernel = createKernelSync();
    vi.spyOn(kernel, "analyze").mockImplementation(() => { throw new KernelMemoryError(2 ** 32); });
    const outcome = trySolveOpenFeaCoreStudy({ study, displayModel, runId: "slender", kernel });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.variants?.map((variant) => variant.kind)).toEqual(["combination"]);
    // A residual this small is no reason for a second warning.
    const residuals = (outcome.result.diagnostics as Array<{ relativeResidual?: number }>).flatMap((entry) => entry.relativeResidual ?? []);
    expect(residuals.length).toBeGreaterThan(0);
    expect(Math.max(...residuals)).toBeLessThan(1e-6);
    expect(ResultSummarySchema.parse(outcome.result.variants?.[0]?.summary).diagnostics).toEqual([expect.objectContaining({ id: "iterative-solver" })]);

    const direct = trySolveOpenFeaCoreStudy({ study, displayModel, runId: "slender-direct" });
    if (!direct.ok) throw new Error(direct.reason);
    for (const variant of direct.result.variants ?? []) expect(ResultSummarySchema.parse(variant.summary).diagnostics).toEqual([]);
  });

  test("says how much memory the direct solver lacked", () => {
    const [warning] = solverWarnings([{ linearSolver: { method: "iterative", fallbackReason: "factor-exceeds-memory", requiredBytes: 5.24e9, availableBytes: 2 ** 32 } }]);
    expect(warning).toMatchObject({
      id: "iterative-solver",
      message: "The direct solver needs about 5.2 GB of memory for this mesh, and this browser can use 4.3 GB for it. An iterative solver was used instead. " +
        "It is slower and less accurate on slender parts. To avoid it, use a coarser mesh, or a fine mesh only where it matters (local sizes)."
    });
  });

  test.each([
    ["iterative", "A simpler one was used instead. It is slower and less accurate on slender parts."],
    ["direct", "Another one, just as accurate, was used instead."],
    ["multigrid", "Another one, just as accurate, was used instead."]
  ] as const)("says when a fault, and not the memory, left the solve to the %s solver", (method, substitute) => {
    const warnings = solverWarnings([{ linearSolver: { method, fallbackReason: "kernel-fault", fallbackDetail: "index out of bounds (src/factor.rs:320)" } }]);
    expect(warnings).toEqual([expect.objectContaining({
      id: "kernel-fault",
      message: `The solver stopped because of a fault in OpenFEA, not in your setup. ${substitute} Please report it: index out of bounds (src/factor.rs:320)`
    })]);
  });

  test("lets a stored result hold one value per element of the largest mesh", () => {
    expect(MAX_RESULT_FIELD_VALUES).toBeGreaterThanOrEqual(MAX_CORE_MODEL_ELEMENTS);
  });

  test("reports a refused allocation outside the solver in words", () => {
    const outcome = trySolveOpenFeaCoreStudy({
      study: autoStudy(),
      displayModel: cantileverDisplayModel(),
      runId: "no-memory",
      hooks: { onProgress: () => { throw new RangeError("Array buffer allocation failed"); } }
    });
    expect(outcome).toMatchObject({ ok: false, code: "out-of-memory", reason: expect.stringContaining("The browser ran out of memory during the solve.") as string });
  });

  test("treats unset, auto, legacy, retired-cloud, and unknown backend values as no explicit choice", () => {
    for (const backend of [undefined, "auto", "cloudflare_fea", "opencae_core", "local_detailed", "opencae_core_cloud", "mystery_backend"]) {
      const study = studyFixture({ solverSettings: { backend } as unknown as Study["solverSettings"] });
      expect(explicitSolverBackend(study), `backend=${String(backend)}`).toBeNull();
      expect(resolveSolverBackend(study, cantileverDisplayModel()).source, `backend=${String(backend)}`).toBe("auto");
    }
    expect(explicitSolverBackend({ solverSettings: { backend: "opencae_core_local" } })).toBe("opencae_core_local");
  });

  test("auto routes eligible simple block studies to the local browser backend", () => {
    const study = autoStudy();
    expect(openFeaCoreEligibility(study, cantileverDisplayModel()).ok).toBe(true);
    expect(resolveSolverBackend(study, cantileverDisplayModel())).toEqual({
      backend: "opencae_core_local",
      source: "auto"
    });
  });

  test("gates complex geometry without a mesh artifact on mesh-on-demand capability (A-M4/B4a)", () => {
    const study = autoStudy();
    // Routing is always local since B4a; honesty lives in eligibility. With
    // no mesh-on-demand capability (opt-out build / no Worker) the run must
    // fail with the actionable mesh-required reason, never estimate.
    const withoutCapability = openFeaCoreEligibility(study, bracketDisplayModelFixture());
    expect(withoutCapability.ok).toBe(false);
    if (!withoutCapability.ok) expect(withoutCapability.reason).toMatch(/needs a mesh before it can be solved, and no mesh can be made here/);
    expect(resolveSolverBackend(study, bracketDisplayModelFixture())).toEqual({
      backend: "opencae_core_local",
      source: "auto"
    });
    // With in-browser wasm meshing available, the run meshes first and solves
    // locally — complex geometry without an artifact is fully runnable.
    expect(openFeaCoreEligibility(study, bracketDisplayModelFixture(), { canMeshOnDemand: true }).ok).toBe(true);
    expect(resolveSolverBackend(study, bracketDisplayModelFixture(), { canMeshOnDemand: true })).toEqual({
      backend: "opencae_core_local",
      source: "auto"
    });
  });

  test("auto routes complex geometry with an actual Core volume mesh artifact locally", () => {
    const study = autoStudy({ meshSettings: actualMeshSettings() });
    expect(openFeaCoreEligibility(study, bracketDisplayModelFixture()).ok).toBe(true);
    expect(resolveSolverBackend(study, bracketDisplayModelFixture())).toEqual({
      backend: "opencae_core_local",
      source: "auto"
    });
  });

  test("a material assigned after meshing rebinds the stored artifact's element blocks", () => {
    // The stored artifact was meshed while aluminum was assigned; the user then
    // assigns PETG with print settings. The run-time model must follow the
    // study's current material — a dangling mesh-time reference fails model
    // validation with "Element block material must reference an existing material."
    const study = autoStudy({
      meshSettings: actualMeshSettings(),
      materialAssignments: [{
        id: "assign-petg",
        materialId: "mat-petg",
        selectionRef: "selection-body-1",
        parameters: { printed: true, infillDensity: 40, wallCount: 3, layerOrientation: "z" },
        status: "complete"
      }]
    });
    const coreBuild = buildOpenFeaCoreModelForStudy(study, bracketDisplayModelFixture());
    expect(coreBuild.model.materials).toHaveLength(1);
    expect(coreBuild.model.materials[0]!.name).toBe("mat-petg");
    for (const block of coreBuild.model.elementBlocks) {
      expect(block.material).toBe("mat-petg");
    }
  });

  test("matches imported element-set names with long punctuation runs in multi-body models", () => {
    const physicalName = `!!Body${"_".repeat(50_000)}Selection??`;
    const storedModel = actualCoreModelFixture();
    storedModel.elementSets = [{ name: physicalName, elements: [0] }];
    const meshSettings = actualMeshSettings(storedModel);
    const study = autoStudy({
      namedSelections: [{
        id: "selection-body-1",
        name: "Body Selection",
        entityType: "body",
        geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body Selection" }],
        fingerprint: "body-1"
      }, ...studyFixture().namedSelections],
      loads: [{
        id: "volume",
        type: "volume_force",
        selectionRef: "selection-body-1",
        parameters: { value: 2.5, units: "kN/m^3", direction: [0, -1, 0] },
        status: "complete"
      }],
      meshSettings
    });

    const model = buildOpenFeaCoreModelForStudy(study, { ...cantileverDisplayModel(), bodyCount: 2 }).model;
    const volume = model.loads.find((load) => load.type === "bodyForceDensity");

    expect(volume).toMatchObject({ type: "bodyForceDensity", elementSet: physicalName });
  });

  test("writes run-time materials in the stored model's mm-N-s-MPa units", () => {
    const storedModel: ActualCoreModelFixture = { ...actualCoreModelFixture(), coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" } };
    storedModel.nodes = { coordinates: storedModel.nodes.coordinates.map((value) => value * 1000) };
    const meshSettings = actualMeshSettings(storedModel);

    const material = buildOpenFeaCoreModelForStudy(autoStudy({ meshSettings }), cantileverDisplayModel()).model.materials[0]!;

    // Aluminum 6061 catalog values are SI; the model is MPa / tonne per mm^3.
    expect(material.youngModulus).toBeCloseTo(68_900, 6);
    expect(material.yieldStrength).toBeCloseTo(276, 9);
    expect(material.density).toBeCloseTo(2.7e-9, 18);
  });

  test("emits pressure and traction in the stored model's solver stress unit (Pa for m, MPa for mm)", () => {
    const pressureStudy = (meshSettings: Study["meshSettings"], value: number, units: string) => autoStudy({
      meshSettings,
      loads: [
        { id: "pressure", type: "pressure", selectionRef: "selection-load-face", parameters: { value, units }, status: "complete" },
        { id: "traction", type: "surface_traction", selectionRef: "selection-load-face", parameters: { value, units, direction: [0, -1, 0] }, status: "complete" }
      ]
    });
    const mmMeshSettings = actualMeshSettings(mmActualCoreModelFixture());

    for (const { value, units, pascals } of [
      { value: 250, units: "Pa", pascals: 250 },
      { value: 125, units: "kPa", pascals: 125_000 },
      { value: 2.5, units: "MPa", pascals: 2_500_000 },
      { value: 10, units: "psi", pascals: 68_947.57293168 }
    ]) {
      const mModel = buildOpenFeaCoreModelForStudy(pressureStudy(actualMeshSettings(), value, units), cantileverDisplayModel()).model;
      const mmModel = buildOpenFeaCoreModelForStudy(pressureStudy(mmMeshSettings, value, units), cantileverDisplayModel()).model;
      const pressureOf = (model: typeof mModel) => {
        const load = model.loads.find((candidate) => candidate.type === "pressure");
        if (load?.type !== "pressure") throw new Error(`Expected a pressure load for ${units}.`);
        return load.pressure;
      };
      const tractionOf = (model: typeof mModel) => {
        const load = model.loads.find((candidate) => candidate.type === "surfaceTraction");
        if (load?.type !== "surfaceTraction") throw new Error(`Expected a surface traction load for ${units}.`);
        return Math.hypot(...load.traction);
      };

      expect(mModel.coordinateSystem?.solverUnits).toBe("m-N-s-Pa");
      expect(mmModel.coordinateSystem?.solverUnits).toBe("mm-N-s-MPa");
      expect(pressureOf(mModel)).toBeCloseTo(pascals, 6);
      expect(tractionOf(mModel)).toBeCloseTo(pascals, 6);
      // MPa = Pa / 1e6: the same physical load, not a 1e6x overload.
      expect(pressureOf(mmModel)).toBeCloseTo(pascals / 1_000_000, 9);
      expect(tractionOf(mmModel)).toBeCloseTo(pascals / 1_000_000, 9);
    }
  });

  test("solves the same pressure-loaded tet to the same physical displacement in mm and m solver units", () => {
    const pressureStudy = (meshSettings: Study["meshSettings"]) => autoStudy({
      meshSettings,
      loads: [{ id: "pressure", type: "pressure", selectionRef: "selection-load-face", parameters: { value: 20, units: "MPa" }, status: "complete" }]
    });
    const mmMeshSettings = actualMeshSettings(mmActualCoreModelFixture());
    // Solver-cpu reports displacement in mm and stress in MPa for both unit
    // systems, so the same physical load must give the same field peaks.
    const peaks = (model: ReturnType<typeof buildOpenFeaCoreModelForStudy>["model"]) => {
      const solved = solveCoreStatic(model, { method: "sparse", solverMode: "sparse" });
      if (!solved.ok) throw new Error(`Expected the pressure-loaded tet to solve: ${JSON.stringify(solved)}`);
      const surfaceMesh = solved.result.surfaceMesh ?? solverSurfaceMeshFromModel(model);
      const peakOf = (type: "displacement" | "stress") => {
        const field = solved.result.fields.find((candidate) => candidate.type === type && candidate.surfaceMeshRef === surfaceMesh.id);
        if (!field) throw new Error(`Expected a surface ${type} field.`);
        return Math.max(...field.values.map(Math.abs));
      };
      return { displacementMm: peakOf("displacement"), stressMpa: peakOf("stress") };
    };

    const metres = peaks(buildOpenFeaCoreModelForStudy(pressureStudy(actualMeshSettings()), cantileverDisplayModel()).model);
    const millimetres = peaks(buildOpenFeaCoreModelForStudy(pressureStudy(mmMeshSettings), cantileverDisplayModel()).model);

    expect(metres.displacementMm).toBeGreaterThan(0);
    expect(metres.stressMpa).toBeGreaterThan(0);
    // Before the fix the mm model received 20e6 "MPa" and both ratios were 1e6.
    expect(millimetres.displacementMm / metres.displacementMm).toBeCloseTo(1, 6);
    expect(millimetres.stressMpa / metres.stressMpa).toBeCloseTo(1, 6);
  });

  test("maps a multi-face named selection and multi-face extras by B-rep face identity (plan 036 R1.2)", () => {
    const groupId = "selection-named-both-ends";
    const storedModel = actualCoreModelFixture();
    // Facets attributed by B-rep face only, as the STEP mesher writes them, plus
    // the single best-matching face the mesher stores under a selection's id.
    storedModel.surfaceFacets = storedModel.surfaceFacets.map(({ sourceSelectionRef: _selection, ...facet }) => facet);
    storedModel.surfaceSets = [{ name: groupId, facets: [0] }];
    const base = autoStudy();
    const group = {
      id: groupId,
      name: "Both ends",
      entityType: "face" as const,
      geometryRefs: base.namedSelections.flatMap((selection) => selection.geometryRefs),
      fingerprint: 'faceset:v1:["fixed-face","load-face"]'
    };
    const nodesFor = (study: Study) => {
      const model = buildOpenFeaCoreModelForStudy(study, cantileverDisplayModel()).model;
      return { model, nodes: [...(model.nodeSets.find((set) => set.name === "fixedNodes0")?.nodes ?? [])].sort((left, right) => left - right) };
    };

    const reused = nodesFor(autoStudy({
      namedSelections: [...base.namedSelections, group],
      constraints: [{ id: "constraint-group", type: "fixed", selectionRef: groupId, parameters: {}, status: "complete" }],
      meshSettings: actualMeshSettings(storedModel)
    }));
    expect(reused.model.surfaceSets?.find((set) => set.name === `${groupId}:faces`)?.facets).toEqual([0, 1]);
    // Both faces' nodes: the single-face alias alone would give [0, 2, 3].
    expect(reused.nodes).toEqual([0, 1, 2, 3]);

    const extras = nodesFor(autoStudy({
      constraints: [{ id: "constraint-extras", type: "fixed", selectionRef: "selection-fixed-face", selectionRefs: ["selection-load-face"], parameters: {}, status: "complete" }],
      meshSettings: actualMeshSettings(storedModel)
    }));
    expect(extras.model.surfaceSets?.find((set) => set.name === "selection-fixed-face+selection-load-face")?.facets).toEqual([0, 1]);
    expect(extras.nodes).toEqual([0, 1, 2, 3]);
  });

  test("rejects unverifiable index-only mappings from pre-alias mesh artifacts", () => {
    const storedModel = actualCoreModelFixture();
    storedModel.surfaceFacets = storedModel.surfaceFacets.map(({ sourceSelectionRef: _selection, sourceFaceId: _face, ...facet }) => facet);
    storedModel.surfaceSets = [
      { name: "physical_support", facets: [0] },
      { name: "physical_load", facets: [1] }
    ];
    storedModel.nodeSets = [{ name: "physical_support_nodes", nodes: [0, 2, 3] }];
    storedModel.boundaryConditions = [{ name: "fixedSupport0", type: "fixed", nodeSet: "physical_support_nodes", components: ["x", "y", "z"] }];
    storedModel.loads = [{ name: "appliedForce0", type: "surfaceForce", surfaceSet: "physical_load", totalForce: [0, -500, 0] }];

    const study = studyFixture({
      namedSelections: [
        {
          id: "selection-step-face-3",
          name: "FS 1",
          entityType: "face",
          geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: "step-face-3", label: "STEP face 3" }],
          fingerprint: "step-face-3"
        },
        {
          id: "selection-step-face-7",
          name: "L 1",
          entityType: "face",
          geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: "step-face-7", label: "STEP face 7" }],
          fingerprint: "step-face-7"
        }
      ],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-step-face-3", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-step-face-7", parameters: { value: 500, units: "N", direction: [0, 0, -1] }, status: "complete" }],
      meshSettings: {
        preset: "medium",
        status: "complete",
        meshRef: "actual-core-model",
        summary: {
          nodes: 4,
          elements: 1,
          warnings: [],
          source: "actual_volume_mesh",
          artifacts: {
            meshConnectivity: { connectedComponents: 1 },
            actualCoreModel: { model: storedModel }
          }
        }
      }
    });

    expect(() => buildOpenFeaCoreModelForStudy(study, cantileverDisplayModel())).toThrow(
      /^Support FS 1: the mesh has no surface for "STEP face 3"\./
    );
  });

  test("builds and validates with a project custom material while rejecting unknown IDs", () => {
    const custom = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: "Shop aluminum",
      category: "metal" as const,
      youngsModulus: 70e9,
      poissonRatio: 0.33,
      density: 2710,
      yieldStrength: 290e6,
      verification: "user_supplied_unverified" as const
    };
    const customStudy = studyFixture({
      materialAssignments: [{ ...studyFixture().materialAssignments[0]!, materialId: custom.id }]
    });
    const unknownStudy = studyFixture({
      materialAssignments: [{ ...studyFixture().materialAssignments[0]!, materialId: "deleted-custom-material" }]
    });

    expect(openFeaCoreEligibility(customStudy, cantileverDisplayModel(), undefined, [custom])).toEqual({ ok: true });
    const coreBuild = buildOpenFeaCoreModelForStudy(customStudy, cantileverDisplayModel(), [custom]);
    expect(coreBuild.model.materials[0]).toMatchObject({
      name: custom.id,
      youngModulus: custom.youngsModulus,
      density: custom.density
    });
    expect(openFeaCoreEligibility(unknownStudy, cantileverDisplayModel())).toEqual({ ok: false, reason: 'Unknown material "deleted-custom-material".' });
  });

  test("a retired explicit cloud choice resolves as auto local (old saves keep working)", () => {
    const study = studyFixture({ solverSettings: { backend: "opencae_core_cloud" } as unknown as Study["solverSettings"] });
    expect(openFeaCoreEligibility(study, cantileverDisplayModel()).ok).toBe(true);
    expect(resolveSolverBackend(study, cantileverDisplayModel())).toEqual({
      backend: "opencae_core_local",
      source: "auto"
    });
  });

  test("an explicit local choice keeps its honest hard error for ineligible models", () => {
    const study = studyFixture({ solverSettings: { backend: "opencae_core_local" } });
    expect(resolveSolverBackend(study, bracketDisplayModelFixture())).toEqual({
      backend: "opencae_core_local",
      source: "explicit"
    });
    const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-explicit-local", displayModel: bracketDisplayModelFixture() });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("Explicit local + ineligible must keep failing hard.");
    expect(outcome.reason).toMatch(/needs a mesh before it can be solved, and no mesh can be made here/);
  });

  test("autoSolverBackend is local for every study (single execution path since B4a)", () => {
    expect(autoSolverBackend(autoStudy(), cantileverDisplayModel())).toBe("opencae_core_local");
    expect(autoSolverBackend(autoStudy(), bracketDisplayModelFixture())).toBe("opencae_core_local");
  });
});

describe("static result envelopes", () => {
  test("reduces supported-scale stress and displacement fields without spread overflow", () => {
    const valueCount = 160_001;
    const variant = (id: string, stressValue: number, displacementValue: number, reactionForce: number): RunVariantResult => ({
      id,
      name: id,
      kind: "case",
      summary: {
        maxStress: stressValue,
        maxStressUnits: "MPa",
        maxDisplacement: displacementValue,
        maxDisplacementUnits: "mm",
        safetyFactor: 2,
        reactionForce,
        reactionForceUnits: "N"
      },
      fields: [
        {
          id: `${id}-stress`,
          runId: "run",
          type: "stress",
          component: "von_mises",
          location: "node",
          values: new Array<number>(valueCount).fill(stressValue),
          min: stressValue,
          max: stressValue,
          units: "MPa"
        },
        {
          id: `${id}-displacement`,
          runId: "run",
          type: "displacement",
          location: "node",
          values: new Array<number>(valueCount).fill(displacementValue),
          vectors: new Array<[number, number, number]>(valueCount).fill([0, displacementValue, 0]),
          min: displacementValue,
          max: displacementValue,
          units: "mm"
        }
      ]
    } as RunVariantResult);
    const first = variant("case-a", 10, 1, 500);
    const second = variant("case-b", 12, 2, 750);
    first.fields[0]!.values[0] = -4;
    second.fields[0]!.values[0] = -5;
    second.fields[0]!.values[valueCount - 1] = 250;

    let envelope: RunVariantResult | undefined;
    expect(() => {
      envelope = staticEnvelopeVariant([first, second], "run");
    }).not.toThrow();

    expect(envelope?.summary).toMatchObject({ maxStress: 250, maxDisplacement: 2, reactionForce: 750 });
    expect(envelope?.fields.find((field) => field.type === "stress")).toMatchObject({ min: -4, max: 250 });
    expect(envelope?.fields.find((field) => field.type === "displacement")).toMatchObject({ min: 2, max: 2 });
    // Without a surface mesh reference there is nothing to anchor a peak to.
    expect(envelope?.summary).not.toHaveProperty("peakLocations");
  });

  test("reports the governing case's unaveraged peak, the one its safety factor is based on", () => {
    const variant = (id: string, maxStress: number, safetyFactor: number, node: number): RunVariantResult => ({
      id,
      name: id,
      kind: "case",
      summary: {
        maxStress, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm", safetyFactor, reactionForce: 1, reactionForceUnits: "N",
        peakLocations: { stress: { surfaceMeshId: "solver-surface", surfaceNodeIndex: node } }
      },
      fields: [
        { id: `${id}-stress`, runId: "run", type: "stress", component: "von_mises", location: "node", values: [30, 32], min: 30, max: 32, units: "MPa", surfaceMeshRef: "solver-surface" },
        { id: `${id}-displacement`, runId: "run", type: "displacement", location: "node", values: [1, 1], vectors: [[0, 0, 1], [0, 0, 1]], min: 1, max: 1, units: "mm", surfaceMeshRef: "solver-surface" }
      ]
    } as RunVariantResult);
    const envelope = staticEnvelopeVariant([variant("case-a", 45, 2, 0), variant("case-b", 40, 2.25, 1)], "run");
    expect(envelope.summary).toMatchObject({ maxStress: 45, safetyFactor: 2, peakLocations: { stress: { surfaceNodeIndex: 0 } } });
    expect(envelope.fields[0]).toMatchObject({ values: [30, 32], max: 32 });
  });

  test("locates envelope peaks at their solver surface nodes", () => {
    const variant = (id: string, stress: number[], displacement: number[]): RunVariantResult => ({
      id,
      name: id,
      kind: "case",
      summary: { maxStress: Math.max(...stress), maxStressUnits: "MPa", maxDisplacement: Math.max(...displacement), maxDisplacementUnits: "mm", safetyFactor: 2, reactionForce: 1, reactionForceUnits: "N" },
      fields: [
        { id: `${id}-stress`, runId: "run", type: "stress", component: "von_mises", location: "node", values: stress, min: Math.min(...stress), max: Math.max(...stress), units: "MPa", surfaceMeshRef: "solver-surface" },
        { id: `${id}-displacement`, runId: "run", type: "displacement", location: "node", values: displacement, vectors: displacement.map((value) => [0, 0, value] as [number, number, number]), min: Math.min(...displacement), max: Math.max(...displacement), units: "mm", surfaceMeshRef: "solver-surface" }
      ]
    } as RunVariantResult);
    const envelope = staticEnvelopeVariant([
      variant("case-a", [1, 7, 2, 3], [0.1, 0.2, 0.3, 0.9]),
      variant("case-b", [4, 2, 9, 1], [0.5, 0.2, 0.1, 0.4])
    ], "run");
    expect(envelope.summary).toMatchObject({
      maxStress: 9,
      peakLocations: {
        stress: { surfaceMeshId: "solver-surface", surfaceNodeIndex: 2 },
        displacement: { surfaceMeshId: "solver-surface", surfaceNodeIndex: 3 }
      }
    });
  });
});

/** The actual Core model fixture rescaled to mm-N-s-MPa (lengths x1000, areas x1e6). */
function mmActualCoreModelFixture(): ActualCoreModelFixture {
  const model = actualCoreModelFixture();
  const scalePoint = (point: [number, number, number]): [number, number, number] => [point[0] * 1000, point[1] * 1000, point[2] * 1000];
  return {
    ...model,
    nodes: { coordinates: model.nodes.coordinates.map((value) => value * 1000) },
    surfaceFacets: model.surfaceFacets.map((facet) => ({ ...facet, area: facet.area * 1_000_000, center: scalePoint(facet.center) })),
    coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" }
  };
}

/**
 * A stored actual-volume-mesh model. Typed as the full Core model JSON so tests
 * can swap in other load, facet, and surface-set variants, while the facets keep
 * the geometry this fixture always provides.
 */
type ActualCoreModelFixture = Omit<OpenFEAModelJson, "surfaceFacets" | "surfaceSets"> & {
  surfaceFacets: Array<SurfaceFacetJson & { area: number; center: [number, number, number] }>;
  surfaceSets: SurfaceSetJson[];
};

function actualCoreModelFixture(): ActualCoreModelFixture {
  return {
    schema: "opencae.model" as const,
    schemaVersion: "0.2.0" as const,
    nodes: { coordinates: [0, 0, 0, 0.04, 0, 0, 0, 0.04, 0, 0, 0, 0.04] },
    materials: [{
      name: "mat-aluminum-6061",
      type: "isotropicLinearElastic" as const,
      youngModulus: 68_900_000_000,
      poissonRatio: 0.33,
      yieldStrength: 276_000_000,
      density: 2700
    }],
    elementBlocks: [{ name: "actual-volume", type: "Tet4" as const, material: "mat-aluminum-6061", connectivity: [0, 1, 2, 3] }],
    surfaceFacets: [
      {
        id: 0,
        element: 0,
        elementFace: 1,
        nodes: [0, 3, 2],
        area: 0.0008,
        normal: [-1, 0, 0] as [number, number, number],
        center: [0, 0.04 / 3, 0.04 / 3] as [number, number, number],
        sourceSelectionRef: "selection-fixed-face",
        sourceFaceId: "face-base-left"
      },
      {
        id: 1,
        element: 0,
        elementFace: 0,
        nodes: [1, 2, 3],
        area: 0.0008 * Math.sqrt(3),
        normal: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)] as [number, number, number],
        center: [0.04 / 3, 0.04 / 3, 0.04 / 3] as [number, number, number],
        sourceSelectionRef: "selection-load-face",
        sourceFaceId: "face-load-top"
      }
    ],
    surfaceSets: [],
    nodeSets: [
      { name: "fixedNodes", nodes: [0, 1, 2] },
      { name: "loadNodes", nodes: [3] }
    ],
    elementSets: [{ name: "allElements", elements: [0] }],
    boundaryConditions: [{ name: "fixedSupport", type: "fixed" as const, nodeSet: "fixedNodes", components: ["x" as const, "y" as const, "z" as const] }],
    loads: [{ name: "appliedForce", type: "nodalForce" as const, nodeSet: "loadNodes", vector: [0, -500, 0] as [number, number, number] }],
    steps: [{ name: "loadStep", type: "staticLinear" as const, boundaryConditions: ["fixedSupport"], loads: ["appliedForce"] }],
    coordinateSystem: { solverUnits: "m-N-s-Pa" as const, renderCoordinateSpace: "solver" },
    meshProvenance: {
      kind: "opencae_core_fea" as const,
      solver: "opencae-core-sparse-tet",
      resultSource: "computed" as const,
      meshSource: "actual_volume_mesh"
    }
  };
}
