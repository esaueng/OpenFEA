import { describe, expect, test } from "vitest";
import type { DisplayModel, MeshConvergenceRecord, Project, ResultProvenance, RunVariantResult, SolveRecord, StressRegions, StructuralResultSummary, Study } from "@openfea/schema";
import { convergenceSetupFingerprint } from "../meshConvergence";
import { answerFor, type Answer, type AnswerInput } from "./answer";
import { placeText, pointDetails } from "./answerWords";
import { setupFingerprint } from "./runInputs";

type StaticStudy = Extract<Study, { type: "static_stress" }>;
type Regions = { [Region in keyof StressRegions]: number };

/** The yield strength of the material in MPa. */
const YIELD = 276;
const FROM_SOLVER: ResultProvenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };
const displayModel = { id: "part", name: "Part", bodyCount: 1, faces: [], dimensions: { x: 100, y: 40, z: 80, units: "mm" } } as unknown as DisplayModel;

const baseStudy = {
  id: "study", projectId: "project", name: "Study", type: "static_stress", geometryScope: [], namedSelections: [], contacts: [],
  materialAssignments: [{ id: "m", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
  constraints: [{ id: "c", type: "fixed", selectionRef: "f", parameters: {}, status: "complete" }],
  loads: [
    { id: "l1", type: "force", selectionRef: "g", parameters: { value: 10, units: "N", direction: [0, 0, -1] }, status: "complete" },
    { id: "l2", type: "force", selectionRef: "h", parameters: { value: 10, units: "N", direction: [1, 0, 0] }, status: "complete" }
  ],
  loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["l1"] }, { id: "side", name: "Side", enabled: true, loadIds: ["l2"] }],
  loadCombinations: [], meshSettings: { preset: "medium", status: "complete" }, solverSettings: {}, validation: [], runs: []
} as unknown as StaticStudy;

const studyWith = (patch: Partial<StaticStudy>): StaticStudy => ({ ...baseStudy, ...patch });
const withBoth = studyWith({ loadCombinations: [{ id: "both", name: "Both", enabled: true, factors: [{ caseId: "down", factor: 1 }, { caseId: "side", factor: 1 }] }] });
const projectWith = (convergenceRecords: MeshConvergenceRecord[] = [], study: Study = baseStudy): AnswerInput["project"] => ({ geometryFiles: [], studies: [study], unitSystem: "SI", convergenceRecords });

function regionsOf(stresses: Regions, tooCoarse = false): StressRegions {
  const peak = (stress: number) => ({ stress, safetyFactor: YIELD / stress, pointMm: [1, 2, 3] as [number, number, number] });
  const open = (stress: number) => ({ ...peak(stress), bandMm: 4, ...(tooCoarse ? { meshTooCoarse: true } : {}) });
  return {
    ...(stresses.corner ? { corner: open(stresses.corner) } : {}),
    ...(stresses.held_edge ? { held_edge: open(stresses.held_edge) } : {}),
    ...(stresses.rest ? { rest: peak(stresses.rest) } : {})
  };
}

interface CaseValues {
  stress: Regions;
  tooCoarse?: boolean;
  movement?: number;
  record?: Partial<SolveRecord> | null;
  summary?: Partial<StructuralResultSummary>;
}

function summaryOf({ stress, tooCoarse, movement = 0.05, record, summary }: CaseValues): StructuralResultSummary {
  const maxStress = Math.max(...Object.values(stress));
  const solveRecord: SolveRecord = {
    version: 1,
    mesh: { elementType: "Tet10", nodes: 5000, elements: 2880, totalDofs: 15000, freeDofs: 14900 },
    equations: { residual: 6e-11, residualKind: "relative_residual", equilibriumError: 9e-12 },
    stress: { elementPeak: maxStress, regions: regionsOf(stress, tooCoarse) },
    ...record
  };
  return {
    maxStress, maxStressUnits: "MPa", maxDisplacement: movement, maxDisplacementUnits: "mm", safetyFactor: YIELD / maxStress,
    reactionForce: 10, reactionForceUnits: "N", provenance: FROM_SOLVER, ...(record === null ? {} : { solveRecord }), ...summary
  };
}

function variant(caseId: "down" | "side" | "both", values: CaseValues): RunVariantResult {
  const common = { fields: [], summary: summaryOf(values) };
  return caseId === "both"
    ? { id: "combination:both", name: "Both", kind: "combination", combinationId: "both", ...common }
    : { id: `case:${caseId}`, name: caseId === "down" ? "Down" : "Side", kind: "case", caseId, ...common };
}

const resultOf = (...variants: RunVariantResult[]): AnswerInput["result"] => ({ summary: variants[0]!.summary, variants, outdatedBy: null });

/** A finished check with finer meshes: the values of coarse, medium and fine. */
function check(caseId: "down" | "side" | "both", stresses: Array<[number, number, number]> | null, regions: Array<keyof StressRegions>, movement: [number, number, number] = [0.049, 0.05, 0.05], patch: Partial<MeshConvergenceRecord> = {}): MeshConvergenceRecord {
  return {
    id: `check-${caseId}`, studyId: "study", caseId, createdAt: "", completedAt: "", classification: "unconverged",
    setupFingerprint: convergenceSetupFingerprint({ project: projectWith(), study: withBoth, caseId, displayModel }),
    rungs: (["coarse", "medium", "fine"] as const).map((requestedPreset, mesh) => ({
      requestedPreset, status: "complete", elementType: "Tet10", actualElementCount: [360, 1242, 2880][mesh]!, actualNodeCount: 1000, totalDofs: 3000 * (mesh + 1), freeDofs: 3000, actualMeshSizeMm: 10,
      maxDisplacement: movement[mesh]!, displacementUnits: "mm", rawElementPeakVonMises: stresses ? Math.max(...stresses.map((values) => values[mesh]!)) : 60, stressUnits: "MPa",
      ...(stresses ? { regions: regionsOf(Object.fromEntries(regions.map((region, index) => [region, stresses[index]![mesh]!]))) } : {})
    })),
    ...patch
  };
}

const SETTLED: [number, number, number] = [57, 59, 60];
const RISING: [number, number, number] = [60, 80, 110];

const ask = (input: Partial<AnswerInput> & Pick<AnswerInput, "result">): Answer => answerFor({ project: projectWith(), study: baseStudy, displayModel, ...input })!;
const down = (values: CaseValues, records: MeshConvergenceRecord[] = [], study: StaticStudy = baseStudy) => ask({ result: resultOf(variant("down", values)), project: projectWith(records, study), study });
const actions = ({ next }: Answer) => next.map(({ id }) => id);

const accept = (point: "corner" | "held_edge", study: StaticStudy = baseStudy): StaticStudy => ({
  ...study, acceptedPoint: { point, reason: "The real part has a 4 mm fillet there", setupFingerprint: setupFingerprint(projectWith(), study, displayModel) }
});

describe("yes", () => {
  test("needs the goal met, forces in balance, equations solved and the last two meshes in agreement", () => {
    const answer = down({ stress: { rest: 60 } }, [check("down", [SETTLED], ["rest"])]);
    expect(answer).toMatchObject({ kind: "yes", word: "Yes", sentence: "Safety factor 4.6, asked 2.", next: [{ id: "report" }], openPoints: [], isStartingGoal: true, goal: { safetyFactor: 2 } });
    expect(answer.reasons).toEqual(["Highest stress 60 MPa, 138 MPa allowed."]);
    expect(answer.meshes).toMatchObject({ value: "Agree", status: "pass" });
  });

  test("names the body with the lowest factor where the bodies differ in strength", () => {
    const answer = down({ stress: { rest: 60 }, record: { governingBody: { body: "Arm", material: "Steel" } } }, [check("down", [SETTLED], ["rest"])]);
    expect(answer.reasons.at(-1)).toBe("The lowest safety factor of the whole part is in Arm (Steel).");
  });

  test("holds for every goal and names the worst case of each", () => {
    const study = studyWith({ goal: { safetyFactor: 3, maxDisplacementMm: 0.1 } });
    const result = resultOf(variant("down", { stress: { rest: 60 }, movement: 0.05 }), variant("side", { stress: { rest: 40 }, movement: 0.08 }));
    const answer = ask({ result, study, project: projectWith([check("down", [SETTLED], ["rest"]), check("side", [[38, 39, 40]], ["rest"], [0.078, 0.08, 0.08])], study) });
    expect(answer).toMatchObject({ kind: "yes", sentence: "Safety factor 4.6 for Down, asked 3. Moves 0.08 mm for Side, allowed 0.1 mm.", isStartingGoal: false });
    expect(answer.goals).toEqual([
      { quantity: "safety_factor", value: 4.6, limit: 3, found: "4.6", asked: "3", state: "met", place: { variantId: "case:down", caseName: "Down", region: "rest", pointMm: [1, 2, 3] } },
      { quantity: "movement", value: 0.08, limit: 0.1, found: "0.08 mm", asked: "0.1 mm", state: "met", place: { variantId: "case:side", caseName: "Side" } }
    ]);
  });

  test("counts a corner and a held edge whose stress settles", () => {
    const answer = down({ stress: { corner: 60, held_edge: 50, rest: 40 } }, [check("down", [[57, 59.6, 60], [48, 49.5, 50], [39, 40, 40]], ["corner", "held_edge", "rest"])]);
    expect(answer).toMatchObject({ kind: "yes", sentence: "Safety factor 4.6, asked 2.", openPoints: [], goals: [{ place: { region: "corner" } }] });
  });

  test("does not take a corner for settled because its last step is small", () => {
    const answer = down({ stress: { corner: 60, rest: 40 } }, [check("down", [[55, 57.5, 60], [39, 40, 40]], ["corner", "rest"])]);
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner" }] });
  });

  test("nor on meshes too coarse to show it", () => {
    const settled = check("down", [[57, 59.6, 60], [39, 40, 40]], ["corner", "rest"]);
    const { regions } = settled.rungs[2]!;
    const coarse = { ...settled, rungs: settled.rungs.with(2, { ...settled.rungs[2]!, regions: { ...regions, corner: { ...regions!.corner!, meshTooCoarse: true } } }) };
    expect(down({ stress: { corner: 60, rest: 40 } }, [settled])).toMatchObject({ kind: "yes", openPoints: [], settledPlaces: ["corner"] });
    expect(down({ stress: { corner: 60, rest: 40 } }, [coarse])).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner" }] });
  });

  test("a load case that was not checked keeps it at probably", () => {
    const result = resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 40 } }));
    const answer = ask({ result, project: projectWith([check("down", [SETTLED], ["rest"])]) });
    expect(answer).toMatchObject({ kind: "probably", next: [{ id: "check_finer_meshes", caseId: "side" }, { id: "report" }] });
    expect(answer.reasons[0]).toBe("Side: It has not been checked yet how much the result changes with finer meshes.");
  });
});

