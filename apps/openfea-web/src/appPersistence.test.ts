import { afterEach, describe, expect, test, vi } from "vitest";
import { isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, Study } from "@openfea/schema";
import {
  AUTOSAVE_STORAGE_KEY,
  AUTOSAVE_UI_STORAGE_KEY,
  buildAutosavedWorkspace,
  buildAutosavedWorkspaceUiSnapshot,
  installAutosavePageHideFlush,
  localRunIdForResultsRestore,
  parseAutosavedWorkspacePayload,
  parseResultBundle,
  readAutosavedWorkspace,
  scheduleAutosavedUiSnapshotWrite,
  scheduleAutosavedWorkspaceWrite,
  WORKSPACE_LOG_LIMIT,
  writeAutosavedWorkspace
} from "./appPersistence";
import type { AutosavedWorkspace, WorkspaceUiSnapshot } from "./appPersistence";
import { BRACKET_CORE_CLOUD_GEOMETRY, BRACKET_GEOMETRY_MIGRATION_NOTE } from "./bracketGeometryMigration";

const project = {
  id: "project-1",
  name: "Reload Test",
  schemaVersion: "0.1.0",
  unitSystem: "SI",
  geometryFiles: [],
  studies: [],
  createdAt: "2026-04-24T12:00:00.000Z",
  updatedAt: "2026-04-24T12:00:00.000Z"
} satisfies Project;

const displayModel = {
  id: "display-1",
  name: "Display",
  bodyCount: 1,
  faces: []
} satisfies DisplayModel;

const summary = {
  maxStress: 12,
  maxStressUnits: "MPa",
  maxDisplacement: 0.2,
  maxDisplacementUnits: "mm",
  safetyFactor: 2,
  reactionForce: 500,
  reactionForceUnits: "N"
} satisfies ResultSummary;

const fields = [{
  id: "field-1",
  runId: "run-1",
  type: "stress",
  location: "face",
  values: [12],
  min: 12,
  max: 12,
  units: "MPa"
}] satisfies ResultField[];

const baseUi = {
  activeStep: "model",
  homeRequested: false,
  selectedFaceId: null,
  selectedLoadPoint: null,
  selectedPayloadObject: null,
  viewMode: "model",
  themeMode: "dark",
  resultMode: "stress",
  showDeformed: false,
  showDimensions: false,
  stressExaggeration: 1,
  resultFrameIndex: 0,
  resultPlaybackFps: 12,
  resultPlaybackReverseLoop: false,
  draftLoadType: "force",
  draftLoadValue: 500,
  draftLoadDirection: "-Z",
  sampleModel: "bracket",
  sampleAnalysisType: "static_stress",
  activeRunId: "",
  completedRunId: "",
  runProgress: 0,
  undoStack: [],
  redoStack: [],
  status: "Ready",
  logs: []
} satisfies WorkspaceUiSnapshot;

const studyWithSetup = {
  id: "study-1",
  projectId: "project-1",
  name: "Static Stress",
  type: "static_stress",
  geometryScope: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
  materialAssignments: [{
    id: "assign-1",
    materialId: "mat-aluminum-6061",
    selectionRef: "selection-body",
    parameters: { printed: false, manufacturingProcessId: "process-cnc-machining" },
    status: "complete"
  }],
  namedSelections: [
    {
      id: "selection-body",
      name: "Body",
      entityType: "body",
      geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
      fingerprint: "body"
    },
    {
      id: "selection-top",
      name: "Top face",
      entityType: "face",
      geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-top", label: "Top face" }],
      fingerprint: "face-top"
    }
  ],
  contacts: [],
  constraints: [{
    id: "constraint-1",
    type: "fixed",
    selectionRef: "selection-top",
    parameters: {},
    status: "complete"
  }],
  loads: [
    {
      id: "load-force",
      type: "force",
      selectionRef: "selection-top",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: [1, 2, 3] },
      status: "complete"
    },
    {
      id: "load-payload",
      type: "gravity",
      selectionRef: "selection-top",
      parameters: {
        value: 0.159,
        units: "kg",
        direction: [0, 0, -1],
        payloadMaterialId: "payload-silicon",
        payloadVolumeM3: 0.0000682,
        payloadMassMode: "material",
        payloadObject: { id: "part-8", label: "Part 8", center: [0.1, 0.2, 0.3], volumeM3: 0.0000682, volumeSource: "step", volumeStatus: "available" }
      },
      status: "complete"
    }
  ],
  meshSettings: { preset: "medium", status: "complete", meshRef: "mesh-1", summary: { nodes: 10, elements: 5, warnings: [] } },
  solverSettings: {},
  validation: [],
  runs: [{ id: "run-1", studyId: "study-1", status: "complete", jobId: "job-1", solverBackend: "local", solverVersion: "test", diagnostics: [] }]
} satisfies Study;

