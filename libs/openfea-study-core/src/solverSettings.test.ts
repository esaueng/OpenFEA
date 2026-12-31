import { describe, expect, it } from "vitest";
import { STUDY_ANALYSIS_TYPES, StudySchema, type Study, type SupportedStudyType } from "@openfea/schema";
import { createConstraint, createLoad, createStudy, isNonlinearStudy, loadProfileLabel, outputIntervalFor, SOLVER_SETTINGS, solverSettingsDefinition, storedFrames, studySolver, STUDY_TYPES, validateStudy, type NumberLimits, type NumberSetting, type NumberSettingKey } from "./index";

const faces: Study["namedSelections"] = ["a", "b"].map((id) => ({
  id: `face-${id}`,
  name: `Face ${id.toUpperCase()}`,
  entityType: "face",
  geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label: id }],
  fingerprint: id
}));

/** A study of `type` that is ready to run, with some settings changed. */
function readyStudy(type: SupportedStudyType, solverSettings: Record<string, unknown> = {}, changes: Partial<Study> = {}): Study {
  const definition = STUDY_TYPES[type];
  const study = createStudy(type, { id: "study", projectId: "project", namedSelections: faces });
  return {
    ...study,
    materialAssignments: [{ id: "assign", materialId: "mat-aluminum-6061", selectionRef: "face-a", status: "complete" }],
    constraints: [createConstraint(definition.constraintTypes[0]!, { id: "support", selectionRef: "face-a", parameters: definition.physics === "thermal" ? { value: 20 } : {} })],
    loads: definition.loadTypes.length ? [createLoad(definition.loadTypes[0]!, { id: "load", selectionRef: "face-b", parameters: { value: 500 } })] : [],
    loadCases: undefined,
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: { ...study.solverSettings, ...solverSettings },
    ...changes
  } as Study;
}

const numberSettings = (study: Study) => solverSettingsDefinition(study).settings.filter((setting): setting is NumberSetting<Study> => setting.kind === "number");
const limitsOf = (study: Study, key: NumberSettingKey): NumberLimits => numberSettings(study).find((setting) => setting.key === key)!.limits(study);
const inside = ({ lower, upper }: NumberLimits, value: number) =>
  (!lower || (lower.exclusive ? value > lower.value : value >= lower.value)) && (!upper || (upper.exclusive ? value < upper.value : value <= upper.value));

const openContact: Study["contacts"] = [{ id: "contact", type: "contact", source: "face-a", target: "face-b", kinematics: "small_sliding", separation: true, status: "ready" }];

