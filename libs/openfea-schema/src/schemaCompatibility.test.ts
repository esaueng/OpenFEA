import { describe, expect, test } from "vitest";
import { ConstraintSchema, DynamicSolverSettingsSchema, HarmonicSolverSettingsSchema, LoadSchema, MeshConvergenceRungSchema, RunHistoryRecordSchema, SolveRecordSchema, StressRegionsSchema, StructuralResultSummarySchema, StudyGoalSchema, StudySchema, ThermalResultSummarySchema } from "./index";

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

describe("what the other studies ask", () => {
  const study = (type: string) => ({
    id: "study-1", projectId: "project-1", name: "Study", type, geometryScope: [], materialAssignments: [], namedSelections: [],
    contacts: [], constraints: [], loads: [], meshSettings: { preset: "medium", status: "not_started" }, solverSettings: {}, validation: [], runs: []
  });

  test.each([
    ["linear_buckling", { minLoadFactor: 3 }],
    ["modal_analysis", { minFrequencyHz: 50, clearBandHz: [0, 55] }],
    ["harmonic_response", { maxDisplacementMm: 1 }],
    ["dynamic_structural", { safetyFactor: 2, maxDisplacementMm: 12 }],
    ["static_stress", { maxPlasticStrain: 0.02 }],
    ["steady_state_thermal", { maxTemperatureC: 80, minTemperatureC: -40 }]
  ])("%s keeps its goal, and has none where a file has none", (type, goal) => {
    expect(StudySchema.parse({ ...study(type), goal })).toMatchObject({ goal });
    expect(StudySchema.parse(study(type))).not.toHaveProperty("goal");
  });

  test.each([
    ["linear_buckling", { minLoadFactor: 0 }],
    ["modal_analysis", { clearBandHz: [55, 45] }],
    ["modal_analysis", { clearBandHz: [45] }],
    ["harmonic_response", { maxDisplacementMm: null }],
    ["dynamic_structural", "nonsense"],
    ["steady_state_thermal", { maxTemperatureC: -300 }]
  ])("an unreadable goal of %s reads as absent instead of losing the study", (type, goal) => {
    expect((StudySchema.parse({ ...study(type), goal }) as { goal?: unknown }).goal).toBeUndefined();
  });

  test("an unreadable part of a goal costs only itself", () => {
    const readGoal = (goal: unknown) => (StudySchema.parse({ ...study("static_stress"), goal }) as { goal?: unknown }).goal;
    expect(readGoal({ safetyFactor: 5, maxDisplacementMm: "x", later: 1 })).toEqual({ safetyFactor: 5 });
    expect(readGoal({})).toEqual({});
    // A goal with nothing left asks for something this version cannot read, which is not the same as asking for nothing.
    expect(readGoal({ safetyFactor: "x" })).toBeUndefined();
    expect(StudyGoalSchema.safeParse({ safetyFactor: 5, maxDisplacementMm: "x" }).success).toBe(false);
    expect(StudyGoalSchema.safeParse({ clearBandHz: [50, 50] }).success).toBe(false);
  });

  test("damping counts as measured only where the file says so", () => {
    for (const schema of [DynamicSolverSettingsSchema, HarmonicSolverSettingsSchema]) {
      expect(schema.parse({ dampingMeasured: true })).toMatchObject({ dampingMeasured: true, dampingRatio: 0.02 });
      expect(schema.parse({ dampingMeasured: "yes" }).dampingMeasured).toBeUndefined();
      expect(schema.parse({})).not.toHaveProperty("dampingMeasured");
    }
  });
});

