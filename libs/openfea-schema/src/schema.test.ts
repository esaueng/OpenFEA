import { describe, expect, it } from "vitest";
import { convergenceDisplacements, CoreCloudResultProvenanceSchema, CustomMaterialSchema, DisplayModelSchema, DynamicSolverSettingsSchema, MAX_LOAD_COMBINATIONS, MAX_PROJECT_NAME_LENGTH, MaterialSchema, MeshConvergenceRecordSchema, ProjectSchema, ResultFieldSchema, ResultSummarySchema, RunEventSchema, RunVariantResultSchema, SolverBackendSchema, StudyRunSchema, classifyResultProvenance, runStatusForResultProvenance, type ResultProvenance, type StructuralResultSummary } from "./index";

describe("ProjectSchema", () => {
  it("accepts the minimum local project shape", () => {
    const parsed = ProjectSchema.parse({
      id: "project-test",
      name: "Test Project",
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    expect(parsed.name).toBe("Test Project");
  });

  it("persists compact three-rung static convergence records", () => {
    const completeRung = {
      status: "complete" as const,
      actualNodeCount: 100,
      actualElementCount: 300,
      totalDofs: 300,
      freeDofs: 270,
      actualMeshSizeMm: 12,
      rawElementPeakVonMises: 42,
      stressUnits: "MPa",
      probeDisplacement: 0.15,
      displacementUnits: "mm"
    };
    const record = MeshConvergenceRecordSchema.parse({
      id: "convergence-1",
      studyId: "study-1",
      caseId: "case-default",
      createdAt: "2026-07-14T12:00:00.000Z",
      completedAt: "2026-07-14T12:01:00.000Z",
      probe: { point: [1, 2, 3], source: "primary_load" },
      rungs: [
        { ...completeRung, requestedPreset: "coarse" },
        { ...completeRung, requestedPreset: "medium", totalDofs: 600 },
        { ...completeRung, requestedPreset: "fine", totalDofs: 900, probeDisplacement: 0.1455, rawElementPeakVonMises: 38.64 }
      ],
      classification: "apparent_convergence",
      lastStepChanges: { displacement: 0.03, stress: 0.08 }
    });

    expect(record.rungs.map((rung) => rung.requestedPreset)).toEqual(["coarse", "medium", "fine"]);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      rungs: [{ requestedPreset: "coarse", status: "complete" }, ...record.rungs.slice(1)]
    })).toThrow(/requires actualNodeCount/);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      rungs: [record.rungs[1], record.rungs[0], record.rungs[2]]
    })).toThrow(/ordered coarse, medium, fine/);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      rungs: [{ requestedPreset: "coarse", status: "skipped" }, ...record.rungs.slice(1)]
    })).toThrow(/requires a reason/);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      rungs: record.rungs.map((rung) => ({ requestedPreset: rung.requestedPreset, status: "skipped", skipReason: "Forged import" }))
    })).toThrow(/must be classified as inconclusive/);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      lastStepChanges: { displacement: 0.01, stress: 0.01 }
    })).toThrow(/must match the medium and fine rung metrics/);
    expect(() => MeshConvergenceRecordSchema.parse({
      ...record,
      rungs: [record.rungs[0], { ...record.rungs[1], totalDofs: 900 }, { ...record.rungs[2], totalDofs: 600 }]
    })).toThrow(/non-increasing DOF counts/);
  });

  it("judges a convergence ladder on max displacement when every rung has it, and never on a mix", () => {
    const rung = (requestedPreset: "coarse" | "medium" | "fine", totalDofs: number, displacement: { maxDisplacement?: number; probeDisplacement?: number }) => ({
      requestedPreset,
      status: "complete" as const,
      actualNodeCount: totalDofs / 3,
      actualElementCount: totalDofs,
      totalDofs,
      freeDofs: totalDofs - 30,
      actualMeshSizeMm: 12,
      elementType: "Tet10" as const,
      peakStressSite: "support_edge" as const,
      rawElementPeakVonMises: 40,
      stressUnits: "MPa",
      displacementUnits: "mm",
      ...displacement
    });
    const base = { id: "c", studyId: "s", caseId: "case", createdAt: "", completedAt: "", setupFingerprint: "setup-0011aabb" };
    const record = {
      ...base,
      rungs: [rung("coarse", 300, { maxDisplacement: 1 }), rung("medium", 600, { maxDisplacement: 1.01, probeDisplacement: 5 }), rung("fine", 900, { maxDisplacement: 1.01, probeSkipReason: "off the part" } as never)],
      classification: "apparent_convergence" as const,
      lastStepChanges: { displacement: 0, stress: 0 }
    };
    expect(MeshConvergenceRecordSchema.parse(record)).toEqual(record);
    expect(convergenceDisplacements(record.rungs)).toEqual([1, 1.01, 1.01]);
    const mixed = [{ maxDisplacement: 1 }, { probeDisplacement: 2 }];
    expect(convergenceDisplacements(mixed)).toBeNull();
    expect(() => MeshConvergenceRecordSchema.parse({ ...record, rungs: [rung("coarse", 300, {}), ...record.rungs.slice(1)] })).toThrow(/requires maxDisplacement or probeDisplacement/);
  });

  it("round-trips project-scoped custom materials in canonical SI units", () => {
    const customMaterial = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: "Shop aluminum",
      category: "metal" as const,
      youngsModulus: 70e9,
      poissonRatio: 0.33,
      density: 2710,
      yieldStrength: 290e6,
      verification: "user_supplied_unverified" as const
    };
    const parsed = ProjectSchema.parse({
      id: "project-custom-material",
      name: "Custom material project",
      schemaVersion: "0.3.0",
      unitSystem: "US",
      geometryFiles: [],
      customMaterials: [customMaterial],
      studies: [],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    expect(parsed.customMaterials?.[0]).toEqual(customMaterial);
  });

  it("round-trips manufacturing process and 3D print parameters on material assignments", () => {
    const parsed = ProjectSchema.parse({
      id: "project-test",
      name: "Test Project",
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [
        {
          id: "study-test",
          projectId: "project-test",
          name: "Static Stress",
          type: "static_stress",
          geometryScope: [],
          materialAssignments: [
            {
              id: "assign-material",
              materialId: "mat-petg",
              selectionRef: "selection-body",
              parameters: {
                manufacturingProcessId: "fdm",
                printed: true,
                infillDensity: 35,
                wallCount: 3,
                layerOrientation: "z"
              },
              status: "complete"
            }
          ],
          namedSelections: [],
          contacts: [],
          constraints: [],
          loads: [],
          meshSettings: { preset: "medium", status: "not_started" },
          solverSettings: {},
          validation: [],
          runs: []
        }
      ],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    const reparsed = ProjectSchema.parse(JSON.parse(JSON.stringify(parsed)));

    expect(reparsed.studies[0]?.materialAssignments[0]?.parameters).toMatchObject({
      manufacturingProcessId: "fdm",
      printed: true,
      infillDensity: 35
    });
  });

  it("round-trips advanced structural load metadata", () => {
    const parsed = ProjectSchema.parse({
      id: "project-advanced-loads",
      name: "Advanced loads",
      schemaVersion: "0.3.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [{
        id: "study-advanced-loads",
        projectId: "project-advanced-loads",
        name: "Static",
        type: "static_stress",
        geometryScope: [],
        materialAssignments: [],
        namedSelections: [],
        contacts: [],
        constraints: [],
        loads: [
          { id: "traction", type: "surface_traction", selectionRef: "face-a", parameters: { value: 100, units: "kPa", direction: [1, 0, 0] }, status: "complete" },
          { id: "body", type: "volume_force", selectionRef: "body-a", parameters: { value: 250, units: "N/m^3", direction: [0, 0, -1] }, status: "complete" },
          { id: "remote", type: "remote_force", selectionRef: "face-a", parameters: { value: 500, units: "N", direction: [0, -1, 0], remotePoint: [1, 2, 3] }, status: "complete" },
          { id: "preload", type: "bolt_preload", selectionRef: "face-a", parameters: { value: 800, units: "N", direction: [1, 0, 0], secondarySelectionRef: "face-b" }, status: "complete" }
        ],
        meshSettings: { preset: "medium", status: "not_started" },
        solverSettings: {},
        validation: [],
        runs: []
      }],
      createdAt: "2026-07-14T12:00:00.000Z",
      updatedAt: "2026-07-14T12:00:00.000Z"
    });

    expect(parsed.studies[0]?.loads.map((load) => load.type)).toEqual([
      "surface_traction",
      "volume_force",
      "remote_force",
      "bolt_preload"
    ]);
    expect(parsed.studies[0]?.loads[2]?.parameters.remotePoint).toEqual([1, 2, 3]);
  });

  it("accepts dynamic structural studies and applies default solver settings", () => {
    const parsed = ProjectSchema.parse({
      id: "project-test",
      name: "Dynamic Project",
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [
        {
          id: "study-dynamic",
          projectId: "project-test",
          name: "Dynamic",
          type: "dynamic_structural",
          geometryScope: [],
          materialAssignments: [],
          namedSelections: [],
          contacts: [],
          constraints: [],
          loads: [],
          meshSettings: { preset: "medium", status: "not_started" },
          solverSettings: {},
          validation: [],
          runs: []
        }
      ],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    expect(parsed.studies[0]?.type).toBe("dynamic_structural");
    expect(parsed.studies[0]?.solverSettings).toMatchObject({
      startTime: 0,
      endTime: 0.1,
      timeStep: 0.005,
      outputInterval: 0.005,
      dampingRatio: 0.02,
      integrationMethod: "newmark_average_acceleration",
      loadProfile: "ramp"
    });
    expect(parsed.studies[0]).toMatchObject({
      loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: [] }],
      loadCombinations: []
    });
  });

  it("migrates legacy structural loads into one default case", () => {
    const parsed = ProjectSchema.parse({
      id: "project-cases",
      name: "Legacy cases",
      schemaVersion: "0.2.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [{
        id: "study-cases",
        projectId: "project-cases",
        name: "Static",
        type: "static_stress",
        geometryScope: [],
        materialAssignments: [],
        namedSelections: [],
        contacts: [],
        constraints: [],
        loads: [{ id: "load-a", type: "force", selectionRef: "face-a", parameters: {}, status: "complete" }],
        meshSettings: { preset: "medium", status: "not_started" },
        solverSettings: {},
        validation: [],
        runs: []
      }],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    expect(parsed.studies[0]).toMatchObject({
      loadCases: [{ id: "case-default", name: "Default", loadIds: ["load-a"] }],
      loadCombinations: []
    });
  });

  it("enforces a one-case load partition and static-only finite combinations", () => {
    const project = {
      id: "project-cases",
      name: "Cases",
      schemaVersion: "0.3.0",
      unitSystem: "SI" as const,
      geometryFiles: [],
      studies: [{
        id: "study-cases",
        projectId: "project-cases",
        name: "Static",
        type: "static_stress" as const,
        geometryScope: [],
        materialAssignments: [],
        namedSelections: [],
        contacts: [],
        constraints: [],
        loads: [{ id: "load-a", type: "force" as const, selectionRef: "face-a", parameters: {}, status: "complete" as const }],
        loadCases: [
          { id: "case-a", name: "A", enabled: true, loadIds: ["load-a"] },
          { id: "case-b", name: "B", enabled: true, loadIds: ["load-a"] }
        ],
        loadCombinations: [{ id: "combo", name: "A-B", enabled: true, factors: [{ caseId: "case-a", factor: 1 }, { caseId: "case-b", factor: -1 }] }],
        meshSettings: { preset: "medium" as const, status: "not_started" as const },
        solverSettings: {},
        validation: [],
        runs: []
      }],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    };
    const duplicate = ProjectSchema.safeParse(project);
    expect(duplicate.success).toBe(false);
    if (!duplicate.success) expect(duplicate.error.issues.some((issue) => issue.message.includes("2 load cases"))).toBe(true);

    const dynamic = structuredClone(project);
    dynamic.studies[0]!.type = "dynamic_structural" as "static_stress";
    const dynamicCombination = ProjectSchema.safeParse(dynamic);
    expect(dynamicCombination.success).toBe(false);
    if (!dynamicCombination.success) expect(dynamicCombination.error.issues.some((issue) => issue.message.includes("Dynamic load combinations"))).toBe(true);
  });

  it("parses run variants and governing envelope indices", () => {
    const summary = {
      maxStress: 42,
      maxStressUnits: "MPa",
      maxDisplacement: 0.25,
      maxDisplacementUnits: "mm",
      safetyFactor: 2,
      reactionForce: 500,
      reactionForceUnits: "N"
    };
    expect(RunVariantResultSchema.parse({
      id: "variant-envelope",
      name: "Envelope",
      kind: "envelope",
      summary,
      fields: [],
      governingVariantIndices: {
        variantIds: ["case-a", "combo-a-b"],
        stress: [0, 1],
        displacement: [1, 0]
      }
    }).governingVariantIndices?.stress).toEqual([0, 1]);
  });

  it("accepts modal studies and defaults to six requested modes", () => {
    const parsed = ProjectSchema.parse({
      id: "project-modal",
      name: "Modal Project",
      schemaVersion: "0.3.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [{
        id: "study-modal",
        projectId: "project-modal",
        name: "Modal Analysis",
        type: "modal_analysis",
        geometryScope: [],
        materialAssignments: [],
        namedSelections: [],
        contacts: [],
        constraints: [],
        loads: [],
        meshSettings: { preset: "medium", status: "not_started" },
        solverSettings: {},
        validation: [],
        runs: []
      }],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });
    expect(parsed.studies[0]).toMatchObject({ type: "modal_analysis", solverSettings: { modeCount: 6 } });
  });

  it("accepts modal summaries and normalized vector fields", () => {
    expect(ResultSummarySchema.parse({
      analysisType: "modal_analysis",
      requestedModeCount: 2,
      convergedModeCount: 1,
      modes: [{ modeIndex: 1, frequencyHz: 81.5, eigenvalue: 262_188, scaledResidual: 2e-8, fieldId: "mode-1" }],
      warning: "Only 1 of 2 requested modes converged."
    })).toMatchObject({ analysisType: "modal_analysis", convergedModeCount: 1 });
    expect(ResultFieldSchema.parse({
      id: "mode-1",
      runId: "run-modal",
      type: "mode_shape",
      location: "node",
      values: [0, 1],
      vectors: [[0, 0, 0], [0, 1, 0]],
      min: 0,
      max: 1,
      units: "normalized",
      modeIndex: 1,
      frequencyHz: 81.5,
      eigenvalue: 262_188,
      scaledResidual: 2e-8
    }).modeIndex).toBe(1);
  });

  it("accepts framed velocity and acceleration result fields while keeping unframed static fields valid", () => {
    expect(ResultFieldSchema.parse({
      id: "field-velocity-frame-1",
      runId: "run-dynamic",
      type: "velocity",
      location: "face",
      values: [0, 1.25],
      min: 0,
      max: 1.25,
      units: "mm/s",
      frameIndex: 1,
      timeSeconds: 0.005,
      provenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-dynamic-tet4",
        solverVersion: "0.1.0",
        meshSource: "opencae_core_tet4",
        resultSource: "computed",
        units: "mm-N-s-MPa",
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp",
        accelerationSource: "derived_from_velocity"
      }
    })).toMatchObject({ frameIndex: 1, timeSeconds: 0.005 });

    expect(ResultFieldSchema.parse({
      id: "field-stress-static",
      runId: "run-static",
      type: "stress",
      location: "face",
      values: [42],
      min: 42,
      max: 42,
      units: "MPa"
    }).frameIndex).toBeUndefined();
  });

  it("accepts optional stress components without changing legacy fields", () => {
    const base = {
      id: "field-stress",
      runId: "run-static",
      type: "stress" as const,
      location: "node" as const,
      values: [42],
      min: 42,
      max: 42,
      units: "MPa"
    };
    expect(ResultFieldSchema.parse(base).component).toBeUndefined();
    expect(ResultFieldSchema.parse({ ...base, component: "principal_max" }).component).toBe("principal_max");
    expect(() => ResultFieldSchema.parse({ ...base, component: "invalid" })).toThrow();
  });

  it("accepts OpenFEA Core dynamic settings and transient metadata", () => {
    expect(DynamicSolverSettingsSchema.parse({
      startTime: 0,
      endTime: 0.1,
      timeStep: 0.005,
      outputInterval: 0.01,
      dampingRatio: 0.02,
      integrationMethod: "newmark_average_acceleration",
      loadProfile: "sinusoidal",
      rayleighAlpha: 0.1,
      rayleighBeta: 0.0002
    })).toMatchObject({
      integrationMethod: "newmark_average_acceleration",
      loadProfile: "sinusoidal",
      rayleighAlpha: 0.1,
      rayleighBeta: 0.0002
    });

    expect((ResultSummarySchema.parse({
      maxStress: 0.3,
      maxStressUnits: "MPa",
      maxDisplacement: 0.003,
      maxDisplacementUnits: "mm",
      safetyFactor: 920,
      reactionForce: 1,
      reactionForceUnits: "N",
      transient: {
        analysisType: "dynamic_structural",
        integrationMethod: "newmark_average_acceleration",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        frameCount: 11,
        peakDisplacementTimeSeconds: 0.1,
        peakDisplacement: 0.003
      }
    }) as StructuralResultSummary).transient?.integrationMethod).toBe("newmark_average_acceleration");
  });

  it("accepts optional timing estimates on run events", () => {
    const parsed = RunEventSchema.parse({
      runId: "run-dynamic",
      type: "progress",
      progress: 62,
      message: "Integrating dynamic response.",
      timestamp: "2026-04-24T12:00:00.000Z",
      elapsedMs: 1200,
      estimatedDurationMs: 4800,
      estimatedRemainingMs: 3600
    });

    expect(parsed).toMatchObject({
      elapsedMs: 1200,
      estimatedDurationMs: 4800,
      estimatedRemainingMs: 3600
    });
  });

  it("accepts OpenFEA Core simulation backend settings and ultra mesh quality", () => {
    const parsed = ProjectSchema.parse({
      id: "project-detailed",
      name: "Detailed Project",
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [
        {
          id: "study-detailed",
          projectId: "project-detailed",
          name: "Detailed Static",
          type: "static_stress",
          geometryScope: [],
          materialAssignments: [],
          namedSelections: [],
          contacts: [],
          constraints: [],
          loads: [],
          meshSettings: { preset: "ultra", status: "complete", summary: { nodes: 182400, elements: 119808, warnings: [], analysisSampleCount: 45000, quality: "ultra" } },
          solverSettings: { backend: "opencae_core", fidelity: "ultra" },
          validation: [],
          runs: []
        }
      ],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    });

    expect(parsed.studies[0]?.meshSettings.preset).toBe("ultra");
    // Legacy "opencae_core" predates the explicit cloud/local choice, so old
    // project files parse to "auto" (per-model routing), not a cloud selection.
    expect(parsed.studies[0]?.solverSettings).toMatchObject({
      backend: "auto",
      fidelity: "ultra"
    });
  });

  it("normalizes legacy solver backend settings to auto for imported project compatibility", () => {
    // Legacy and unknown backend tokens carry no explicit user choice.
    expect(SolverBackendSchema.parse("cloudflare_fea")).toBe("auto");
    expect(SolverBackendSchema.parse("cloudflare-fea-calculix")).toBe("auto");
    expect(SolverBackendSchema.parse("opencae_core")).toBe("auto");
    expect(SolverBackendSchema.parse("local_detailed")).toBe("auto");
    expect(SolverBackendSchema.parse("auto")).toBe("auto");
  });

  it("preserves explicit local backend choices and aliases retired cloud choices to auto", () => {
    expect(SolverBackendSchema.parse("opencae_core_local")).toBe("opencae_core_local");
    // B4a: the client cloud solve path is retired, but old projects that
    // saved an explicit cloud choice must still load — as "auto".
    expect(SolverBackendSchema.parse("opencae_core_cloud")).toBe("auto");
  });

  it("round-trips a retired opencae_core_cloud backend through parse -> serialize -> parse", () => {
    const parsed = SolverBackendSchema.parse("opencae_core_cloud");
    expect(parsed).toBe("auto");
    // Serialized form of the migrated value stays parseable and stable.
    const reparsed = SolverBackendSchema.parse(JSON.parse(JSON.stringify(parsed)));
    expect(reparsed).toBe("auto");
  });

  it("requires production Core Cloud provenance and rejects CalculiX or preview sources", () => {
    expect(CoreCloudResultProvenanceSchema.parse({
      kind: "opencae_core_fea",
      solver: "opencae-core-cloud",
      solverVersion: "0.1.0",
      meshSource: "actual_volume_mesh",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    }).solver).toBe("opencae-core-cloud");

    expect(() => CoreCloudResultProvenanceSchema.parse({
      kind: "opencae_core_fea",
      solver: "cloudflare-fea-calculix",
      solverVersion: "0.1.0",
      meshSource: "actual_volume_mesh",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toThrow();
    expect(() => CoreCloudResultProvenanceSchema.parse({
      kind: "local_estimate",
      solver: "opencae-core-preview-sdof",
      solverVersion: "0.1.0",
      meshSource: "structured_block_proxy",
      resultSource: "computed_preview",
      units: "mm-N-s-MPa"
    })).toThrow();
  });

  it("classifies result provenance into load-bearing run statuses", () => {
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "opencae-core-cloud",
      solverVersion: "0.1.0",
      meshSource: "actual_volume_mesh",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete");
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "opencae-core-sparse-tet",
      solverVersion: "0.1.0",
      meshSource: "structured_block_core",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete");
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "opencae-core-preview-tet4",
      solverVersion: "0.1.0",
      meshSource: "structured_block_core",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete_preview");
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "unrecognised-solver",
      solverVersion: "0.1.0",
      meshSource: "structured_block_core",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete_preview");
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "opencae-core-sparse-tet",
      solverVersion: "0.1.0",
      meshSource: "display_bounds_proxy",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete_preview");
    expect(runStatusForResultProvenance({
      kind: "opencae_core_fea",
      solver: "opencae-core-cloud",
      solverVersion: "0.1.0",
      meshSource: "structured_block_core",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("complete");
    expect(runStatusForResultProvenance({
      kind: "local_estimate",
      solver: "opencae-core-preview-tet4",
      solverVersion: "0.1.0",
      meshSource: "structured_block_proxy",
      resultSource: "computed_preview",
      units: "mm-N-s-MPa"
    })).toBe("complete_preview");
    expect(runStatusForResultProvenance({
      kind: "local_estimate",
      solver: "openfea-local-heuristic-surface",
      solverVersion: "0.1.0",
      meshSource: "mock",
      resultSource: "generated",
      units: "mm-N-s-MPa"
    })).toBe("complete_estimate");
    expect(runStatusForResultProvenance({
      kind: "analytical_benchmark",
      solver: "openfea-euler-bernoulli",
      solverVersion: "0.1.0",
      meshSource: "structured_block",
      resultSource: "generated",
      units: "mm-N-s-MPa"
    })).toBe("complete_benchmark");
    expect(classifyResultProvenance({
      kind: "opencae_core_fea",
      solver: ["cloudflare-fea", "calculix"].join("-"),
      solverVersion: "0.1.0",
      meshSource: "actual_volume_mesh",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    })).toBe("imported_legacy");
  });

  it("gives a finite element claim from a project file its own tier and never raises a lower one", () => {
    const computed: ResultProvenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };
    const tier = (patch: Partial<ResultProvenance>) => classifyResultProvenance({ ...computed, importedFromFile: true, ...patch });
    expect(tier({})).toBe("imported_file");
    expect(tier({ importedFromFile: false })).toBe("production_fea");
    expect(tier({ kind: "local_estimate" })).toBe("local_estimate");
    expect(tier({ meshSource: "structured_block_proxy" })).toBe("core_preview");
    expect(tier({ solver: ["cloudflare-fea", "calculix"].join("-") })).toBe("imported_legacy");
    // Earlier versions replaced what the file said with this record.
    expect(tier({ kind: "local_estimate", solver: "imported-project", meshSource: "unknown", resultSource: "generated", importedFromFile: undefined })).toBe("imported_file");
  });

  it("accepts explicit non-production terminal run statuses", () => {
    expect(StudyRunSchema.parse({
      id: "run-preview",
      studyId: "study-test",
      status: "complete_preview",
      jobId: "job-preview",
      solverBackend: "opencae_core_local",
      solverVersion: "0.1.0",
      diagnostics: []
    }).status).toBe("complete_preview");
    expect(StudyRunSchema.parse({
      id: "run-estimate",
      studyId: "study-test",
      status: "complete_estimate",
      jobId: "job-estimate",
      solverBackend: "local",
      solverVersion: "0.1.0",
      diagnostics: []
    }).status).toBe("complete_estimate");
  });

  it("accepts rich OpenFEA Core result sample metadata", () => {
    const parsed = ResultFieldSchema.parse({
      id: "field-stress-cloud",
      runId: "run-cloud",
      type: "stress",
      location: "node",
      values: [123100],
      min: 123100,
      max: 123100,
      units: "Pa",
      samples: [
        {
          point: [0, 0, 0],
          normal: [0, 1, 0],
          value: 123100,
          vector: [0.001, -0.002, 0],
          nodeId: "N42",
          elementId: "E7",
          source: "opencae_core",
          vonMisesStressPa: 123100
        }
      ]
    });

    expect(parsed.samples?.[0]).toMatchObject({
      nodeId: "N42",
      elementId: "E7",
      source: "opencae_core",
      vector: [0.001, -0.002, 0],
      vonMisesStressPa: 123100
    });
  });

  it("accepts old result summaries without provenance", () => {
    const parsed = ResultSummarySchema.parse({
      maxStress: 142,
      maxStressUnits: "MPa",
      maxDisplacement: 0.184,
      maxDisplacementUnits: "mm",
      safetyFactor: 1.8,
      reactionForce: 500,
      reactionForceUnits: "N"
    });

    expect(parsed.provenance).toBeUndefined();
  });

  it("defaults missing result summary diagnostics to an empty array", () => {
    const parsed = ResultSummarySchema.parse({
      maxStress: 142,
      maxStressUnits: "MPa",
      maxDisplacement: 0.184,
      maxDisplacementUnits: "mm",
      safetyFactor: 1.8,
      reactionForce: 500,
      reactionForceUnits: "N"
    });

    expect(parsed.diagnostics).toEqual([]);
  });

  it("accepts result summaries and fields with explicit provenance", () => {
    const provenance = {
      kind: "opencae_core_fea",
      solver: "opencae-core-cpu-tet4",
      solverVersion: "2.21",
      meshSource: "opencae_core_tet4",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    } as const;

    expect(ResultSummarySchema.parse({
      maxStress: 123100,
      maxStressUnits: "Pa",
      maxDisplacement: 0.001,
      maxDisplacementUnits: "m",
      safetyFactor: 2.1,
      reactionForce: 500,
      reactionForceUnits: "N",
      provenance
    }).provenance).toEqual(provenance);

    expect(ResultFieldSchema.parse({
      id: "field-stress-cloud",
      runId: "run-cloud",
      type: "stress",
      location: "node",
      values: [123100],
      min: 123100,
      max: 123100,
      units: "Pa",
      provenance
    }).provenance).toEqual(provenance);
  });

  it("accepts OpenFEA Core result summaries and element/node fields", () => {
    const provenance = {
      kind: "opencae_core_fea",
      solver: "opencae-core-cpu-tet4",
      solverVersion: "0.1.0",
      meshSource: "opencae_core_tet4",
      resultSource: "computed",
      units: "mm-N-s-MPa"
    } as const;

    expect(ResultSummarySchema.parse({
      maxStress: 0.18,
      maxStressUnits: "MPa",
      maxDisplacement: 0.0014,
      maxDisplacementUnits: "mm",
      safetyFactor: 1533.33,
      reactionForce: 1,
      reactionForceUnits: "N",
      provenance
    }).provenance).toEqual(provenance);

    expect(ResultFieldSchema.parse({
      id: "field-run-cloud-stress-0",
      runId: "run-cloud",
      type: "stress",
      location: "element",
      values: [0.18],
      min: 0.18,
      max: 0.18,
      units: "MPa",
      provenance,
      samples: [{ point: [50, 15, 5], normal: [0, 0, 1], value: 0.18, elementId: "E1", source: "opencae_core", vonMisesStressPa: 180000 }]
    }).samples?.[0]?.source).toBe("opencae_core");

    expect(ResultFieldSchema.parse({
      id: "field-run-cloud-displacement-0",
      runId: "run-cloud",
      type: "displacement",
      location: "node",
      values: [0.0014],
      min: 0,
      max: 0.0014,
      units: "mm",
      provenance,
      samples: [{ point: [100, 15, 10], normal: [0, 0, 1], value: 0.0014, vector: [0, 0, -0.0014], nodeId: "N2", source: "opencae_core" }]
    }).samples?.[0]?.vector).toEqual([0, 0, -0.0014]);
  });

  it("rejects persistently oversized project names", () => {
    expect(ProjectSchema.safeParse({
      id: "project-test",
      name: "x".repeat(MAX_PROJECT_NAME_LENGTH + 1),
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    }).success).toBe(false);
  });

  it("rejects unbounded structural load combinations", () => {
    const base = {
      id: "study-1",
      projectId: "project-test",
      name: "Static",
      type: "static_stress",
      geometryScope: [],
      materialAssignments: [],
      namedSelections: [],
      contacts: [],
      constraints: [],
      loads: [],
      meshSettings: { preset: "medium", status: "not_started" },
      solverSettings: {},
      validation: [],
      runs: [],
      loadCases: [{ id: "case-1", name: "Default", enabled: true, loadIds: [] }],
      loadCombinations: Array.from({ length: MAX_LOAD_COMBINATIONS + 1 }, (_, index) => ({
        id: `combination-${index}`,
        name: `Combination ${index}`,
        enabled: true,
        factors: [{ caseId: "case-1", factor: 1 }]
      }))
    };
    expect(() => ProjectSchema.parse({
      id: "project-test",
      name: "Test",
      schemaVersion: "0.1.0",
      unitSystem: "SI",
      geometryFiles: [],
      studies: [base],
      createdAt: "2026-04-24T12:00:00.000Z",
      updatedAt: "2026-04-24T12:00:00.000Z"
    })).toThrow();
  });
});

describe("DisplayModelSchema", () => {
  const valid = {
    id: "display-1",
    name: "Bracket",
    bodyCount: 1,
    faces: [{ id: "face-1", label: "Top", color: "#fff", center: [0, 0, 0], normal: [0, 1, 0], stressValue: 0 }]
  };

  it("accepts bounded finite display geometry", () => {
    expect(DisplayModelSchema.parse(valid).faces).toHaveLength(1);
  });

  it.each([
    { dimensions: { x: null, y: 1, z: 1, units: "mm" } },
    { dimensions: { x: 1, y: 1, z: 1, units: "u".repeat(33) } },
    { visualMesh: { format: "stl", filename: "bad.stl", contentBase64: "%%%=" } },
    { coreCloudGeometry: { kind: "structured_block", sampleId: 1 } }
  ])("rejects malformed imported optional geometry %#", (extra) => {
    expect(DisplayModelSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
  });

  it("rejects malformed cylindrical surface metadata", () => {
    expect(DisplayModelSchema.safeParse({
      ...valid,
      faces: [{ ...valid.faces[0], surfaceType: "cylindrical", surfaceAxis: {} }]
    }).success).toBe(false);
  });
});

describe("MaterialSchema", () => {
  const aluminum = {
    id: "mat-aluminum-6061",
    name: "Aluminum 6061",
    youngsModulus: 68900000000,
    poissonRatio: 0.33,
    density: 2700,
    yieldStrength: 276000000
  };

  it("accepts physically valid materials", () => {
    expect(MaterialSchema.parse(aluminum).id).toBe("mat-aluminum-6061");
  });

  it("requires UUID-backed custom materials to be marked unverified", () => {
    const custom = {
      ...aluminum,
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      category: "metal" as const,
      verification: "user_supplied_unverified" as const
    };
    expect(CustomMaterialSchema.parse(custom).verification).toBe("user_supplied_unverified");
    expect(() => CustomMaterialSchema.parse({ ...custom, id: "shop-aluminum" })).toThrow();
    expect(() => CustomMaterialSchema.parse({ ...custom, verification: "verified" })).toThrow();
  });

  it("keeps an optional ultimate strength in Pa and reads materials without one unchanged (plan 036 R3.4)", () => {
    expect(MaterialSchema.parse(aluminum)).toEqual(aluminum);
    expect(MaterialSchema.parse({ ...aluminum, ultimateStrength: 310e6 }).ultimateStrength).toBe(310e6);
    expect(() => MaterialSchema.parse({ ...aluminum, ultimateStrength: 0 })).toThrow();
  });

  it("rejects non-positive stiffness, density, and strength", () => {
    expect(() => MaterialSchema.parse({ ...aluminum, youngsModulus: 0 })).toThrow();
    expect(() => MaterialSchema.parse({ ...aluminum, density: -1 })).toThrow();
    expect(() => MaterialSchema.parse({ ...aluminum, yieldStrength: 0 })).toThrow();
  });

  it("rejects physically impossible Poisson ratios", () => {
    expect(() => MaterialSchema.parse({ ...aluminum, poissonRatio: 0.5 })).toThrow();
    expect(() => MaterialSchema.parse({ ...aluminum, poissonRatio: -1 })).toThrow();
    expect(MaterialSchema.parse({ ...aluminum, poissonRatio: 0.499 }).poissonRatio).toBe(0.499);
  });

  it("accepts partial FDM calibration profiles and preserves their factors", () => {
    const material = MaterialSchema.parse({
      ...aluminum,
      printProfile: {
        process: "FDM",
        inPlaneModulusFactor: 0.88,
        interlayerModulusFactor: 0.6,
        inPlaneStrengthFactor: 0.7,
        interlayerStrengthFactor: 0.35
      }
    });

    expect(material.printProfile).toMatchObject({
      process: "FDM",
      inPlaneModulusFactor: 0.88,
      interlayerModulusFactor: 0.6,
      inPlaneStrengthFactor: 0.7,
      interlayerStrengthFactor: 0.35
    });
    expect(MaterialSchema.parse({ ...aluminum, printProfile: { process: "FDM" } }).printProfile?.process).toBe("FDM");
  });

  it("rejects out-of-range or stronger interlayer FDM calibration factors", () => {
    expect(() => MaterialSchema.parse({
      ...aluminum,
      printProfile: { process: "FDM", inPlaneStrengthFactor: 0.5, interlayerStrengthFactor: 0.7 }
    })).toThrow(/Interlayer strength/);
    expect(() => MaterialSchema.parse({
      ...aluminum,
      printProfile: { process: "FDM", inPlaneModulusFactor: 0.5, interlayerModulusFactor: 0.7 }
    })).toThrow(/Interlayer modulus/);
    expect(() => MaterialSchema.parse({
      ...aluminum,
      printProfile: { process: "FDM", interlayerStrengthFactor: 1.1 }
    })).toThrow();
  });
});