describe("app persistence", () => {
  test("restores an OpenCAE autosave and normalizes its envelope to OpenFEA", () => {
    const snapshot = buildAutosavedWorkspace({ project, displayModel, ui: baseUi });
    const legacy = { ...snapshot, projectFile: { ...snapshot.projectFile, format: "opencae-local-project" } };
    const restored = parseAutosavedWorkspacePayload(JSON.stringify(legacy));
    expect(restored?.projectFile.format).toBe("openfea-local-project");
    expect(restored?.projectFile.project).toEqual(snapshot.projectFile.project);
    expect(restored).toEqual(parseAutosavedWorkspacePayload(JSON.stringify(snapshot)));
    expect(AUTOSAVE_STORAGE_KEY).toBe("opencae.workspace.autosave.v1");
    expect(AUTOSAVE_UI_STORAGE_KEY).toBe("opencae.workspace.ui.autosave.v1");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("returns no autosave when storage reads are denied", () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new DOMException("Storage access denied", "SecurityError");
      }),
      setItem: vi.fn()
    };

    expect(readAutosavedWorkspace(storage)).toBeNull();
  });

  test("restores dynamic cloud results whose transient summary omits integrationMethod and dampingRatio", async () => {
    // Core Cloud runners up to 0.1.5 emit transient summaries without these two keys;
    // requiring them made parseResultBundle silently drop restored dynamic results.
    const { parseResultBundle } = await import("./appPersistence");
    const cloudTransientSummary = {
      ...summary,
      transient: {
        analysisType: "dynamic_structural",
        frameCount: 21,
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.005,
        loadProfile: "ramp",
        peakDisplacement: 0.0016,
        peakDisplacementTimeSeconds: 0.1,
        peakVelocity: 0.05,
        peakAcceleration: 2.1
      }
    };
    const bundle = parseResultBundle({
      completedRunId: "run-cloud",
      summary: cloudTransientSummary,
      fields
    });
    expect(bundle).toBeDefined();
    if (!bundle || !isStructuralResultSummary(bundle.summary)) throw new Error("Expected structural transient results.");
    expect(bundle?.summary.transient?.frameCount).toBe(21);
  });

  test("restores modal results saved before mass participation and round-trips the new optional block", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    // Shape persisted by modal runs before mass participation was reported.
    const legacyModalSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 2,
      convergedModeCount: 2,
      modes: [
        { modeIndex: 1, frequencyHz: 59.66, eigenvalue: 140_520, scaledResidual: 3.1e-7, fieldId: "mode-1-shape" },
        { modeIndex: 2, frequencyHz: 96.76, eigenvalue: 369_610, scaledResidual: 4.2e-7, fieldId: "mode-2-shape" }
      ]
    };
    const modalFields = legacyModalSummary.modes.map((mode) => ({
      id: mode.fieldId,
      runId: "run-modal",
      type: "mode_shape",
      location: "node",
      values: [0, 1],
      min: 0,
      max: 1,
      units: "normalized",
      modeIndex: mode.modeIndex,
      frequencyHz: mode.frequencyHz
    }));
    const legacy = parseResultBundle(JSON.parse(JSON.stringify({ completedRunId: "run-modal", summary: legacyModalSummary, fields: modalFields })), { provenance: "keep" });
    expect(legacy).toBeDefined();
    expect(legacy?.summary).not.toHaveProperty("massParticipation");

    const massParticipation = {
      massUnits: "t",
      massMatrix: "lumped",
      totalMass: 0.0108,
      unconstrainedMass: [0.01058, 0.01058, 0.01058],
      computedOnProjectedModel: false,
      modes: [
        { modeIndex: 1, participationFactor: [0, 0.0002, 0.0812], effectiveMass: [0, 4e-8, 0.006588], effectiveMassRatio: [0, 0, 0.61], cumulativeEffectiveMassRatio: [0, 0, 0.61] },
        { modeIndex: 2, participationFactor: [0, 0.0811, 0.0002], effectiveMass: [0, 0.006577, 4e-8], effectiveMassRatio: [0, 0.609, 0], cumulativeEffectiveMassRatio: [0, 0.609, 0.61] }
      ]
    };
    const current = parseResultBundle(JSON.parse(JSON.stringify({
      completedRunId: "run-modal",
      summary: { ...legacyModalSummary, massParticipation },
      fields: modalFields
    })), { provenance: "keep" });
    expect(current?.summary).toMatchObject({ massParticipation });
  });

  test("keeps computed provenance for this browser's own autosave but downgrades foreign files", async () => {
    // 2026-09 review D9: a plain page reload relabelled the same computed FEA
    // results "Estimate (not FEA)" because the autosave restore ran the
    // project-file import downgrade.
    const { parseResultBundle } = await import("./appPersistence");

    const restored = parseResultBundle({ completedRunId: "run-1", summary, fields }, { provenance: "keep" });
    const imported = parseResultBundle({ completedRunId: "run-1", summary, fields });

    expect(restored?.summary.resultTier).toBeUndefined();
    expect(restored?.summary.diagnostics?.some((item) => item.id === "imported-result-provenance-unverified")).toBeFalsy();
    expect(imported?.summary.resultTier).toBe("imported_legacy");
    expect(imported?.summary.diagnostics?.some((item) => /Imported result provenance is unverified/.test(item.message))).toBe(true);
  });

  test("migrates a legacy structural result bundle to one Default run variant", async () => {
    const { parseResultBundle } = await import("./appPersistence");

    const bundle = parseResultBundle({ completedRunId: "run-1", summary, fields });

    expect(bundle?.activeVariantId).toBe("case:default");
    expect(bundle?.variantRefs).toEqual([{
      id: "case:default",
      name: "Default",
      kind: "case",
      caseId: "case-default",
      combinationId: undefined
    }]);
    expect(bundle?.variants).toHaveLength(1);
    expect(bundle?.variants?.[0]?.fields[0]?.variantId).toBe("case:default");
  });

  test("restores explicit case, combination, and envelope variant metadata", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    const variants = [
      { id: "case:service", name: "Service", kind: "case" as const, caseId: "service", summary, fields: fields.map((field) => ({ ...field, variantId: "case:service" })) },
      { id: "combination:reverse", name: "Reverse", kind: "combination" as const, combinationId: "reverse", summary, fields: fields.map((field) => ({ ...field, variantId: "combination:reverse" })) },
      {
        id: "envelope",
        name: "Envelope",
        kind: "envelope" as const,
        summary,
        fields: fields.map((field) => ({ ...field, variantId: "envelope" })),
        governingVariantIndices: { variantIds: ["case:service", "combination:reverse"], stress: [0], displacement: [1] }
      }
    ];

    const bundle = parseResultBundle({ summary, fields, variants, activeVariantId: "envelope" });

    expect(bundle?.activeVariantId).toBe("envelope");
    expect(bundle?.variants?.map((variant) => variant.kind)).toEqual(["case", "combination", "envelope"]);
    expect(bundle?.variantRefs?.map((variant) => variant.id)).toEqual(["case:service", "combination:reverse", "envelope"]);
    expect(bundle?.variants?.[2]?.governingVariantIndices?.displacement).toEqual([1]);
  });

  test("uses the active separately persisted case metadata when only dynamic refs remain", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    const bundle = parseResultBundle({
      summary: {
        ...summary,
        transient: {
          analysisType: "dynamic_structural",
          startTime: 0,
          endTime: 0.1,
          timeStep: 0.01,
          outputInterval: 0.01,
          frameCount: 11,
          peakDisplacementTimeSeconds: 0.1,
          peakDisplacement: 0.2
        }
      },
      fields,
      variantRefs: [
        { id: "case:down", name: "Down", kind: "case", caseId: "down", persistedSeparately: true },
        { id: "case:side", name: "Side", kind: "case", caseId: "side", persistedSeparately: true }
      ],
      activeVariantId: "case:side"
    });

    expect(bundle?.activeVariantId).toBe("case:side");
    expect(bundle?.variants?.[0]).toMatchObject({ id: "case:side", name: "Side", caseId: "side" });
    expect(bundle?.variants?.[0]?.fields[0]?.variantId).toBe("case:side");
  });

  test("restores report captures saved with completed simulation results", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    const reportCaptures = {
      revision: 1,
      stress: {
        png: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
        fieldId: "field-1",
        selection: "peak" as const,
        frameIndex: 2,
        timeSeconds: 0.02
      }
    };

    const bundle = parseResultBundle({
      activeRunId: "run-1",
      completedRunId: "run-1",
      summary,
      fields,
      reportCaptures
    });

    expect(bundle?.reportCaptures).toEqual(reportCaptures);
  });

  test("normalizes imported result integrity metadata and rejects invalid surface topology", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    const bundle = parseResultBundle({
      summary: {
        ...summary,
        safetyFactor: 0.2,
        failureAssessment: { status: "pass", title: "Safe", message: "Forged" }
      },
      fields: [{ ...fields[0], values: [0, 100], min: 1_000, max: 0 }],
      surfaceMesh: { id: "surface-1", nodes: [[0, 0, 0]], triangles: [[0, 1, 2]] },
      reportCaptures: {
        stress: { png: "data:image/png;base64,not-a-png", fieldId: "field-1", selection: "peak" }
      }
    });

    expect(bundle?.summary).toMatchObject({ failureAssessment: { status: "fail" } });
    expect(bundle?.fields[0]).toMatchObject({ min: 0, max: 100 });
    expect(bundle?.surfaceMesh).toBeUndefined();
    expect(bundle?.reportCaptures).toBeUndefined();
  });

  test("retains a surface whose node map references interior volume-node numbering", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    const surfaceMesh = {
      id: "surface-1", nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      triangles: [[0, 1, 2]], nodeMap: [0, 4, 7], volumeNodeCount: 8
    };
    const bundle = parseResultBundle({ summary, fields, surfaceMesh });
    expect(bundle?.surfaceMesh).toEqual(expect.objectContaining(surfaceMesh));
    // Legacy surface maps without a recorded volume count remain readable.
    const { volumeNodeCount: _count, ...legacy } = surfaceMesh;
    expect(parseResultBundle({ summary, fields, surfaceMesh: legacy })?.surfaceMesh?.nodeMap).toEqual([0, 4, 7]);
    for (const invalid of [
      { nodeMap: [0, 4, 8] }, { nodeMap: [0, 4] },
      { nodeMap: [0, 4, -1] }, { volumeNodeCount: 2 }, { volumeNodeCount: 8.5 }
    ]) {
      expect(parseResultBundle({ summary, fields, surfaceMesh: { ...surfaceMesh, ...invalid } })?.surfaceMesh).toBeUndefined();
    }
    const { nodeMap: _map, ...unmapped } = surfaceMesh;
    expect(parseResultBundle({ summary, fields, surfaceMesh: { ...unmapped, volumeNodeCount: 2 } })?.surfaceMesh).toBeUndefined();
  });

  test("retains a surface that repeats volume nodes on a material interface", async () => {
    const { parseResultBundle } = await import("./appPersistence");
    // Two triangles of different materials share edge 1-2 but not its surface nodes.
    const surfaceMesh = {
      id: "surface-1", nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      triangles: [[0, 1, 2], [3, 4, 5]], nodeMap: [0, 1, 2, 1, 3, 2], volumeNodeCount: 4
    };
    expect(parseResultBundle({ summary, fields, surfaceMesh })?.surfaceMesh).toEqual(expect.objectContaining(surfaceMesh));
  });

  test("builds a reloadable snapshot with project, model, results, and UI state", () => {
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      results: { activeRunId: "run-1", completedRunId: "run-1", summary, fields },
      ui: {
        activeStep: "results",
        homeRequested: true,
        selectedFaceId: "face-1",
        selectedLoadPoint: [0.1, 0.2, 0.3],
        selectedPayloadObject: { id: "payload-1", label: "Payload part", center: [0.1, 0.2, 0.3] },
        viewMode: "results",
        themeMode: "dark",
        resultMode: "stress",
        showDeformed: true,
        showDimensions: true,
        stressExaggeration: 2.5,
        draftLoadType: "force",
        draftLoadValue: 750,
        draftLoadDirection: "-Z",
        sampleModel: "bracket",
        sampleAnalysisType: "static_stress",
        activeRunId: "run-1",
        completedRunId: "run-1",
        runProgress: 100,
        undoStack: [project],
        redoStack: [],
        status: "Results ready",
        logs: [{ message: "Results ready", at: 1714000000000 }]
      }
    });

    expect(snapshot.projectFile.project.name).toBe("Reload Test");
    expect(snapshot.projectFile.displayModel).toBe(displayModel);
    expect(snapshot.projectFile.results?.fields).toBe(fields);
    expect(snapshot.ui.activeStep).toBe("results");
    expect(snapshot.ui.homeRequested).toBe(true);
    expect(snapshot.ui.showDeformed).toBe(true);
    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.homeRequested).toBe(true);
  });

  test("round-trips compact convergence records through autosave", () => {
    const convergenceRecord: NonNullable<Project["convergenceRecords"]>[number] = {
      id: "convergence-1",
      studyId: "study-1",
      caseId: "case-default",
      createdAt: "2026-07-14T12:00:00.000Z",
      completedAt: "2026-07-14T12:01:00.000Z",
      probe: { point: [1, 2, 3], source: "explicit" },
      classification: "inconclusive",
      rungs: ["coarse", "medium", "fine"].map((requestedPreset) => ({
        requestedPreset: requestedPreset as "coarse" | "medium" | "fine",
        status: "skipped" as const,
        totalDofs: 120_000,
        skipReason: "Above the browser pipeline limit."
      }))
    };
    const snapshot = buildAutosavedWorkspace({
      project: { ...project, convergenceRecords: [convergenceRecord] },
      displayModel,
      savedAt: "2026-07-14T12:01:00.000Z",
      ui: baseUi
    });

    const restored = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));
    expect(restored?.projectFile.project.convergenceRecords).toEqual([convergenceRecord]);
    expect(JSON.stringify(restored?.projectFile.project.convergenceRecords)).not.toContain("fields");
  });

  test("parses valid autosave JSON and rejects invalid autosave JSON", () => {
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        activeStep: "loads",
        homeRequested: false,
        selectedFaceId: null,
        selectedLoadPoint: null,
        selectedPayloadObject: null,
        viewMode: "model",
        themeMode: "light",
        resultMode: "displacement",
        showDeformed: false,
        showDimensions: false,
        stressExaggeration: 1,
        draftLoadType: "pressure",
        draftLoadValue: 12,
        draftLoadDirection: "Opposite normal",
        sampleModel: "plate",
        sampleAnalysisType: "dynamic_structural",
        activeRunId: "",
        completedRunId: "",
        runProgress: 0,
        undoStack: [],
        redoStack: [],
        status: "Ready",
        logs: []
      }
    });

    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.sampleModel).toBe("plate");
    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.sampleAnalysisType).toBe("dynamic_structural");
    expect(parseAutosavedWorkspacePayload(JSON.stringify({ ...snapshot, ui: { ...snapshot.ui, sampleAnalysisType: "modal_analysis" } }))?.ui.sampleAnalysisType).toBe("modal_analysis");
    expect(parseAutosavedWorkspacePayload(JSON.stringify({ ...snapshot, ui: { ...snapshot.ui, sampleAnalysisType: "steady_state_thermal" } }))?.ui.sampleAnalysisType).toBe("steady_state_thermal");
    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.selectedLoadPoint).toBeNull();
    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.selectedPayloadObject).toBeNull();
    expect(parseAutosavedWorkspacePayload(JSON.stringify(snapshot))?.ui.draftLoadDirection).toBe("Opposite normal");
    expect(parseAutosavedWorkspacePayload("{bad json")).toBeNull();
    expect(parseAutosavedWorkspacePayload(JSON.stringify({ ...snapshot, version: 99 }))).toBeNull();
  });

  test("defaults legacy UI snapshots to von Mises and perspective, then restores explicit values", () => {
    const snapshot = buildAutosavedWorkspace({ project, displayModel, ui: baseUi });
    const legacy = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));
    const principal = parseAutosavedWorkspacePayload(JSON.stringify({
      ...snapshot,
      ui: { ...snapshot.ui, stressComponent: "principal_min", projectionMode: "orthographic" }
    }));

    expect(legacy?.ui.stressComponent).toBe("von_mises");
    expect(legacy?.ui.projectionMode).toBe("perspective");
    expect(principal?.ui.stressComponent).toBe("principal_min");
    expect(principal?.ui.projectionMode).toBe("orthographic");
  });

  test("defaults legacy color scales and restores finite per-field settings", () => {
    const snapshot = buildAutosavedWorkspace({ project, displayModel, ui: baseUi });
    const legacy = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));
    const restored = parseAutosavedWorkspacePayload(JSON.stringify({
      ...snapshot,
      ui: {
        ...snapshot.ui,
        resultColorScaleSettings: {
          "run\u0000stress\u0000node\u0000von_mises": { rangeMode: "manual", bands: "bands8", manualMin: 12, manualMax: 48 },
          invalid: { rangeMode: "manual", bands: "bands8", manualMin: "bad", manualMax: null }
        }
      }
    }));

    expect(legacy?.ui.resultColorScaleSettings).toEqual({});
    expect(restored?.ui.resultColorScaleSettings?.["run\u0000stress\u0000node\u0000von_mises"]).toEqual({
      rangeMode: "manual",
      bands: "bands8",
      manualMin: 12,
      manualMax: 48
    });
    expect(restored?.ui.resultColorScaleSettings?.invalid).toEqual({ rangeMode: "manual", bands: "bands8" });
  });

  test("persists the open-section plane only in workspace UI state", () => {
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      ui: { ...baseUi, sectionPlane: { enabled: true, axis: "z", offset: 0.72, flipped: true } }
    });
    const parsed = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));

    expect(parsed?.ui.sectionPlane).toEqual({ enabled: true, axis: "z", offset: 0.72, flipped: true });
    expect(snapshot.projectFile.project).not.toHaveProperty("sectionPlane");
  });

  test("preserves enough logs to diagnose OpenFEA Core failures after reload", () => {
    const logs = Array.from({ length: 120 }, (_, index) => ({ message: `OpenFEA Core diagnostic ${index}`, at: 1714000000000 + index }));
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        ...baseUi,
        logs
      }
    });
    const parsed = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));

    expect(WORKSPACE_LOG_LIMIT).toBe(100);
    expect(parsed?.ui.logs).toHaveLength(100);
    expect(parsed?.ui.logs[0]).toEqual({ message: "OpenFEA Core diagnostic 0", at: 1714000000000 });
    expect(parsed?.ui.logs.at(-1)).toEqual({ message: "OpenFEA Core diagnostic 99", at: 1714000000099 });
  });

  test("restores legacy plain-string log payloads as timestamped entries", () => {
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: baseUi
    });
    const legacyPayload = JSON.stringify({
      ...snapshot,
      ui: { ...snapshot.ui, logs: ["Legacy log line"] }
    });

    const parsed = parseAutosavedWorkspacePayload(legacyPayload);

    expect(parsed?.ui.logs[0]?.message).toBe("Legacy log line");
    expect(typeof parsed?.ui.logs[0]?.at).toBe("number");
  });

  test("does not restore or persist in-progress simulation state after reload", () => {
    const runningSnapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        activeStep: "run",
        homeRequested: false,
        selectedFaceId: null,
        selectedLoadPoint: null,
        selectedPayloadObject: null,
        viewMode: "model",
        themeMode: "dark",
        resultMode: "stress",
        showDeformed: false,
        showDimensions: false,
        stressExaggeration: 1,
        draftLoadType: "force",
        draftLoadValue: 500,
        draftLoadDirection: "-Z",
        sampleModel: "cantilever",
        sampleAnalysisType: "dynamic_structural",
        activeRunId: "run-stale",
        completedRunId: "",
        runProgress: 98,
        undoStack: [],
        redoStack: [],
        status: "Running simulation",
        logs: [{ message: "Running simulation", at: 1714000000000 }]
      }
    });

    expect(runningSnapshot.ui.runProgress).toBe(0);

    const legacySnapshot = {
      ...runningSnapshot,
      ui: {
        ...runningSnapshot.ui,
        activeRunId: "run-legacy-stale",
        runProgress: 98
      }
    };

    expect(parseAutosavedWorkspacePayload(JSON.stringify(legacySnapshot))?.ui.runProgress).toBe(0);
  });

  test("preserves study setup, fixed supports, loads, payload masses, and mesh after reload", () => {
    const setupProject = { ...project, studies: [studyWithSetup] } satisfies Project;
    const snapshot = buildAutosavedWorkspace({
      project: setupProject,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        activeStep: "loads",
        homeRequested: false,
        selectedFaceId: "face-top",
        selectedLoadPoint: [0.1, 0.2, 0.3],
        selectedPayloadObject: { id: "part-8", label: "Part 8", center: [0.1, 0.2, 0.3], volumeM3: 0.0000682, volumeSource: "step", volumeStatus: "available" },
        viewMode: "model",
        themeMode: "dark",
        resultMode: "stress",
        showDeformed: false,
        showDimensions: false,
        stressExaggeration: 1,
        draftLoadType: "gravity",
        draftLoadValue: 0.159,
        draftLoadDirection: "-Z",
        sampleModel: "bracket",
        sampleAnalysisType: "static_stress",
        activeRunId: "run-1",
        completedRunId: "run-1",
        runProgress: 100,
        undoStack: [setupProject],
        redoStack: [setupProject],
        status: "Setup ready",
        logs: [{ message: "Setup ready", at: 1714000000000 }]
      }
    });

    const parsed = parseAutosavedWorkspacePayload(JSON.stringify(snapshot));
    const parsedStudy = parsed?.projectFile.project.studies[0];

    expect(parsedStudy?.materialAssignments).toEqual(studyWithSetup.materialAssignments);
    expect(parsedStudy?.constraints).toEqual(studyWithSetup.constraints);
    expect(parsedStudy?.loads).toEqual(studyWithSetup.loads);
    expect(parsedStudy?.meshSettings).toEqual(studyWithSetup.meshSettings);
    expect(parsedStudy?.runs).toEqual(studyWithSetup.runs);
    expect(parsed?.ui.selectedPayloadObject).toEqual({
      id: "part-8",
      label: "Part 8",
      center: [0.1, 0.2, 0.3],
      volumeM3: 0.0000682,
      volumeSource: "step",
      volumeStatus: "available"
    });
    expect(parsed?.ui.undoStack[0]?.studies[0]?.loads).toEqual(studyWithSetup.loads);
    expect(parsed?.ui.redoStack[0]?.studies[0]?.constraints).toEqual(studyWithSetup.constraints);
  });

  test("strips embedded model payloads from undo history and reattaches them on restore", () => {
    const embeddedModel = { filename: "bracket.step", contentType: "model/step", size: 4, contentBase64: "U1RFUA==" };
    const projectWithUpload = {
      ...project,
      geometryFiles: [{
        id: "geom-upload-1",
        projectId: project.id,
        filename: "bracket.step",
        localPath: "uploads/bracket.step",
        artifactKey: "project-1/geometry/uploaded-display.json",
        status: "ready",
        metadata: { source: "local-upload", embeddedModel }
      }]
    } satisfies Project;
    const snapshot = buildAutosavedWorkspace({
      project: projectWithUpload,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        ...baseUi,
        undoStack: [projectWithUpload],
        redoStack: [projectWithUpload]
      }
    });

    expect(snapshot.ui.undoStack[0]?.geometryFiles[0]?.metadata.embeddedModel).toBeUndefined();
    expect(snapshot.ui.redoStack[0]?.geometryFiles[0]?.metadata.embeddedModel).toBeUndefined();
    expect(snapshot.projectFile.project.geometryFiles[0]?.metadata.embeddedModel).toEqual(embeddedModel);
    expect(JSON.stringify(snapshot.ui)).not.toContain("U1RFUA==");

    const storage = {
      getItem: vi.fn((key: string) => (key === AUTOSAVE_STORAGE_KEY ? JSON.stringify(snapshot) : null)),
      setItem: vi.fn()
    };
    const restored = readAutosavedWorkspace(storage);

    expect(restored?.ui.undoStack[0]?.geometryFiles[0]?.metadata.embeddedModel).toEqual(embeddedModel);
    expect(restored?.ui.redoStack[0]?.geometryFiles[0]?.metadata.embeddedModel).toEqual(embeddedModel);
    expect(restored?.projectFile.project.geometryFiles[0]?.metadata.embeddedModel).toEqual(embeddedModel);
  });

  test("reports autosave write failures through the onWriteFailed callback", () => {
    vi.useFakeTimers();
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      })
    };
    const onWriteFailed = vi.fn();
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: baseUi
    });

    const cancel = scheduleAutosavedWorkspaceWrite(snapshot, storage, 100, onWriteFailed);
    vi.advanceTimersByTime(100);

    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(onWriteFailed).toHaveBeenCalledTimes(1);
    cancel();
  });

  test("debounces autosave localStorage writes until idle work is scheduled", () => {
    vi.useFakeTimers();
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn()
    };
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      ui: {
        activeStep: "model",
        homeRequested: false,
        selectedFaceId: null,
        selectedLoadPoint: null,
        selectedPayloadObject: null,
        viewMode: "model",
        themeMode: "dark",
        resultMode: "stress",
        showDeformed: false,
        showDimensions: false,
        stressExaggeration: 1,
        draftLoadType: "force",
        draftLoadValue: 500,
        draftLoadDirection: "-Z",
        sampleModel: "bracket",
        sampleAnalysisType: "static_stress",
        activeRunId: "",
        completedRunId: "",
        runProgress: 0,
        undoStack: [],
        redoStack: [],
        status: "Ready",
        logs: []
      }
    });

    const cancel = scheduleAutosavedWorkspaceWrite(snapshot, storage, 650);

    expect(storage.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(649);
    expect(storage.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(storage.setItem).toHaveBeenCalledTimes(1);

    cancel();
  });

  test("defers heavy autosave snapshot construction until the scheduled write", () => {
    vi.useFakeTimers();
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn()
    };
    let buildCount = 0;
    const cancel = scheduleAutosavedWorkspaceWrite(() => {
      buildCount += 1;
      return buildAutosavedWorkspace({
        project,
        displayModel,
        savedAt: "2026-04-24T13:00:00.000Z",
        results: { activeRunId: "run-1", completedRunId: "run-1", summary, fields },
        ui: baseUi
      });
    }, storage, 200);

    expect(buildCount).toBe(0);
    expect(storage.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(199);
    expect(buildCount).toBe(0);
    vi.advanceTimersByTime(1);
    expect(buildCount).toBe(1);
    expect(storage.setItem).toHaveBeenCalledWith(AUTOSAVE_STORAGE_KEY, expect.stringContaining('"fields"'));

    cancel();
  });

  test("flushes the latest autosave when the web page is reloaded", () => {
    const target = new EventTarget();
    const flush = vi.fn();
    const uninstall = installAutosavePageHideFlush(flush, target);

    target.dispatchEvent(new Event("pagehide"));
    expect(flush).toHaveBeenCalledTimes(1);

    uninstall();
    target.dispatchEvent(new Event("pagehide"));
    expect(flush).toHaveBeenCalledTimes(1);
  });

  test("writes lightweight UI autosave separately from the heavy workspace snapshot", () => {
    vi.useFakeTimers();
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn()
    };
    const uiSnapshot = buildAutosavedWorkspaceUiSnapshot({
      ...baseUi,
      resultMode: "displacement",
      stressExaggeration: 3.25,
      status: "Dragging deformation",
      logs: [{ message: "Dragging deformation", at: 1714000000000 }]
    }, "2026-04-24T13:05:00.000Z");

    const cancel = scheduleAutosavedUiSnapshotWrite(uiSnapshot, storage, 200);

    expect(storage.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(storage.setItem).toHaveBeenCalledWith(AUTOSAVE_UI_STORAGE_KEY, JSON.stringify(uiSnapshot));
    expect(storage.setItem).not.toHaveBeenCalledWith(AUTOSAVE_STORAGE_KEY, expect.any(String));

    cancel();
  });

  test("overlays the latest lightweight UI autosave onto an existing full autosave payload", () => {
    const heavySnapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      savedAt: "2026-04-24T13:00:00.000Z",
      results: { activeRunId: "run-1", completedRunId: "run-1", summary, fields },
      ui: {
        ...baseUi,
        activeStep: "results",
        viewMode: "results",
        resultMode: "stress",
        stressExaggeration: 1,
        status: "Results ready",
        logs: [{ message: "Results ready", at: 1714000000000 }]
      }
    });
    const uiSnapshot = buildAutosavedWorkspaceUiSnapshot({
      ...heavySnapshot.ui,
      resultMode: "acceleration",
      stressExaggeration: 4,
      status: "Fine tuning view",
      logs: [{ message: "Fine tuning view", at: 1714000000000 }]
    }, "2026-04-24T13:02:00.000Z");
    const storage = {
      getItem: vi.fn((key: string) => {
        if (key === AUTOSAVE_STORAGE_KEY) return JSON.stringify(heavySnapshot);
        if (key === AUTOSAVE_UI_STORAGE_KEY) return JSON.stringify(uiSnapshot);
        return null;
      }),
      setItem: vi.fn()
    };

    const restored = readAutosavedWorkspace(storage);

    expect(restored?.projectFile.results?.fields).toBeDefined();
    expect(restored?.projectFile.displayModel).toEqual(displayModel);
    expect(restored?.ui.resultMode).toBe("acceleration");
    expect(restored?.ui.stressExaggeration).toBe(4);
    expect(restored?.ui.status).toBe("Fine tuning view");
  });

  test("identifies a completed local run whose large results were shed from the autosave", () => {
    const workspace = buildAutosavedWorkspace({
      project,
      displayModel,
      results: { activeRunId: "run-local-1", completedRunId: "run-local-1", summary, fields },
      ui: { ...baseUi, activeRunId: "run-local-1", completedRunId: "run-local-1", runProgress: 100 }
    });
    const slimWorkspace = {
      ...workspace,
      projectFile: { ...workspace.projectFile, results: undefined }
    } satisfies AutosavedWorkspace;

    expect(localRunIdForResultsRestore(slimWorkspace)).toBe("run-local-1");
    expect(localRunIdForResultsRestore(workspace)).toBeNull();
  });
});

