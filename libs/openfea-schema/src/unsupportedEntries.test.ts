import { describe, expect, it } from "vitest";
import {
  ConstraintSchema,
  LoadSchema,
  projectForStorage,
  ProjectSchema,
  safeParseLocalProject,
  StudySchema
} from "./index";
import { carryUnsupportedEntry } from "./unsupportedEntries";

const face = {
  id: "selection-face",
  name: "Face",
  entityType: "face",
  geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-1", label: "Face" }],
  fingerprint: "face"
};

const staticStudy = {
  id: "study-static",
  projectId: "project",
  name: "Static",
  type: "static_stress",
  geometryScope: [],
  materialAssignments: [],
  namedSelections: [face],
  contacts: [],
  constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-face", parameters: {}, status: "complete" }],
  loads: [{ id: "force", type: "force", selectionRef: "selection-face", parameters: { value: 1, direction: [0, 0, -1] }, status: "complete" }],
  loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["force"] }],
  loadCombinations: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
};

/** What a newer version could have written. */
const convection = {
  id: "convection",
  type: "convection",
  selectionRef: "selection-face",
  parameters: { label: "L2", coefficient: 25, ambient: 20 },
  status: "complete",
  schedule: [{ time: 0, factor: 1 }]
};
const futureStudy = {
  ...staticStudy,
  id: "study-fatigue",
  name: "Fatigue",
  type: "fatigue_v9",
  loads: [...staticStudy.loads, convection],
  solverSettings: { modeCount: 3, shift: 0.5 },
  fatigueOptions: { shift: 1, nested: { a: [1, 2] } }
};

function project(studies: unknown[]) {
  return {
    id: "project",
    name: "Project",
    schemaVersion: "0.1.0",
    unitSystem: "SI",
    geometryFiles: [],
    studies,
    createdAt: "2026-05-02T00:00:00.000Z",
    updatedAt: "2026-05-02T00:00:00.000Z"
  };
}

describe("an elastic support that waits for its stiffness", () => {
  const spring = (parameters: Record<string, unknown>) => ({ id: "spring", type: "elastic_support", selectionRef: "selection-face", parameters: { label: "ES 1", ...parameters }, status: "complete" });
  const withSpring = (parameters: Record<string, unknown>) => ProjectSchema.parse(project([{ ...staticStudy, constraints: [...staticStudy.constraints, spring(parameters)] }]));
  const saved = (value: unknown) => JSON.parse(JSON.stringify(value));

  it.each([{}, { normalStiffness: 5e7 }, { tangentialStiffness: 0 }])("with %j opens again as it was", (parameters) => {
    const open = withSpring(parameters);
    expect(ProjectSchema.parse(saved(projectForStorage(open)))).toEqual(open);
  });

  it("is stored under a type that a version demanding both numbers carries along, through a save there", () => {
    const stored = saved(projectForStorage(withSpring({}))).studies[0].constraints[1];
    expect(stored).toEqual({ ...spring({}), type: "elastic_support_without_stiffness" });
    const { type, ...rest } = stored;
    expect(ConstraintSchema.parse({ ...rest, type: "unsupported", unsupportedType: type })).toEqual(spring({}));
  });

  it("does not change a project whose supports have their numbers", () => {
    const whole = withSpring({ normalStiffness: 5e7, tangentialStiffness: 0 });
    expect(projectForStorage(whole)).toBe(whole);
  });
});

