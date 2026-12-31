import type { ResultSummary, Study, StudyGoal, SupportedStudyType } from "@openfea/schema";
import { describe, expect, test, vi } from "vitest";
import { resultStatement } from "./answerStrip";
import { askRun, setupOf, summaryOf, type AskedRun } from "./analysisAnswers.testSupport";
import type { AnalysisAnswer } from "./analysisAnswers";
import { caseVerdicts, judgedByRule, loadAnswerRule } from "./answerRule";
import { withCheck } from "./checkSteps";
import { openDocument } from "./projectDocument";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";
import { resultSessionReducer } from "./resultSession";
import { activeStudyOf, computedResults, dynamicResults, fakeSolver, runtimeFor, sampleWorkspace } from "./testSupport";
import { createWorkspace } from "./workspace";

const { provenance } = computedResults("run").summary;

/** A workspace that has not needed the rule yet. */
async function opened(type: SupportedStudyType, summary?: ResultSummary) {
  const workspace = createWorkspace({ services: fakeSolver().services });
  const ready = await sampleWorkspace(type, { navigation: { activeStep: "results" } });
  workspace.store.update(() => ready);
  const stop = loadAnswerRule(workspace);
  const show = (shown: ResultSummary) => workspace.store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: activeStudyOf(workspace).id, runId: "run", bundle: { ...computedResults("run"), summary: shown }, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
  if (summary) show(summary);
  return { store: workspace.store, show, stop, strip: () => workspace.select.strip(workspace.store.getState())! };
}

describe("the rule of the other analyses", () => {
  test("comes with the first result it is for, and nothing is claimed before it is there", async () => {
    const { store, strip, show, stop } = await opened("dynamic_structural");
    expect(store.getState().answerRule).toEqual({ judge: null, failed: false });
    show({ ...dynamicResults("run").summary, provenance } as ResultSummary);
    expect(strip()).toEqual({ sentence: "Opening the stored results.", actions: [] });
    await vi.waitFor(() => expect(store.getState().answerRule.judge).not.toBeNull());
    expect(strip()).toMatchObject({ sign: "probable", word: "Probably" });
    stop();
  });

  test("is not loaded for a plain static study", async () => {
    const { store, strip, stop } = await opened("static_stress", computedResults("run").summary);
    expect(strip().word).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.getState().answerRule.judge).toBeNull();
    stop();
  });

  test("judges a run with yielding only where something yields, whichever load case is shown", async () => {
    const study = activeStudyOf(runtimeFor(await sampleWorkspace("static_stress")));
    const solved = (yieldedElements: number, loadFraction = 1) => ({ summary: { ...computedResults("run").summary, nonlinear: { loadSteps: 10, loadFraction, plasticity: { maxPlasticStrain: 0, yieldedElements, elementCount: 500 } } } as ResultSummary });
    const asks = (data: ReturnType<typeof solved> & { variants?: Array<ReturnType<typeof solved>> }, goal?: StudyGoal) => judgedByRule({ ...study, ...(goal ? { goal } : {}) } as Study, { data });
    expect([asks(solved(0)), asks(solved(3)), asks(solved(0, 0.8)), asks(solved(0), { maxPlasticStrain: 0.002 })]).toEqual([false, true, true, true]);
    const cases = [solved(0), solved(3)];
    expect(cases.map((shown) => asks({ ...shown, variants: cases }))).toEqual([true, true]);
  });

  test("says when it cannot be loaded, and gives no word", async () => {
    const { store, strip, show, stop } = await opened("dynamic_structural");
    stop();
    show({ ...dynamicResults("run").summary, provenance } as ResultSummary);
    store.update((state) => patchSlice(state, "answerRule", { failed: true }));
    expect(strip()).toEqual({ sign: "problem", word: "The answer could not be loaded", reason: "Reload the page to try again. The results are kept.", actions: [] });
    // It is not asked for again by itself, but with the next run.
    const watching = loadAnswerRule({ store } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.getState().answerRule).toEqual({ judge: null, failed: true });
    store.update((state) => patchSlice(state, "answerRule", { failed: false }));
    await vi.waitFor(() => expect(store.getState().answerRule.judge).not.toBeNull());
    watching();
  });
});