describe("solver settings", () => {
  it("say what every analysis answers", () => {
    for (const type of STUDY_ANALYSIS_TYPES) expect(SOLVER_SETTINGS[type].purpose, type).toMatch(/^Find|^Follow/);
  });

  it("accept the default of every setting", () => {
    for (const type of STUDY_ANALYSIS_TYPES) {
      const study = readyStudy(type);
      expect(validateStudy(study), type).toEqual([]);
      for (const { key, limits, automatic } of numberSettings(study)) {
        const value = (study.solverSettings as Record<string, unknown>)[key] ?? automatic?.(study);
        expect(inside(limits(study), value as number), `${type} ${key}`).toBe(true);
      }
    }
  });

  // A field that takes a value the study schema or the validator refuses would
  // lose the edit or block the run with a message about a value just accepted.
  it("offer only limits that a study can hold and run with", () => {
    for (const type of STUDY_ANALYSIS_TYPES) {
      const study = readyStudy(type);
      for (const { key, limits } of numberSettings(study)) {
        const { lower, upper } = limits(study);
        for (const limit of [lower, upper]) {
          if (!limit) continue;
          const nudge = limit === lower ? 1e-6 : -1e-6;
          const changed = readyStudy(type, { [key]: limit.exclusive ? limit.value + nudge : limit.value });
          // Output is stored no more often than the solver steps; the app raises the interval with the step.
          if (key === "timeStep") Object.assign(changed.solverSettings, { outputInterval: outputIntervalFor(limit.value, undefined) });
          expect(StudySchema.safeParse(changed).success, `${type} ${key} ${limit.value}`).toBe(true);
          expect(validateStudy(changed), `${type} ${key} ${limit.value}`).toEqual([]);
        }
      }
    }
  });

  it("keep the lowest frequency below the highest", () => {
    const study = readyStudy("harmonic_response", { minimumFrequency: 100, maximumFrequency: 400 });
    expect(inside(limitsOf(study, "minimumFrequency"), 400)).toBe(false);
    expect(inside(limitsOf(study, "maximumFrequency"), 100)).toBe(false);
    expect(inside(limitsOf(study, "maximumFrequency"), 101)).toBe(true);
    expect(inside(limitsOf(study, "dampingRatio"), 0)).toBe(false);
    expect(inside(limitsOf(study, "dampingRatio"), 1)).toBe(false);
  });

  it("keep a run over time within what the browser solves", () => {
    const run = (settings: Record<string, number>) => readyStudy("dynamic_structural", settings);
    expect(limitsOf(run({}), "endTime").upper).toEqual({ value: 10 });
    expect(limitsOf(run({ timeStep: 0.0001 }), "endTime").upper).toEqual({ value: 2, because: "A run can take at most 20,000 time steps." });
    expect(limitsOf(run({ endTime: 10 }), "timeStep").lower).toEqual({ value: 0.0005, because: "A run can take at most 20,000 time steps." });
    expect(limitsOf(run({ timeStep: 0.02 }), "outputInterval").lower?.value).toBe(0.02);
    // 0.1 + 0.2 is not 0.3 in floating point, and 0.3 must still be accepted.
    expect(limitsOf(run({ startTime: 0.1, timeStep: 0.2, endTime: 1 }), "endTime").lower?.value).toBe(0.3);
  });

  it("let small stiff parts take steps of microseconds", () => {
    const run = readyStudy("dynamic_structural", { endTime: 0.002, timeStep: 1.2e-5, outputInterval: 1.2e-5 });
    expect(limitsOf(run, "timeStep").lower).toEqual({ value: 1e-6 });
    expect(limitsOf(run, "outputInterval").lower?.value).toBe(1.2e-5);
    const press = (key: NumberSettingKey) => {
      const { step } = numberSettings(run).find((setting) => setting.key === key)!;
      return typeof step === "function" ? step(run) : step;
    };
    expect(press("timeStep")).toBe(1e-6);
    expect(press("outputInterval")).toBe(1.2e-5);
  });

  it("count the frames a run over time stores", () => {
    const frames = (startTime: number, endTime: number, timeStep: number, outputInterval: number) =>
      storedFrames({ ...readyStudy("dynamic_structural").solverSettings, startTime, endTime, timeStep, outputInterval } as Parameters<typeof storedFrames>[0]);
    expect(frames(0, 0.1, 0.001, 0.005)).toEqual({ count: 21, interval: 0.005, hasShortLastInterval: false });
    expect(frames(0, 0.1, 0.02, 0.005)).toEqual({ count: 6, interval: 0.02, hasShortLastInterval: false });
    expect(frames(0, 0.012, 0.001, 0.005)).toEqual({ count: 4, interval: 0.005, hasShortLastInterval: true });
    // 0.3 / 0.1 is a little less than 3 in floating point.
    expect(frames(0, 0.3, 0.1, 0.1)).toEqual({ count: 4, interval: 0.1, hasShortLastInterval: false });
  });

  it("offer load steps only where the answer depends on them", () => {
    const loadSteps = numberSettings(readyStudy("static_stress")).find(({ key }) => key === "loadSteps")!;
    const linear = readyStudy("static_stress");
    const yielding = readyStudy("static_stress", { yielding: true });
    const contact = readyStudy("static_stress", {}, { contacts: openContact });
    expect([linear, yielding, contact].map((study) => loadSteps.applies!(study))).toEqual([false, true, true]);
    expect([yielding, contact].map((study) => loadSteps.automatic!(study))).toEqual([10, 1]);
  });

  it("call only a static study with yielding or opening contact nonlinear", () => {
    expect(isNonlinearStudy(readyStudy("static_stress"))).toBe(false);
    expect(isNonlinearStudy(readyStudy("static_stress", { yielding: true }))).toBe(true);
    expect(isNonlinearStudy(readyStudy("static_stress", {}, { contacts: openContact }))).toBe(true);
    expect(isNonlinearStudy(readyStudy("static_stress", {}, { contacts: openContact.map((contact) => ({ ...contact, separation: false })) }))).toBe(false);
    expect(isNonlinearStudy(readyStudy("modal_analysis", {}, { contacts: openContact }))).toBe(false);
  });
});