test("a run record keeps what another mesh is compared by, and an unreadable part costs only itself", () => {
  const older = { version: 1, runId: "run-1", studyId: "study-1", finishedAt: "2026-09-01T10:00:00.000Z", mesh: { nodes: 10, elements: 4 }, figures: [{ id: "frequency", value: 81.5, units: "Hz" }], setup: [], setupDigest: "12:ab" };
  expect(RunHistoryRecordSchema.parse(older)).toEqual(older);
  const record = { ...older, mesh: { ...older.mesh, elementType: "Tet10", flaggedElements: 1 }, frequenciesHz: [81.5, 120], setupFingerprint: "9:cd" };
  expect(RunHistoryRecordSchema.parse(record)).toEqual(record);
  expect(RunHistoryRecordSchema.parse({ ...record, mesh: { ...older.mesh, elementType: "Hex8", flaggedElements: -1 }, frequenciesHz: ["low"], setupFingerprint: 7 })).toEqual(older);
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

test("a result keeps the heat through the air and the load profile of its run, and an unreadable one reads as absent", () => {
  const heat = {
    analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 80, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m^2",
    appliedHeat: 0, generatedHeat: 0, reactionHeat: 0, heatRateUnits: "W", energyBalanceRelativeError: 0
  };
  const convectedHeat = { gained: 3, lost: 3, share: 1 };
  expect(ThermalResultSummarySchema.parse({ ...heat, convectedHeat }).convectedHeat).toEqual(convectedHeat);
  expect(ThermalResultSummarySchema.parse(heat)).not.toHaveProperty("convectedHeat");
  expect(ThermalResultSummarySchema.parse({ ...heat, convectedHeat: { ...convectedHeat, lost: -3 } }).convectedHeat).toBeUndefined();
  const moving = {
    maxStress: 1, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm", safetyFactor: 2, reactionForce: 0, reactionForceUnits: "N",
    transient: { analysisType: "dynamic_structural", integrationMethod: "newmark_average_acceleration", startTime: 0, endTime: 1, timeStep: 0.1, outputInterval: 0.1, frameCount: 11, peakDisplacementTimeSeconds: 0.5, peakDisplacement: 1 }
  };
  const read = (loadProfile: unknown) => StructuralResultSummarySchema.parse({ ...moving, transient: { ...moving.transient, loadProfile } }).transient!.loadProfile;
  expect(read("step")).toBe("step");
  expect(read(3)).toBeUndefined();
  expect(StructuralResultSummarySchema.parse(moving).transient).not.toHaveProperty("loadProfile");
});

test("what a run says of every step is kept, and an unreadable part costs only itself", () => {
  const older = {
    maxStress: 1, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm", safetyFactor: 2, reactionForce: 0, reactionForceUnits: "N", diagnostics: [],
    transient: { analysisType: "dynamic_structural", integrationMethod: "newmark_average_acceleration", startTime: 0, endTime: 1, timeStep: 0.1, outputInterval: 0.1, frameCount: 11, peakDisplacementTimeSeconds: 0.5, peakDisplacement: 1 },
    nonlinear: {
      loadSteps: 2, loadFraction: 1,
      contacts: [{ source: "a", target: "b", force: [3, 0, 40], areaInContact: 5, totalArea: 6, maximumPressure: 7, maximumGap: 0 }],
      plasticity: { maxPlasticStrain: 0.01, yieldedElements: 3, elementCount: 90 }
    }
  };
  expect(StructuralResultSummarySchema.parse(older)).toEqual(older);
  const changed = (transient: object, nonlinear: object, contact: object, plasticity: object) => ({
    ...older,
    transient: { ...older.transient, ...transient },
    nonlinear: { ...older.nonlinear, ...nonlinear, contacts: [{ ...older.nonlinear.contacts[0]!, ...contact }], plasticity: { ...older.nonlinear.plasticity, ...plasticity } }
  });
  const newer = changed(
    { peakStressTimeSeconds: 0.4, peakReactionForce: 12, peakReactionTimeSeconds: 0.3 },
    { loadStepHistory: [{ loadFraction: 0.5, maxDisplacement: 0.4 }, { loadFraction: 1, maxDisplacement: 1, maxPlasticStrain: 0.01 }] },
    { normalForce: [0, 0, 40], frictionForce: [3, 0, 0] },
    { maxPlasticStrainAt: { elementIndex: 4, pointMm: [1, 2, 3] } }
  );
  expect(StructuralResultSummarySchema.parse(newer)).toEqual(newer);
  const unreadable = changed({ peakStressTimeSeconds: "late", peakReactionForce: -1 }, { loadStepHistory: [{ loadFraction: 0 }] }, { normalForce: [1], frictionForce: "none" }, { maxPlasticStrainAt: { elementIndex: -1 } });
  expect(StructuralResultSummarySchema.parse(unreadable)).toEqual(older);
  const solve = { version: 1, mesh: { elementType: "Tet10", nodes: 10, elements: 1, totalDofs: 30, freeDofs: 12 }, equations: {} };
  expect(SolveRecordSchema.parse({ ...solve, largestStrainRegion: "held_edge" })).toEqual({ ...solve, largestStrainRegion: "held_edge" });
  expect(SolveRecordSchema.parse({ ...solve, largestStrainRegion: "middle" })).toEqual(solve);
});