describe("entries written by a newer version", () => {
  it.each([
    ["ProjectSchema", (value: unknown) => ProjectSchema.safeParse(value)],
    ["safeParseLocalProject", (value: unknown) => safeParseLocalProject(value)]
  ])("%s opens the project and keeps the unknown entries inert", (_name, parse) => {
    const withUnknownBoundaries = {
      ...staticStudy,
      constraints: [...staticStudy.constraints, { id: "spring", type: "bolt_spring", selectionRef: "selection-face", parameters: { k: 1 }, status: "complete" }],
      loads: [...staticStudy.loads, convection],
      loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["force", "convection"] }]
    };
    const parsed = parse(project([withUnknownBoundaries, futureStudy, { ...staticStudy, id: "study-plain" }]));
    expect(parsed.success, parsed.error?.message).toBe(true);
    const [mixed, future, plain] = parsed.data!.studies;
    expect(mixed!.type).toBe("static_stress");
    expect(mixed!.constraints[1]).toMatchObject({ id: "spring", type: "unsupported", unsupportedType: "bolt_spring", parameters: { k: 1 } });
    expect(mixed!.loads[1]).toMatchObject({ id: "convection", type: "unsupported", unsupportedType: "convection", selectionRef: "selection-face" });
    expect(future).toMatchObject({ id: "study-fatigue", name: "Fatigue", type: "unsupported", unsupportedType: "fatigue_v9" });
    expect(future!.loads.map((load) => load.type)).toEqual(["force", "unsupported"]);
    expect(plain!.type).toBe("static_stress");
  });

  it("restores the original entries for a version that knows the types, after any number of saves", () => {
    const once = JSON.parse(JSON.stringify(ProjectSchema.parse(project([futureStudy]))));
    const twice = JSON.parse(JSON.stringify(ProjectSchema.parse(once)));
    expect(twice).toEqual(once);

    const restore = carryUnsupportedEntry(["fatigue_v9", "convection"], {}, () => ({}));
    const restored = restore(twice.studies[0]) as typeof futureStudy;
    expect({ ...restored, loads: restored.loads.map(restore) }).toEqual({
      ...futureStudy,
      loads: [staticStudy.loads[0], convection].map(restore)
    });
    expect(restored.loads.map(restore)[1]).toEqual(convection);
  });

  it("opens an unknown study whose own fields this version cannot read", () => {
    const future = { id: "study-future", type: "acoustic", name: "Acoustic", loads: "none", constraints: [{ id: "a", type: "fixed", selectionRef: 4 }], mesh: { order: 3 } };
    const parsed = ProjectSchema.parse(project([future]));
    expect(parsed.studies[0]).toMatchObject({ type: "unsupported", unsupportedType: "acoustic", name: "Acoustic", loads: [], constraints: [] });
    expect(carryUnsupportedEntry(["acoustic"], {}, () => ({}))(parsed.studies[0])).toMatchObject(future);
  });

  it("gives a newer version back what it wrote inside the fields this version reads", () => {
    const future = {
      ...futureStudy,
      materialAssignments: [{ id: "steel", materialId: "mat-steel", selectionRef: "body", status: "complete", surfaceFinish: "ground" }],
      contacts: [{ id: "joint", type: "contact", source: "a", target: "b", kinematics: "small_sliding", status: "ready", gapConductance: 5 }],
      constraints: [{ ...staticStudy.constraints[0], frame: { axis: "cylindrical" } }],
      loads: [{ ...staticStudy.loads[0], table: [[0, 1]] }, convection],
      loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["force", "convection"], cycleCount: 5000 }],
      meshSettings: { preset: "fine", status: "complete", boundaryLayers: { count: 3 } }
    };
    const saved = JSON.parse(JSON.stringify(ProjectSchema.parse(project([JSON.parse(JSON.stringify(ProjectSchema.parse(project([future])).studies[0]))]))));
    // The fields stay in place, so an edit made here is not undone by a second copy.
    expect(saved.studies[0]).toMatchObject({ loadCases: future.loadCases, meshSettings: future.meshSettings });
    expect(saved.studies[0].unsupportedFields).toEqual({ fatigueOptions: future.fatigueOptions });
    const restore = carryUnsupportedEntry(["fatigue_v9", "convection", "force"], {}, () => ({}));
    const restored = restore(saved.studies[0]) as typeof future;
    expect({ ...restored, loads: restored.loads.map(restore) }).toEqual(future);
  });

  it("carries a field whose value this version would drop or change", () => {
    const future = { ...futureStudy, solverSettings: { backend: "remote_v9" }, meshSettings: { preset: "fine", status: "complete", localSizing: [{ id: "a", edgeId: "edge-1", sizeMm: 1 }] } };
    const parsed = StudySchema.parse(future);
    expect(parsed).toMatchObject({ meshSettings: { preset: "medium", status: "not_started" }, unsupportedFields: { meshSettings: future.meshSettings, solverSettings: future.solverSettings } });
    expect(carryUnsupportedEntry(["fatigue_v9"], {}, () => ({}))(JSON.parse(JSON.stringify(parsed)))).toMatchObject({ meshSettings: future.meshSettings, solverSettings: future.solverSettings });
  });

  it("still rejects a malformed entry of a known type, saved directly or as unsupported", () => {
    expect(StudySchema.safeParse({ ...staticStudy, solverSettings: 4 }).success).toBe(false);
    expect(StudySchema.safeParse({ ...staticStudy, type: "unsupported", unsupportedType: "static_stress", loads: 4 }).success).toBe(false);
    expect(LoadSchema.safeParse({ ...staticStudy.loads[0], selectionRef: 4 }).success).toBe(false);
    expect(ConstraintSchema.safeParse({ id: "x", type: 7, selectionRef: "f", parameters: {}, status: "complete" }).success).toBe(false);
    expect(ConstraintSchema.safeParse({ id: "x", type: "", selectionRef: "f", parameters: {}, status: "complete" }).success).toBe(false);
    expect(LoadSchema.safeParse({ type: "convection", selectionRef: "f" }).success).toBe(false);
  });

  it("does not let a carried key reach the prototype", () => {
    const hostile = JSON.parse('{"id":"x","type":"later","selectionRef":"f","parameters":{},"status":"complete","__proto__":{"polluted":true},"constructor":{"a":1}}');
    const parsed = LoadSchema.parse(hostile);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((parsed as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });
});
