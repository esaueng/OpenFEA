// A new analysis, support, load or result type is one registry entry. These tests
// walk the registries, so an entry that misses a piece fails here by name.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { STUDY_ANALYSIS_TYPES, type Constraint, type DisplayModel, type Load, type Project, type Study, type SupportedConstraintType, type SupportedLoadType, type SupportedStudyType } from "@openfea/schema";
import { boundaryDefinition, createConstraint, createLoad, createStudy, CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, MATERIAL_PROPERTIES, missingMaterialProperties, parameterProblems, RESULT_FIELDS, STUDY_TYPES, validateStudy, type BoundaryDefinition, type DescribeContext } from "@openfea/study-core";
import { starterMaterials } from "@openfea/materials";
import { displayUnit, UNIT_KINDS, type UnitKind } from "@openfea/units";
import { sampleAnalysisOptionFor } from "./components/sampleAnalysisOptions";
import { quantityFromText, quantityText } from "./components/panels/QuantityField";
import { openLocalProjectPayload } from "./localProjectFactory";
import { buildLocalProjectFile } from "./projectFile";
import { loadTable, supportTable } from "./report/reportModelSections";
import { studyDiagnostics } from "./runReadiness";
import { createWorkspaceSelectors } from "./state/derived";
import { gapsOf } from "./state/gaps";
import { openDocument } from "./state/projectDocument";
import { runInputsSignature } from "./state/runInputs";
import { deriveStudyForType } from "./state/studyCommands";
import { loadMarkersFor } from "./state/viewerMarkers";
import { initialWorkspaceState } from "./state/workspaceState";
import { newSupport } from "./supportEntries";
import type { UnitSystem } from "./unitDisplay";

const face = (id: string): Study["namedSelections"][number] => ({
  id: `selection-${id}`,
  name: `Face ${id}`,
  entityType: "face",
  geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: id, label: `Face ${id}` }],
  fingerprint: id
});
const body: Study["namedSelections"][number] = {
  id: "selection-body",
  name: "Body",
  entityType: "body",
  geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
  fingerprint: "body"
};
const displayModel: DisplayModel = {
  id: "display-contract",
  name: "Block",
  bodyCount: 1,
  faces: ["a", "b"].map((id, index) => ({ id, label: `Face ${id}`, color: "#888888", center: [index, 0, 0], normal: [index ? 1 : -1, 0, 0], stressValue: 0 }))
};

/** What each control of a load's form adds to its parameters. */
const LOAD_CONTROL_PARAMETERS: Record<BoundaryDefinition["controls"][number], Record<string, unknown>> = {
  held_components: {},
  displacement_component: {},
  direction: {},
  payload_object: {},
  remote_point: { remotePoint: [0, 0, 100] },
  opposing_face: { secondarySelectionRef: "selection-a" },
  temperature_source: {}
};

/** The examples of the empty fields, as if they had been typed. */
function typedParameters({ quantities }: BoundaryDefinition, unitSystem: UnitSystem = "SI"): Record<string, number> {
  return Object.fromEntries(quantities.map(({ key, kind, example }) => [key, quantityFromText(example[unitSystem], kind, unitSystem)]));
}

function supportOf(type: SupportedConstraintType) {
  return newSupport([], { type, ...typedParameters(CONSTRAINT_DEFINITIONS[type]) }, "selection-a").constraint;
}

function loadOf(type: SupportedLoadType, id = `load-${type}`) {
  const definition = LOAD_DEFINITIONS[type];
  return createLoad(type, {
    id,
    selectionRef: definition.selection === "body" ? body.id : "selection-b",
    label: "L1",
    parameters: Object.assign(typedParameters(definition), ...definition.controls.map((control) => LOAD_CONTROL_PARAMETERS[control]))
  });
}

/** A new study with the first support and load its type offers, as a user would set it up. */
function readyStudy(type: SupportedStudyType, support?: SupportedConstraintType, load?: SupportedLoadType): Study {
  const definition = STUDY_TYPES[type];
  const loadType = load ?? definition.loadTypes[0];
  const loads = definition.usesLoads && loadType ? [loadOf(loadType)] : [];
  const material = starterMaterials.find((candidate) => !missingMaterialProperties(candidate, definition.requiredMaterialProperties).length);
  return {
    ...createStudy(type, { id: "study-1", projectId: "project-1", namedSelections: [face("a"), face("b"), body] }),
    materialAssignments: [{ id: "assign-1", materialId: material!.id, selectionRef: body.id, parameters: {}, status: "complete" }],
    constraints: [supportOf(support ?? definition.constraintTypes[0]!)],
    loads,
    ...(definition.usesLoadCases ? { loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map((entry) => entry.id) }] } : {}),
    meshSettings: { preset: "medium", status: "complete" }
  } as Study;
}