describe("probably", () => {
  const records = [check("down", [SETTLED], ["rest"])];

  test.each<[string, Answer, string, string[]]>([
    ["one mesh only", down({ stress: { rest: 60 } }), "has not been checked yet", ["check_finer_meshes", "report"]],
    ["a check of another setup", down({ stress: { rest: 60 } }, [{ ...records[0]!, setupFingerprint: "other" }]), "another setup", ["check_finer_meshes", "report"]],
    ["a check from a file", down({ stress: { rest: 60 } }, [{ ...records[0]!, importedFromFile: true }]), "came with a project file", ["check_finer_meshes", "report"]],
    ["a check of an earlier version", down({ stress: { rest: 60 } }, [check("down", null, [])]), "made by an earlier version", ["check_finer_meshes", "report"]],
    ["a check that kept no largest movement", down({ stress: { rest: 60 } }, [{ ...records[0]!, rungs: records[0]!.rungs.map(({ maxDisplacement, ...rung }) => ({ ...rung, probeDisplacement: maxDisplacement })) }]), "made by an earlier version", ["check_finer_meshes", "report"]],
    ["movement that still changes", down({ stress: { rest: 60 } }, [check("down", [SETTLED], ["rest"], [0.04, 0.045, 0.05])]), "Movement still changes with the mesh, by 10%", ["use_finer_mesh", "report"]],
    ["stress that still changes", down({ stress: { rest: 66 } }, [check("down", [[50, 60, 66]], ["rest"])]), "Stress still changes with the mesh, by 9.1%", ["use_finer_mesh", "report"]],
    ["a run on a mesh coarser than the settled one", down({ stress: { rest: 54 } }, records), "Stress of this run is 10% from", ["use_finer_mesh", "report"]],
    ["a result from a file", down({ stress: { rest: 60 }, summary: { provenance: { ...FROM_SOLVER, importedFromFile: true } } }, records), "came with a project file", ["run_again", "report"]],
    ["movement too large for small-displacement theory", down({ stress: { rest: 60 }, movement: 7 }, [check("down", [SETTLED], ["rest"], [6.9, 7, 7])]), "Take stress and movement as approximate", ["report"]],
    ["forces only nearly in balance", down({ stress: { rest: 60 }, record: { equations: { residual: 1e-11, equilibriumError: 5e-3 } } }, records), "The supports do not push back as hard as the loads push", ["go_to", "report"]],
    ["equations nobody measured", down({ stress: { rest: 60 }, record: { equations: { equilibriumError: 1e-9 } } }, records), "without everything the answer needs", ["run_again", "report"]],
    ["contact forces that did not settle", down({ stress: { rest: 60 }, summary: { nonlinear: { loadFraction: 1, warning: "The contact forces are approximate." } as StructuralResultSummary["nonlinear"] } }, records), "contact forces are approximate", ["go_to", "report"]]
  ])("%s", (_name, answer, reason, next) => {
    expect(answer).toMatchObject({ kind: "probably", word: "Probably" });
    expect(answer.reasons[0]).toContain(reason);
    expect(actions(answer)).toEqual(next);
  });

  test("a load case with factors that was not checked, though all others are", () => {
    const result = resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 40 } }), variant("both", { stress: { rest: 80 } }));
    const answer = ask({ result, project: projectWith([check("down", [SETTLED], ["rest"]), check("side", [[38, 39, 40]], ["rest"])]), study: withBoth });
    expect(answer).toMatchObject({ kind: "probably", sentence: "Safety factor 3.45 for Both, asked 2.", next: [{ id: "check_finer_meshes", caseId: "both" }, { id: "report" }] });
    expect(answer.reasons[0]).toBe("Both: It has not been checked yet how much the result changes with finer meshes.");
  });

  test("a load that no load case has, because the run left it out", () => {
    const study = studyWith({ loadCases: [baseStudy.loadCases![0]!, { id: "load:l2", name: "L2", enabled: false, loadIds: ["l2"] }] });
    const answer = down({ stress: { rest: 60 } }, [check("down", [SETTLED], ["rest"])], study);
    expect(answer).toMatchObject({ kind: "probably", next: [{ id: "go_to", step: "loads" }, { id: "report" }] });
    expect(answer.reasons[0]).toBe("L2 is in no load case, so this run did not solve it.");
  });

  test("a permanent strain, for which the material has to yield", () => {
    const needsYielding = { kind: "undecided", sentence: "Permanent strain is only known when the material can yield.", next: [{ id: "go_to", step: "run" }, { id: "report" }] };
    expect(down({ stress: { rest: 60 } }, [], studyWith({ goal: { maxPlasticStrain: 0.02 } }))).toMatchObject(needsYielding);
    // A sure miss of something else is still told.
    expect(down({ stress: { rest: 60 } }, [], studyWith({ goal: { maxPlasticStrain: 0.02, safetyFactor: 20 } })).kind).toBe("no");
    expect(down({ stress: { rest: 60 } }, [], studyWith({ goal: { maxPlasticStrain: 0.02, safetyFactor: 2 } }))).toMatchObject(needsYielding);
  });

  test("a held edge that meets the goal on one mesh, with the hint that it rises", () => {
    const answer = down({ stress: { held_edge: 100, rest: 60 } });
    expect(answer).toMatchObject({ kind: "probably", sentence: "Safety factor 2.76, asked 2.", openPoints: [] });
    expect(answer.reasons).toContain("The highest stress is at the edge of a held face, where it rises with finer meshes.");
  });
});

test("yes for a load case with factors, once each of them was checked with finer meshes", () => {
  const result = resultOf(variant("down", { stress: { rest: 60 } }), variant("both", { stress: { rest: 80 } }));
  const records = [check("down", [SETTLED], ["rest"]), check("both", [[78, 79, 80]], ["rest"])];
  expect(ask({ result, project: projectWith(records), study: withBoth })).toMatchObject({ kind: "yes", sentence: "Safety factor 3.45 for Both, asked 2." });
  const stronger = studyWith({ loadCombinations: [{ ...withBoth.loadCombinations![0]!, factors: [{ caseId: "down", factor: 1.2 }, { caseId: "side", factor: 1 }] }] });
  expect(ask({ result, project: projectWith(records), study: stronger }).reasons[0]).toBe("Both: The mesh check was made for another setup.");
});

describe("no", () => {
  test("a goal missed away from the corner, in any case, also on one mesh", () => {
    const answer = ask({ result: resultOf(variant("down", { stress: { corner: 300, rest: 60 } }), variant("side", { stress: { corner: 200, rest: 160 } })) });
    expect(answer).toMatchObject({ kind: "no", word: "No", sentence: "Safety factor 1.725 away from the sharp corner for Side, asked 2.", goals: [{ state: "missed", place: { caseName: "Side", region: "rest" } }] });
    expect(answer.reasons).toEqual(["Highest stress 160 MPa away from the sharp corner, 138 MPa allowed.", "That does not even count the sharp corner."]);
  });

  test("too much movement, whatever the stress", () => {
    const answer = down({ stress: { rest: 60 }, movement: 0.2 }, [], studyWith({ goal: { safetyFactor: 2, maxDisplacementMm: 0.1 } }));
    expect(answer).toMatchObject({ kind: "no", sentence: "Moves 0.2 mm, allowed 0.1 mm.", goals: [{ state: "met" }, { state: "missed" }] });
  });

  test("leaves a held edge out only where it carries more than the rest", () => {
    const answer = down({ stress: { held_edge: 200, rest: 300 } });
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 0.92, asked 2.", openPoints: [], goals: [{ place: { region: "rest" } }] });
    expect(answer.reasons[0]).toBe("Highest stress 300 MPa, 138 MPa allowed.");
  });

  test("does not speak of a corner that carries less than what misses the goal", () => {
    const answer = down({ stress: { corner: 150, rest: 160 } });
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 1.725, asked 2.", openPoints: [{ id: "corner" }] });
    expect(answer.reasons).toEqual(["Highest stress 160 MPa, 138 MPa allowed."]);
  });

  test("keeps the stress goal open where only movement misses and a corner is open", () => {
    const study = studyWith({ goal: { safetyFactor: 2, maxDisplacementMm: 0.1 } });
    expect(down({ stress: { corner: 110, rest: 60 }, movement: 0.2 }, [], study)).toMatchObject({ kind: "no", goals: [{ state: "open" }, { state: "missed" }], openPoints: [{ blocks: true }] });
  });

  test("but not a goal that is met but for the rounding of the solver", () => {
    const exact = down({ stress: { rest: 60 }, movement: 0.05 * (1 + 1e-12) }, [check("down", [SETTLED], ["rest"])], studyWith({ goal: { safetyFactor: 4.6 * (1 + 1e-12), maxDisplacementMm: 0.05 } }));
    expect(exact.goals.map(({ state, found, asked }) => [state, found, asked])).toEqual([["met", "4.6", "4.6"], ["met", "0.05 mm", "0.05 mm"]]);
  });

  test("a shortfall that rounding would hide reads as one", () => {
    expect(down({ stress: { rest: 138.002 } }).sentence).toBe("Safety factor just under 2, asked 2.");
    expect(down({ stress: { rest: 60 }, movement: 0.100001 }, [], studyWith({ goal: { maxDisplacementMm: 0.1 } })).sentence).toBe("Moves just over 0.1 mm, allowed 0.1 mm.");
  });

  test("a part that gave way under part of the load", () => {
    const answer = down({ stress: { rest: 60 }, summary: { nonlinear: { loadFraction: 0.62 } as StructuralResultSummary["nonlinear"] } });
    expect(answer).toMatchObject({ kind: "no", sentence: "Gives way before the full load.", goals: [{ state: "missed" }], isOfPartLoad: true });
    expect(down({ stress: { rest: 60 } })).not.toHaveProperty("isOfPartLoad");
    expect(answer.reasons[0]).toContain("The part carries 62% of the applied load.");
  });

  test("is measured against the strength the study chose", () => {
    const study = studyWith({ safetyFactorBasis: { strength: "allowable", allowableStress: 100e6 } });
    expect(down({ stress: { rest: 60 } }, [], study)).toMatchObject({ kind: "no", sentence: "Safety factor 1.667, asked 2." });
  });
});

