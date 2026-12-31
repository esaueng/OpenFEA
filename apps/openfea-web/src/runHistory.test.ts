import { describe, expect, test } from "vitest";
import { ProjectSchema, RUN_HISTORY_LIMIT } from "@openfea/schema";
import type { Project, ResultSummary, RunHistoryRecord, RunVariantResult, Study } from "@openfea/schema";
import { openLocalProjectPayload } from "./localProjectFactory";
import { nonlinearSummary } from "./newAnalysisFixtures";
import { buildLocalProjectFile } from "./projectFile";
import { comparableStudies, createRunRecord, runFigures, runHistoryTable, runName, runRecordsOf, withRunNumbers, withRunRecord } from "./runHistory";
import { computedResults, sampleProject } from "./state/testSupport";

const { project, displayModel, study } = await sampleProject();

function recordOf(runId: string, maxStress: number, { nextStudy = study, nextProject = project, patch = {} }: { nextStudy?: Study; nextProject?: Project; patch?: Partial<RunHistoryRecord> } = {}): RunHistoryRecord {
  return { ...createRunRecord({ runId, project: nextProject, study: nextStudy, displayModel, bundle: computedResults(runId, maxStress) })!, ...patch };
}
const withRecords = (...records: RunHistoryRecord[]) => records.reduce(withRunRecord, project);

describe("the figures of a run", () => {
  const computed = { diagnostics: [] };
  test("follow the analysis", () => {
    expect(runFigures(computedResults("run", 60).summary).map(({ id, value, units }) => [id, value, units])).toEqual([["stress", 60, "MPa"], ["displacement", 0.01, "mm"], ["safety_factor", 276 / 60, ""]]);
    const mode = { modeIndex: 1, scaledResidual: 0, fieldId: "mode-1" };
    expect(runFigures({ ...computed, analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ ...mode, frequencyHz: 81.5, eigenvalue: 1 }] })).toEqual([{ id: "frequency", value: 81.5, units: "Hz" }]);
    expect(runFigures({ ...computed, analysisType: "linear_buckling", requestedModeCount: 1, convergedModeCount: 1, modes: [{ ...mode, loadFactor: 4.2 }], reference: { maxStress: 1, maxStressUnits: "MPa", maxDisplacement: 1, maxDisplacementUnits: "mm" } })).toEqual([{ id: "load_factor", value: 4.2, units: "" }]);
    const thermal = { ...computed, analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 85, temperatureUnits: "°C", maxHeatFlux: 1000, heatFluxUnits: "W/m^2", appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0 } as ResultSummary;
    expect(runFigures(thermal).map(({ id, value }) => [id, value])).toEqual([["temperature", 85], ["coldest", 20], ["heat_flux", 1000]]);
  });

  test("leave out a safety factor that could not be computed", () => {
    const { summary } = computedResults("run", 60);
    expect(runFigures({ ...summary, safetyFactor: 0 } as ResultSummary).map(({ id }) => id)).toEqual(["stress", "displacement"]);
  });
});