describe("what the mesh of a study has to leave memory for", () => {
  it("is multigrid for linear static and heat studies, and a factorization for the others", () => {
    const solvers = Object.fromEntries(STUDY_ANALYSIS_TYPES.map((type) => [type, studySolver(readyStudy(type))]));
    expect(solvers).toEqual({
      static_stress: "multigrid",
      steady_state_thermal: "multigrid",
      modal_analysis: "factorization",
      dynamic_structural: "factorization",
      harmonic_response: "factorization",
      linear_buckling: "factorization"
    });
    expect(studySolver(readyStudy("static_stress", { yielding: true }))).toBe("factorization");
    expect(studySolver(readyStudy("static_stress", {}, { contacts: openContact }))).toBe("factorization");
  });

  it("is a factorization where bodies of a stress study have different materials", () => {
    const bodies = (...materials: string[]) => ({ materialAssignments: materials.map((materialId, index) => ({ id: `assign-${index}`, materialId, bodyId: `step-object-${index + 1}`, selectionRef: "face-a", status: "complete" })) }) as Partial<Study>;
    const mixed = bodies("mat-steel", "mat-pla");
    expect(studySolver(readyStudy("static_stress", {}, bodies("mat-steel", "mat-steel")))).toBe("multigrid");
    expect(studySolver(readyStudy("static_stress", {}, mixed))).toBe("factorization");
    expect(studySolver(readyStudy("steady_state_thermal", {}, mixed))).toBe("multigrid");
  });
});

describe("load profile names", () => {
  it("are the same for a setting and for the profile a solve recorded", () => {
    expect(loadProfileLabel("half_sine")).toBe(loadProfileLabel("sinusoidal"));
    expect(loadProfileLabel("quasiStatic")).toBe("Quasi-static ramp");
    expect(loadProfileLabel("from_a_newer_version")).toBe("from_a_newer_version");
  });
});

describe("nonlinear studies that cannot run", () => {
  it("names the faces of an opening contact and sends the user to where contacts are edited", () => {
    expect(validateStudy(readyStudy("static_stress", {}, { contacts: openContact }))).toEqual([]);
    for (const type of ["modal_analysis", "linear_buckling", "harmonic_response", "dynamic_structural"] as const) {
      const [problem, ...others] = validateStudy(readyStudy(type, {}, { contacts: openContact }));
      expect(others).toEqual([]);
      expect(problem).toMatchObject({ step: "connections", id: "validation-contact-separation-contact" });
      expect(problem!.message).toContain("The contact between Face A and Face B may open");
    }
  });

  it("refuses yielding on a mesh of linear elements before the solver does", () => {
    const mesh = (elementOrder: number) => ({ meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [], density: { elementOrder } } } }) as Partial<Study>;
    expect(validateStudy(readyStudy("static_stress", { yielding: true }, mesh(1))).map(({ id, step }) => [id, step])).toEqual([["validation-yielding-linear-elements", "run"]]);
    expect(validateStudy(readyStudy("static_stress", { yielding: true }, mesh(2)))).toEqual([]);
    expect(validateStudy(readyStudy("static_stress", {}, mesh(1)))).toEqual([]);
  });
});