describe("a part that a run left free to move", () => {
  const loose: Partial<StructuralResultSummary> = { diagnostics: [{ id: "unconstrained-motion", severity: "warning", source: "solver", message: "", suggestedActions: [] }] };
  const asks = (goal: StaticStudy["goal"]) => studyWith({ goal });

  test.each([["below", 0.05], ["above", 0.2]])("leaves a movement %s the limit undecided, and says what to hold", (_name, movement) => {
    const answer = down({ stress: { rest: 60 }, movement, summary: loose }, [check("down", [SETTLED], ["rest"])], asks({ safetyFactor: 2, maxDisplacementMm: 0.1 }));
    expect(answer).toMatchObject({
      kind: "undecided", sentence: "Nothing holds the part in some direction, so how far it moves is not known.",
      goals: [{ quantity: "safety_factor", state: "met" }, { quantity: "movement", state: "open" }], next: [{ id: "go_to", step: "supports" }, { id: "report" }]
    });
    expect(answer.loadMultiplier).toBeUndefined();
  });

  test("is judged on its stress, with a note on the movement", () => {
    const answer = down({ stress: { rest: 60 }, summary: loose }, [check("down", [SETTLED], ["rest"])]);
    expect(answer.kind).toBe("yes");
    expect(answer.reasons.at(-1)).toContain("how far it moves is not known");
    expect(down({ stress: { rest: 160 }, movement: 0.2, summary: loose }, [], asks({ safetyFactor: 2, maxDisplacementMm: 0.1 }))).toMatchObject({ kind: "no", sentence: "Safety factor 1.725, asked 2.", goals: [{ state: "missed" }, { state: "open" }] });
    expect(down({ stress: { rest: 60 }, summary: loose }, [], asks({})).reasons[0]).toContain("how far it moves is not known");
  });

  test("still misses the goal by another load case that is held", () => {
    const answer = ask({ result: resultOf(variant("down", { stress: { rest: 60 }, movement: 0.3, summary: loose }), variant("side", { stress: { rest: 60 }, movement: 0.2 })), study: asks({ maxDisplacementMm: 0.1 }) });
    expect(answer).toMatchObject({ kind: "no", sentence: "Moves 0.2 mm for Side, allowed 0.1 mm.", cases: [{ state: "open" }, { state: "missed" }] });
  });
});

describe("what finer meshes say, for the checks of the result", () => {
  test.each<[string, Answer, string, string]>([
    ["not compared", down({ stress: { rest: 60 } }), "Not compared", "has not been checked yet"],
    ["still open", down({ stress: { rest: 66 } }, [check("down", [[50, 60, 66]], ["rest"])]), "Still open", "Stress still changes with the mesh, by 9.1%"],
    ["also where another doubt comes first", down({ stress: { corner: 110, rest: 62 } }), "Not compared", "has not been checked yet"]
  ])("%s", (_name, answer, value, detail) => {
    expect(answer.meshes).toMatchObject({ id: "convergence", value, status: "check", detail: expect.stringContaining(detail) });
  });
});

describe("undecided", () => {
  test("a sharp corner with no settled value, with the room the rest has", () => {
    const answer = down({ stress: { corner: 110, rest: 62 } });
    expect(answer).toMatchObject({ kind: "undecided", word: "Undecided", sentence: "Safety factor 4.452 away from the sharp corner, asked 2." });
    expect(answer.openPoints).toEqual([{ id: "corner", note: expect.stringContaining("grows without limit"), stress: "110 MPa", safetyFactor: "2.509", leftOutWithin: { mm: 4, text: "4 mm" }, place: { region: "corner", pointMm: [1, 2, 3] }, blocks: true }]);
    expect(answer.reasons.slice(1)).toEqual(["The sharp corner would miss the goal only above 2.226 times the highest stress of the rest.", "Highest stress 62 MPa away from the sharp corner, 138 MPa allowed."]);
    expect(answer.goals).toMatchObject([{ state: "open" }]);
    expect(answer.next).toEqual([{ id: "use_part_with_fillets" }, { id: "accept", point: "corner" }, { id: "check_finer_meshes", caseId: "down" }, { id: "report" }]);
  });

  test("a corner that already misses the goal on this mesh", () => {
    const answer = down({ stress: { corner: 200, rest: 62 } });
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [{ note: expect.stringContaining("already misses the goal") }] });
    expect(answer.reasons).toEqual([
      "Stress at a sharp inside corner grows without limit with finer meshes, and on this mesh it already misses the goal.",
      "Highest stress 62 MPa away from the sharp corner, 138 MPa allowed."
    ]);
  });

  test("puts the reason for the first button first", () => {
    const answer = down({ stress: { corner: 110, rest: 60 }, tooCoarse: true });
    expect(actions(answer).slice(0, 2)).toEqual(["use_finer_mesh", "use_part_with_fillets"]);
    expect(answer.reasons[0]).toContain("larger than the wall is thick");
    expect(answer.reasons[1]).toContain("grows without limit");
  });

  test("a corner that keeps rising, although the rest settles", () => {
    const answer = down({ stress: { corner: 110, rest: 60 } }, [check("down", [RISING, SETTLED], ["corner", "rest"])]);
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [{ id: "corner", blocks: true }] });
    expect(actions(answer)).toEqual(["use_part_with_fillets", "accept", "report"]);
  });

  test("a held edge that misses the goal while the rest meets it", () => {
    const answer = down({ stress: { held_edge: 150, rest: 60 } });
    expect(answer).toMatchObject({ kind: "undecided", sentence: "Safety factor 4.6 away from the edge of the held face, asked 2.", openPoints: [{ id: "held_edge", safetyFactor: "1.84", blocks: true }] });
    expect(answer.next).toContainEqual({ id: "accept", point: "held_edge" });
  });

  test("a held edge is open while it rises over 5% and is the highest, and judged when it is not", () => {
    const rising: [number, number, number] = [70, 80, 90];
    const highest = down({ stress: { held_edge: 90, rest: 60 } }, [check("down", [rising, SETTLED], ["held_edge", "rest"])]);
    expect(highest).toMatchObject({ kind: "undecided", openPoints: [{ id: "held_edge", note: expect.stringContaining("by 11% in the last step") }] });
    const lower = down({ stress: { held_edge: 29.5, rest: 60 } }, [check("down", [[24, 26.9, 29.5], SETTLED], ["held_edge", "rest"])]);
    expect(lower).toMatchObject({ kind: "yes", openPoints: [] });
    const agreeing = down({ stress: { held_edge: 67.5, rest: 55 } }, [check("down", [[65.4, 66.7, 67.5], [54, 56, 55]], ["held_edge", "rest"])]);
    expect(agreeing).toMatchObject({ kind: "yes", sentence: "Safety factor 4.089, asked 2.", goals: [{ place: { region: "held_edge" } }] });
  });

  test("two open points at once can not be accepted one by one", () => {
    const answer = down({ stress: { corner: 200, held_edge: 150, rest: 60 } });
    expect(answer).toMatchObject({ kind: "undecided", sentence: "Safety factor 4.6 away from the sharp corner and the edge of the held face, asked 2." });
    expect(actions(answer)).toEqual(["use_part_with_fillets", "check_finer_meshes", "report"]);
  });

  test.each<[string, CaseValues, string, string]>([
    ["unbalanced forces", { stress: { rest: 60 }, record: { equations: { residual: 1e-11, equilibriumError: 0.05 } } }, "The forces are not in balance.", "supports"],
    ["unsolved equations", { stress: { rest: 60 }, record: { equations: { residual: 1e-2, equilibriumError: 1e-9 } } }, "The equations are not solved.", "mesh"],
    ["movement beyond small-displacement theory", { stress: { rest: 60 }, movement: 20 }, "The part moves too far for this analysis.", "loads"]
  ])("%s are never a yes or probably", (_name, values, sentence, step) => {
    expect(down(values, [check("down", [SETTLED], ["rest"])])).toMatchObject({ kind: "undecided", sentence, next: [{ id: "go_to", step }] });
  });

  test("a shortfall is no answer either where the equations are not solved, but it is where only the theory is stretched", () => {
    const missed = { stress: { rest: 160 } };
    expect(down({ ...missed, record: { equations: { residual: 1e-2 } } }).kind).toBe("undecided");
    expect(down({ ...missed, movement: 20 }).kind).toBe("no");
  });

  test("a mesh too coarse to tell the rest from the corner", () => {
    const answer = down({ stress: { corner: 110, rest: 60 }, tooCoarse: true }, [], accept("corner"));
    expect(answer).toMatchObject({ kind: "undecided", next: [{ id: "use_finer_mesh" }, { id: "check_finer_meshes", caseId: "down" }, { id: "report" }] });
    expect(answer.reasons[0]).toContain("larger than the wall is thick");
    // Where the finest mesh of a check is too coarse as well, the next one goes past it.
    const coarse = check("down", [[90, 100, 110], [58, 59, 60]], ["corner", "rest"]);
    const rungs = coarse.rungs.map((rung) => ({ ...rung, regions: regionsOf({ corner: 110, rest: 60 }, true) }));
    expect(down({ stress: { corner: 110, rest: 60 }, tooCoarse: true }, [{ ...coarse, rungs }], accept("corner")).next[0]).toEqual({ id: "use_finer_mesh", beyondCheck: true });
    expect(answer.next[0]).toEqual({ id: "use_finer_mesh" });
    // What is missed on a coarse mesh is missed on a finer one too.
    expect(down({ stress: { corner: 200, rest: 160 }, tooCoarse: true }).kind).toBe("no");
    // The finest mesh of the check shows that wall, and meets the goal as well.
    const record = check("down", [[90, 100, 110], [58, 59.5, 60]], ["corner", "rest"]);
    expect(down({ stress: { corner: 110, rest: 60 }, tooCoarse: true }, [record], accept("corner")).kind).toBe("yes");
  });
});

