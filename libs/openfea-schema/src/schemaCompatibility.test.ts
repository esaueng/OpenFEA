import { describe, expect, test } from "vitest";
import { ConstraintSchema, DynamicSolverSettingsSchema, LoadSchema, MeshConvergenceRungSchema, SolveRecordSchema, StressRegionsSchema, StudySchema } from "./index";

test("boundary schemas preserve arbitrary parameter records and strip unknown envelope fields", () => {
  const parameters = { value: 500, units: "N", direction: [0, 0, -1], enabled: false, metadata: { source: "user", optional: null } };
  const boundary = { id: "boundary-1", selectionRef: "face-1", parameters, status: "ready" };
  for (const [schema, type] of [[LoadSchema, "force"], [ConstraintSchema, "fixed"]] as const) {
    expect(schema.parse({ ...boundary, type, unknownEnvelopeField: "discard" })).toEqual({ ...boundary, type });
    for (const invalid of [null, 1, "force", []]) {
      expect(schema.safeParse({ ...boundary, type, parameters: invalid }).success).toBe(false);
    }
  }
});

test("dynamic solver defaults retain the saved-project format and omitted optional fields", () => {
  expect(DynamicSolverSettingsSchema.parse({})).toEqual({
    startTime: 0,
    endTime: 0.1,
    timeStep: 0.005,
    outputInterval: 0.005,
    dampingRatio: 0.02,
    integrationMethod: "newmark_average_acceleration",
    loadProfile: "ramp"
  });
});

describe("what a static study asks of the part", () => {
  const study = {
    id: "study-1", projectId: "project-1", name: "Static Stress", type: "static_stress", geometryScope: [], materialAssignments: [], namedSelections: [],
    contacts: [], constraints: [], loads: [], meshSettings: { preset: "medium", status: "not_started" }, solverSettings: {}, validation: [], runs: []
  };
  const goal = { safetyFactor: 3, maxDisplacementMm: 0.1 };
  const acceptedPoint = { point: "corner", reason: "The casting has a fillet there", setupFingerprint: "120:1a2b3c4d" };

  test("goal, accepted point and distances are kept, and absent where a file has none", () => {
    const judgedFromMm = { corner: 8, held_edge: 0 };
    expect(StudySchema.parse({ ...study, goal, acceptedPoint, judgedFromMm })).toMatchObject({ goal, acceptedPoint, judgedFromMm });
    expect(StudySchema.parse({ ...study, acceptedPoint: { ...acceptedPoint, judgedFromMm: 8 } })).toMatchObject({ acceptedPoint: { judgedFromMm: 8 } });
    expect(StudySchema.parse({ ...study, goal: {} })).toMatchObject({ goal: {} });
    const older = StudySchema.parse(study);
    expect(older).not.toHaveProperty("goal");
    expect(older).not.toHaveProperty("acceptedPoint");
    expect(older).not.toHaveProperty("judgedFromMm");
  });

  test.each([
    ["a safety factor of zero", { goal: { safetyFactor: 0 } }],
    ["a limit that is no number", { goal: { maxDisplacementMm: "0.1" } }],
    ["a point without a reason", { acceptedPoint: { ...acceptedPoint, reason: " " } }],
    ["a point that does not exist", { acceptedPoint: { ...acceptedPoint, point: "rest" } }],
    ["a distance below zero", { judgedFromMm: { corner: -1 } }]
  ])("%s reads as absent instead of losing the study", (_name, fields) => {
    const read = StudySchema.parse({ ...study, ...fields }) as Record<string, unknown>;
    expect(read.goal).toBeUndefined();
    expect(read.acceptedPoint).toBeUndefined();
    expect(read.judgedFromMm).toBeUndefined();
  });
});

test("the stress regions of a solve and of a checked mesh are kept, and an unreadable one costs only itself", () => {
  const regions = { corner: { stress: 62.6, safetyFactor: 4.4, pointMm: [1, 2, 3], bandMm: 4, meshTooCoarse: true }, rest: { stress: 29, pointMm: [9, 2, 3] } };
  expect(StressRegionsSchema.parse(regions)).toEqual(regions);
  const curve = { usualMm: 4, meshMm: 2, steps: [{ fromMm: 0, stress: 62.6, pointMm: [1, 2, 3] }, { fromMm: 4, stress: 29, safetyFactor: 9.5, pointMm: [9, 2, 3] }] };
  const curved = { ...regions, corner: { ...regions.corner, curve } };
  expect(StressRegionsSchema.parse(curved)).toEqual(curved);
  expect(StressRegionsSchema.parse({ ...regions, corner: { ...regions.corner, curve: { ...curve, steps: [] } } })).toEqual(regions);
  const rung = { requestedPreset: "fine", status: "failed", skipReason: "no mesh" };
  expect(MeshConvergenceRungSchema.parse({ ...rung, regions })).toEqual({ ...rung, regions });
  expect(MeshConvergenceRungSchema.parse({ ...rung, regions: { rest: { stress: -1 } } }).regions).toBeUndefined();
  const solve = { version: 1, mesh: { elementType: "Tet10", nodes: 10, elements: 1, totalDofs: 30, freeDofs: 12 }, equations: {} };
  expect(SolveRecordSchema.parse({ ...solve, stress: { elementPeak: 62.6, regions } }).stress).toEqual({ elementPeak: 62.6, regions });
  expect(SolveRecordSchema.parse({ ...solve, stress: { elementPeak: 62.6, regions: { rest: { stress: -1 } } } }).stress!.elementPeak).toBe(62.6);
});
