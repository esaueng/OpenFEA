import { describe, expect, test } from "vitest";
import type { DisplayModel, MeshConvergenceRecord, ResultProvenance, ResultSummary, RunHistoryRecord, StressRegions, StructuralResultSummary, Study } from "@openfea/schema";
import { convergenceSetupFingerprint } from "../meshConvergence";
import { compareRuns, comparedRun, comparedRunOfRecord, sharedCases, type Comparison, type ComparedCase, type RunJudging } from "./compare";

type StaticStudy = Extract<Study, { type: "static_stress" }>;
type Regions = { [Region in keyof StressRegions]: number };

/** The yield strength of the material in MPa. */
const YIELD = 276;
const FROM_SOLVER: ResultProvenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };
const displayModel = { id: "part", name: "Part", bodyCount: 1, faces: [], dimensions: { x: 100, y: 40, z: 80, units: "mm" } } as unknown as DisplayModel;
const study = {
  id: "study", projectId: "project", name: "Study", type: "static_stress", geometryScope: [], namedSelections: [], contacts: [],
  materialAssignments: [{ id: "m", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
  constraints: [{ id: "c", type: "fixed", selectionRef: "f", parameters: {}, status: "complete" }],
  loads: [{ id: "l1", type: "force", selectionRef: "g", parameters: { value: 10, units: "N", direction: [0, 0, -1] }, status: "complete" }],
  loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["l1"] }],
  loadCombinations: [], meshSettings: { preset: "medium", status: "complete" }, solverSettings: {}, validation: [], runs: []
} as unknown as StaticStudy;

interface Values {
  stress?: Regions;
  bandMm?: number;
  movement?: number;
  nodes?: number;
  summary?: Partial<StructuralResultSummary>;
}

function structural({ stress = { rest: 50 }, bandMm = 4, movement = 0.05, nodes = 5000, summary }: Values = {}): StructuralResultSummary {
  const peaks = Object.entries(stress).map(([region, value]) => [region, { stress: value, safetyFactor: YIELD / value, pointMm: [1, 2, 3], ...(region === "rest" ? {} : { bandMm }) }]);
  const maxStress = Math.max(...Object.values(stress));
  return {
    maxStress, maxStressUnits: "MPa", maxDisplacement: movement, maxDisplacementUnits: "mm", safetyFactor: YIELD / maxStress, reactionForce: 10, reactionForceUnits: "N", provenance: FROM_SOLVER,
    peakLocations: { displacement: { surfaceMeshId: "surface", surfaceNodeIndex: 7 } },
    solveRecord: {
      version: 1,
      mesh: { elementType: "Tet10", nodes, elements: nodes, totalDofs: 3 * nodes, freeDofs: 3 * nodes },
      equations: { residual: 1e-11, residualKind: "relative_residual", equilibriumError: 1e-12 },
      stress: { elementPeak: maxStress, regions: Object.fromEntries(peaks) }
    },
    ...summary
  } as StructuralResultSummary;
}

const recordOf = (runId: string, patch: Partial<RunHistoryRecord> = {}): RunHistoryRecord => ({
  version: 1, runId, studyId: "study", finishedAt: "2026-01-01T00:00:00.000Z", figures: [], setupDigest: "same",
  setup: [{ key: "geometry", label: "Geometry", parts: ["part.step"], digest: "part" }, { key: "load:l1", label: "Load 1", parts: ["10 N"], digest: "10" }],
  ...patch
});

interface RunPatch {
  cases?: Array<Omit<ComparedCase, "figures" | "summary"> & { summary: ResultSummary }>;
  study?: Study;
  records?: MeshConvergenceRecord[];
  record?: Partial<RunHistoryRecord>;
  fingerprint?: string;
}

function run(number: number, summary: ResultSummary = structural(), patch: RunPatch = {}) {
  const solved = patch.study ?? study;
  const judging: RunJudging = { project: { geometryFiles: [], studies: [solved], unitSystem: "SI", convergenceRecords: patch.records ?? [] }, study: solved, displayModel, setupFingerprint: patch.fingerprint ?? `setup ${number}` };
  return comparedRun({ runId: `run-${number}`, name: `Run ${number}`, cases: patch.cases ?? [{ id: "", name: "", summary }], judging, record: recordOf(`run-${number}`, patch.record) });
}

const compare = (left: ReturnType<typeof run>, right: ReturnType<typeof run>, unitSystem: "SI" | "US" = "SI", cases = [left.cases[0]!.id, right.cases[0]!.id]): Comparison =>
  compareRuns({ run: left, caseId: cases[0]! }, { run: right, caseId: cases[1]! }, unitSystem);
const sentence = (comparison: Comparison, id = "stress") => comparison.quantities.find((quantity) => quantity.id === id)?.sentence;
const texts = ({ limits }: Comparison) => limits.map(({ text }) => text);
/** Two runs on one mesh of one part, so that no mesh stands between them. */
const stresses = (left: number, right: number) => sentence(compare(run(1, structural({ stress: { rest: left } })), run(2, structural({ stress: { rest: right } }))));