describe("a run record", () => {
  test("takes the envelope of a run with several load cases, and says so", () => {
    const bundle = computedResults("run", 40);
    const envelope = { id: "envelope", name: "Envelope", kind: "envelope", summary: computedResults("run", 90).summary, fields: [] } as RunVariantResult;
    const record = createRunRecord({ runId: "run", project, study, displayModel, bundle: { ...bundle, variants: [{ ...envelope, id: "case-1", name: "Case 1", kind: "case", summary: bundle.summary }, envelope], activeVariantId: "case-1" } });
    expect(record).toMatchObject({ caseName: "Envelope", figures: [{ id: "stress", value: 90 }, {}, {}] });
  });

  test("names the setup without its mesh, and what the mesh was", () => {
    const bundle = computedResults("run", 40);
    const mesh = { elementType: "Tet10", nodes: 900, elements: 500, totalDofs: 2700, freeDofs: 2600, flaggedElements: 3 } as const;
    const recordOn = (preset: "coarse" | "fine", nextStudy = study) => {
      const meshed = { ...nextStudy, meshSettings: { ...nextStudy.meshSettings, preset } } as Study;
      return createRunRecord({ runId: "run", project, study: meshed, displayModel, bundle: { ...bundle, summary: { ...bundle.summary, solveRecord: { version: 1, mesh, equations: {} } } as ResultSummary } })!;
    };
    expect(recordOn("fine").mesh).toEqual({ nodes: 900, elements: 500, elementType: "Tet10", flaggedElements: 3 });
    expect(recordOn("fine").setupFingerprint).toBe(recordOn("coarse").setupFingerprint);
    expect(recordOn("fine").setupDigest).not.toBe(recordOn("coarse").setupDigest);
    const heavier = { ...study, loads: [{ ...study.loads[0]!, parameters: { ...study.loads[0]!.parameters, value: 501 } }] } as Study;
    expect(recordOn("fine", heavier).setupFingerprint).not.toBe(recordOn("fine").setupFingerprint);
  });

  test("keeps every frequency of a vibration run beside the first", () => {
    const mode = (modeIndex: number, frequencyHz: number) => ({ modeIndex, frequencyHz, eigenvalue: 1, scaledResidual: 0, fieldId: `mode-${modeIndex}` });
    const summary = { analysisType: "modal_analysis", requestedModeCount: 2, convergedModeCount: 2, modes: [mode(1, 81.5), mode(2, 120)], diagnostics: [], provenance: computedResults("run").summary.provenance } as ResultSummary;
    expect(createRunRecord({ runId: "run", project, study, displayModel, bundle: { summary, fields: [] } })).toMatchObject({ figures: [{ id: "frequency", value: 81.5 }], frequenciesHz: [81.5, 120] });
  });

  test("is not written for a result that no finite element solve computed", () => {
    const bundle = computedResults("run", 40);
    const estimate = { ...bundle.summary, provenance: { kind: "local_estimate", solver: "estimate", solverVersion: "1", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" } } as ResultSummary;
    expect(createRunRecord({ runId: "run", project, study, displayModel, bundle: { ...bundle, summary: estimate } })).toBeNull();
    const imported = { ...bundle.summary, provenance: { ...bundle.summary.provenance!, importedFromFile: true } };
    expect(createRunRecord({ runId: "run", project, study, displayModel, bundle: { ...bundle, summary: imported } })).toBeNull();
  });

  test("survives the project file and carries no fields", () => {
    const saved = withRecords(recordOf("run-1", 60));
    const opened = ProjectSchema.parse(JSON.parse(JSON.stringify(saved)));
    expect(opened.runHistory).toEqual(saved.runHistory);
    expect(JSON.stringify(opened.runHistory).length).toBeLessThan(4000);
  });
});

describe("the history in a project", () => {
  test("keeps the newest runs of each study", () => {
    const other = { ...study, id: "study-other" } as Study;
    let current = withRecords(recordOf("other-1", 5, { nextStudy: other }));
    for (let run = 1; run <= RUN_HISTORY_LIMIT + 3; run += 1) current = withRunRecord(current, recordOf(`run-${run}`, run));
    const kept = runRecordsOf(current, study.id).map((record) => record.runId);
    expect(kept).toHaveLength(RUN_HISTORY_LIMIT);
    expect([kept[0], kept.at(-1)]).toEqual(["run-4", `run-${RUN_HISTORY_LIMIT + 3}`]);
    expect(runRecordsOf(current, other.id)).toHaveLength(1);
  });

  test("opens without it, and without the records it cannot read", () => {
    expect(ProjectSchema.parse(project)).not.toHaveProperty("runHistory");
    const good = recordOf("run-1", 60);
    expect(ProjectSchema.parse({ ...project, runHistory: [good, { ...good, version: 2 }, "nonsense"] }).runHistory).toEqual([good]);
    expect(ProjectSchema.parse({ ...project, runHistory: "nonsense" }).runHistory).toBeUndefined();
  });
});

describe("the table", () => {
  const thicker = { ...project, geometryFiles: [{ ...project.geometryFiles[0]!, filename: "thicker.step" }] };
  const history = withRecords(recordOf("run-1", 100), recordOf("run-2", 82, { nextProject: thicker }), recordOf("run-3", 82, { nextProject: thicker }));

  test("compares every run with the one before it, newest first", () => {
    const { columns, rows } = runHistoryTable(history, study.id);
    expect(columns.map(({ label, units }) => `${label} ${units}`.trim())).toEqual(["Highest stress MPa", "Largest movement mm", "Safety factor, yield"]);
    expect(rows.map((row) => [row.runId, row.cells[0], row.setupChanges?.length ?? null])).toEqual([
      ["run-3", { value: "82", stored: 82, change: "same" }, 0],
      ["run-2", { value: "82", stored: 82, change: "−18%" }, 1],
      ["run-1", { value: "100", stored: 100, change: null }, null]
    ]);
    expect(rows[1]!.cells[2]!.change).toBe("+22%");
    expect(rows[1]!.setupChanges![0]).toMatch(/^Part: .+ → thicker\.step$/);
  });

  test("shows figures in the project's units with the same relative change", () => {
    const { columns, rows } = runHistoryTable({ ...history, unitSystem: "US" }, study.id);
    expect(columns[0]!.units).toBe("ksi");
    // What a goal is held against stays in the unit the study stores it in.
    expect(rows[2]!.cells[0]!.stored).toBe(100);
    expect(rows[2]!.cells[0]!.value).toBe("14.5");
    expect(rows[1]!.cells[0]!.change).toBe("−18%");
  });

  test("gives a temperature change in degrees, not as a share", () => {
    const heat = (runId: string, value: number) => recordOf(runId, 1, { patch: { figures: [{ id: "temperature", value, units: "°C" }] } });
    const heated = withRecords(heat("run-1", 80), heat("run-2", 92.5));
    expect(runHistoryTable(heated, study.id).rows[0]!.cells).toEqual([{ value: "92.5", stored: 92.5, change: "+12.5°" }]);
    expect(runHistoryTable({ ...heated, unitSystem: "US" }, study.id).rows[0]!.cells).toEqual([{ value: "198.5", stored: 92.5, change: "+22.5°" }]);
  });

  test("has no column for a figure that is only kept to compare meshes", () => {
    const heated = withRecords(recordOf("run-1", 1, { patch: { figures: [{ id: "temperature", value: 80, units: "°C" }, { id: "coldest", value: 20, units: "°C" }] } }));
    expect(runHistoryTable(heated, study.id).columns.map(({ id }) => id)).toEqual(["temperature"]);
  });

  test("says which runs came with a project file, whatever the file says about them", () => {
    const saved = withRecords(recordOf("run-1", 100), recordOf("run-2", 82, { patch: { importedFromFile: false, keptAs: "run-of-someone" } }));
    const opened = openLocalProjectPayload(JSON.parse(JSON.stringify(buildLocalProjectFile(saved, displayModel)))).project;
    const { rows } = runHistoryTable(withRunRecord(opened, recordOf("run-3", 82)), study.id);
    expect(opened.runHistory![1]).not.toHaveProperty("keptAs");
    expect(rows.map((row) => [row.runId, row.fromFile])).toEqual([["run-3", undefined], ["run-2", true], ["run-1", true]]);
  });

  test("does not compare figures taken at different shares of the load", () => {
    const failed = withRecords(recordOf("run-1", 100), recordOf("run-2", 250, { patch: { loadFraction: 0.6 } }));
    const [row] = runHistoryTable(failed, study.id).rows;
    expect(row).toMatchObject({ loadFraction: 0.6, setupChanges: [] });
    expect(row!.cells.map((cell) => cell!.change)).toEqual([null, null, null]);
  });

  test("takes the judged figures where they are known, with the change that their comparison gives", () => {
    const judged = (stress: number, stressChange?: string | null, strength = "yield") => ({ strength, ...(stressChange === undefined ? {} : { changes: { stress: stressChange, displacement: "+100%" } }), figures: [{ id: "stress", value: stress, units: "MPa" }, { id: "displacement", value: 0.02, units: "mm" }] });
    const { columns, rows } = runHistoryTable(history, study.id, new Map([["run-3", judged(30, "−25%")], ["run-2", judged(40)]]));
    expect(columns.map(({ label }) => label)).toEqual(["Highest stress, judged", "Largest movement"]);
    expect(rows.map(({ cells }) => cells[0])).toEqual([
      { value: "30", stored: 30, change: "−25%" },
      { value: "40", stored: 40, change: null },
      { value: "100", stored: 100, change: null, wholePart: true }
    ]);
    expect(rows[1]!.cells[1]!.change).toBe("+100%");
    // Also where none is known, but not where the answers leave nothing out.
    expect(runHistoryTable(history, study.id, new Map()).rows.map(({ cells }) => cells[0]!.wholePart)).toEqual([true, true, true]);
    expect(runHistoryTable(history, study.id).rows[0]!.cells[0]).not.toHaveProperty("wholePart");
    const [latest] = runHistoryTable(history, study.id, new Map([["run-3", judged(30, null)], ["run-2", judged(40)]])).rows;
    expect(latest!.cells[0]!.change).toBeNull();
    expect(rows.map(({ strength }) => strength)).toEqual([undefined, undefined, undefined]);
    const { rows: apart } = runHistoryTable(history, study.id, new Map([["run-3", judged(30, null, "allowable 100 MPa")], ["run-2", judged(40)]]));
    expect(apart.map(({ strength }) => strength)).toEqual(["allowable 100 MPa", "yield", "yield"]);
  });

  test("has no figures of a part that gave way, and no safety factor of one that yields", () => {
    const strained = (loadFraction?: number) => ({ patch: { ...(loadFraction ? { loadFraction } : {}), figures: [...recordOf("run", 250).figures, { id: "plastic_strain", value: 0.1, units: "" }] } });
    const [gaveWay, held] = runHistoryTable(withRecords(recordOf("run-1", 250, strained()), recordOf("run-2", 250, strained(0.9))), study.id).rows;
    expect(gaveWay).toMatchObject({ isUnreal: true, cells: [null, null, null] });
    expect(held!.isUnreal).toBeUndefined();
    expect(held!.cells[0]).toMatchObject({ value: "250" });
    const ids = (yieldedElements: number) => runFigures({ ...nonlinearSummary, nonlinear: { ...nonlinearSummary.nonlinear!, plasticity: { ...nonlinearSummary.nonlinear!.plasticity!, yieldedElements } } }).map(({ id }) => id);
    expect(ids(14)).not.toContain("safety_factor");
    expect(ids(0)).toContain("safety_factor");
  });

  test("a run says where the part gave way in one of its cases, though the calculation went on", () => {
    const { nonlinear } = nonlinearSummary;
    const letGo = { ...nonlinearSummary, nonlinear: { ...nonlinear!, loadFraction: 1, plasticity: { ...nonlinear!.plasticity!, maxPlasticStrain: 9 }, loadStepHistory: [[0.5, 1, 0], [0.9, 2, 0.06], [1, 170, 9]].map(([loadFraction, maxDisplacement, maxPlasticStrain]) => ({ loadFraction: loadFraction!, maxDisplacement: maxDisplacement!, maxPlasticStrain })) } };
    const { loadStepHistory: _own, ...ofAll } = letGo.nonlinear;
    const variants = [{ id: "a", name: "Push", kind: "case", summary: letGo }, { id: "all", name: "Envelope", kind: "envelope", summary: { ...letGo, nonlinear: ofAll } }];
    const record = createRunRecord({ runId: "run", project, study, displayModel, bundle: { ...computedResults("run", 40), summary: letGo, variants } as never })!;
    expect(record).toMatchObject({ caseName: "Envelope", loadFraction: 0.9 });
    expect(runHistoryTable(withRecords(record), study.id).rows[0]).toMatchObject({ isUnreal: true, gaveWay: true });
  });

  test("a run of cases that are kept one by one is recorded by the worst of them", () => {
    const run = computedResults("run", 40);
    const refs = [40, 90].map((maxStress, index) => ({ id: `case-${index}`, name: `Case ${index}`, kind: "case" as const, summary: computedResults("run", maxStress).summary }));
    const record = (variantRefs: typeof refs) => createRunRecord({ runId: "run", project, study, displayModel, bundle: { ...run, variantRefs, activeVariantId: "case-0" } as never })!;
    expect(record(refs)).toMatchObject({ caseName: "Envelope", figures: [{ id: "stress", value: 90 }, {}, { id: "safety_factor", value: 276 / 90 }] });
    // The case with the lowest factor of all need not be the one whose rest has the lowest.
    const at = (safetyFactor: number) => ({ stress: 276 / safetyFactor, safetyFactor, pointMm: [0, 0, 0] });
    const told = refs.map((ref, index) => ({ ...ref, summary: { ...ref.summary, transient: { frameCount: 3 }, solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 9, elements: 9, totalDofs: 27, freeDofs: 20 }, equations: {}, stress: { elementPeak: 90, regions: { held_edge: { ...at([5, 3][index]!), bandMm: 5 }, rest: at([6, 8][index]!) } } } } as never }));
    expect(record(told).figures.find(({ id }) => id === "rest_safety_factor")).toMatchObject({ value: 6 });
    // One of them is not known, so the figures are those of the case that is shown.
    expect(record([refs[0]!, { ...refs[1]!, summary: undefined as never }])).toMatchObject({ caseName: "Case 0", figures: [{ value: 40 }, {}, {}] });
  });
});