describe("bracket geometry migration on autosave restore", () => {
  function bracketProjectWith(geometry: unknown): Project {
    return {
      ...project,
      geometryFiles: [{
        id: "geom-bracket",
        projectId: project.id,
        filename: "bracket-demo.step",
        localPath: "samples/bracket-demo.step",
        artifactKey: "project-1/geometry/bracket-display.json",
        status: "ready",
        metadata: { source: "sample", sampleModel: "bracket", coreCloudGeometry: geometry }
      }],
      studies: [studyWithSetup]
    } as Project;
  }

  function storageWith(snapshot: AutosavedWorkspace) {
    return {
      getItem: vi.fn((key: string) => (key === AUTOSAVE_STORAGE_KEY ? JSON.stringify(snapshot) : null)),
      setItem: vi.fn()
    };
  }

  test("refreshes an outdated bracket descriptor on restore, clears the stale mesh, and reports it", () => {
    // A pre-fix autosave: the embedded descriptor still carries the full-width
    // 34 mm gusset (the wedge), and the study kept the mesh built from it.
    const staleGeometry = structuredClone(BRACKET_CORE_CLOUD_GEOMETRY);
    staleGeometry.descriptor.gusset.thickness = 34;
    const staleProject = bracketProjectWith(staleGeometry);
    const snapshot = buildAutosavedWorkspace({
      project: staleProject,
      displayModel: { ...displayModel, coreCloudGeometry: staleGeometry },
      savedAt: "2026-07-01T12:00:00.000Z",
      ui: { ...baseUi, undoStack: [staleProject], status: "Results ready", logs: [{ message: "Results ready", at: 1714000000000 }] }
    });

    const restored = readAutosavedWorkspace(storageWith(snapshot));

    expect(restored?.projectFile.project.geometryFiles[0]?.metadata.coreCloudGeometry).toEqual(BRACKET_CORE_CLOUD_GEOMETRY);
    expect(restored?.projectFile.displayModel.coreCloudGeometry).toEqual(BRACKET_CORE_CLOUD_GEOMETRY);
    // The wedge mesh is invalidated so the run flow re-meshes the corrected shape.
    expect(restored?.projectFile.project.studies[0]?.meshSettings).toEqual({ preset: "medium", status: "not_started" });
    // Undo history is refreshed too, so undo cannot resurrect the wedge.
    expect(restored?.ui.undoStack[0]?.geometryFiles[0]?.metadata.coreCloudGeometry).toEqual(BRACKET_CORE_CLOUD_GEOMETRY);
    expect(restored?.ui.undoStack[0]?.studies[0]?.meshSettings.status).toBe("not_started");
    // Honest, not silent: the migration is the restored status and newest log line.
    expect(restored?.ui.status).toBe(BRACKET_GEOMETRY_MIGRATION_NOTE);
    expect(restored?.ui.logs[0]?.message).toBe(BRACKET_GEOMETRY_MIGRATION_NOTE);
    expect(restored?.ui.logs[1]?.message).toBe("Results ready");
  });

  test("leaves an up-to-date bracket autosave untouched and note-free", () => {
    const currentProject = bracketProjectWith(structuredClone(BRACKET_CORE_CLOUD_GEOMETRY));
    const snapshot = buildAutosavedWorkspace({
      project: currentProject,
      displayModel: { ...displayModel, coreCloudGeometry: BRACKET_CORE_CLOUD_GEOMETRY },
      savedAt: "2026-07-09T12:00:00.000Z",
      ui: { ...baseUi, status: "Results ready" }
    });

    const restored = readAutosavedWorkspace(storageWith(snapshot));

    expect(restored?.ui.status).toBe("Results ready");
    expect(restored?.projectFile.project.studies[0]?.meshSettings).toEqual(studyWithSetup.meshSettings);
    expect(restored?.projectFile.displayModel.coreCloudGeometry).toEqual(BRACKET_CORE_CLOUD_GEOMETRY);
  });
});