function projectOf(study: Study): Project {
  return {
    id: "project-1",
    name: "Contract",
    schemaVersion: "0.4.0",
    unitSystem: "SI",
    geometryFiles: [],
    studies: [study],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
}

function reopened(study: Study): Study {
  const file = JSON.parse(JSON.stringify(buildLocalProjectFile(projectOf(study), displayModel)));
  return openLocalProjectPayload(file).project.studies[0]!;
}

const gapsFor = (study: Study) => gapsOf({ study, displayModel, diagnostics: studyDiagnostics(study) });

/** The study with one number of its first support or load not typed yet. */
function withoutNumber(study: Study, kind: "constraints" | "loads", key: string): Study {
  const [{ parameters: { [key]: _missing, ...parameters }, ...entry }] = study[kind] as [Constraint | Load];
  return { ...study, [kind]: [{ ...entry, parameters }] } as Study;
}

const isText = (text: string) => text.trim().length > 0 && !/undefined|NaN|_/.test(text);
const expectText = (texts: Record<string, string>) => {
  for (const [name, text] of Object.entries(texts)) expect(isText(text), `${name}: "${text}"`).toBe(true);
};

describe.each(STUDY_ANALYSIS_TYPES)("study type %s", (type) => {
  const definition = STUDY_TYPES[type];

  test("a study set up with its first support and load is ready to run", () => {
    const study = readyStudy(type);
    expect(validateStudy(study)).toEqual([]);
    expect(gapsFor(study)).toEqual([]);
  });

  test("an empty study is not ready, and is asked for in the place of every problem", () => {
    const empty = createStudy(type, { id: "study-1", projectId: "project-1" });
    const steps = new Set(validateStudy(empty).map((problem) => problem.step));
    expect(steps).toContain("material");
    for (const step of steps) expect(definition.steps).toContain(step);
    const gaps = gapsFor(empty);
    expect(new Set(gaps.map(({ step }) => step))).toEqual(steps);
    for (const { id, task, question, detail } of gaps) expectText({ [`${id} task`]: task, [`${id} question`]: question, [`${id} detail`]: detail });
  });

  test("comes back unchanged from a project file, with every support and load it takes", () => {
    const base = readyStudy(type);
    const loads = definition.usesLoads ? definition.loadTypes.map((loadType) => loadOf(loadType)) : [];
    const study = {
      ...base,
      constraints: definition.constraintTypes.map(supportOf),
      loads,
      ...(definition.usesLoadCases ? { loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map((load) => load.id) }] } : {})
    } as Study;
    expect(reopened(study)).toEqual(study);
    expect(validateStudy(reopened(study))).toEqual([]);
  });

  test("each support and load it offers can carry the study alone", () => {
    for (const support of definition.constraintTypes) expect(validateStudy(readyStudy(type, support)), support).toEqual([]);
    for (const load of definition.loadTypes) expect(validateStudy(readyStudy(type, undefined, load)), load).toEqual([]);
  });

  test("a number that is not typed yet is missing everywhere, and never something else", () => {
    const entries = [
      ...definition.constraintTypes.map((support) => ["constraints", support, readyStudy(type, support)] as const),
      ...definition.loadTypes.map((load) => ["loads", load, readyStudy(type, undefined, load)] as const)
    ];
    for (const [kind, entryType, ready] of entries) {
      for (const { key, label } of boundaryDefinition(entryType).quantities.filter(({ defaultValue }) => defaultValue === undefined)) {
        const what = `${entryType} ${key}`;
        const study = withoutNumber(ready, kind, key);
        const project = projectOf(study);
        const [{ id }] = study[kind] as [Constraint | Load];
        expect(validateStudy(study), what).toEqual([expect.objectContaining({ entryId: id, missing: "size" })]);
        expect(gapsFor(study), what).toMatchObject([{ missing: "size", task: expect.stringMatching(new RegExp(`^Type the ${label.toLowerCase()} of `)), entry: { id } }]);
        expect(reopened(study), what).toEqual(study);
        expect(runInputsSignature(project, study), what).not.toBe(runInputsSignature(project, ready));
        const rows = createWorkspaceSelectors().outline(initialWorkspaceState({ document: openDocument(project, displayModel) }));
        expect(rows.find(({ target }) => "entryId" in target && target.entryId === id), what).toMatchObject({ detail: `Type the ${label.toLowerCase()}`, status: "todo" });
        const copy = deriveStudyForType(study, type, { id: "study-2", name: "Copy" });
        expect(copy[kind].map(({ parameters }) => parameters), what).toEqual(study[kind].map(({ parameters }) => parameters));
        for (const unitSystem of ["SI", "US"] as const) {
          if (kind === "loads") expect(loadMarkersFor(study, displayModel, unitSystem, undefined).map(({ value }) => value).filter((value) => value !== undefined), what).toEqual([]);
          const { rows: [cells] } = kind === "loads" ? loadTable(project, study, displayModel, unitSystem) : supportTable(study, displayModel, unitSystem);
          expect(cells!.join(" | "), what).not.toMatch(/undefined|NaN|null/);
          expect(cells!.join(" | "), what).toMatch(/not (given|set|typed)|–|-/i);
        }
      }
    }
  });

  test("one can be made from any other study", () => {
    for (const from of STUDY_ANALYSIS_TYPES.filter((candidate) => candidate !== type)) {
      const source = readyStudy(from);
      const switched = reopened(deriveStudyForType(source, type, { id: "study-1", name: "Derived" }));
      expect(switched.type).toBe(type);
      // What is carried over, the new type accepts; it may still need a load or a support.
      expect(validateStudy(switched).filter((problem) => /-(type|unsupported)-/.test(problem.id)), from).toEqual([]);
    }
  });

  test("has a complete set of labels, steps, properties and results", () => {
    expectText({ label: definition.label, fullLabel: definition.fullLabel, description: definition.description, studyPhrase: definition.studyPhrase });
    const { askSupport, askLoad, ...terms } = definition.terms;
    for (const texts of [terms, askSupport, askLoad]) expectText({ ...texts });
    expectText({ solver: definition.solver!.label, method: definition.solver!.method.replaceAll("_", " ") });
    const { name, question } = sampleAnalysisOptionFor(type);
    expectText({ name, question });
    expect(name).toContain(definition.label);
    expect(definition.steps.includes("loads")).toBe(definition.usesLoads);
    expect(definition.loadTypes.length > 0).toBe(definition.usesLoads);
    expect(definition.constraintTypes.length).toBeGreaterThan(0);
    expect(definition.resultFields.length).toBeGreaterThan(0);
    for (const field of definition.resultFields) expectText({ [field]: RESULT_FIELDS[field].label });
    for (const property of definition.requiredMaterialProperties) expectText({ [property]: MATERIAL_PROPERTIES[property].label });
  });
});