describe("the studies whose runs can stand beside this one's", () => {
  test("have a run of the same analysis", () => {
    const other = { ...study, id: "study-other", name: "Steel" } as Study;
    const modal = { ...study, id: "study-modal", type: "modal_analysis" } as unknown as Study;
    const both = { ...withRecords(recordOf("run-1", 100), recordOf("run-other", 200, { nextStudy: other }), recordOf("run-modal", 1, { nextStudy: modal })), studies: [study, other, modal, { ...study, id: "never-run" } as Study] };
    expect(comparableStudies(both, study).map((candidate) => candidate.id)).toEqual(["study-other"]);
  });
});

describe("the number of a run", () => {
  const other = { ...study, id: "study-other", name: "Steel" } as Study;
  const numbers = (target: Project) => target.runHistory!.map(({ runId, number }) => [runId, number]);

  const renumbered = (state: Project) => withRunNumbers([state])[0]!;

  test("is counted in its study", () => {
    const current = withRecords(recordOf("run-1", 1), recordOf("other-1", 1, { nextStudy: other }), recordOf("run-2", 1));
    expect(numbers(current)).toEqual([["run-1", 1], ["other-1", 1], ["run-2", 2]]);
    expect(runName(current, { studyId: study.id, runId: "run-2" }, study.id)).toBe("Run 2");
    expect(runName({ ...current, studies: [study, other] }, { studyId: other.id, runId: "other-1" }, study.id)).toBe("Run 1 of Steel");
  });

  test("stays when the oldest runs go", () => {
    let current = project;
    for (let run = 1; run <= RUN_HISTORY_LIMIT + 3; run += 1) current = withRunRecord(current, recordOf(`run-${run}`, run));
    expect([numbers(current)[0], numbers(current).at(-1)]).toEqual([["run-4", 4], [`run-${RUN_HISTORY_LIMIT + 3}`, RUN_HISTORY_LIMIT + 3]]);
    expect(numbers(renumbered(current))).toEqual(numbers(current));
  });

  test("is given by the order to runs of an earlier version, and never twice", () => {
    const old = { ...project, runHistory: [recordOf("run-a", 1), recordOf("run-b", 1)] };
    expect(numbers(renumbered(old))).toEqual([["run-a", 1], ["run-b", 2]]);
    const twice = { ...project, runHistory: [recordOf("run-a", 1, { patch: { number: 4 } }), recordOf("run-b", 1, { patch: { number: 4 } }), recordOf("run-c", 1)] };
    expect(numbers(renumbered(twice))).toEqual([["run-a", 4], ["run-b", 5], ["run-c", 6]]);
    expect(renumbered(project)).toBe(project);
  });

  test("is the same in every state that undo has, also where the oldest run is gone from the latest", () => {
    const [first, second, third] = ["run-a", "run-b", "run-c"].map((runId) => recordOf(runId, 1));
    const before = { ...project, runHistory: [first!, second!] };
    const after = { ...project, runHistory: [second!, third!] };
    expect(withRunNumbers([before, after]).map(numbers)).toEqual([[["run-a", 1], ["run-b", 2]], [["run-b", 2], ["run-c", 3]]]);
  });

  test("goes on by one, also after a number that a file made up", () => {
    const made = renumbered({ ...project, runHistory: [recordOf("run-a", 1, { patch: { number: Number.MAX_SAFE_INTEGER } })] });
    expect(numbers(withRunRecord(withRunRecord(made, recordOf("run-b", 1)), recordOf("run-c", 1)))).toEqual([["run-a", 1], ["run-b", 2], ["run-c", 3]]);
  });

  test("is kept by the project file, and a file without it opens", () => {
    const saved = withRecords(recordOf("run-1", 60));
    expect(ProjectSchema.parse(JSON.parse(JSON.stringify(saved))).runHistory![0]!.number).toBe(1);
    const { number: _number, ...old } = saved.runHistory![0]!;
    expect(ProjectSchema.parse({ ...project, runHistory: [old] }).runHistory).toEqual([old]);
  });
});
