// @vitest-environment happy-dom
// The analyses beside plain static stress, over the whole workspace: from the run to what opens.
import type { ResultField, ResultSummary, Study, StudyGoal, SupportedStudyType } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bucklingSummary } from "../newAnalysisFixtures";
import type { LocalResultBundle } from "../projectFile";
import { summaryOf } from "./analysisAnswers.testSupport";
import { ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { doAnswerAction, showShape } from "./answerActions";
import { goalOf } from "./goals";
import { openDocument } from "./projectDocument";
import { resultSessionReducer } from "./resultSession";
import { activeStudyOf, computedResults, fakeSolver, sampleProject, sessionFor } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { initialWorkspaceState, patchSlice } from "./workspaceState";

const running: Array<() => void> = [];
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  for (const stop of running.splice(0)) stop();
  vi.unstubAllGlobals();
});

const { provenance } = computedResults("run").summary;

function shapes(count: number, type: "modal_analysis" | "linear_buckling" = "modal_analysis"): LocalResultBundle {
  const numbers = Array.from({ length: count }, (_, index) => index + 1);
  const summary = type === "modal_analysis"
    ? { analysisType: type, requestedModeCount: count, convergedModeCount: count, modes: numbers.map((modeIndex) => ({ modeIndex, frequencyHz: 100 * modeIndex, eigenvalue: 1, scaledResidual: 1e-9, fieldId: `shape-${modeIndex}` })), provenance }
    : { ...bucklingSummary, requestedModeCount: count, convergedModeCount: count, modes: numbers.map((modeIndex) => ({ modeIndex, loadFactor: 4 * modeIndex, scaledResidual: 1e-9, fieldId: `shape-${modeIndex}` })) };
  const [stress] = computedResults("run").fields;
  // As the solvers write them: the number of the shape is all that a field knows of it.
  const fields = numbers.map((modeIndex) => ({ ...stress!, id: `shape-${modeIndex}`, type: "mode_shape", component: undefined, modeIndex, values: [0, 0.5, 1], min: 0, max: 1, units: "", vectors: [[0, 0, 0], [0, 0.5, 0], [0, 1, 0]] }) as unknown as ResultField);
  return { ...computedResults("run"), summary: summary as ResultSummary, fields };
}

const onlySummary = (summary: ResultSummary, bundle = computedResults("run")): LocalResultBundle => ({ ...bundle, summary: { ...summary, provenance } as ResultSummary });

/** A started workspace with a study ready to run, whose solver answers with these results. */
async function opened(types: SupportedStudyType[], results: (study: Study) => LocalResultBundle, goal?: StudyGoal) {
  const solver = fakeSolver();
  const services = { ...solver.services, getResults: async (runId: string) => ({ ...results(solver.calls.at(-1)!.study), activeRunId: runId, completedRunId: runId }) };
  const workspace = createWorkspace({ services });
  const samples = await Promise.all(types.map((type) => sampleProject(type)));
  const studies = samples.map(({ study }, index) => ({ ...study, id: `study-${index}`, ...(goal ? { goal } : {}) }) as Study);
  const { project, displayModel } = samples[0]!;
  workspace.store.update(() => initialWorkspaceState({ document: openDocument({ ...project, studies }, displayModel), navigation: { homeRequested: false, activeStep: "results" } }));
  running.push(workspace.start());
  const run = async () => {
    await workspace.runs.start();
    await solver.emit({ type: "complete", elapsedMs: 900 });
  };
  return { workspace, solver, run, now: () => workspace.store.getState(), strip: () => workspace.select.strip(workspace.store.getState())! };
}

const ruleLoaded = ({ store }: Workspace) => vi.waitFor(() => expect(store.getState().answerRule.judge).not.toBeNull());
const buttonsOf = ({ select, store }: Workspace) => select.answerActions(store.getState()).map(({ label }) => label);

