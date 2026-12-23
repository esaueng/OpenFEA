import { describe, expect, it } from "vitest";
import { CONSTRAINT_TYPES, DynamicSolverSettingsSchema, LOAD_TYPES, ModalSolverSettingsSchema, STUDY_ANALYSIS_TYPES, StudySchema, type Study } from "@openfea/schema";
import { UNIT_KINDS } from "@openfea/units";
import {
  boundaryDefinition,
  CONSTRAINT_DEFINITIONS,
  createConstraint,
  createLoad,
  createStudy,
  LOAD_DEFINITIONS,
  MATERIAL_PROPERTIES,
  missingQuantity,
  RESULT_FIELDS,
  STUDY_TYPES,
  validateStudy,
  type BoundaryDefinition
} from "./index";

const selections: Study["namedSelections"] = [
  { id: "face-a", name: "Face A", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "a", label: "A" }], fingerprint: "a" },
  { id: "face-b", name: "Face B", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "b", label: "B" }], fingerprint: "b" },
  { id: "body", name: "Body", entityType: "body", geometryRefs: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }], fingerprint: "body" }
];

function readyStudy(type: (typeof STUDY_ANALYSIS_TYPES)[number]): Study {
  return {
    ...createStudy(type, { id: "study", projectId: "project", namedSelections: selections }),
    materialAssignments: [{ id: "assign", materialId: "mat-aluminum-6061", selectionRef: "body", status: "complete" }],
    meshSettings: { preset: "medium", status: "complete" }
  } as Study;
}

const thermal = (temperatures: number[], loads: Study["loads"] = []): Study => ({
  ...readyStudy("steady_state_thermal"),
  constraints: temperatures.map((value, index) => createConstraint("prescribed_temperature", { id: `t${index}`, selectionRef: index ? "face-b" : "face-a", parameters: { value } })),
  loads
}) as Study;

const ids = (study: Study) => validateStudy(study).map((item) => item.id);