describe("a check whose finest mesh is on the other side of the goal", () => {
  const limited = studyWith({ goal: { maxDisplacementMm: 0.1 } });
  test.each<[string, Answer, string]>([
    ["stress that meets it here only", down({ stress: { rest: 136 } }, [check("down", [[130, 136, 141]], ["rest"])]), "Stress meets the goal on this mesh and misses it on the finest mesh of the check."],
    ["stress that misses it here only", down({ stress: { rest: 141 } }, [check("down", [[143, 140, 136]], ["rest"])]), "Stress misses the goal on this mesh and meets it on the finest mesh of the check."],
    ["movement that meets it here only", down({ stress: { rest: 60 }, movement: 0.0995 }, [check("down", [SETTLED], ["rest"], [0.098, 0.0995, 0.1005])], limited), "Movement meets the goal on this mesh and misses it on the finest mesh of the check."],
    ["stress that is still on its way past it", down({ stress: { rest: 130 } }, [check("down", [[90, 108, 130]], ["rest"])]), "Stress still rises with finer meshes, by 17% in the last step, and one more step like it misses the goal."]
  ])("leaves it undecided: %s", (_name, answer, reason) => {
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [], goals: [{ state: "open" }] });
    expect(answer.reasons[0]).toBe(reason);
    expect(answer.reasons.slice(1)).toEqual(answer.goal.safetyFactor ? [expect.stringMatching(/^Highest stress 1\d\d MPa, 138 MPa allowed\.$/)] : []);
    expect(actions(answer)).toEqual(["use_finer_mesh", "report"]);
  });

  test("does not matter where another case misses the goal for sure", () => {
    const result = resultOf(variant("down", { stress: { rest: 141 } }), variant("side", { stress: { rest: 150 } }));
    const answer = ask({ result, project: projectWith([check("down", [[143, 140, 136]], ["rest"]), check("side", [[148, 149, 150]], ["rest"])]) });
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 1.84 for Side, asked 2." });
  });
});

describe("a run on a finer mesh than the check had", () => {
  const RISING_REST: [number, number, number] = [50, 60, 66];
  const finer = (elements: number, elementType: "Tet4" | "Tet10" = "Tet10"): Partial<SolveRecord> => ({ mesh: { elementType, nodes: 32_270, elements, totalDofs: 96_000, freeDofs: 95_000 } });

  test("is the next step of the check, and can settle it", () => {
    const records = [check("down", [RISING_REST], ["rest"])];
    expect(down({ stress: { rest: 66 } }, records)).toMatchObject({ kind: "probably", next: [{ id: "use_finer_mesh", beyondCheck: true }, { id: "report" }] });
    expect(down({ stress: { rest: 67 }, record: finer(20_000) }, records)).toMatchObject({ kind: "yes", next: [{ id: "report" }] });
    const rising = down({ stress: { rest: 74 }, record: finer(20_000) }, records);
    expect(rising).toMatchObject({ kind: "probably", next: [{ id: "use_finer_mesh", beyondCheck: true }, { id: "report" }] });
    expect(rising.reasons[0]).toBe("Stress still changes with the mesh, by 11% in the last step.");
  });

  test("is compared with the coarse mesh where the medium and the fine one are nearly alike", () => {
    const withElements = (...counts: number[]) => {
      const found = check("down", [SETTLED], ["rest"]);
      return [{ ...found, rungs: found.rungs.map((rung, mesh) => ({ ...rung, actualElementCount: counts[mesh]! })) }];
    };
    const kindOf = (elements: number, records: MeshConvergenceRecord[]) => down({ stress: { rest: 60 }, record: finer(elements) }, records).kind;
    expect([3654, 7680, 14_400].map((elements) => kindOf(elements, withElements(960, 3240, 3654)))).toEqual(["probably", "yes", "yes"]);
    expect(kindOf(14_400, withElements(960, 1000, 3654))).toBe("yes");
  });

  test("is none where the mesh is hardly finer or of other elements", () => {
    const records = [check("down", [RISING_REST], ["rest"])];
    expect(down({ stress: { rest: 66.5 }, record: finer(3000) }, records).reasons[0]).toContain("by 9.1% in the last step");
    expect(down({ stress: { rest: 66.5 }, record: finer(90_000, "Tet4") }, records).kind).not.toBe("yes");
  });
});

describe("beyond yield", () => {
  const limited = studyWith({ goal: { maxDisplacementMm: 2 } });
  const agreeing = (rest: number) => [check("down", [[rest * 0.98, rest * 0.99, rest]], ["rest"], [0.85, 0.858, 0.858])];

  test("a linear run does not know how far the part moves", () => {
    const answer = down({ stress: { corner: 635, rest: 448 }, movement: 0.858 }, agreeing(448), limited);
    expect(answer).toMatchObject({ kind: "undecided", sentence: "The material yields before this load, so the part moves more than calculated.", goals: [{ state: "open" }], next: [{ id: "go_to", step: "run" }, { id: "report" }] });
    expect(answer.reasons).toEqual([expect.stringContaining("Stress reaches 448 MPa, and the material yields at 276 MPa.")]);
    expect(answer.loadMultiplier).toBeUndefined();
    // What is too much without yielding is too much with it.
    expect(down({ stress: { rest: 448 }, movement: 3 }, [], limited)).toMatchObject({ kind: "no", goals: [{ state: "missed" }] });
  });

  test("is named where the strength is missed, and where nothing is asked", () => {
    const words = "The material yields before this load, so the part moves more than calculated.";
    expect(down({ stress: { rest: 300 } }).reasons).toContain(words);
    expect(down({ stress: { rest: 200 } }).reasons).not.toContain(words);
    expect(down({ stress: { rest: 300 } }, [], studyWith({ goal: {} })).reasons).toContain(words);
  });
});

describe("the load multiplier to the goal", () => {
  const both = studyWith({ goal: { safetyFactor: 2, maxDisplacementMm: 0.1 } });
  test.each<[string, Answer, number | undefined]>([
    ["goes as far as the first goal allows", down({ stress: { rest: 60 }, movement: 0.05 }, [], both), 2],
    ["of a goal that is missed", down({ stress: { rest: 276 } }), 0.5],
    ["with the corner accepted", down({ stress: { corner: 110, rest: 60 } }, [], accept("corner")), 2.3],
    ["is none while a corner is open", down({ stress: { corner: 110, rest: 60 } }), undefined],
    ["nor with a corner that has room at this load", down({ stress: { corner: 60, rest: 13 } }), undefined],
    ["nor past yield", down({ stress: { rest: 200 }, movement: 0.05 }, [], studyWith({ goal: { maxDisplacementMm: 0.1 } })), undefined],
    ["nor without balance", down({ stress: { rest: 60 }, record: { equations: { residual: 1e-11, equilibriumError: 0.05 } } }), undefined],
    ["nor for a part that moves too far", down({ stress: { rest: 60 }, movement: 20 }), undefined],
    ["nor with nothing asked", down({ stress: { rest: 60 } }, [], studyWith({ goal: {} })), undefined]
  ])("%s", (_name, answer, multiplier) => {
    if (multiplier === undefined) expect(answer.loadMultiplier).toBeUndefined();
    else expect(answer.loadMultiplier).toBeCloseTo(multiplier, 10);
  });
});

describe("linear elements", () => {
  const linear = { record: { mesh: { elementType: "Tet4", nodes: 900, elements: 2880, totalDofs: 2700, freeDofs: 2600 } } } as const;

  test("read low by too much for one mesh to say anything, unless there is ample room", () => {
    const answer = down({ stress: { rest: 60 }, ...linear });
    expect(answer).toMatchObject({ kind: "undecided", sentence: "Safety factor 4.6, asked 2.", next: [{ id: "go_to", step: "mesh" }, { id: "check_finer_meshes", caseId: "down" }, { id: "report" }] });
    expect(answer.reasons[0]).toContain("read low on a coarse mesh");
    expect(down({ stress: { rest: 13 }, ...linear }).kind).toBe("probably");
    expect(down({ stress: { rest: 150 }, ...linear }).kind).toBe("no");
  });

  test("count once finer meshes agree", () => {
    expect(down({ stress: { rest: 60 }, ...linear }, [check("down", [SETTLED], ["rest"])]).kind).toBe("yes");
    expect(actions(down({ stress: { rest: 60 }, ...linear }, [check("down", [[40, 50, 60]], ["rest"])]))).toEqual(["use_finer_mesh", "go_to", "report"]);
  });
});

test("a load that goes straight into a support answers nothing", () => {
  const unloaded = variant("down", { stress: { rest: 60 }, movement: 0, summary: { maxStress: 0 } });
  expect(ask({ result: resultOf(unloaded) })).toMatchObject({ kind: "undecided", sentence: "No load reaches the part.", next: [{ id: "go_to", step: "loads" }] });
  // Loads that reach the part in another load case may cancel each other.
  const cancelled = variant("both", { stress: { rest: 0 }, movement: 0, summary: { maxStress: 0 } });
  expect(ask({ result: resultOf(variant("down", { stress: { rest: 60 } }), cancelled), study: withBoth }).kind).toBe("probably");
  // What rounding leaves of loads that cancel is no stress with a safety factor of its own.
  const rounded = variant("both", { stress: { rest: 3e-16 }, movement: 5e-19 });
  // Its rounding differs from mesh to mesh, which is no doubt about the other cases.
  const noise = check("both", [[3e-16, 9e-16, 2e-16]], ["rest"], [5e-19, 1e-19, 4e-19]);
  const beside = ask({ result: resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 50 } }), rounded), study: withBoth, project: projectWith([check("down", [SETTLED], ["rest"]), check("side", [[48, 49, 50]], ["rest"]), noise], withBoth) });
  expect(beside).toMatchObject({ kind: "yes" });
  expect(ask({ result: resultOf(rounded), study: withBoth })).toMatchObject({ kind: "undecided", sentence: "No load reaches the part.", reasons: ["Nothing in the part is stressed or moves. The loads cancel each other, or are on faces that are held."] });
});