/** A check with finer meshes whose values settle at the last one, or keep rising. */
function check(rest: [number, number, number], nodes: number, movement: [number, number, number] = [0.049, 0.05, 0.05]): MeshConvergenceRecord {
  return {
    id: "check", studyId: "study", caseId: "down", createdAt: "", completedAt: "", classification: "unconverged",
    setupFingerprint: convergenceSetupFingerprint({ project: { geometryFiles: [], studies: [study] }, study, caseId: "down", displayModel }),
    rungs: (["coarse", "medium", "fine"] as const).map((requestedPreset, mesh) => ({
      requestedPreset, status: "complete", elementType: "Tet10", actualElementCount: [nodes / 14, nodes / 4, nodes][mesh]!, actualNodeCount: nodes, totalDofs: 3 * nodes, freeDofs: 3 * nodes, actualMeshSizeMm: 10,
      maxDisplacement: movement[mesh]!, displacementUnits: "mm", rawElementPeakVonMises: rest[mesh]!, stressUnits: "MPa", regions: { rest: { stress: rest[mesh]!, safetyFactor: YIELD / rest[mesh]!, pointMm: [1, 2, 3] } }
    }))
  };
}

describe("the sentence", () => {
  test("is told from the higher side, whichever that is", () => {
    expect(stresses(56.1, 146)).toBe("Run 2 is stressed 2.6 times as high as Run 1: 146 against 56.1 MPa.");
    expect(stresses(146, 56.1)).toBe("Run 1 is stressed 2.6 times as high as Run 2: 146 against 56.1 MPa.");
  });

  test.each([
    [56.1, 57, "Run 2 is stressed about as high as Run 1: 57 against 56.1 MPa."],
    [56.1, 56.1, "Run 1 and Run 2 are stressed the same: 56.1 MPa."],
    [56.1, 56.11, "Run 1 and Run 2 are stressed the same: 56.11 MPa."],
    [50, 56, "Run 2 is stressed 1.12 times as high as Run 1: 56 against 50 MPa."],
    [1, 146, "Run 2 is stressed 146 times as high as Run 1: 146 against 1 MPa."],
    [37, 41000, "Run 2 is stressed up to 41,000 MPa, Run 1 up to 37 MPa."],
    [0.0001, 146, "Run 2 is stressed up to 146 MPa, Run 1 up to 0.0001 MPa."],
    [0, 146, "Run 2 is stressed up to 146 MPa, Run 1 not at all."],
    [0, 0, "Neither is stressed."]
  ])("for %d against %d MPa", (left, right, expected) => {
    expect(stresses(left, right)).toBe(expected);
  });

  test("names every figure in its own words", () => {
    const comparison = compare(run(1, structural({ stress: { rest: 50 }, movement: 0.1 })), run(2, structural({ stress: { rest: 100 }, movement: 0.25 })));
    expect(comparison.quantities.map(({ id, mode, left, right, change }) => [id, mode, left, right, change])).toEqual([
      ["stress", "stress", "50 MPa", "100 MPa", "+100%"],
      ["displacement", "displacement", "0.1 mm", "0.25 mm", "+150%"],
      ["safety_factor", "safety_factor", "5.52", "2.76", "−50%"]
    ]);
    expect(sentence(comparison, "displacement")).toBe("Run 2 moves 2.5 times as far as Run 1: 0.25 against 0.1 mm.");
    expect(sentence(comparison, "safety_factor")).toBe("Run 1 has 2 times the safety factor of Run 2: 5.52 against 2.76.");
  });

  test("uses the units of the project", () => {
    const comparison = compare(run(1, structural({ movement: 25.4 })), run(2, structural({ stress: { rest: 100 }, movement: 50.8 })), "US");
    expect(sentence(comparison)).toBe("Run 2 is stressed 2 times as high as Run 1: 14.5 against 7.252 ksi.");
    expect(sentence(comparison, "displacement")).toBe("Run 2 moves 2 times as far as Run 1: 2 against 1 in.");
  });
});