test("study types are told apart by every name they are shown with", () => {
  for (const key of ["label", "fullLabel", "description"] as const) {
    const names = STUDY_ANALYSIS_TYPES.map((type) => STUDY_TYPES[type][key]);
    expect(new Set(names).size, key).toBe(names.length);
  }
});

describe.each([
  ...Object.entries(CONSTRAINT_DEFINITIONS).map(([type, definition]) => ["support", type, definition] as const),
  ...Object.entries(LOAD_DEFINITIONS).map(([type, definition]) => ["load", type, definition] as const)
])("%s type %s", (_group, type, definition) => {
  test("reads completely in both unit systems", () => {
    expectText({ label: definition.label, noun: definition.noun, help: definition.help, prefix: definition.labelPrefix });
    for (const unitSystem of ["SI", "US"] as const) {
      const parameters = { ...definition.defaultParameters(), ...typedParameters(definition, unitSystem), ...Object.assign({}, ...definition.controls.map((control) => LOAD_CONTROL_PARAMETERS[control])) };
      expect(parameterProblems(definition, parameters)).toEqual([]);
      const context: DescribeContext = { unitSystem, formatNumber: String };
      expectText({ describe: definition.describe({ type, parameters }, context) });
      for (const quantity of definition.quantities) {
        // A bare number is only ever a true ratio.
        expect(displayUnit(quantity.kind, unitSystem).symbol !== "" || quantity.kind === "ratio", quantity.label).toBe(true);
      }
    }
  });
});

test("every kind of quantity survives being shown and typed back in either unit system", () => {
  for (const kind of Object.keys(UNIT_KINDS) as UnitKind[]) {
    for (const unitSystem of ["SI", "US"] as const) {
      const stored = 1234.5 * displayUnit(kind, unitSystem).storedPerUnit;
      expect(Math.abs(quantityFromText(quantityText(stored, kind, unitSystem), kind, unitSystem) / stored - 1), `${kind} ${unitSystem}`).toBeLessThan(1e-5);
    }
  }
});

test("a study, support and load from a newer version reopen inert and block only their own study", () => {
  const known = readyStudy("static_stress");
  const newer = { ...known, id: "study-2", type: "crash_v9", solverSettings: { velocity: 12 }, impact: { angle: 30 } } as unknown as Study;
  const mixed = { ...known, id: "study-3", constraints: [...known.constraints, { ...createConstraint("fixed", { id: "s9", selectionRef: "selection-b" }), type: "bushing_v9" }] } as unknown as Study;
  const project = {
    id: "project-1", name: "Newer", schemaVersion: "0.4.0", unitSystem: "SI", geometryFiles: [], studies: [known, newer, mixed],
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z"
  } as Project;
  const open = (source: Project) => openLocalProjectPayload(JSON.parse(JSON.stringify(buildLocalProjectFile(source, displayModel, "2026-01-02T00:00:00.000Z")))).project;
  const first = open(project);
  const again = open(first);
  expect(again).toEqual(first);
  expect(first.studies.map((study) => validateStudy(study).length)).toEqual([0, 1, 1]);
  expect(first.studies[1]).toMatchObject({ type: "unsupported", unsupportedType: "crash_v9", unsupportedFields: { impact: { angle: 30 } } });
});

test("a project saved before thermal expansion existed opens unchanged, without a value made up for it", () => {
  const saved = JSON.parse(readFileSync(new URL("./fixtures/pre-safety-factor-basis-project.json", import.meta.url), "utf8")) as { project: Project };
  const opened = openLocalProjectPayload(saved).project;
  expect(opened.customMaterials).toEqual(saved.project.customMaterials);
  expect(opened.customMaterials![0]).not.toHaveProperty("thermalExpansionCoefficient");
});