describe("room", () => {
  test("ten times the asked factor lets an open corner stand, and names it", () => {
    const answer = down({ stress: { corner: 60, rest: 13 } });
    expect(answer).toMatchObject({ kind: "probably", openPoints: [{ id: "corner", blocks: false }] });
    expect(answer.reasons).toContain("Stress at the sharp corner has no settled value, but the rest of the part has at least 10 times the asked safety factor, so it does not stand in the way.");
    expect(down({ stress: { corner: 60, rest: 14 } }).kind).toBe("undecided");
  });

  test("does not help a corner that already misses the goal, or a mesh too coarse to show the rest", () => {
    expect(down({ stress: { corner: 200, rest: 13 } })).toMatchObject({ kind: "undecided", openPoints: [{ safetyFactor: "1.38", blocks: true }] });
    expect(down({ stress: { corner: 60, rest: 5 }, tooCoarse: true })).toMatchObject({ kind: "undecided", next: [{ id: "use_finer_mesh" }, { id: "check_finer_meshes" }, { id: "report" }] });
  });

  test("so does a corner that itself carries next to nothing", () => {
    expect(down({ stress: { corner: 5, rest: 60 } })).toMatchObject({ kind: "probably", openPoints: [{ blocks: false }] });
  });
});

describe("an accepted point", () => {
  const records = [check("down", [RISING, SETTLED], ["corner", "rest"])];

  test("lets the rest decide and stays named with its reason", () => {
    const answer = down({ stress: { corner: 110, rest: 60 } }, records, accept("corner"));
    expect(answer).toMatchObject({ kind: "yes", sentence: "With 1 point you accepted. Safety factor 4.6 away from the sharp corner, asked 2.", openPoints: [{ id: "corner", blocks: false, acceptedReason: "The real part has a 4 mm fillet there" }] });
    expect(answer.reasons).toContain("You accepted the sharp corner: The real part has a 4 mm fillet there");
    expect(down({ stress: { corner: 110, rest: 60 } }, [], accept("corner"))).toMatchObject({ kind: "probably", next: [{ id: "check_finer_meshes" }, { id: "report" }] });
  });

  test("is said while another doubt keeps the answer open", () => {
    const answer = down({ stress: { corner: 110, rest: 60 }, tooCoarse: true }, [], accept("corner"));
    expect(answer).toMatchObject({ kind: "undecided", sentence: "With 1 point you accepted. Safety factor 4.6 away from the sharp corner, asked 2." });
  });

  test("does not make up for a goal the rest misses, or for a second open point", () => {
    expect(down({ stress: { corner: 300, rest: 160 } }, [check("down", [[160, 220, 300], [155, 158, 160]], ["corner", "rest"])], accept("corner")).kind).toBe("no");
    expect(down({ stress: { corner: 200, held_edge: 150, rest: 60 } }, [], accept("corner"))).toMatchObject({ kind: "undecided", openPoints: [{ blocks: false }, { blocks: true }] });
  });

  test.each<[string, Partial<StaticStudy>]>([
    ["the material", { materialAssignments: [{ ...baseStudy.materialAssignments[0]!, materialId: "mat-steel" }] }],
    ["a support", { constraints: [{ ...baseStudy.constraints[0]!, selectionRef: "other" }] }],
    ["a load", { loads: [{ ...baseStudy.loads[0]!, parameters: { ...baseStudy.loads[0]!.parameters, value: 20 } }, baseStudy.loads[1]!] }],
    ["a connection", { contacts: [{ id: "k", type: "tie", source: "a", target: "b", kinematics: "small_sliding", status: "ready" }] }]
  ])("lapses when %s changes", (_name, change) => {
    const study = { ...accept("corner"), ...change };
    const answer = down({ stress: { corner: 110, rest: 60 } }, [], study);
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [{ blocks: true, lapsedReason: "The real part has a 4 mm fillet there" }] });
    expect(answer.openPoints[0]!.acceptedReason).toBeUndefined();
  });

  test("outlives another mesh and another goal", () => {
    const study = { ...accept("corner"), goal: { safetyFactor: 3 }, meshSettings: { preset: "fine", status: "complete", meshRef: "new" } } as StaticStudy;
    expect(down({ stress: { corner: 110, rest: 60 } }, [], study)).toMatchObject({ kind: "probably", openPoints: [{ acceptedReason: expect.any(String) }] });
  });
});

describe("without a yes or no", () => {
  test("nothing asked gives the figures", () => {
    const answer = down({ stress: { corner: 110, rest: 60 } }, [], studyWith({ goal: {} }));
    expect(answer).toMatchObject({ kind: "figures", word: "Values", sentence: "Highest stress 60 MPa away from the sharp corner, safety factor 4.6. Moves 0.05 mm.", goals: [], openPoints: [{ blocks: false }] });
  });

  test.each<[string, Partial<CaseValues>, string]>([
    ["gave way", { summary: { nonlinear: { loadFraction: 0.62 } as StructuralResultSummary["nonlinear"] } }, "carries 62% of the applied load"],
    ["is not in balance", { record: { equations: { residual: 1e-11, equilibriumError: 0.05 } } }, "The supports do not push back as hard as the loads push"],
    ["is not solved", { record: { equations: { residual: 1e-2, equilibriumError: 1e-9 } } }, "The equations are not fully solved"]
  ])("the figures say first that the part %s", (_name, values, reason) => {
    const answer = down({ stress: { rest: 60 }, ...values }, [], studyWith({ goal: {} }));
    expect(answer.kind).toBe("figures");
    expect(answer.reasons[0]).toContain(reason);
  });

  test("only movement asked leaves the stress and its corners out of it", () => {
    const answer = down({ stress: { corner: 500, rest: 60 } }, [check("down", [RISING, SETTLED], ["corner", "rest"])], studyWith({ goal: { maxDisplacementMm: 0.1 } }));
    expect(answer).toMatchObject({ kind: "yes", sentence: "Moves 0.05 mm, allowed 0.1 mm.", openPoints: [] });
  });

  test("an outdated result says what changed", () => {
    const result = { ...resultOf(variant("down", { stress: { rest: 300 } }))!, outdatedBy: "Load updated." };
    expect(ask({ result })).toMatchObject({ kind: "outdated", word: "Outdated", sentence: "Load updated. The part still shows the last run.", next: [{ id: "run_again" }] });
    // Its load cases keep their figures, and miss nothing any more.
    const two = resultOf(variant("down", { stress: { rest: 300 } }), variant("side", { stress: { rest: 40 } }));
    expect(ask({ result: two })!.cases.map(({ state }) => state)).toEqual(["missed", "met"]);
    expect(ask({ result: { ...two!, outdatedBy: "Load updated." } })!.cases).toEqual([
      { variantId: "case:down", stress: "300 MPa", safetyFactor: 0.92, state: "open", decides: true, movementMm: 0.05, goals: {}, place: { variantId: "case:down", caseName: "Down", region: "rest", pointMm: [1, 2, 3] } },
      { variantId: "case:side", stress: "40 MPa", safetyFactor: 6.9, state: "open", decides: false, movementMm: 0.05, goals: {}, place: { variantId: "case:side", caseName: "Side", region: "rest", pointMm: [1, 2, 3] } }
    ]);
  });

  test.each<[string, Partial<ResultProvenance>, string]>([
    ["an estimate", { kind: "local_estimate", resultSource: "generated", meshSource: "mock" }, "Estimate, not FEA"],
    ["a benchmark", { kind: "analytical_benchmark" }, "Analytical benchmark"]
  ])("%s keeps its label and says about", (_name, provenance, word) => {
    const answer = down({ stress: { rest: 60 }, summary: { provenance: { ...FROM_SOLVER, ...provenance } as ResultProvenance } }, [check("down", [SETTLED], ["rest"])]);
    expect(answer).toMatchObject({ kind: "about", word, sentence: "Safety factor about 4.6. Moves about 0.05 mm.", goals: [] });
  });

  test("no run yet, and another analysis", () => {
    expect(ask({ result: null })).toMatchObject({ kind: "not_run", next: [{ id: "run" }] });
    expect(answerFor({ project: projectWith(), study: { ...baseStudy, type: "modal_analysis" } as unknown as Study, displayModel, result: null })).toBeNull();
  });
});

test("each goal is held against each load case by itself, also where there is only one", () => {
  const study = studyWith({ goal: { safetyFactor: 2, maxDisplacementMm: 0.1 } });
  const { cases } = ask({ result: resultOf(variant("down", { stress: { rest: 60 }, movement: 0.2 }), variant("side", { stress: { rest: 200 }, movement: 0.05 })), study });
  expect(cases.map(({ state, goals }) => [state, goals])).toEqual([["missed", { safety_factor: "met", movement: "missed" }], ["missed", { safety_factor: "missed", movement: "met" }]]);
  const [only, ...others] = down({ stress: { rest: 60 }, movement: 0.2 }, [], study).cases;
  expect(others).toEqual([]);
  expect(only).toMatchObject({ stress: "60 MPa", movementMm: 0.2, goals: { movement: "missed" } });
  expect(only).not.toHaveProperty("variantId");
});