describe("support and load registries", () => {
  it("offer each type through at least one study, and none that a study cannot accept", () => {
    const definitions = STUDY_ANALYSIS_TYPES.map((type) => STUDY_TYPES[type]);
    for (const type of CONSTRAINT_TYPES) expect(definitions.some((definition) => (definition.constraintTypes as readonly string[]).includes(type)), type).toBe(true);
    for (const type of LOAD_TYPES) expect(definitions.some((definition) => (definition.loadTypes as readonly string[]).includes(type)), type).toBe(true);
    for (const definition of definitions) {
      for (const type of definition.constraintTypes) expect(CONSTRAINT_DEFINITIONS[type].physics).toBe(definition.physics);
      for (const type of definition.loadTypes) expect(LOAD_DEFINITIONS[type].physics).toBe(definition.physics);
      for (const property of definition.requiredMaterialProperties) expect(MATERIAL_PROPERTIES[property]).toBeDefined();
      for (const field of definition.resultFields) expect(RESULT_FIELDS[field]).toBeDefined();
    }
  });

  it("gives every number a unit kind and every parameter rule a message", () => {
    for (const definition of [...Object.values(CONSTRAINT_DEFINITIONS), ...Object.values(LOAD_DEFINITIONS)]) {
      for (const quantity of definition.quantities) {
        expect(UNIT_KINDS[quantity.kind]).toBeDefined();
        expect(definition.problems[quantity.key], `${definition.label} ${quantity.key}`).toBeDefined();
      }
    }
  });

  it("gives every support type its own label prefix", () => {
    const prefixes = Object.values(CONSTRAINT_DEFINITIONS).map((definition) => definition.labelPrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(CONSTRAINT_DEFINITIONS.prescribed_temperature.labelPrefix).toBe("T");
  });

  it("never guesses a size: a new entry has only the values that are right without asking", () => {
    const given = (definition: BoundaryDefinition) => definition.quantities.filter(({ defaultValue }) => defaultValue !== undefined).map(({ key, defaultValue }) => [key, defaultValue]);
    const all = [...Object.entries(CONSTRAINT_DEFINITIONS), ...Object.entries(LOAD_DEFINITIONS)].map(([type, definition]) => [type, given(definition)] as const);
    expect(all.filter(([, values]) => values.length)).toEqual([
      ["prescribed_displacement", [["value", 0]]],
      ["convection", [["ambientTemperature", 20]]],
      ["temperature", [["referenceTemperature", 20]]]
    ]);
  });

  it("names the missing size once, and leaves it out of every description", () => {
    for (const type of STUDY_ANALYSIS_TYPES) {
      const { constraintTypes, loadTypes } = STUDY_TYPES[type];
      const entries = [
        ...constraintTypes.map((constraintType) => createConstraint(constraintType, { id: "entry", selectionRef: "face-a", label: "E1" })),
        ...loadTypes.map((loadType) => createLoad(loadType, { id: "entry", selectionRef: LOAD_DEFINITIONS[loadType].selection === "body" ? "body" : "face-a", label: "E1", parameters: { remotePoint: [0, 0, 1], secondarySelectionRef: "face-b" } }))
      ].filter((entry) => missingQuantity(entry));
      for (const entry of entries) {
        const isLoad = entry.type in LOAD_DEFINITIONS;
        const problems = validateStudy({ ...readyStudy(type), constraints: isLoad ? [] : [entry], loads: isLoad ? [entry] : [], loadCases: undefined } as unknown as Study);
        const about = problems.filter(({ entryId }) => entryId === "entry");
        expect(about.map(({ missing }) => missing), `${type} ${entry.type}`).toEqual(["size"]);
        // What a missing size would lead to is not a second problem.
        expect(problems.map(({ id }) => id).filter((id) => /thermal-load|elastic/.test(id)), `${type} ${entry.type}`).toEqual([]);
        const text = boundaryDefinition(entry.type).describe(entry, { unitSystem: "SI", formatNumber: String });
        expect(text, entry.type).toContain("--");
        expect(text, entry.type).not.toMatch(/NaN|undefined/);
      }
    }
  });

  it("describes entries in the project's units", () => {
    const context = (unitSystem: "SI" | "US") => ({ unitSystem, formatNumber: (value: number) => String(Number(value.toPrecision(4))) });
    const boundary = createConstraint("prescribed_temperature", { id: "t", selectionRef: "face-a", parameters: { value: 100 } });
    expect(CONSTRAINT_DEFINITIONS.prescribed_temperature.describe(boundary, context("SI"))).toBe("Fixed temperature (100\u00a0°C)");
    expect(CONSTRAINT_DEFINITIONS.prescribed_temperature.describe(boundary, context("US"))).toBe("Fixed temperature (212\u00a0°F)");
    const flux = createLoad("heat_flux", { id: "q", selectionRef: "face-a", parameters: { value: 10_000 } });
    expect(LOAD_DEFINITIONS.heat_flux.describe(flux, context("SI"))).toBe("Heat flux 10000\u00a0W/m²");
    expect(LOAD_DEFINITIONS.heat_flux.describe(flux, context("US"))).toBe("Heat flux 3170\u00a0BTU/(h·ft²)");
  });
});

describe("study defaults", () => {
  it("match the schema's own defaults, so a new study reads back unchanged", () => {
    expect(STUDY_TYPES.dynamic_structural.defaultSettings()).toEqual(DynamicSolverSettingsSchema.parse({}));
    expect(STUDY_TYPES.modal_analysis.defaultSettings()).toEqual(ModalSolverSettingsSchema.parse({}));
    for (const type of STUDY_ANALYSIS_TYPES) {
      const study = createStudy(type, { id: "s", projectId: "p" });
      expect(StudySchema.parse(JSON.parse(JSON.stringify(study)))).toEqual(study);
    }
  });
});

describe("validateStudy by study type", () => {
  it("never validates an unknown type as a static study", () => {
    // Regression: the dispatch fell through to the static rules, so a study of
    // a type this version cannot solve came back ready to run.
    const ready = {
      ...readyStudy("static_stress"),
      constraints: [createConstraint("fixed", { id: "fs", selectionRef: "face-a" })],
      loads: [createLoad("force", { id: "l", selectionRef: "face-b", parameters: { value: 500 } })],
      loadCases: undefined
    } as unknown as Study;
    expect(validateStudy(ready)).toEqual([]);
    expect(ids({ ...ready, type: "fatigue_v9" } as unknown as Study)).toEqual(["validation-unsupported-study"]);
    expect(ids({ ...ready, type: "constructor" } as unknown as Study)).toEqual(["validation-unsupported-study"]);
    const parsed = StudySchema.parse({ ...ready, type: "fatigue_v9" });
    expect(validateStudy(parsed)[0]!.message).toContain("fatigue_v9");
  });

  it("blocks only the study that holds an unknown support or load", () => {
    const study = {
      ...readyStudy("static_stress"),
      constraints: [createConstraint("fixed", { id: "fs", selectionRef: "face-a" })],
      loads: [createLoad("force", { id: "l", selectionRef: "face-b", parameters: { value: 500 } })],
      loadCases: undefined
    } as unknown as Study;
    const withUnknown = StudySchema.parse({
      ...study,
      loads: [...study.loads, { id: "conv", type: "convection", selectionRef: "face-b", parameters: { label: "L2" }, status: "complete" }]
    });
    expect(ids(withUnknown)).toEqual(["validation-load-unsupported-conv"]);
    expect(validateStudy(withUnknown)[0]!.message).toContain("Load L2");
    expect(ids(study)).toEqual([]);
    const withUnknownSupport = StudySchema.parse({ ...study, constraints: [...study.constraints, { id: "k", type: "bushing", selectionRef: "face-a", parameters: {}, status: "complete" }] });
    expect(ids(withUnknownSupport)).toEqual(["validation-support-unsupported-k"]);
  });

  it("refuses a support or load that belongs to another physics", () => {
    const study = readyStudy("static_stress");
    expect(ids({
      ...study,
      constraints: [createConstraint("fixed", { id: "fs", selectionRef: "face-a" }), createConstraint("prescribed_temperature", { id: "t", selectionRef: "face-b" })],
      loads: [createLoad("heat_flux", { id: "q", selectionRef: "face-b" })],
      loadCases: undefined
    } as unknown as Study)).toEqual(["validation-support-type-t", "validation-load-type-q"]);
    expect(ids({ ...thermal([20, 80]), constraints: [...thermal([20, 80]).constraints, createConstraint("fixed", { id: "fs", selectionRef: "face-a" })] })).toEqual(["validation-support-type-fs"]);
  });

  it("solves heat flow between two fixed temperatures without a heat load", () => {
    expect(validateStudy(thermal([20, 80]))).toEqual([]);
    // One temperature, or two equal ones, moves no heat.
    expect(ids(thermal([20]))).toEqual(["validation-thermal-load"]);
    expect(ids(thermal([20, 20]))).toEqual(["validation-thermal-load"]);
    expect(validateStudy(thermal([20], [createLoad("heat_flux", { id: "q", selectionRef: "face-b", parameters: { value: 10_000 } })]))).toEqual([]);
  });

  it("rejects a boundary temperature below absolute zero", () => {
    expect(ids(thermal([20, -273.15]))).toEqual([]);
    expect(ids(thermal([20, -300]))).toEqual(["validation-support-value-t1"]);
  });

  it("asks for a material property the study needs", () => {
    const custom = {
      id: "3f8a2f0e-7a65-4a9b-9f54-0d3f8c1f7f11", name: "Shop alloy", category: "metal" as const, youngsModulus: 7e10, poissonRatio: 0.3, density: 2700, yieldStrength: 2e8,
      verification: "user_supplied_unverified" as const
    };
    const study = { ...thermal([20, 80]), materialAssignments: [{ id: "assign", materialId: custom.id, selectionRef: "body", status: "complete" as const }] } as Study;
    const [diagnostic] = validateStudy(study, [custom]);
    expect(diagnostic).toMatchObject({ id: "validation-material-property-assign-thermalConductivity" });
    expect(diagnostic!.message).toBe("Shop alloy has no thermal conductivity, which a thermal study needs. Add it to the material or choose another.");
    expect(validateStudy(study, [{ ...custom, thermalConductivity: 150 }])).toEqual([]);
  });

  it("reports a support whose face is gone", () => {
    const study = thermal([20, 80]);
    expect(ids({ ...study, constraints: [study.constraints[0]!, { ...study.constraints[1]!, selectionRef: "deleted" }] })).toEqual(["validation-support-selection-t1"]);
  });
});