describe("a run of another analysis", () => {
  test("brings its rule with it, and opens on what decides", async () => {
    const { workspace, run, now, strip } = await opened(["modal_analysis"], () => shapes(3), { clearBandHz: [190, 210] });
    expect(now().answerRule.judge).toBeNull();
    await run();
    await ruleLoaded(workspace);
    expect(strip()).toMatchObject({ word: "No", sentence: "A natural frequency at 200 Hz lies between 190 and 210 Hz." });
    expect(now().viewer).toMatchObject({ modeIndex: 2, opensOnGoal: false });
  });

  test("opens nothing in a study that was opened before the rule was there", async () => {
    const { workspace, run, now } = await opened(["modal_analysis", "linear_buckling"], () => shapes(3), { clearBandHz: [190, 210] });
    await workspace.runs.start();
    workspace.store.update((state) => patchSlice(state, "answerRule", { judge: null }));
    await run();
    workspace.documents.activateStudy("study-1");
    await ruleLoaded(workspace);
    expect(now().viewer).toMatchObject({ modeIndex: 1, opensOnGoal: false });
  });

  test("says that it was stopped, and keeps the result before it", async () => {
    const { workspace, strip } = await opened(["modal_analysis"], () => shapes(3));
    await workspace.runs.start();
    await workspace.runs.stop();
    expect(strip()).toMatchObject({ word: "Stopped", actions: [{ id: "run_again" }] });
  });

  test("that finds no buckling shape failed, with what the solver says and the way to the loads", async () => {
    const none = { ...bucklingSummary, modes: [], convergedModeCount: 0, warning: "This load does not buckle the part. Buckling needs compression." };
    const { workspace, run, strip } = await opened(["linear_buckling"], () => ({ ...computedResults("run"), summary: none as ResultSummary, fields: [] }));
    await run();
    expect(strip()).toMatchObject({ sign: "problem", word: "The run failed" });
    expect(`${strip().sentence ?? ""} ${strip().reason ?? ""}`).toContain("This load does not buckle the part. Buckling needs compression. The material yields at 3.5 times the load.");
    expect(buttonsOf(workspace)).toContain("Go to Loads");
    expect(buttonsOf(workspace)).not.toContain("Download report");
    expect(sessionFor(workspace)).toBeUndefined();
  });

  test("without a picture, from an older version, offers no report", async () => {
    const none = { ...bucklingSummary, modes: [], convergedModeCount: 0, reference: { ...bucklingSummary.reference, yieldLoadFactor: undefined } };
    const { workspace, strip } = await opened(["linear_buckling"], () => shapes(1));
    const { id } = activeStudyOf(workspace);
    workspace.store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "old", bundle: { ...computedResults("old"), summary: none as unknown as ResultSummary, fields: [] }, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
    await ruleLoaded(workspace);
    expect(strip()).toMatchObject({ word: "Undecided", sentence: "No buckling shape was found." });
    expect(buttonsOf(workspace)).not.toContain("Download report");
  });
});

describe("the table of an analysis", () => {
  const sheet = ({ store }: Workspace) => store.getState().sheet;

  test("opens by itself with the first run, and after that stays as it was left", async () => {
    const { workspace, run } = await opened(["modal_analysis"], () => shapes(3));
    expect(sheet(workspace).tab).toBeNull();
    await run();
    await vi.waitFor(() => expect(sheet(workspace)).toMatchObject({ tab: "analysis", isChosen: false }));
    workspace.openSheet(null);
    await run();
    await ruleLoaded(workspace);
    expect(sheet(workspace).tab).toBeNull();
  });

  test("is that of the load steps where the run stopped short, as the contacts have no numbers then", async () => {
    const both = (study: Study) => ({ ...study, contacts: [{ id: "contact-1", type: "contact", separation: true, source: study.namedSelections[0]!.id, target: study.namedSelections[1]!.id }], solverSettings: { ...study.solverSettings, yielding: true } }) as unknown as Study;
    const opensOn = async (run: "yieldFine" | "yield20000") => {
      const context = await opened(["static_stress"], () => onlySummary(summaryOf(run)), { maxDisplacementMm: 5 });
      context.workspace.store.update((state) => patchSlice(state, "document", { project: { ...state.document.project!, studies: state.document.project!.studies.map(both) } }));
      await context.run();
      await vi.waitFor(() => expect(sheet(context.workspace).tab).not.toBeNull());
      return sheet(context.workspace).tab;
    };
    expect([await opensOn("yieldFine"), await opensOn("yield20000")]).toEqual(["analysis", "load_steps"]);
  });

  test("leaves another table that is open", async () => {
    const { workspace, run } = await opened(["modal_analysis"], () => shapes(3));
    workspace.openSheet("log");
    await run();
    await ruleLoaded(workspace);
    expect(sheet(workspace).tab).toBe("log");
  });

  test("does not open in one column, where it would hide the panel, nor where the analysis has none", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === ONE_COLUMN_QUERY, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
    const narrow = await opened(["modal_analysis"], () => shapes(3));
    await narrow.run();
    await ruleLoaded(narrow.workspace);
    expect(narrow.now().viewer.opensOnGoal).toBe(false);
    expect(sheet(narrow.workspace).tab).toBeNull();
    vi.restoreAllMocks();
    const still = await opened(["static_stress"], () => computedResults("run"));
    await still.run();
    await vi.waitFor(() => expect(still.now().viewer.opensOnGoal).toBe(false));
    expect(sheet(still.workspace).tab).toBeNull();
  });

  test("a row leaves the comparison and stays open", async () => {
    const { workspace, run, now } = await opened(["modal_analysis"], () => shapes(3));
    await run();
    await run();
    workspace.comparison.open();
    // It is loaded when it is first asked for, which takes a while on a busy computer.
    await vi.waitFor(() => expect(now().comparison).not.toBeNull(), 15_000);
    expect(now().comparison!.shown.pictured).toEqual([{ mode: "mode_shape", label: "Vibration shape" }]);
    workspace.openSheet("analysis");
    expect(now().comparison).not.toBeNull();
    showShape(workspace, 2);
    expect([now().comparison, now().viewer.modeIndex, sheet(workspace).tab]).toEqual([null, 2, "analysis"]);
  }, 20_000);
});

