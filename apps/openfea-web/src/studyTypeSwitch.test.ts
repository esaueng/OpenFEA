import { describe, expect, test } from "vitest";
import { StudySchema, type Study } from "@openfea/schema";
import { createStudy } from "@openfea/study-core";
import { studyTypeSwitch, studyTypeSwitchConsequence } from "./studyTypeSwitch";

const constraint = { id: "c1" } as never;
const load = { id: "l1" } as never;

describe("studyTypeSwitchConsequence", () => {
  test("structural to thermal names the supports and loads it clears", () => {
    expect(studyTypeSwitchConsequence({ type: "static_stress", constraints: [constraint, constraint], loads: [load] }, "steady_state_thermal"))
      .toEqual({ supports: 2, loads: 1, message: "Switching to Thermal clears 2 supports and 1 load." });
  });

  test("thermal to structural uses the thermal study's own words", () => {
    expect(studyTypeSwitchConsequence({ type: "steady_state_thermal", constraints: [constraint], loads: [] }, "static_stress")?.message)
      .toBe("Switching to Static clears 1 fixed temperature.");
  });

  test("switches among structural types lose nothing, so there is no warning", () => {
    const study = { type: "static_stress" as const, constraints: [constraint], loads: [load] };
    expect(studyTypeSwitchConsequence(study, "dynamic_structural")).toBeNull();
    expect(studyTypeSwitchConsequence(study, "modal_analysis")).toBeNull();
    expect(studyTypeSwitchConsequence(study, "static_stress")).toBeNull();
  });

  test("an empty setup has nothing to warn about", () => {
    expect(studyTypeSwitchConsequence({ type: "static_stress", constraints: [], loads: [] }, "steady_state_thermal")).toBeNull();
  });
});

describe("studyTypeSwitch", () => {
  const study = (type: Parameters<typeof createStudy>[0], patch: Partial<Study> = {}) => ({ ...createStudy(type, { id: "study-1", projectId: "project-1" }), ...patch }) as Study;

  test("every switch gives a study the schema accepts, with the target's default settings", () => {
    const types = ["static_stress", "dynamic_structural", "modal_analysis", "steady_state_thermal"] as const;
    for (const from of types) {
      for (const target of types.filter((type) => type !== from)) {
        const source = study(from);
        const switched = StudySchema.parse({ ...source, ...studyTypeSwitch(source, target).patch });
        expect(switched.type).toBe(target);
        expect(switched.name).toBe(study(target).name);
        expect(switched.solverSettings).toMatchObject(study(target).solverSettings);
      }
    }
  });

  test("keeps the backend, the simulation level and a name the user chose", () => {
    const source = study("static_stress", { name: "Bracket at full load", solverSettings: { backend: "opencae_core_local", fidelity: "detailed" } } as Partial<Study>);
    const { patch } = studyTypeSwitch(source, "modal_analysis");
    expect(patch).not.toHaveProperty("name");
    expect(patch.solverSettings).toMatchObject({ backend: "opencae_core_local", fidelity: "detailed", modeCount: 6 });
  });

  test("an unsupported study is only replaced after a warning, and leaves nothing of itself behind", () => {
    const source = StudySchema.parse({ id: "study-1", projectId: "project-1", name: "Buckling", type: "linear_buckling_v9", modes: 4 });
    expect(studyTypeSwitchConsequence(source, "static_stress")?.message).toContain("this version cannot read");
    const switched = JSON.parse(JSON.stringify({ ...source, ...studyTypeSwitch(source, "static_stress").patch }));
    expect(switched).not.toHaveProperty("unsupportedType");
    expect(switched).not.toHaveProperty("unsupportedFields");
    expect(StudySchema.parse(switched).type).toBe("static_stress");
  });
});