describe("other analyses", () => {
  const ofType = (type: Study["type"]) => ({ ...study, type }) as Study;
  const thermal = (maxTemperature: number) => ({ analysisType: "steady_state_thermal", maxTemperature, minTemperature: 20, temperatureUnits: "°C", maxHeatFlux: maxTemperature / 100, heatFluxUnits: "W/mm^2", provenance: FROM_SOLVER }) as unknown as ResultSummary;
  const modal = (frequencyHz: number) => ({ analysisType: "modal_analysis", modes: [{ modeIndex: 1, frequencyHz }], provenance: FROM_SOLVER }) as unknown as ResultSummary;
  const buckling = (loadFactor: number) => ({ analysisType: "linear_buckling", modes: [{ modeIndex: 1, loadFactor }], reference: { maxStress: 10, maxStressUnits: "MPa", maxDisplacement: 0.1, maxDisplacementUnits: "mm" }, provenance: FROM_SOLVER }) as unknown as ResultSummary;

  const compared = (type: Study["type"], left: ResultSummary, right: ResultSummary, unitSystem?: "US") => compare(run(1, left, { study: ofType(type), record: { mesh: { nodes: 9, elements: 9 } } }), run(2, right, { study: ofType(type), record: { mesh: { nodes: 9, elements: 9 } } }), unitSystem);

  test("temperatures differ by degrees and never by a ratio", () => {
    const comparison = compared("steady_state_thermal", thermal(40), thermal(80));
    expect(sentence(comparison, "temperature")).toBe("Run 2 gets 40 °C hotter than Run 1 on this mesh: 80 against 40 °C.");
    expect(comparison.quantities[0]).toMatchObject({ id: "temperature", mode: "temperature", change: "+40°" });
    expect(sentence(comparison, "heat_flux")).toBe("Run 2 has 2 times the highest heat flux of Run 1 on this mesh: 800,000 against 400,000 W/m².");
    expect(sentence(compared("steady_state_thermal", thermal(40), thermal(80), "US"), "temperature")).toBe("Run 2 gets 72 °F hotter than Run 1 on this mesh: 176 against 104 °F.");
    expect(sentence(compared("steady_state_thermal", thermal(-10), thermal(5)), "temperature")).toBe("Run 2 gets 15 °C hotter than Run 1 on this mesh: 5 against -10 °C.");
    expect(sentence(compared("steady_state_thermal", thermal(0), thermal(0)), "temperature")).toBe("Run 1 and Run 2 get equally hot on this mesh: 0 °C.");
  });

  test("frequencies and buckling factors", () => {
    expect(sentence(compared("modal_analysis", modal(120), modal(92)), "frequency")).toBe("Run 1 first vibrates at 1.3 times the frequency of Run 2 on this mesh: 120 against 92 Hz.");
    expect(sentence(compared("modal_analysis", modal(120), modal(0)), "frequency")).toBe("Run 1 first vibrates at 120 Hz, Run 2 at 0 Hz.");
    expect(sentence(compared("linear_buckling", buckling(3), buckling(4.2)), "load_factor")).toBe("Run 2 has 1.4 times the buckling load factor of Run 1 on this mesh: 4.2 against 3.");
    const far = compared("linear_buckling", buckling(3), buckling(6e6));
    expect(sentence(far, "load_factor")).toBe("Run 2 has a buckling load factor of 6,000,000, Run 1 of 3.");
    // Not "−100%" the other way round.
    expect(far.quantities[0]!.change).toBeNull();
  });

  test("a frequency response says that each is at its own worst frequency", () => {
    const shaken = (peakFrequencyHz: number) => structural({ summary: { frequencyResponse: { peakFrequencyHz, modeFrequenciesHz: [] } as never } });
    const comparison = compared("harmonic_response", shaken(100), shaken(150));
    expect(sentence(comparison, "resonance")).toBe("Run 2 is at its worst at 1.5 times the frequency of Run 1 on this mesh: 150 against 100 Hz.");
    expect(texts(comparison)).toContain("Each is taken at its own worst frequency.");
  });

  test("two different ones say nothing about each other", () => {
    const comparison = compare(run(1), run(2, modal(100), { study: ofType("modal_analysis") }));
    expect(comparison).toMatchObject({ refused: "Run 1 and Run 2 are different analyses.", quantities: [] });
  });
});