describe("what the answer hangs on", () => {
  test("is the missed goal, or else the one with the least room, in its worst load case", () => {
    const study = studyWith({ goal: { safetyFactor: 3, maxDisplacementMm: 0.1 } });
    const decides = (stress: number, movement: number) => ask({ result: resultOf(variant("down", { stress: { rest: stress }, movement: 0.02 }), variant("side", { stress: { rest: 40 }, movement })), study }).decides;
    expect(decides(60, 0.04)).toEqual({ quantity: "safety_factor", value: "60 MPa, safety factor 4.6", place: { variantId: "case:down", caseName: "Down", region: "rest", pointMm: [1, 2, 3] } });
    expect(decides(60, 0.08)).toEqual({ quantity: "movement", value: "0.08 mm", place: { variantId: "case:side", caseName: "Side" } });
    expect(decides(100, 0.09)).toMatchObject({ quantity: "safety_factor", place: { caseName: "Down" } });
    // Missed by both, and by the movement more.
    expect(decides(100, 0.2)).toMatchObject({ quantity: "movement", value: "0.2 mm" });
  });

  test("is the corner that keeps it open, beside the stress that is judged, and that one once the corner is accepted", () => {
    const open = down({ stress: { corner: 110, rest: 60 } });
    expect(open).toMatchObject({ kind: "undecided", decides: { value: "110 MPa, safety factor 2.509", place: { region: "corner" } }, judgedStress: { value: "60 MPa, safety factor 4.6", place: { region: "rest" } } });
    const accepted = down({ stress: { corner: 110, rest: 60 } }, [], accept("corner"));
    expect(accepted).toMatchObject({ kind: "probably", decides: { value: "60 MPa, safety factor 4.6", place: { region: "rest" } } });
    // No more than the corner is known.
    const unknown = down({ stress: { corner: 150 } });
    expect(unknown.decides).toMatchObject({ value: "150 MPa, safety factor 1.84", place: { region: "corner" } });
    expect(unknown.judgedStress).toBeUndefined();
  });

  test("marks the load case the sentence names, not the one of a corner that is left out of it", () => {
    const { sentence, decides, cases } = ask({ result: resultOf(variant("down", { stress: { corner: 150, rest: 40 } }), variant("side", { stress: { rest: 60 } })) });
    expect(sentence).toContain("for Side");
    expect(decides!.place).toMatchObject({ caseName: "Down", region: "corner" });
    expect(cases.map((item) => [item.variantId, item.decides])).toEqual([["case:down", false], ["case:side", true]]);
  });

  test("is what finer meshes contradict, in the load case where they do", () => {
    const study = studyWith({ goal: { safetyFactor: 3, maxDisplacementMm: 0.11 } });
    const records = [check("side", [SETTLED], ["rest"], [0.049, 0.05, 0.2])];
    const answer = ask({ result: resultOf(variant("down", { stress: { rest: 60 }, movement: 0.1 }), variant("side", { stress: { rest: 40 }, movement: 0.05 })), study, project: projectWith(records, study) });
    expect(answer!.reasons[0]).toBe("Side: Movement meets the goal on this mesh and misses it on the finest mesh of the check.");
    expect(answer).toMatchObject({ kind: "undecided", decides: { quantity: "movement", value: "0.05 mm", place: { caseName: "Side" } } });
  });

  test("is the load case the sentence names, where the part gives way or is not in balance", () => {
    const nonlinear = { loadFraction: 0.6, loadSteps: 8 } as StructuralResultSummary["nonlinear"];
    const gaveWay = ask({ result: resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 40 }, summary: { nonlinear } })) });
    expect(gaveWay).toMatchObject({ sentence: "Gives way before the full load for Side.", decides: { value: "40 MPa, safety factor 6.9 at 60% of the load", place: { caseName: "Side" } } });
    expect(gaveWay.cases.map(({ state }) => state)).toEqual(["open", "missed"]);
    const unbalanced = ask({ result: resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 40 }, record: { equations: { residual: 6e-11, residualKind: "relative_residual", equilibriumError: 0.2 } } })) });
    expect(unbalanced).toMatchObject({ sentence: "The forces are not in balance for Side.", decides: { place: { caseName: "Side" } } });
  });

  test("leaves a load case open while a corner stands in its way, also beside one that misses the goal", () => {
    const states = (corner?: number) => ask({ result: resultOf(variant("down", { stress: { rest: 200 } }), variant("side", { stress: { ...(corner ? { corner } : {}), rest: 40 } })) }).cases.map(({ state }) => state);
    expect(states()).toEqual(["missed", "met"]);
    expect(states(160)).toEqual(["missed", "open"]);
  });
});

describe("results of earlier versions", () => {
  const before = (peakSite: NonNullable<SolveRecord["stress"]>["peakSite"], stress: number) => down({ stress: { rest: stress }, record: { stress: { elementPeak: stress, ...(peakSite ? { peakSite } : {}) } } });

  test("are judged by their highest stress and its site, and ask for a run where that is not enough", () => {
    expect(before("elsewhere", 60)).toMatchObject({ kind: "probably", next: [{ id: "run_again" }, { id: "report" }] });
    expect(before("elsewhere", 160)).toMatchObject({ kind: "no" });
    expect(before("support_edge", 60)).toMatchObject({ kind: "probably", next: [{ id: "run_again" }, { id: "report" }] });
    const corner = before("inside_corner", 60);
    expect(corner).toMatchObject({ kind: "undecided", sentence: "The highest stress is at the sharp corner, where it has no settled value." });
    expect(actions(corner)).toEqual(["run_again", "use_part_with_fillets", "accept", "report"]);
    expect(before("inside_corner", 10)).toMatchObject({ kind: "probably" });
    expect(before("support_edge", 160)).toMatchObject({ kind: "undecided" });
  });

  test("know nothing of the rest of a load case whose highest stress is at a corner", () => {
    const old = (id: "down" | "side" | "both", stress: number, peakSite: "inside_corner" | "elsewhere") => variant(id, { stress: { rest: stress }, record: { stress: { elementPeak: stress, peakSite } } });
    const result = resultOf(old("down", 53, "inside_corner"), old("side", 15, "elsewhere"), old("both", 70.5, "inside_corner"));
    for (const study of [baseStudy, accept("corner")]) {
      const answer = ask({ result, study, project: projectWith([], study) });
      expect(answer).toMatchObject({ kind: "undecided", sentence: "The highest stress is at the sharp corner for Both, where it has no settled value.", goals: [], next: [{ id: "run_again" }, ...(study === baseStudy ? [{ id: "use_part_with_fillets" }, { id: "accept" }] : []), { id: "report" }] });
      expect(answer.reasons[0]).toBe("This result was saved by an earlier version, which did not keep the highest stress of the rest of the part.");
      expect(answer.loadMultiplier).toBeUndefined();
      expect(answer.cases).toEqual([
        { variantId: "case:down", state: "open", decides: false, movementMm: 0.05, goals: {}, place: { variantId: "case:down", caseName: "Down" } },
        { variantId: "case:side", stress: "15 MPa", safetyFactor: 18.4, state: "open", decides: false, movementMm: 0.05, goals: {}, place: { variantId: "case:side", caseName: "Side", region: "rest" } },
        { variantId: "combination:both", state: "open", decides: true, movementMm: 0.05, goals: {}, place: { variantId: "combination:both", caseName: "Both" } }
      ]);
    }
    const figures = ask({ result, study: studyWith({ goal: {} }) });
    expect(figures).toMatchObject({ kind: "figures", sentence: "Moves 0.05 mm for Down.", next: [{ id: "run_again" }, { id: "report" }] });
    // The corner of the other cases carries less, so the rest of them does as well.
    expect(ask({ result: resultOf(old("down", 53, "inside_corner"), old("side", 60, "elsewhere")) })).toMatchObject({ kind: "undecided", goals: [{ found: "4.6", place: { caseName: "Side" } }] });
    expect(ask({ result: resultOf(old("down", 200, "inside_corner"), old("side", 160, "elsewhere")) })).toMatchObject({ kind: "no", goals: [{ found: "1.725" }] });
  });

  test("say nothing for sure about a shortfall whose place is not known", () => {
    expect(before(undefined, 160)).toMatchObject({ kind: "undecided", next: [{ id: "run_again" }] });
    expect(down({ stress: { rest: 160 }, record: null })).toMatchObject({ kind: "undecided", next: [{ id: "run_again" }] });
    expect(down({ stress: { rest: 60 }, record: null })).toMatchObject({ kind: "probably", next: [{ id: "run_again" }, { id: "report" }] });
  });
});

test("figures are in the units of the project", () => {
  const study = studyWith({ goal: { safetyFactor: 2, maxDisplacementMm: 2.54 } });
  const project = { ...projectWith([], study), unitSystem: "US" as Project["unitSystem"] };
  const answer = ask({ result: resultOf(variant("down", { stress: { rest: 60 }, movement: 1.27 })), study, project });
  expect(answer.sentence).toBe("Safety factor 4.6, asked 2. Moves 0.05 in, allowed 0.1 in.");
  expect(answer.reasons.at(-1)).toBe("Highest stress 8.702 ksi, 20.02 ksi allowed.");
});

