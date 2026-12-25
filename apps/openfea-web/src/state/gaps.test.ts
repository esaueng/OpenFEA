import { StudySchema, type DisplayModel, type Study } from "@openfea/schema";
import { validateStudy } from "@openfea/study-core";
import { describe, expect, test, vi } from "vitest";
import { COARSE_POINTER_QUERY } from "../hooks/useMediaQuery";
import { studyDiagnostics } from "../runReadiness";
import { closingAction } from "./answerStrip";
import { gapsOf, meshGaps, missingText } from "./gaps";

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

const part = { bodyCount: 1, faces: [] } as unknown as DisplayModel;
const gapsFor = (study: Study, more: Partial<Parameters<typeof gapsOf>[0]> = {}, bodyIds?: string[]) =>
  gapsOf({ study, displayModel: part, diagnostics: studyDiagnostics(study, [], { bodyIds }), ...more });
const blank = { ...readyStaticStudy, materialAssignments: [], constraints: [], loads: [] } as Study;
const [load] = readyStaticStudy.loads;
const withLoadValue = (value: unknown) => ({ ...readyStaticStudy, loads: [{ ...load!, parameters: { ...load!.parameters, value } }] }) as Study;
const movement = { isRefused: true, title: "The part can slide along X.", detail: "Nothing holds it there, so a run has no single answer.", short: "Free along X", step: "supports" as const, bodies: [], hold: null };

describe("what is asked for", () => {
  test("nothing, when the study is complete", () => {
    expect(gapsFor(readyStaticStudy)).toEqual([]);
  });

  test("comes in the order of the questions: material, what holds it, what pushes it, a part that can move", () => {
    expect(gapsFor(blank).map(({ question }) => question)).toEqual(["What is it made of?", "What holds it? Click that face.", "What pushes or pulls on it? Click that face."]);
    const { value: _value, ...parameters } = load!.parameters;
    const unsized = gapsFor({ ...readyStaticStudy, materialAssignments: [], loads: [{ ...load!, parameters }] } as Study, { movement });
    expect(unsized.map(({ question }) => question)).toEqual(["What is it made of?", "Type the force of L1.", "The part can slide along X."]);
    expect(unsized[1]).toMatchObject({ step: "loads", entry: { kind: "load", id: "load-1" }, detail: "With its unit, such as 1.5 kN or 300 lbf." });
  });

  test("what a support lacks comes before the question what pushes the part", () => {
    const [support] = readyStaticStudy.constraints;
    const elastic = { ...support!, type: "elastic_support", parameters: { tangentialStiffness: 5e7, units: "N/m^3" } };
    expect(gapsFor({ ...readyStaticStudy, constraints: [elastic], loads: [] } as Study)).toMatchObject([
      { step: "supports", missing: "size", task: "Type the normal stiffness of ES 1", taskOfEntry: "Type the normal stiffness" },
      { step: "loads", missing: "load" }
    ]);
  });

  test("a bolt preload asks for its force, and for its other face", () => {
    const preload = (value?: number) => ({ ...readyStaticStudy, loads: [{ ...load!, type: "bolt_preload", parameters: { ...load!.parameters, value } }] }) as Study;
    expect(gapsFor(preload())).toMatchObject([{ missing: "size", taskOfEntry: "Type the preload" }, { missing: "face" }]);
    expect(gapsFor(preload(500))).toMatchObject([{ step: "loads", missing: "face", task: "Choose the face L1 pulls against", taskOfEntry: "Choose the face it pulls against" }]);
  });

  test("with a finger the other face of a bolt preload is asked for without Ctrl", () => {
    const preload = { ...readyStaticStudy, loads: [{ ...load!, type: "bolt_preload" }] } as Study;
    const detail = () => gapsFor(preload).find(({ missing }) => missing === "face")!.detail;
    expect(detail()).toContain("Ctrl/Cmd-click");
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === COARSE_POINTER_QUERY }) });
    expect(detail()).toBe("Choose it in the form.");
    vi.unstubAllGlobals();
  });

  test("a finger is asked to tap", () => {
    const questions = () => gapsFor({ ...readyStaticStudy, constraints: [], loads: [] } as Study).map(({ question }) => question);
    expect(questions()).toEqual(["What holds it? Click that face.", "What pushes or pulls on it? Click that face."]);
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === COARSE_POINTER_QUERY }) });
    expect(questions()).toEqual(["What holds it? Tap that face.", "What pushes or pulls on it? Tap that face."]);
    vi.unstubAllGlobals();
  });

  test("a part comes before all else, and so does one that cannot be meshed", () => {
    expect(gapsFor(blank, { displayModel: { ...part, bodyCount: 0 } })[0]).toMatchObject({ step: "model", missing: "part" });
    const [first] = gapsFor(blank, { geometryProblems: ["The file has 3 open edges."] });
    expect(first).toMatchObject({ step: "model", detail: "The file has 3 open edges." });
    expect(first!.missing).toBeUndefined();
  });

  test("bodies without a material are one question, whatever their number", () => {
    const some = { ...readyStaticStudy, materialAssignments: [{ ...readyStaticStudy.materialAssignments[0]!, bodyId: "step-object-1" }] } as Study;
    const bodies = (count: number) => Array.from({ length: count }, (_, index) => `step-object-${index + 1}`);
    expect(gapsFor(some, {}, bodies(2)).map(({ question }) => question)).toEqual(["Choose what Body 2 is made of."]);
    expect(gapsFor(some, {}, bodies(4)).map(({ question }) => question)).toEqual(["What are the other bodies made of?"]);
  });

  test("a part that can move is only a gap when a run would stop, and when its supports are otherwise complete", () => {
    expect(gapsFor(readyStaticStudy, { movement: { ...movement, isRefused: false } })).toEqual([]);
    expect(gapsFor({ ...readyStaticStudy, constraints: [] }, { movement }).map(({ id }) => id)).toEqual(["support"]);
    // A mesh can be made of a part that is not held.
    expect(meshGaps(gapsFor(readyStaticStudy, { movement }))).toEqual([]);
  });

  test("two supports that contradict each other are checked before what they hold", () => {
    const { constraints: [support] } = readyStaticStudy;
    const study = { ...readyStaticStudy, constraints: [support!, { ...support!, id: "support-2", type: "prescribed_displacement", parameters: { component: "x", value: 1, units: "mm" } }] } as Study;
    const gaps = gapsFor(study, { movement, conflict: { supportIds: ["support-1", "support-2"], component: "x" } });
    expect(gaps).toMatchObject([{ question: "Check FS 1 and PD 1.", detail: expect.stringContaining("along X by different distances"), step: "supports", entry: { kind: "support", id: "support-2" } }]);
    expect(closingAction(gaps[0]!, { findings: null })).toMatchObject({ id: "open_entry", entry: { id: "support-2" } });
    // A mesh does not depend on it.
    expect(meshGaps(gaps)).toEqual([]);
  });

  test("is said in one sentence, with why something is wrong", () => {
    expect(missingText(gapsFor({ ...withLoadValue(-1), materialAssignments: [] } as Study))).toMatch(/^choose a material, check L1 \(.*size above zero\)\.$/);
  });

  test("a thermal study is asked in thermal terms", () => {
    const thermal = { ...blank, type: "steady_state_thermal" } as unknown as Study;
    const said = gapsFor(thermal).slice(1).map(({ task, question }) => `${task} ${question}`).join(" ");
    expect(said).toMatch(/temperature.*heat/i);
    expect(said).not.toMatch(/support|holds|pushes/i);
  });
});