describe("two studies with shapes", () => {
  test("each shows a shape it has, on the part, in the bar and in the files", async () => {
    const { workspace, run, now } = await opened(["modal_analysis", "linear_buckling"], (study) => (study.type === "modal_analysis" ? shapes(6) : shapes(3, "linear_buckling")));
    await run();
    workspace.documents.activateStudy("study-1");
    await run();
    workspace.documents.activateStudy("study-0");
    workspace.viewer.selectMode(5);
    workspace.documents.activateStudy("study-1");
    expect(now().viewer.modeIndex).toBe(1);
    expect(workspace.select.shownState(now())).toEqual({ shape: "Buckling shape" });
    expect(workspace.select.activeResultSelection(now()).scalarField?.modeIndex).toBe(1);
    // As a reload leaves it: the number was stored, and the results are read back.
    const session = now().results["study-1"]!;
    workspace.store.update((state) => ({ ...patchSlice(state, "viewer", { modeIndex: 5 }), results: { ...state.results, "study-1": { ...session, data: null } } }));
    workspace.store.update((state) => ({ ...state, results: { ...state.results, "study-1": session } }));
    expect(now().viewer.modeIndex).toBe(1);
  });
});

describe("why a file could not be made", () => {
  test("is gone with the result it was about", async () => {
    const { workspace, run, now } = await opened(["modal_analysis", "linear_buckling"], () => shapes(3));
    const refuse = () => workspace.store.update((state) => patchSlice(state, "exports", { report: { ...state.exports.report, error: "No picture." }, png: { ...state.exports.png, error: "No picture." } }));
    const errors = () => [now().exports.report.error, now().exports.png.error];
    refuse();
    workspace.viewer.toggleDeformed();
    expect(errors()).toEqual(["No picture.", "No picture."]);
    workspace.documents.activateStudy("study-1");
    expect(errors()).toEqual([null, null]);
    refuse();
    await run();
    expect(errors()).toEqual([null, null]);
  });

  test("is that the answer is not there yet, or that the part gave way", async () => {
    const yielding = summaryOf("yield20000");
    const { workspace, run, now } = await opened(["static_stress"], () => onlySummary(yielding), { maxDisplacementMm: 2 });
    workspace.documents.updateSolverSettings({ yielding: true });
    await run();
    await ruleLoaded(workspace);
    await workspace.exports.exportData("csv");
    expect(now().exports.data.error).toMatch(/^This run did not carry the whole load/);
    workspace.store.update((state) => patchSlice(state, "answerRule", { judge: null }));
    await workspace.exports.exportPng();
    expect(now().exports.png.error).toMatch(/^The answer of this result is not there yet/);
    // Another moment would not bring it.
    workspace.store.update((state) => patchSlice(state, "answerRule", { failed: true }));
    await workspace.exports.exportPng();
    expect(now().exports.png.error).toBe("The answer could not be loaded. Reload the page to try again. The results are kept.");
  });
});

describe("judge by movement", () => {
  const strained = async (asked: StudyGoal) => {
    const context = await opened(["static_stress"], () => computedResults("run"));
    context.workspace.documents.updateSolverSettings({ yielding: true });
    context.workspace.documents.setGoal(asked);
    return { ...context, goal: () => goalOf(activeStudyOf(context.workspace)) };
  };

  test("takes the strain out at once where a movement is asked too, as one step to undo", async () => {
    const { workspace, goal } = await strained({ maxPlasticStrain: 0.02, maxDisplacementMm: 2 });
    doAnswerAction(workspace, { id: "judge_by_movement" });
    expect(goal()).toEqual({ maxDisplacementMm: 2 });
    workspace.documents.undo();
    expect(goal()).toEqual({ maxPlasticStrain: 0.02, maxDisplacementMm: 2 });
  });

  test("waits for the movement where none is asked, until the goal is left", async () => {
    const { workspace, now, goal } = await strained({ maxPlasticStrain: 0.02 });
    doAnswerAction(workspace, { id: "judge_by_movement" });
    expect(now()).toMatchObject({ navigation: { activeStep: "goal" }, drafts: { judgesByMovement: true } });
    expect(goal()).toEqual({ maxPlasticStrain: 0.02 });
    workspace.selection.goToStep("results");
    expect(now().drafts.judgesByMovement).toBe(false);
  });
});