describe("the distance from which the stress is judged", () => {
  type Curve = Array<[fromMm: number, stress: number]>;
  const at = (stress: number) => ({ stress, safetyFactor: YIELD / stress, pointMm: [stress, 2, 3] as [number, number, number] });
  /** A place with its curve, the usual distance being 4 mm. */
  const curved = (values: Curve) => ({ ...at(values[0]![1]), bandMm: 4, curve: { usualMm: 4, meshMm: Math.min(4, values[1]?.[0] ?? 0), steps: values.map(([fromMm, stress]) => ({ fromMm, ...at(stress) })) } });
  const withCurves = (regions: StressRegions): CaseValues => ({
    stress: Object.fromEntries(Object.entries(regions).map(([region, peak]) => [region, peak!.stress])),
    record: { stress: { elementPeak: regions.corner?.stress ?? regions.rest!.stress, regions } }
  });
  const corner = (values: Curve, rest = 60): StressRegions => ({ corner: curved(values), rest: at(rest) });
  /** 276 MPa over the stress: 1.15, 1.84, 4.6 and 9.2. */
  const STEEP: Curve = [[0, 240], [2, 150], [4, 60], [8, 30]];
  const from = (judgedFromMm: StaticStudy["judgedFromMm"], study = baseStudy): StaticStudy => ({ ...study, judgedFromMm });
  const onCorner = (study: StaticStudy, records: MeshConvergenceRecord[] = []) => down(withCurves(corner(STEEP)), records, study);
  /** The check of these curves on three meshes. */
  const checkOf = (...meshes: [StressRegions, StressRegions, StressRegions]): MeshConvergenceRecord => {
    const record = check("down", null, []);
    return { ...record, rungs: record.rungs.map((rung, mesh) => ({ ...rung, regions: meshes[mesh]!, rawElementPeakVonMises: meshes[mesh]!.corner!.stress })) };
  };

  test("does not pass the stress against yield where what lies nearer than the chosen distance is past it", () => {
    const study = { ...accept("corner", studyWith({ goal: { safetyFactor: 1.2 } })), judgedFromMm: { corner: 8 } };
    const { yields } = down(withCurves(corner([[0, 500], [4, 300], [8, 200]], 300)), [], study);
    expect(yields).toMatchObject({ value: "109%", status: "check" });
  });

  test("nobody chose one: the answer is the one without the curve", () => {
    const { curve: _curve, ...without } = curved(STEEP);
    expect(onCorner(baseStudy)).toEqual(down(withCurves({ corner: without, rest: at(60) })));
  });

  test("farther out the point stays open, and every text says from where on", () => {
    const answer = onCorner(from({ corner: 8 }));
    expect(answer).toMatchObject({
      kind: "undecided", sentence: "Safety factor 9.2 from 8 mm beyond the sharp corner, asked 2.",
      openPoints: [{ id: "corner", blocks: true, judgedFrom: { mm: 8, text: "8 mm" }, leftOutWithin: { mm: 8, text: "8 mm" } }],
      goals: [{ found: "9.2", place: { region: "rest", pointMm: [30, 2, 3] } }],
      judgedStress: { value: "30 MPa, safety factor 9.2" }
    });
    expect(answer.reasons).toContain("Highest stress 30 MPa from 8 mm beyond the sharp corner, 138 MPa allowed.");
    expect(placeText({ region: "rest" }, answer.openPoints)).toBe("From 8 mm beyond the sharp inside corner");
    expect(pointDetails(answer.openPoints[0]!)).toEqual(["Stress within 8 mm of it is left out."]);
  });

  test("nearer more is judged, and a shortfall there is one", () => {
    expect(onCorner(from({ corner: 2 }))).toMatchObject({ kind: "no", sentence: "Safety factor 1.84 from 2 mm beyond the sharp corner, asked 2.", goals: [{ state: "missed", place: { pointMm: [150, 2, 3] } }], openPoints: [{ id: "corner" }] });
    // Between two steps the nearer one counts.
    expect(onCorner(from({ corner: 3.9 })).goals[0]!.found).toBe("1.84");
  });

  test("nearer than its elements are large, it says that it is the stress of the corner itself, and a finer mesh helps", () => {
    const answer = onCorner(from({ corner: 1 }));
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 1.15 from 1 mm beyond the sharp corner, asked 2." });
    expect(answer.reasons).toContain("The elements at the sharp corner are too large to show the stress from 1 mm on, so this is the one at the sharp corner itself.");
    expect(actions(answer)).toEqual(["use_finer_mesh", "report"]);
    expect(actions(onCorner(from({ corner: 2 })))).toEqual(["report"]);
    // The highest stress near the corner can also be beyond the distance, as at a hole beside it. A finer mesh does not change that.
    const beside = corner([[0, 240], [2.5, 60]]);
    beside.corner!.curve!.meshMm = 1;
    const atHole = down(withCurves(beside), [], from({ corner: 2 }));
    expect(atHole).toMatchObject({ kind: "no", next: [{ id: "report" }] });
    expect(atHole.reasons.join()).not.toContain("too large");
  });

  test("farther out nothing is hidden: a shortfall that is left out keeps the answer open", () => {
    // The corner has ample room, a hole 6 mm from it misses the goal.
    const hole: StressRegions = { corner: { ...curved([[0, 150], [8, 5]]), ...at(10) }, rest: at(150) };
    expect(down(withCurves(hole))).toMatchObject({ kind: "no" });
    const answer = down(withCurves(hole), [], from({ corner: 8 }));
    expect(answer).toMatchObject({ kind: "undecided", openPoints: [{ blocks: true, stress: "150 MPa", safetyFactor: "1.84", place: { pointMm: [150, 2, 3] } }] });
    expect(answer.openPoints[0]!.note).toContain("On this mesh the highest stress left out is 150 MPa, a safety factor of 1.84.");
    expect(answer).not.toHaveProperty("loadMultiplier");
  });

  test("farther out no distance makes an open point stand aside, however little stress is left beyond it", () => {
    // The corner has 4.6 times its strength. Beyond 16 mm the rest has 34, more than ten times what is asked, from the usual distance on only 6.9.
    const values = withCurves(corner([[0, 60], [4, 40], [16, 8]], 40));
    for (const mm of [undefined, 4, 5, 16, 30]) expect(down(values, [], from(mm === undefined ? undefined : { corner: mm }))).toMatchObject({ kind: "undecided", openPoints: [{ blocks: true }] });
  });

  test("at zero the corner itself is a finding, with the warning that finer meshes raise it", () => {
    const answer = onCorner(from({ corner: 0 }));
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 1.15, asked 2.", openPoints: [], goals: [{ place: { region: "corner" } }] });
    expect(answer.reasons).toContain("Stress at the sharp corner is judged here as it is on this mesh. It rises with every finer mesh.");
    expect(actions(answer)).toEqual(["use_part_with_fillets", "report"]);
  });

  test("a finer mesh is not offered for the corner itself, but where the rest still changes", () => {
    const rising = checkOf(corner([[0, 60], [4, 38]], 38), corner([[0, 80], [4, 39]], 39), corner([[0, 110], [4, 40]], 40));
    const run = withCurves(corner([[0, 110], [4, 40]], 40));
    const atCorner = down(run, [rising], from({ corner: 0 }));
    // One more step like the last one, 27 percent, gives 151 MPa: more than the 138 allowed.
    expect(atCorner).toMatchObject({ kind: "undecided", openPoints: [] });
    expect(atCorner.reasons[0]).toContain("one more step like it misses the goal");
    expect(actions(atCorner)).toEqual(["use_part_with_fillets", "report"]);
    const withRoom = down(run, [rising], from({ corner: 0 }, studyWith({ goal: { safetyFactor: 1.2 } })));
    expect(withRoom).toMatchObject({ kind: "probably", meshes: { value: "Still open" }, next: [{ id: "use_part_with_fillets" }, { id: "report" }] });
    expect(withRoom.reasons[0]).toBe("Stress still changes with the mesh, by 27% in the last step.");
    const restRises = checkOf(corner([[0, 60], [2, 40]], 38), corner([[0, 80], [2, 60]], 39), corner([[0, 130], [2, 100]], 40));
    expect(actions(down(withCurves(corner([[0, 130], [2, 100]], 40)), [restRises], from({ corner: 2 })))).toContain("use_finer_mesh");
  });

  test("a corner that settles needs no warning", () => {
    const settled = checkOf(corner([[0, 57]], 40), corner([[0, 59.6]], 40), corner([[0, 60]], 40));
    const answer = down(withCurves(corner([[0, 60]], 40)), [settled], from({ corner: 0 }));
    expect(answer).toMatchObject({ kind: "yes", sentence: "Safety factor 4.6, asked 2." });
    expect(answer.reasons.join()).not.toContain("rises with every finer mesh");
  });

  test("the meshes of a check are compared from the same distance on", () => {
    const meshes = checkOf(corner([[0, 100], [2, 70]], 20), corner([[0, 140], [2, 80]], 20), corner([[0, 200], [2, 81]], 20));
    const accepted = accept("corner", from({ corner: 2 }));
    expect(down(withCurves(corner([[0, 200], [2, 81]], 20)), [meshes], { ...accepted, acceptedPoint: { ...accepted.acceptedPoint!, judgedFromMm: 2 } })).toMatchObject({ kind: "yes", meshes: { value: "Agree" } });
    const older = { ...meshes, rungs: meshes.rungs.map((rung) => ({ ...rung, regions: regionsOf({ corner: rung.regions!.corner!.stress, rest: 20 }) })) };
    expect(down(withCurves(corner([[0, 200], [2, 81]], 20)), [older], { ...accepted, acceptedPoint: { ...accepted.acceptedPoint!, judgedFromMm: 2 } }))
      .toMatchObject({ kind: "probably", next: [{ id: "check_finer_meshes" }, { id: "report" }] });
  });

  test("an accepted point lapses when more is left out than it was accepted for, and only then", () => {
    const study = accept("corner");
    expect(onCorner(study)).toMatchObject({ kind: "probably", openPoints: [{ acceptedReason: "The real part has a 4 mm fillet there" }] });
    expect(onCorner(from({ corner: 3 }, studyWith({ ...study, goal: { safetyFactor: 1.5 } }))).openPoints[0]).toMatchObject({ acceptedReason: expect.any(String) });
    const lapsed = onCorner(from({ corner: 8 }, study));
    expect(lapsed).toMatchObject({ kind: "undecided", openPoints: [{ blocks: true, lapsedReason: "The real part has a 4 mm fillet there", lapsedFrom: "4 mm" }] });
    expect(lapsed.openPoints[0]).not.toHaveProperty("acceptedReason");
    expect(pointDetails(lapsed.openPoints[0]!)[1]).toBe("It was accepted with less left out, only within 4 mm of it: The real part has a 4 mm fillet there");
    // Accepted for 8 mm it holds there and for the usual 4 mm.
    const wide = { ...study, acceptedPoint: { ...study.acceptedPoint!, judgedFromMm: 8 } };
    for (const chosen of [from({ corner: 8 }, wide), wide]) expect(onCorner(chosen).openPoints[0]!.acceptedReason).toBeDefined();
    // Accepted for less than the usual distance it does not hold for that.
    expect(onCorner({ ...study, acceptedPoint: { ...study.acceptedPoint!, judgedFromMm: 3 } }).openPoints[0]).toMatchObject({ lapsedReason: expect.any(String), lapsedFrom: "3 mm" });
    // The distance of the solve has more digits than its text: typed as it reads it is the same.
    const uneven = corner(STEEP);
    uneven.corner!.curve!.usualMm = 7.0567;
    expect(down(withCurves(uneven), [], from({ corner: 7.057 }, study)).openPoints[0]).toMatchObject({ judgedFrom: { text: "7.057 mm" }, acceptedReason: expect.any(String) });
  });

  test("a result without the curve keeps the usual distance and says that a new run is needed", () => {
    const answer = down({ stress: { corner: 240, rest: 60 } }, [], from({ corner: 8 }));
    expect(answer).toMatchObject({ kind: "undecided", sentence: "Safety factor 4.6 away from the sharp corner, asked 2.", openPoints: [{ leftOutWithin: { mm: 4, text: "4 mm" } }] });
    expect(answer.openPoints[0]).not.toHaveProperty("judgedFrom");
    expect(answer.reasons).toContain("This result was saved by an earlier version, so its stress is judged from the usual distance. Run it again to judge it from the one you chose.");
  });

  test("a corner and a held edge each have their own", () => {
    const both: StressRegions = { corner: curved(STEEP), held_edge: curved([[0, 200], [2, 100], [4, 60], [8, 40]]), rest: at(60) };
    const answers = (judgedFromMm?: StaticStudy["judgedFromMm"]) => down(withCurves(both), [], from(judgedFromMm));
    expect(answers().sentence).toBe("Safety factor 4.6 away from the sharp corner and the edge of the held face, asked 2.");
    expect(answers({ corner: 8 }).sentence).toBe("Safety factor 9.2 from 8 mm beyond the sharp corner and away from the edge of the held face, asked 2.");
    expect(answers({ held_edge: 2 }).sentence).toBe("Safety factor 2.76 from 2 mm beyond the edge of the held face and away from the sharp corner, asked 2.");
    expect(answers({ corner: 8, held_edge: 8 }).sentence).toBe("Safety factor 9.2 from 8 mm beyond the sharp corner and from 8 mm beyond the edge of the held face, asked 2.");
    const atEdge = answers({ held_edge: 0 });
    expect(atEdge).toMatchObject({ kind: "no", openPoints: [{ id: "corner" }], goals: [{ place: { region: "held_edge" } }] });
    expect(actions(atEdge)).toEqual(["report"]);
  });

  test("every load case and combination is judged from it, and the load multiplier follows", () => {
    const result = resultOf(variant("down", withCurves(corner(STEEP))), variant("side", withCurves(corner([[0, 100], [4, 20], [8, 15]], 20))), variant("both", withCurves(corner([[0, 300], [2, 170], [4, 69], [8, 40]], 69))));
    const answerAt = (mm: number | undefined) => {
      const accepted = accept("corner");
      return ask({ result, study: { ...accepted, ...(mm === undefined ? {} : { judgedFromMm: { corner: mm } }), acceptedPoint: { ...accepted.acceptedPoint!, judgedFromMm: 8 } } });
    };
    expect(answerAt(undefined).cases.map(({ stress }) => stress)).toEqual(["60 MPa", "20 MPa", "69 MPa"]);
    expect(answerAt(8).cases.map(({ stress, state }) => [stress, state])).toEqual([["30 MPa", "met"], ["15 MPa", "met"], ["40 MPa", "met"]]);
    expect(answerAt(2).cases.map(({ state }) => state)).toEqual(["missed", "met", "missed"]);
    expect(answerAt(undefined).loadMultiplier).toBeCloseTo(2, 9);
    expect(answerAt(8).loadMultiplier).toBeCloseTo(3.45, 9);
  });

  test("how far the part moves beyond yield does not depend on it", () => {
    const study = { ...accept("corner"), goal: { safetyFactor: 0.5, maxDisplacementMm: 1 } };
    const values = withCurves(corner([[0, 500], [4, 300], [8, 200]], 300));
    expect(down(values, [], from({ corner: 8 }, study))).toMatchObject({ kind: "undecided", sentence: "The material yields before this load, so the part moves more than calculated." });
  });
});