describe("the run gate", () => {
  test("an elastic support that cannot hold the part is a gap of the supports", () => {
    // Regression: the diagnostic's id matched no readiness row, so "Support added"
    // was ticked while a separate "Study valid" row blocked the run.
    const study = {
      ...readyStaticStudy,
      constraints: [{ id: "es", type: "elastic_support", selectionRef: "selection-fixed", parameters: { normalStiffness: 5e7, tangentialStiffness: 0, units: "N/m^3" }, status: "complete" }]
    } as unknown as Study;
    expect(gapsFor(study)).toMatchObject([{ step: "supports", detail: expect.stringContaining("cannot hold the part") }]);
  });

  test("each load case without loads is a gap of its own, closed in the table", () => {
    const [load] = readyStaticStudy.loads;
    const study = { ...readyStaticStudy, loadCases: [{ id: "one", name: "One", enabled: true, loadIds: [load!.id] }, { id: "storm", name: "Storm", enabled: true, loadIds: [] }, { id: "lift", name: "Lift", enabled: true, loadIds: [] }, { id: "off", name: "Off", enabled: false, loadIds: [] }] } as unknown as Study;
    expect(gapsFor(study)).toMatchObject([
      { task: "Give Storm a load or switch it off", question: "Storm has no loads.", step: "loads", caseId: "storm" },
      { task: "Give Lift a load or switch it off", caseId: "lift" }
    ]);
    expect(closingAction(gapsFor(study)[0]!, { known: [], failed: null } as never)).toEqual({ id: "show_case", caseId: "storm" });
  });

  test("a study of an unknown type has one gap", () => {
    expect(gapsFor(StudySchema.parse({ ...readyStaticStudy, type: "fatigue_v9" }))).toHaveLength(1);
  });

  test("an unknown load blocks the loads of its study", () => {
    const study = StudySchema.parse({ ...readyStaticStudy, loads: [...readyStaticStudy.loads, { id: "conv", type: "convection", selectionRef: "selection-face", parameters: {}, status: "complete" }] });
    expect(new Set(gapsFor(study).map(({ step }) => step))).toEqual(new Set(["loads"]));
  });

  test("a run driven by two temperatures needs no heat load", () => {
    const thermal = {
      ...readyStaticStudy,
      type: "steady_state_thermal",
      constraints: [
        { id: "hot", type: "prescribed_temperature", selectionRef: "selection-face", parameters: { value: 80, units: "°C" }, status: "complete" },
        { id: "cold", type: "prescribed_temperature", selectionRef: "selection-fixed", parameters: { value: 20, units: "°C" }, status: "complete" }
      ],
      loads: []
    } as unknown as Study;
    expect(gapsFor(thermal)).toEqual([]);
  });

  test("a negative, zero or non-finite load magnitude keeps it closed", () => {
    // The reported defect: readiness checked that a load *existed*, so a -1 N
    // load read as "Load added" and Run started, only for the solver to refuse it.
    for (const value of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(gapsFor(withLoadValue(value)), String(value)).toMatchObject([{ step: "loads", task: "Check L1", detail: expect.stringContaining("size above zero") }]);
    }
  });

  test("every validator diagnostic has a gap in its section", () => {
    // A new diagnostic without a home would let through exactly what it was written to catch.
    const broken = [
      { ...blank, meshSettings: { preset: "medium", status: "not_started" } },
      { ...withLoadValue(-1), loadCases: [{ id: "a", name: "A", enabled: true, loadIds: [] }], materialAssignments: [{ id: "m", materialId: "gone", selectionRef: "selection-body", status: "complete" }] }
    ] as Study[];
    for (const study of broken) {
      const found = validateStudy(study);
      expect(found.length).toBeGreaterThan(2);
      expect(new Set(gapsFor(study).map(({ step }) => step))).toEqual(new Set(found.map(({ step }) => step)));
    }
    const said = gapsFor(broken[1]!).map(({ detail }) => detail).join(" ");
    for (const { message, missing } of studyDiagnostics(broken[1]!)) if (!missing) expect(said).toContain(message);
  });

  test("modal analysis asks for no load and gates on mode count", () => {
    const modal = { ...readyStaticStudy, type: "modal_analysis", loads: [], solverSettings: { modeCount: 42 } } as unknown as Study;
    expect(gapsFor(modal).map(({ step }) => step)).toEqual(["run"]);
  });

  test("a dynamic study needs a support, also with free motion enabled, and a valid time range", () => {
    const solverSettings = { allowFreeMotion: true, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.01, dampingRatio: 0 };
    const base = { ...readyStaticStudy, type: "dynamic_structural", solverSettings } as unknown as Study;
    expect(gapsFor(base)).toEqual([]);
    // The solver refuses a run that nothing holds.
    expect(gapsFor({ ...base, constraints: [] }).map(({ step }) => step)).toEqual(["supports"]);
    expect(gapsFor({ ...base, solverSettings: { ...solverSettings, endTime: -1 } } as Study).map(({ step }) => step)).toContain("run");
  });

  test("a thermal study needs a prescribed temperature and accepts signed heat flux", () => {
    // Negative inward surface flux is cooling, not an error: routing thermal
    // studies through the structural validator would have refused it.
    const thermal = {
      ...readyStaticStudy,
      type: "steady_state_thermal",
      constraints: [{ id: "support-1", type: "prescribed_temperature", selectionRef: "selection-fixed", parameters: { value: 20 }, status: "complete" }],
      loads: [{ id: "load-1", type: "heat_flux", selectionRef: "selection-face", parameters: { value: -500, units: "W/m²" }, status: "complete" }]
    } as unknown as Study;
    expect(gapsFor(thermal)).toEqual([]);
    expect(gapsFor({ ...thermal, constraints: [] }).map(({ step }) => step)).toEqual(["supports"]);
    expect(gapsFor({ ...thermal, loads: [{ ...thermal.loads[0], parameters: { value: 0, units: "W/m²" } }] } as Study).map(({ step }) => step)).toEqual(["loads"]);
  });
});
