import { describe, expect, it } from "vitest";
import {
  ConstraintSchema,
  LoadSchema,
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

/** What a version that knows convection and buckling could have written. */
const convection = {
  id: "convection",
  type: "convection",
  selectionRef: "selection-face",
  parameters: { label: "L2", coefficient: 25, ambient: 20 },
  status: "complete",
  schedule: [{ time: 0, factor: 1 }]
};
const bucklingStudy = {
  ...staticStudy,
  id: "study-buckling",
  name: "Buckling",
  type: "linear_buckling",
  loads: [...staticStudy.loads, convection],
  solverSettings: { modeCount: 3, shift: 0.5 },
  bucklingOptions: { shift: 1, nested: { a: [1, 2] } }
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
    const parsed = parse(project([withUnknownBoundaries, bucklingStudy, { ...staticStudy, id: "study-plain" }]));
    expect(parsed.success, parsed.error?.message).toBe(true);
    const [mixed, buckling, plain] = parsed.data!.studies;
    expect(mixed!.type).toBe("static_stress");
    expect(mixed!.constraints[1]).toMatchObject({ id: "spring", type: "unsupported", unsupportedType: "bolt_spring", parameters: { k: 1 } });
    expect(mixed!.loads[1]).toMatchObject({ id: "convection", type: "unsupported", unsupportedType: "convection", selectionRef: "selection-face" });
    expect(buckling).toMatchObject({ id: "study-buckling", name: "Buckling", type: "unsupported", unsupportedType: "linear_buckling" });
    expect(buckling!.loads.map((load) => load.type)).toEqual(["force", "unsupported"]);
    expect(plain!.type).toBe("static_stress");
  });

  it("restores the original entries for a version that knows the types, after any number of saves", () => {
    const once = JSON.parse(JSON.stringify(ProjectSchema.parse(project([bucklingStudy]))));
    const twice = JSON.parse(JSON.stringify(ProjectSchema.parse(once)));
    expect(twice).toEqual(once);

    const restore = carryUnsupportedEntry(["linear_buckling", "convection"], {}, () => ({}));
    const restored = restore(twice.studies[0]) as typeof bucklingStudy;
    expect({ ...restored, loads: restored.loads.map(restore) }).toEqual({
      ...bucklingStudy,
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