describe("what a check with finer meshes solves", () => {
  test("is named also while the answer asks for something else first", () => {
    const held = down({ stress: { corner: 180, rest: 60 } });
    expect(actions(held)).toEqual(["use_part_with_fillets", "accept", "check_finer_meshes", "report"]);
    expect(held.meshSteps).toEqual([{ id: "check_finer_meshes", caseId: "down" }]);
    // The corner hides that the rest still rises.
    const rising = down({ stress: { corner: 180, rest: 60 } }, [check("down", [[100, 140, 180], [50, 56, 60]], ["corner", "rest"])]);
    expect(actions(rising)).toEqual(["use_part_with_fillets", "accept", "report"]);
    expect(rising.meshSteps).toEqual([{ id: "use_finer_mesh", beyondCheck: true }]);
  });

  test("has the comparisons of all load cases first, and one finer mesh for all of them", () => {
    const result = resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 40 } }));
    const answer = ask({ result, project: projectWith([check("down", [[50, 56, 60]], ["rest"])]) });
    expect(answer.meshSteps).toEqual([{ id: "check_finer_meshes", caseId: "side" }, { id: "use_finer_mesh", beyondCheck: true }]);
  });

  test("goes past the comparison where its last two meshes differ, whatever mesh this run is on", () => {
    // The finest meets the goal and this run misses it.
    const answer = down({ stress: { rest: 150 } }, [check("down", [[150, 145, 130]], ["rest"])]);
    expect(answer).toMatchObject({ kind: "undecided", meshSteps: [{ id: "use_finer_mesh", beyondCheck: true }] });
  });

  test("knows which typed element size the comparison has reached", () => {
    const records = [check("down", [[50, 56, 60]], ["rest"])];
    // As many elements as the medium mesh of 1242, where the fine one has 2880.
    const typed = studyWith({ meshSettings: { ...baseStudy.meshSettings, targetSizeMm: 10 } });
    expect(down({ stress: { rest: 60 }, record: { mesh: { elementType: "Tet10", nodes: 2_500, elements: 1_242, totalDofs: 7_500, freeDofs: 7_000 } } }, records, typed).comparedSizeMm).toBeCloseTo(7.555, 3);
    expect(down({ stress: { rest: 60 } }, records).comparedSizeMm).toBeUndefined();
    // Also where the meshes are too alike to be compared.
    const alike = { ...records[0]!, rungs: records[0]!.rungs.map((rung, mesh) => ({ ...rung, actualElementCount: [1_200, 1_242, 2_880][mesh]! })) };
    const answer = down({ stress: { rest: 60 }, record: { mesh: { elementType: "Tet10", nodes: 2_500, elements: 1_242, totalDofs: 7_500, freeDofs: 7_000 } } }, [alike], typed);
    expect(answer.meshSteps).toEqual([{ id: "use_finer_mesh", beyondCheck: true }]);
    expect(answer.comparedSizeMm).toBeCloseTo(7.555, 3);
  });

  test("is nothing once the meshes agree, only a comparison for a shortfall, and absent where a figure means nothing", () => {
    expect(down({ stress: { rest: 60 } }, [check("down", [SETTLED], ["rest"])]).meshSteps).toBeUndefined();
    expect(down({ stress: { rest: 200 } })).toMatchObject({ kind: "no", meshSteps: [{ id: "check_finer_meshes", caseId: "down" }] });
    expect(down({ stress: { rest: 60 }, record: { equations: { residual: 1, residualKind: "relative_residual", equilibriumError: 1 } } })).toMatchObject({ kind: "undecided", next: [{ id: "go_to" }] });
    expect(down({ stress: { rest: 60 }, record: { equations: { residual: 1, residualKind: "relative_residual", equilibriumError: 1 } } }).meshSteps).toBeUndefined();
  });
});

describe("how far the stress is from yield", () => {
  test("is one of the checks, away from the places that have no settled stress", () => {
    expect(down({ stress: { corner: 300, rest: 60 } }).yields).toEqual({ id: "yield", label: "Stress against yield", value: "22%", status: "pass", detail: "Closest to yield is 60 MPa away from the sharp corner. The material there yields at 276 MPa." });
    expect(down({ stress: { rest: 300 } }).yields).toMatchObject({ value: "109%", status: "check", detail: "Closest to yield is 300 MPa. The material there yields at 276 MPa. The material yields before this load, so the part moves more than calculated." });
  });

  test("counts a place that finer meshes have settled, as the safety factor beside it does", () => {
    const edge = down({ stress: { held_edge: 180, rest: 60 } }, [check("down", [[176, 179, 180], [57, 59, 60]], ["held_edge", "rest"])], studyWith({ goal: { safetyFactor: 1.5 } }));
    expect(edge).toMatchObject({ kind: "yes", sentence: "Safety factor 1.533, asked 1.5.", settledPlaces: ["held_edge"], yields: { value: "65%", status: "pass" } });
    const corner = down({ stress: { corner: 400, rest: 60 } }, [check("down", [[390, 398, 400], [57, 59, 60]], ["corner", "rest"])], studyWith({ goal: { safetyFactor: 0.5 } }));
    expect(corner.yields).toMatchObject({ value: "145%", status: "check", detail: "Closest to yield is 400 MPa. The material there yields at 276 MPa." });
  });

  test("says that it leaves places out where no stress is asked for", () => {
    const moves = down({ stress: { corner: 400, held_edge: 500, rest: 60 } }, [], studyWith({ goal: { maxDisplacementMm: 1 } }));
    expect(moves.yields).toMatchObject({ value: "22%", detail: "Closest to yield is 60 MPa away from sharp corners and held edges. The material there yields at 276 MPa." });
  });

  test("names the load case, and speaks of the place with the least room rather than of the highest stress", () => {
    const answer = ask({ result: resultOf(variant("down", { stress: { rest: 60 } }), variant("side", { stress: { rest: 200 } })) });
    expect(answer.yields).toMatchObject({ value: "72%", detail: "Closest to yield is 200 MPa for Side. The material there yields at 276 MPa." });
  });

  test("is left out where the run does not say", () => {
    expect(down({ stress: { rest: 60 }, record: null }).yields).toBeUndefined();
  });
});