describe("what the meshes leave open", () => {
  const cases = (summary: ResultSummary) => [{ id: "case:down", name: "Down", kind: "case" as const, caseId: "down", summary }];
  /** On the finest mesh of its check. */
  const checked = (number: number, stress: number, rest: [number, number, number], nodes: number, movement = 0.05) => {
    const summary = structural({ stress: { rest: stress }, movement, nodes });
    return run(number, summary, { cases: cases(summary), records: [check(rest, nodes)] });
  };

  test("is said in the sentence where nobody measured it", () => {
    const comparison = compare(run(1), run(2, structural({ stress: { rest: 130 }, nodes: 9000 })));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2.6 times as high as Run 1 on these meshes: 130 against 50 MPa.");
    expect(texts(comparison)).toEqual(["How much finer meshes would change the result of Run 1 and Run 2 has not been checked, so a part of the difference can come from the meshes."]);
  });

  test("is no reason to doubt two runs on one mesh that are highest at the same place", () => {
    expect(compare(run(1), run(2, structural({ stress: { rest: 60 } }))).limits).toEqual([]);
  });

  test("differs with the place even on one mesh", () => {
    // A push and a bend are off by different shares of their stress.
    const elsewhere = structural({ stress: { rest: 60 } });
    elsewhere.solveRecord!.stress!.regions!.rest!.pointMm = [40, 2, 3];
    const comparison = compare(run(1), run(2, elsewhere));
    expect(sentence(comparison)).toBe("Run 2 is stressed 1.2 times as high as Run 1 on this mesh: 60 against 50 MPa.");
    expect(texts(comparison)).toEqual(["How much finer meshes would change the stress of Run 1 and Run 2 has not been checked, so a part of the difference can come from the mesh."]);
    expect(sentence(comparison, "displacement")).toBe("Run 1 and Run 2 move the same distance: 0.05 mm.");
  });

  test("a difference that a finer mesh can take away is not told as one", () => {
    // Off by 5% in the last step each, for a difference of 6%.
    const comparison = compare(checked(1, 50, [42, 47.5, 50], 5000), checked(2, 53, [44, 50.3, 53], 9000));
    expect(sentence(comparison)).toBe("Run 2 and Run 1 differ by less than their meshes can tell: 53 against 50 MPa.");
    expect(texts(comparison)[0]).toMatch(/^Finer meshes can still change the stress by up to [\d.]+% in Run 1 and by up to [\d.]+% in Run 2\.$/);
  });

  test("a large difference stands where both meshes have settled", () => {
    const comparison = compare(checked(1, 50, [49, 49.9, 50], 5000), checked(2, 130, [128, 129.8, 130], 9000));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2.6 times as high as Run 1: 130 against 50 MPa.");
  });

  test("a run that is far from the finest mesh of its check is as uncertain as that", () => {
    const comparison = compare(checked(1, 40, [49, 49.9, 50], 5000), checked(2, 50, [49, 49.9, 50], 9000));
    expect(sentence(comparison)).toBe("Run 2 and Run 1 differ by less than their meshes can tell: 50 against 40 MPa.");
  });

  test("a stress that keeps rising has no settled value", () => {
    const comparison = compare(checked(1, 50, [49, 49.9, 50], 5000), checked(2, 130, [60, 90, 130], 9000));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2.6 times as high as Run 1 on these meshes: 130 against 50 MPa.");
    expect(texts(comparison)).toContain("The stress of Run 2 keeps rising with finer meshes, so it has no settled value.");
    // Its movement has settled all the same.
    expect(sentence(comparison, "displacement")).toBe("Run 1 and Run 2 move the same distance: 0.05 mm.");
  });

  test("the safety factor is held against its own values, where the strengths differ", () => {
    const strong = structural({ stress: { rest: 53 }, nodes: 9000 });
    strong.solveRecord!.stress!.regions!.rest!.safetyFactor = 20;
    const comparison = compare(checked(1, 50, [42, 47.5, 50], 5000), run(2, strong, { cases: cases(strong), records: [check([44, 50.3, 53], 9000)] }));
    expect(sentence(comparison)).toContain("differ by less than their meshes can tell");
    expect(sentence(comparison, "safety_factor")).toBe("Run 2 has 3.6 times the safety factor of Run 1: 20 against 5.52.");
  });

  test("all of the difference comes from the mesh where nothing else was changed", () => {
    const comparison = compare(run(1, structural(), { fingerprint: "same" }), run(2, structural({ stress: { rest: 60 }, nodes: 9000 }), { fingerprint: "same" }));
    expect(sentence(comparison)).toContain("on these meshes");
    expect(texts(comparison)).toEqual(["Only the mesh differs, so all of the difference comes from it."]);
  });

  test("nothing is left open where a run was only repeated", () => {
    const again = (number: number, maxTemperature: number) => run(number, { analysisType: "steady_state_thermal", maxTemperature, minTemperature: 20, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/mm^2", provenance: FROM_SOLVER } as unknown as ResultSummary, { study: { ...study, type: "steady_state_thermal" } as Study, fingerprint: "same", record: { mesh: { nodes: 9, elements: 9 } } });
    const comparison = compare(again(1, 40), again(2, 40));
    expect(sentence(comparison, "temperature")).toBe("Run 1 and Run 2 get equally hot: 40 °C.");
    expect(comparison).toMatchObject({ relation: "Nothing was changed between them.", limits: [] });
  });

  test("another load case is not the same question on another mesh", () => {
    const both = (number: number, nodes: number) => run(number, undefined, { fingerprint: "same", cases: [{ id: "a", name: "Wind", kind: "case", summary: structural({ nodes }) }, { id: "b", name: "Snow", kind: "case", summary: structural({ nodes, stress: { rest: 90 } }) }] });
    const comparison = compare(both(1, 5000), both(2, 9000), "SI", ["a", "b"]);
    expect(comparison.relation).toBe("Nothing but the load case differs between them.");
    expect(texts(comparison)).toEqual([expect.stringContaining("has not been checked")]);
    expect(texts(compare(both(1, 5000), both(2, 9000), "SI", ["a", "a"]))).toEqual(["Only the mesh differs, so all of the difference comes from it."]);
  });
});

describe("what is wrong with the figures themselves", () => {
  test("a material that yields before the load, and a part that moves too far", () => {
    const comparison = compare(run(1), run(2, structural({ stress: { rest: 400 }, movement: 30 })));
    expect(texts(comparison)).toEqual([
      "Run 2: The material yields before this load, so the part moves more than calculated.",
      expect.stringMatching(/^Run 2: The part moves too far for equations written for the shape before it bends/)
    ]);
    expect(texts(compare(run(1, structural({ stress: { rest: 300 } })), run(2, structural({ stress: { rest: 400 } }))))).toEqual(["Run 1 and Run 2: The material yields before this load, so the part moves more than calculated."]);
  });

  test("is also said where only a movement is asked for", () => {
    const asksMovement = { ...study, goal: { maxDisplacementMm: 1 } } as Study;
    expect(texts(compare(run(1, structural(), { study: asksMovement }), run(2, structural({ stress: { rest: 400 } }), { study: asksMovement })))[0]).toMatch(/^Run 2: The material yields/);
  });

  test("a part that is cooled is as hot as where it is held", () => {
    const cooled = (number: number, minTemperature: number) => run(number, { analysisType: "steady_state_thermal", maxTemperature: 20, minTemperature, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/mm^2", provenance: FROM_SOLVER } as unknown as ResultSummary, { study: { ...study, type: "steady_state_thermal" } as Study });
    const comparison = compare(cooled(1, -10), cooled(2, 5));
    expect(comparison.limits[0]).toEqual({ id: "coldest", about: ["temperature"], text: "They differ more where they are coldest: -10 °C in Run 1 and 5 °C in Run 2." });
  });
});

describe("what the stress is judged by", () => {
  test("a corner that only one of them leaves out", () => {
    const withCorner = run(1, structural({ stress: { corner: 200, rest: 56.1 } }));
    const comparison = compare(withCorner, run(2, structural({ stress: { rest: 146 } })));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2.6 times as high as Run 1: 146 against 56.1 MPa.");
    expect(comparison.quantities[0]!.label).toBe("Highest stress, judged");
    expect(comparison.limits).toEqual([{ id: "left_out", about: ["stress", "safety_factor"], text: "Run 1 leaves the stress at its sharp corner out within 4 mm, Run 2 has none." }]);
  });

  test("a corner that the other one judges", () => {
    const judgesIt = { ...study, judgedFromMm: { corner: 0 } } as Study;
    const curve = { usualMm: 4, meshMm: 1, steps: [] };
    const summary = structural({ stress: { corner: 200, rest: 56.1 } });
    Object.assign(summary.solveRecord!.stress!.regions!.corner!, { curve: { ...curve, steps: [{ fromMm: 0, stress: 200, safetyFactor: 1.38, pointMm: [1, 2, 3] }] } });
    const comparison = compare(run(1, structural({ stress: { corner: 200, rest: 56.1 } })), run(2, summary, { study: judgesIt }));
    expect(texts(comparison)).toContain("Run 1 leaves the stress at its sharp corner out within 4 mm, Run 2 counts it in.");
  });

  test("different distances", () => {
    const far = structural({ stress: { corner: 200, rest: 50 }, bandMm: 5 });
    const near = structural({ stress: { corner: 200, rest: 60 }, bandMm: 2 });
    const distances = "The two are judged from different distances: Run 1 leaves the stress at the sharp corner out within 2 mm, Run 2 within 5 mm.";
    const samePoint = compare(run(1, near), run(2, far));
    expect(sentence(samePoint)).toBe("Run 1 is stressed 1.2 times as high as Run 2: 60 against 50 MPa.");
    expect(texts(samePoint)).toEqual([distances]);

    // Elsewhere, a ratio would only tell of the distances.
    far.solveRecord!.stress!.regions!.rest!.pointMm = [40, 2, 3];
    const comparison = compare(run(1, near), run(2, far));
    expect(sentence(comparison)).toBe("Run 1 and Run 2 are not judged by the same stress: 60 against 50 MPa.");
    expect(sentence(comparison, "safety_factor")).toBe("Run 1 and Run 2 are not judged by the same stress: 4.6 against 5.52.");
    expect(comparison.quantities.map(({ change }) => change)).toEqual([null, "same", null]);
    expect(texts(comparison)).toContain(distances);
  });

  test("different distances that change nothing", () => {
    const near = structural({ stress: { corner: 200, rest: 60 }, bandMm: 2 });
    Object.assign(near.solveRecord!.stress!.regions!.corner!, { curve: { usualMm: 2, meshMm: 1, steps: [{ fromMm: 0, stress: 200, safetyFactor: YIELD / 200, pointMm: [1, 2, 3] }, { fromMm: 2, stress: 60, safetyFactor: YIELD / 60, pointMm: [1, 2, 3] }] } });
    const far = structural({ stress: { corner: 200, rest: 50 }, bandMm: 5, nodes: 9000 });
    Object.assign(far.solveRecord!.stress!.regions!.corner!, { curve: { usualMm: 5, meshMm: 1, steps: [{ fromMm: 0, stress: 200, safetyFactor: YIELD / 200, pointMm: [1, 2, 3] }, { fromMm: 5, stress: 50, safetyFactor: YIELD / 50, pointMm: [40, 2, 3] }] } });
    far.solveRecord!.stress!.regions!.rest!.pointMm = [40, 2, 3];
    const comparison = compare(run(1, near), run(2, far));
    expect(sentence(comparison)).toBe("Run 1 is stressed 1.2 times as high as Run 2 on these meshes: 60 against 50 MPa.");
    expect(comparison.quantities[0]!.change).toBe("−17%");
    expect(comparison.limits[0]).toMatchObject({ id: "left_out", text: expect.stringContaining("from different distances") });
  });

  test("different goals", () => {
    const comparison = compare(run(1), run(2, structural(), { study: { ...study, goal: { safetyFactor: 3, maxDisplacementMm: 0.5 } } as Study }));
    expect(texts(comparison)).toEqual(["They answer different goals: Run 1 asks for a safety factor of 2, Run 2 for a safety factor of 3 and at most 0.5 mm of movement."]);
  });

  test("safety factors against different strengths are not set against each other", () => {
    const comparison = compare(run(1), run(2, structural({ stress: { rest: 60 } }), { study: { ...study, safetyFactorBasis: { strength: "allowable", allowableStress: 100e6 } } as Study }));
    expect(comparison.quantities.at(-1)!.label).toBe("Safety factor, judged");
    expect(sentence(comparison, "safety_factor")).toMatch(/^Run 1 and Run 2 cannot be compared here: .* The safety factor is taken against another strength in each: yield, von Mises in Run 1 and allowable 100 MPa, von Mises in Run 2\.$/);
    expect(comparison.quantities.find(({ id }) => id === "safety_factor")!.change).toBeNull();
    expect(sentence(comparison)).toContain("1.2 times");
  });
});

describe("what cannot be compared", () => {
  test("an estimate with a computed result", () => {
    const estimate = structural({ summary: { provenance: { kind: "local_estimate", solver: "local", meshSource: "mock", resultSource: "generated", units: "mm-N-s-MPa" } as unknown as ResultProvenance } });
    const comparison = compare(run(1), run(2, estimate));
    expect(comparison.refused).toMatch(/^Only computed results can be compared, and Run 2 is marked “.*”\.$/);
    expect(comparison.quantities).toEqual([]);
  });

  test("movements where nothing holds the part", () => {
    const loose = structural({ movement: 3, summary: { diagnostics: [{ id: "unconstrained-motion" }] as never } });
    const comparison = compare(run(1), run(2, loose));
    expect(sentence(comparison, "displacement")).toBe("Run 2 and Run 1 cannot be compared here: 3 against 0.05 mm. Nothing holds the part in some direction in Run 2, so how far it moves there is not known.");
    expect(sentence(comparison)).toContain("stressed the same");
  });

  test("a run that gave way before its full load", () => {
    const gaveWay = structural({ stress: { rest: 270 }, summary: { nonlinear: { loadFraction: 0.62 } as never } });
    const comparison = compare(run(1), run(2, gaveWay));
    expect(sentence(comparison)).toBe("Run 2 and Run 1 cannot be compared here: 270 against 50 MPa. Run 2 gave way at 62% of its load, so the figures are not those of the full load.");
    expect(comparison.quantities.every(({ change }) => change === null)).toBe(true);
    // At the same share they can be compared, for what they are.
    const both = compare(run(1, gaveWay), run(2, gaveWay));
    expect(sentence(both)).toBe("Run 1 and Run 2 are stressed the same: 270 MPa.");
    expect(texts(both)).toEqual(["Both gave way at 62% of their load, and these are the figures at that share."]);
  });
});

describe("yielding", () => {
  const yields = (loadFraction: number, yieldedElements = 20, maxPlasticStrain = 0.06) => structural({ stress: { rest: 270, corner: 300 }, summary: { nonlinear: { loadFraction, plasticity: { yieldedElements, maxPlasticStrain } } as never } });

  test("a run that only stopped is not said to have given way", () => {
    expect(compare(run(1), run(2, yields(0.62, 20, 0.02))).refused).toBe("Run 2 stopped before the whole load, so it has no figures to compare.");
    expect(compare(run(1, yields(0.5)), run(2, yields(0.62, 20, 0.02))).refused).toBe("Run 1 gave way before the whole load and Run 2 stopped before the whole load, so they have no figures to compare.");
  });

  test("a part that gave way has no figures to compare", () => {
    expect(compare(run(1), run(2, yields(0.62)))).toMatchObject({ refused: "Run 2 gave way before the whole load, so it has no figures to compare.", quantities: [] });
    expect(compare(run(1, yields(0.5)), run(2, yields(0.62))).refused).toBe("Run 1 and Run 2 gave way before the whole load, so they have no figures to compare.");
    const record = { ...recordOf("run-2"), loadFraction: 0.62, figures: [{ id: "stress", value: 270, units: "MPa" }, { id: "plastic_strain", value: 0.06, units: "" }] };
    expect(compareRuns({ run: run(1), caseId: run(1).cases[0]!.id }, { run: comparedRunOfRecord("Run 2", "static_stress", record), caseId: "" }, "SI").refused).toBe("Run 2 gave way before the whole load, so it has no figures to compare.");
  });

  test("a run in which nothing yields keeps its judged stress when a permanent strain is asked", () => {
    // The edge misses the usual safety factor of 2, so its stress is left out.
    const stress = { rest: 60, held_edge: 200 };
    const summary = structural({ stress, summary: { nonlinear: { loadFraction: 1, plasticity: { yieldedElements: 0, maxPlasticStrain: 0 } } as never } });
    const asksStrain = { ...study, goal: { maxPlasticStrain: 0.01 } } as Study;
    const comparison = compare(run(1, structural({ stress })), run(2, summary, { study: asksStrain }));
    expect(comparison.quantities.map(({ label, left, right }) => [label, left, right])[0]).toEqual(["Highest stress, judged", "60 MPa", "60 MPa"]);
    expect(texts(comparison)).toContain("They answer different goals: Run 1 asks for a safety factor of 2, Run 2 for at most 1% of permanent strain.");
  });

  test("a part that yields and holds is compared without a factor against yield, and with no stress left out", () => {
    const comparison = compare(run(1, yields(1)), run(2, yields(1)));
    expect(comparison.refused).toBeUndefined();
    expect(comparison.quantities.map(({ id }) => id)).toEqual(["stress", "displacement"]);
    expect(run(1, yields(1)).answer).toBeNull();
  });
});

describe("what was changed", () => {
  test("in the words of the run history", () => {
    const [geometry] = recordOf("").setup;
    const comparison = compare(run(1), run(2, structural(), { record: { setupDigest: "other", setup: [geometry!, { key: "load:l1", label: "Load 1", parts: ["25 N"], digest: "25" }] } }));
    expect(comparison).toMatchObject({ relation: "Changed from Run 1 to Run 2:", changes: ["Load 1: 10 N → 25 N"] });
    expect(compare(run(1), run(2))).toMatchObject({ relation: "Nothing was changed between them.", changes: [] });
  });

  test("another part", () => {
    const comparison = compare(run(1), run(2, structural(), { record: { setupDigest: "other", setup: [{ key: "geometry", label: "Geometry", parts: ["fillet.step"], digest: "fillet" }] } }));
    // Even with as many nodes it is another mesh.
    expect(sentence(comparison)).toBe("Run 1 and Run 2 are stressed the same on these meshes: 50 MPa.");
    expect(texts(comparison)).toContain("Run 1 and Run 2 are runs of different parts, or of different versions of one, each drawn to the same size.");
    // The most important one first, as the strip has room for one.
    expect(comparison.limits.map(({ id }) => id)).toEqual(["geometry", "mesh"]);
  });
});

describe("what each side has of the first change", () => {
  const withSetup = (number: number, setup: RunHistoryRecord["setup"]) => run(number, undefined, { record: { setupDigest: `${number}`, setup } });
  const item = (key: string, label: string, part: string) => ({ key, label, parts: [part], digest: part });
  const load = item("load:l1", "L1", "Force 10 N");

  test("is its name for a material, and says of what it is otherwise", () => {
    expect(compare(withSetup(1, [item("material:body", "Material", "Steel"), load]), withSetup(2, [item("material:body", "Material", "Aluminum 6061"), load])).own).toEqual({ left: "Steel", right: "Aluminum 6061" });
    expect(compare(withSetup(1, [load]), withSetup(2, [item("load:l1", "L1", "Force 20 N")])).own).toEqual({ left: "L1 Force 10 N", right: "L1 Force 20 N" });
    expect(compare(withSetup(1, [load]), withSetup(2, [])).own).toEqual({ left: "with L1", right: "without L1" });
    expect(compare(withSetup(1, [load]), withSetup(1, [load])).own).toBeUndefined();
  });
});

describe("shapes that can change places", () => {
  const vibrating = (number: number, ...frequencies: number[]) => run(number, { analysisType: "modal_analysis", modes: frequencies.map((frequencyHz, index) => ({ modeIndex: index + 1, frequencyHz })), provenance: FROM_SOLVER } as unknown as ResultSummary, { study: { ...study, type: "modal_analysis" } as unknown as Study });

  test("are said where the first two frequencies are almost the same", () => {
    expect(texts(compare(vibrating(1, 100, 100.5), vibrating(2, 100, 180)))).toContain("The first two shapes of Run 1 have almost the same frequency, so which of them is drawn is chance.");
    expect(compare(vibrating(1, 100, 170), vibrating(2, 100, 180)).limits.map(({ id }) => id)).not.toContain("twin_shapes");
  });
});

describe("load cases", () => {
  const variant = (id: string, name: string, kind: "case" | "combination" | "envelope", values: Values) => ({ id, name, kind, ...(kind === "case" ? { caseId: name } : {}), summary: structural(values) });
  const loaded = (number: number, factor = 1) => run(number, undefined, { cases: [
    variant("case:a", "Wind", "case", { stress: { corner: 300 * factor, rest: 40 * factor } }),
    variant("case:b", "Snow", "case", { stress: { corner: 90 * factor, rest: 100 * factor } }),
    variant("combination:k", "Both", "combination", { stress: { rest: 130 * factor } }),
    variant("envelope", "Envelope", "envelope", { stress: { rest: 300 * factor }, movement: 0.2 })
  ] });

  test("of one run stand by their own names, with one place left out for both", () => {
    const both = loaded(3);
    const comparison = compare(both, both, "SI", ["case:a", "case:b"]);
    expect(comparison).toMatchObject({ relation: "Two cases of Run 3.", changes: [], limits: [{ id: "left_out", text: "Both leave the stress at the sharp corner out within 4 mm." }] });
    expect(sentence(comparison)).toBe("Snow is stressed 2.5 times as high as Wind: 100 against 40 MPa.");
  });

  test("the envelope has the judged stress of the case that decides", () => {
    const envelope = loaded(1).cases.at(-1)!;
    expect(envelope.figures).toEqual([
      { id: "stress", value: 130, units: "MPa" },
      { id: "displacement", value: 0.2, units: "mm" },
      { id: "safety_factor", value: YIELD / 130, units: "" }
    ]);
    expect(sentence(compare(loaded(1), loaded(2, 2), "SI", ["envelope", "envelope"]))).toBe("Over all load cases, Run 2 is stressed 2 times as high as Run 1: 260 against 130 MPa.");
  });

  test("of two runs are named where they differ", () => {
    expect(sentence(compare(loaded(1), loaded(2), "SI", ["case:a", "combination:k"]))).toBe("Run 2 (Both) is stressed 3.3 times as high as Run 1 (Wind): 130 against 40 MPa.");
  });

  test("of both runs are named, because another one can differ more", () => {
    expect(sentence(compare(loaded(1), loaded(2, 3), "SI", ["case:a", "case:a"]))).toBe("For Wind, Run 2 is stressed 3 times as high as Run 1: 120 against 40 MPa.");
  });

  test("that both runs have", () => {
    const other = run(4, undefined, { cases: [variant("case:x", "Snow", "case", {}), variant("case:b", "Ice", "case", {})], record: { studyId: "other" } });
    expect(sharedCases(loaded(1), loaded(2)).map(({ name }) => name)).toEqual(["Wind", "Snow", "Both", "Envelope"]);
    expect(sharedCases(loaded(1), other)).toEqual([{ name: "Snow", left: "case:b", right: "case:x" }]);
  });

  test("stay the same ones when a load in them gets a factor", () => {
    const plain = run(1, undefined, { cases: [{ ...variant("case:wind", "Wind", "case", {}), caseId: "wind" }] });
    const factored = run(2, undefined, { cases: [{ ...variant("combination:wind", "Gust", "combination", {}), combinationId: "wind" }] });
    expect(sharedCases(plain, factored)).toEqual([{ name: "Gust", left: "case:wind", right: "combination:wind" }]);
  });
});

describe("a run of which only the figures are left", () => {
  const WHOLE_PART = "Of Run 1 only the highest values are kept, so the stress is that of the whole part in both, a sharp corner included.";
  const record = recordOf("run-1", { mesh: { nodes: 5000, elements: 5000 }, figures: [{ id: "stress", value: 300, units: "MPa" }, { id: "displacement", value: 0.05, units: "mm" }] });

  test("still gives the sentence and the table, and says what they are", () => {
    const comparison = compare(comparedRunOfRecord("Run 1", "static_stress", record), run(2, structural({ stress: { rest: 100 } })));
    expect(sentence(comparison)).toBe("Run 1 is stressed 3 times as high as Run 2 on this mesh: 300 against 100 MPa.");
    expect(comparison.quantities.map(({ id, label }) => [id, label])).toEqual([["stress", "Highest stress"], ["displacement", "Largest movement"]]);
    expect(texts(comparison)).toEqual([WHOLE_PART, expect.stringContaining("has not been checked")]);
  });

  test("is held against the whole part of the other one, whose answer leaves its corner out", () => {
    const allowable = { ...study, safetyFactorBasis: { strength: "allowable", allowableStress: 100e6 } } as Study;
    const comparison = compare(comparedRunOfRecord("Run 1", "static_stress", { ...record, figures: [...record.figures, { id: "safety_factor", value: YIELD / 300, units: "" }] }), run(2, structural({ stress: { corner: 600, rest: 100 } }), { study: allowable }));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2 times as high as Run 1 on this mesh: 600 against 300 MPa.");
    expect(sentence(comparison, "safety_factor")).toBe("Run 1 has 2 times the safety factor of Run 2 on this mesh: 0.92 against 0.46.");
    expect(comparison.quantities.map(({ label }) => label)).toEqual(["Highest stress", "Largest movement", "Safety factor, yield"]);
    expect(texts(comparison)).toEqual([WHOLE_PART, expect.stringContaining("has not been checked")]);
  });

  test("is no different where an earlier version kept a stress at a corner and no other", () => {
    const earlier = structural({ stress: { corner: 300 } });
    earlier.solveRecord!.stress = { elementPeak: 300, peakSite: "inside_corner" } as never;
    const comparison = compare(run(1, earlier), run(2, structural({ stress: { corner: 600, rest: 100 } })));
    expect(sentence(comparison)).toBe("Run 2 is stressed 2 times as high as Run 1 on this mesh: 600 against 300 MPa.");
    expect(texts(comparison)).toContain("The stress of Run 1 away from its sharp corner or held edge is not known, so the stress is that of the whole part in both.");
  });

  test("is compared by the one case it has, which is the envelope of several", () => {
    const only = run(2, undefined, { cases: [{ id: "case:down", name: "Down", kind: "case", caseId: "down", summary: structural() }] });
    const several = run(3, undefined, { cases: [...only.cases.map((item) => ({ ...item, summary: item.summary! })), { id: "envelope", name: "Envelope", kind: "envelope", summary: structural() }] });
    const ofOne = comparedRunOfRecord("Run 1", "static_stress", record);
    const ofSeveral = comparedRunOfRecord("Run 1", "static_stress", { ...record, caseName: "Envelope" });
    expect(sharedCases(ofOne, only)).toEqual([{ name: "Down", left: "", right: "case:down" }]);
    expect(sharedCases(several, ofSeveral)).toEqual([{ name: "Envelope", left: "envelope", right: "" }]);
    expect(sharedCases(ofOne, several)).toEqual([]);
    expect(sharedCases(ofSeveral, only)).toEqual([]);
    expect(sharedCases(ofSeveral, ofSeveral)).toHaveLength(1);
  });

  test("or that came with a file", () => {
    const comparison = compare(comparedRunOfRecord("Run 1", "static_stress", { ...record, importedFromFile: true }), run(2));
    expect(texts(comparison)).toContain("The figures of Run 1 came with a project file.");
  });
});