describe("autosave quota fallback", () => {
  function quotaLimitedStorage(maxBytes: number) {
    const store = new Map<string, string>();
    return {
      store,
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > maxBytes) throw new DOMException("Quota exceeded", "QuotaExceededError");
        store.set(key, value);
      }
    };
  }

  function heavyProject(): Project {
    const artifacts = {
      actualCoreModel: { model: { nodes: { coordinates: Array.from({ length: 3000 }, (_v, i) => i * 0.001) } } },
      meshConnectivity: { connectedComponents: 1 },
      selectionMapping: [{ selection: "FS1", mode: "byFace" }]
    };
    const study = {
      ...studyWithSetup,
      meshSettings: {
        preset: "medium" as const,
        status: "complete" as const,
        meshRef: "mesh-1",
        summary: { nodes: 2150, elements: 1126, warnings: [], artifacts }
      }
    };
    return { ...project, studies: [study] } as Project;
  }

  test("sheds results and mesh artifacts when the full autosave exceeds quota", () => {
    const storage = quotaLimitedStorage(20_000);
    const snapshot = buildAutosavedWorkspace({
      project: heavyProject(),
      displayModel,
      savedAt: "2026-07-09T02:47:41.000Z",
      results: {
        activeRunId: "run-local-quota",
        completedRunId: "run-local-quota",
        summary,
        fields: [{ ...fields[0]!, values: Array.from({ length: 5000 }, () => 12) }]
      },
      ui: { ...baseUi, activeRunId: "run-local-quota", completedRunId: "run-local-quota", runProgress: 100 }
    });

    const outcome = writeAutosavedWorkspace(snapshot, storage);

    expect(outcome).toBe("slim");
    const stored = JSON.parse(storage.store.get(AUTOSAVE_STORAGE_KEY)!) as AutosavedWorkspace;
    expect(stored.projectFile.results).toBeUndefined();
    expect(localRunIdForResultsRestore(stored)).toBe("run-local-quota");
    const storedArtifacts = stored.projectFile.project.studies[0]!.meshSettings.summary?.artifacts as Record<string, unknown>;
    expect(storedArtifacts.actualCoreModel).toBeUndefined();
    // Regenerable heavyweights are gone; the setup and light artifacts survive.
    expect(storedArtifacts.meshConnectivity).toEqual({ connectedComponents: 1 });
    expect(storedArtifacts.selectionMapping).toEqual([{ selection: "FS1", mode: "byFace" }]);
    expect(stored.projectFile.project.studies[0]!.meshSettings.summary?.nodes).toBe(2150);
    expect(stored.projectFile.project.studies[0]!.constraints).toEqual(studyWithSetup.constraints);
  });

  test("reports failed when even the slim autosave cannot fit", () => {
    const storage = quotaLimitedStorage(10);
    const snapshot = buildAutosavedWorkspace({ project: heavyProject(), displayModel, ui: baseUi });

    expect(writeAutosavedWorkspace(snapshot, storage)).toBe("failed");
  });

  test("notifies degradation (not failure) through scheduleAutosavedWorkspaceWrite", () => {
    vi.useFakeTimers();
    const storage = quotaLimitedStorage(20_000);
    const onWriteFailed = vi.fn();
    const onWriteDegraded = vi.fn();
    const snapshot = buildAutosavedWorkspace({
      project: heavyProject(),
      displayModel,
      results: { activeRunId: "run-1", completedRunId: "run-1", summary, fields: [{ ...fields[0]!, values: Array.from({ length: 5000 }, () => 12) }] },
      ui: baseUi
    });

    const cancel = scheduleAutosavedWorkspaceWrite(snapshot, storage, 100, onWriteFailed, onWriteDegraded);
    vi.advanceTimersByTime(100);

    expect(onWriteDegraded).toHaveBeenCalledTimes(1);
    expect(onWriteFailed).not.toHaveBeenCalled();
    cancel();
  });

  test("undo/redo snapshots never carry heavy mesh artifacts", () => {
    const snapshot = buildAutosavedWorkspace({
      project,
      displayModel,
      ui: { ...baseUi, undoStack: [heavyProject()], redoStack: [] }
    });

    const undoArtifacts = snapshot.ui.undoStack[0]!.studies[0]!.meshSettings.summary?.artifacts as Record<string, unknown>;
    expect(undoArtifacts.actualCoreModel).toBeUndefined();
    expect(undoArtifacts.meshConnectivity).toEqual({ connectedComponents: 1 });
  });
});