describe("a run that was stopped", () => {
  /** A solved study whose next run was stopped. */
  const stopped = async (type: SupportedStudyType, summary?: ResultSummary) => {
    let state = await sampleWorkspace(type);
    const studyId = state.document.activeStudyId!;
    if (summary) state = { ...state, results: resultSessionReducer({}, { type: "completed", studyId, runId: "run", bundle: { ...computedResults("run"), summary }, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) };
    const { store, select } = runtimeFor(patchSlice(state, "run", { stoppedStudyId: studyId }));
    return { store, studyId, strip: () => select.strip(store.getState())! };
  };

  test("says that nothing of it was kept, and which result is still shown", async () => {
    const { strip } = await stopped("dynamic_structural", { ...dynamicResults("run").summary, provenance } as ResultSummary);
    expect(strip()).toEqual({
      word: "Stopped", sentence: "Nothing of the stopped run was kept.",
      reason: "Still shown is the run before it: Probably. Safety factor 69 at the worst saved moment, asked 2.", actions: [{ id: "run_again" }]
    });
    const changed = await stopped("static_stress", computedResults("run").summary);
    changed.store.update((state) => ({ ...state, results: { [changed.studyId]: { ...state.results[changed.studyId]!, outdatedBy: "Mesh quality set to ultra." } } }));
    expect(changed.strip().reason).toBe("Still shown is the run before the last change.");
    const first = await stopped("static_stress");
    expect(first.strip()).toEqual({ word: "Stopped", sentence: "Nothing of the stopped run was kept.", reason: undefined, actions: [{ id: "run_again" }] });
  });

  test("is over with the next change of the study", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
    workspace.store.update((state) => patchSlice(state, "run", { stoppedStudyId: state.document.activeStudyId }));
    expect(workspace.select.strip(workspace.store.getState())!.word).toBe("Stopped");
    workspace.documents.setMeshSizing({ preset: "coarse" });
    expect(workspace.select.strip(workspace.store.getState())!.word).toBe("Ready to run");
  });
});

describe("one word everywhere", () => {
  /** The workspace over a real run. */
  const workspaceOf = async (asked: AskedRun) => {
    const { project, study, displayModel } = setupOf(asked);
    const state: WorkspaceState = { ...(await sampleWorkspace()), document: openDocument(project, displayModel) };
    const bundle = { ...computedResults("run-now"), summary: summaryOf(asked.run, asked.change) };
    const { store, select } = runtimeFor({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-now", bundle, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) });
    return { state: store.getState(), select };
  };

  test.each<[string, AskedRun]>([
    ["buckling", { run: "buckling5" }],
    ["vibration", { run: "modal5", goal: { minFrequencyHz: 50 } }],
    ["frequency response", { run: "harmonicFine", goal: { maxDisplacementMm: 1 } }],
    ["load over time", { run: "dynamic5" }],
    ["yielding", { run: "yieldFine", study: (study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true } }) as Study }],
    ["heat", { run: "heatFine", goal: { maxTemperatureC: 100 } }]
  ])("the strip, the outline and the statement of the report agree for %s", async (_name, asked) => {
    const { state, select } = await workspaceOf(asked);
    const answer = askRun(asked);
    const strip = select.strip(state)!;
    expect(answer.word).not.toBe("");
    expect(strip).toMatchObject({ word: answer.word, sentence: answer.sentence });
    const statement = resultStatement({ answer: select.answer(state) });
    expect({ ...statement, actions: withCheck(statement.actions, select.answer(state), studyOf(state)!) }).toEqual(strip);
    expect(select.outline(state).find(({ target }) => target.kind === "study")!.note).toMatch(/^(Goal |Answer: )/);
  });

  test("a goal of a part that fails before it is missed in the outline and in the panel too", async () => {
    const asked: AskedRun = { run: "buckling5", goal: { minLoadFactor: 2 }, change: (summary) => { summary.reference.yieldLoadFactor = 0.6; } };
    const { state, select } = await workspaceOf(asked);
    expect(select.strip(state)).toMatchObject({ word: "No" });
    expect(select.outline(state).find(({ id }) => id === "section:goal" || id.endsWith(":goal"))).toMatchObject({ note: "Missed" });
  });

  test("a part that gives way is drawn without colours and keeps no figure in sight", async () => {
    const { state, select } = await workspaceOf({ run: "yield20000", goal: { maxDisplacementMm: 2 }, study: (study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true } }) as Study });
    expect(select.strip(state)).toMatchObject({ sign: "missed", word: "No" });
    expect(select.figuresAreUnreal(state)).toBe(true);
    expect(select.viewMode(state)).toBe("model");
  });
});

test("of each load case the goals of the other analyses say how safe it is, and which one decides", () => {
  const goal = (key: string, variantId: string, decides: boolean, cases: Array<{ variantId: string; value: number }>) => ({ key, decides, place: { variantId }, cases });
  const said = (goals: unknown[]) => caseVerdicts({ goals, figuresAreUnreal: false } as unknown as AnalysisAnswer);
  const movement = [{ variantId: "down", value: 0.4 }, { variantId: "side", value: 0.2 }];
  const factors = [{ variantId: "down", value: 3 }, { variantId: "side", value: 1.5 }];
  expect(said([goal("maxDisplacementMm", "down", true, movement), goal("safetyFactor", "side", false, factors)])).toEqual([
    { variantId: "down", decides: true, safetyFactor: 3 },
    { variantId: "side", decides: false, safetyFactor: 1.5 }
  ]);
  expect(said([goal("maxDisplacementMm", "down", true, movement)])).toEqual([{ variantId: "down", decides: true }, { variantId: "side", decides: false }]);
  expect(caseVerdicts(null)).toEqual([]);
});
