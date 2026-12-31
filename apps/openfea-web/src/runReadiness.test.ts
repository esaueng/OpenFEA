import { describe, expect, test } from "vitest";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { geometryProblems, studyDiagnostics, studyHasGeneratedMesh } from "./runReadiness";

const readyStaticStudy: Study = {
  id: "study-1",
  projectId: "project-1",
  name: "Static",
  type: "static_stress",
  geometryScope: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Fixture body" }],
  materialAssignments: [{ id: "assign-1", materialId: "mat-steel", selectionRef: "selection-body", status: "complete" }],
  namedSelections: [
    { id: "selection-face", name: "Top face", entityType: "face", geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-top", label: "Top face" }], fingerprint: "face-top" },
    { id: "selection-fixed", name: "Base face", entityType: "face", geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-base", label: "Base face" }], fingerprint: "face-base" }
  ],
  contacts: [],
  constraints: [{ id: "support-1", type: "fixed", selectionRef: "selection-fixed", parameters: {}, status: "complete" }],
  loads: [{
    id: "load-1",
    type: "force",
    selectionRef: "selection-face",
    parameters: { value: 500, units: "N", direction: [0, -1, 0] },
    status: "complete"
  }],
  meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [], source: "core_solver" } },
  solverSettings: {},
  validation: [],
  runs: []
};

describe("a mesh that is really there", () => {
  test("is not a seeded or estimated summary with no mesher counts", () => {
    // Regression: the Bracket Demo opens with status "complete" and a seeded summary
    // (Nodes/Elements read "--"), and the checklist ticked "Mesh generated".
    for (const meshSettings of [
      { preset: "medium", status: "complete", summary: { nodes: 42381, elements: 26944, warnings: [] } },
      { preset: "medium", status: "complete", summary: { nodes: 42381, elements: 26944, warnings: [], source: "preset_estimate" } },
      { preset: "medium", status: "complete" },
      { preset: "medium", status: "not_started" }
    ] as Study["meshSettings"][]) {
      expect(studyHasGeneratedMesh({ meshSettings })).toBe(false);
      // The run builds the mesh it needs, so this blocks nothing.
      expect(studyDiagnostics({ ...readyStaticStudy, meshSettings })).toEqual([]);
    }
  });

  test("comes from the mesher, or is a stored volume mesh", () => {
    expect(studyHasGeneratedMesh(readyStaticStudy)).toBe(true);
    for (const source of ["wasm_gmsh", "wasm_openfea"] as const) {
      expect(studyHasGeneratedMesh({ meshSettings: { preset: "medium", status: "complete", summary: { nodes: 1, elements: 1, warnings: [], source } } })).toBe(true);
    }
    expect(studyHasGeneratedMesh({ meshSettings: { preset: "medium", status: "complete", summary: { nodes: 1, elements: 1, warnings: [], artifacts: { actualCoreModel: { model: {} } } } } as Study["meshSettings"] })).toBe(true);
    expect(studyHasGeneratedMesh({ meshSettings: { preset: "medium", status: "not_started", summary: { nodes: 1, elements: 1, warnings: [], source: "core_solver" } } })).toBe(false);
  });
});

test("each gap says what is missing, where it is closed and for which load", () => {
  const [load] = readyStaticStudy.loads;
  const { value: _value, ...parameters } = load!.parameters;
  expect(studyDiagnostics({ ...readyStaticStudy, materialAssignments: [], loads: [{ ...load!, parameters }] } as Study)).toMatchObject([
    { step: "material", missing: "material" },
    { step: "loads", missing: "size", entryId: load!.id, message: "Load L1 has no force yet." }
  ]);
});

describe("geometry that cannot be meshed", () => {
  const unmeshed = { ...readyStaticStudy, meshSettings: { preset: "medium", status: "not_started" } } as Study;
  const step = (status: string, message?: string) => ({ geometryFiles: [{ metadata: { source: "local-upload", stepGeometry: { status, message } } }] }) as unknown as Project;
  const preview = { visualMesh: { format: "stl" } } as unknown as DisplayModel;
  const part = {} as DisplayModel;

  test("says why", () => {
    expect(geometryProblems(step("invalid", "The file has 3 open edges."), part, unmeshed)).toEqual(["The file has 3 open edges."]);
    expect(geometryProblems(step("solid"), preview, unmeshed)).toEqual([expect.stringContaining("Upload a STEP file to mesh and run.")]);
  });

  test("is neither a sound solid nor a part that has a mesh", () => {
    expect(geometryProblems(step("solid"), part, unmeshed)).toEqual([]);
    const meshed = { ...unmeshed, meshSettings: { preset: "medium", status: "complete", summary: { artifacts: { actualCoreModel: {} } } } } as unknown as Study;
    expect(geometryProblems(step("invalid"), preview, meshed)).toEqual([]);
  });
});