describe("thermal workspace restore", () => {
  const thermalSummary = {
    analysisType: "steady_state_thermal" as const,
    minTemperature: 20, maxTemperature: 80, temperatureUnits: "°C" as const, maxHeatFlux: 1000, heatFluxUnits: "W/m^2",
    appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W" as const, energyBalanceRelativeError: 0,
    provenance: { kind: "opencae_core_fea" as const, solver: "opencae-core-steady-thermal", solverVersion: "1", meshSource: "actual_volume_mesh" as const, resultSource: "computed" as const, units: "m-N-s-Pa" as const }
  };
  const thermalFields = [{ id: "t", runId: "run-1", type: "temperature" as const, location: "node" as const, values: [20, 80], min: 20, max: 80, units: "°C" }];

  test("keeps the draft heat load and the heat-flux view across a reload", () => {
    // Regression: both values were missing from the restore lists, so a reload
    // silently went back to a 500 N force and the stress view.
    for (const [draftLoadType, resultMode] of [["heat_flux", "heat_flux"], ["heat_generation", "temperature"]] as const) {
      const payload = JSON.stringify(buildAutosavedWorkspace({ project, displayModel, ui: { ...baseUi, draftLoadType, resultMode } as WorkspaceUiSnapshot }));
      expect(parseAutosavedWorkspacePayload(payload)?.ui).toMatchObject({ draftLoadType, resultMode });
    }
  });

  test("does not restore a stand-in type as the draft load", () => {
    const payload = JSON.stringify(buildAutosavedWorkspace({ project, displayModel, ui: { ...baseUi, draftLoadType: "unsupported" } as WorkspaceUiSnapshot }));
    expect(parseAutosavedWorkspacePayload(payload)?.ui.draftLoadType).toBe("force");
  });

  test("does not invent a load case for a thermal result", () => {
    // Regression: only modal results were excluded, so a thermal result came
    // back with a "Default" structural load case it never had.
    const bundle = parseResultBundle({ activeRunId: "run-1", completedRunId: "run-1", summary: thermalSummary, fields: thermalFields }, { provenance: "keep" });
    expect(bundle?.summary).toMatchObject({ analysisType: "steady_state_thermal" });
    expect(bundle?.variants).toBeUndefined();
    expect(bundle?.variantRefs).toBeUndefined();
    expect(bundle?.activeVariantId).toBeUndefined();
    expect(bundle?.fields[0]?.variantId).toBeUndefined();
  });
});
