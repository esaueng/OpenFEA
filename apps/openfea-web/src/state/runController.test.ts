import type { Study } from "@openfea/schema";
import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { EDITED_DURING_RUN_REASON, resultSessionReducer } from "./resultSession";
import { createRunController, messageWithEta, truncationMessageForDiagnostics } from "./runController";
import type { WorkspaceRuntime } from "./runtime";
import { activeStudyOf, computedResults, dynamicResults, fakeSolver, logOf, runEvent, runtimeFor, sampleWorkspace, sessionFor, staticResults, withGeneratedMesh } from "./testSupport";
import { EMPTY_SELECTION, patchSlice } from "./workspaceState";

async function workspace({ type, results }: { type?: Parameters<typeof sampleWorkspace>[0]; results?: Parameters<typeof fakeSolver>[0] } = {}) {
  const runtime = runtimeFor(await sampleWorkspace(type));
  const solver = fakeSolver(results);
  const onResultsNotStored = vi.fn();
  const documents = createDocumentActions(runtime);
  return { ...runtime, solver, onResultsNotStored, documents, entries: createEntryActions(runtime, documents), runs: createRunController(runtime, solver.services, { onResultsNotStored }) };
}

describe("a run", () => {
  test("solves the open study with the size the viewer measured and shows its results", async () => {
    const { store, runs, solver, select } = await workspace();
    const renderBounds = { min: [0, 0, 0], max: [1, 1, 1] } as never;
    store.update((state) => patchSlice(state, "viewer", { renderBounds }));
    await runs.start();
    expect(solver.calls[0]?.study).toBe(activeStudyOf({ store }));
    expect(solver.calls[0]?.options?.resultRenderBounds).toBe(renderBounds);
    expect(select.canRun(store.getState())).toBe(false);
    await solver.emit({ type: "progress", progress: 40, message: "Solving 12k DOF.", estimatedRemainingMs: 65_000 });
    expect(store.getState().run).toMatchObject({ progress: 40, phase: "Solving 12k DOF.", timing: { estimatedRemainingMs: 65_000 } });
    expect(logOf({ store })[0]).toBe("Solving 12k DOF. About 1m 5s remaining.");
    await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 4200 });
    expect(store.getState().run.active).toBeNull();
    expect(store.getState().navigation.activeStep).toBe("results");
    expect(select.viewMode(store.getState())).toBe("results");
    // The measured time is kept, so a report can state it.
    expect(sessionFor({ store })).toMatchObject({ runId: "run-local-1", elapsedMs: 4200, outdatedBy: null });
    expect(solver.isListening()).toBe(false);
  });

  test("opens Results with nothing picked, so that a key does not change the study it was made for", async () => {
    const { store, runs, solver } = await workspace();
    store.update((state) => patchSlice(state, "selection", { primaryFaceId: "face-load-top", card: { at: [0, 0, 0], behind: [] } }));
    await runs.start();
    await solver.emit({ type: "complete", message: "Simulation complete." });
    expect(store.getState().navigation.activeStep).toBe("results");
    expect(store.getState().selection).toEqual(EMPTY_SELECTION);
  });

  describe("of several load cases", () => {
    const refs = [["case:down", "Down", "case", 60], ["case:side", "Side", "case", 100], ["envelope", "Envelope", "envelope", 100]] as const;
    async function solve(before?: (app: Awaited<ReturnType<typeof workspace>>) => void) {
      const bundle = computedResults("run-local-1");
      const variants = refs.map(([id, name, kind, maxStress]) => ({ id, name, kind, ...(kind === "case" ? { caseId: id.slice(5) } : {}), fields: bundle.fields, summary: { ...bundle.summary, maxStress, safetyFactor: 276 / maxStress } }));
      const app = await workspace({ results: () => ({ ...bundle, variants, variantRefs: variants.map(({ fields: _fields, summary: _summary, ...ref }) => ref), activeVariantId: "case:down" }) as never });
      const [first] = activeStudyOf(app).loads;
      app.store.update((state) => ({ ...state, document: { ...state.document, project: { ...state.document.project!, studies: state.document.project!.studies.map((study) => ({ ...study, loads: [{ ...first!, id: "a" }, { ...first!, id: "b" }], loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["a"] }, { id: "side", name: "Side", enabled: true, loadIds: ["b"] }], loadCombinations: [] }) as never) } } }));
      const run = async () => {
        await app.runs.start();
        await app.solver.emit({ type: "complete", message: "Simulation complete." });
        return sessionFor(app)?.data?.activeVariantId;
      };
      if (!before) return run();
      await run();
      before(app);
      return run();
    }

    test("shows the worst one", async () => {
      expect(await solve()).toBe("case:side");
    });

    test("shows the one that was looked at before", async () => {
      expect(await solve((app) => void app.runs.showVariant("case:down"))).toBe("case:down");
      expect(await solve((app) => void app.runs.showVariant("envelope"))).toBe("envelope");
      expect(await solve((app) => app.store.update((state) => patchSlice(state, "viewer", { shownCaseId: "down" })))).toBe("case:down");
    });
  });

  test.each([["closes a card that offers a value of the last one", { kind: "surface" }], ["leaves another card open", undefined]])("that ends in Results %s", async (_name, probe) => {
    const { store, runs, solver } = await workspace();
    store.update((state) => patchSlice(patchSlice(state, "navigation", { activeStep: "results" }), "selection", { primaryFaceId: "face-load-top", card: { at: [0, 0, 0], behind: [], probe: probe as never } }));
    await runs.start();
    await solver.emit({ type: "complete", message: "Simulation complete." });
    expect(store.getState().selection.primaryFaceId).toBe("face-load-top");
    expect(store.getState().selection.card !== null).toBe(probe === undefined);
  });

  test("says what is missing instead of starting", async () => {
    const { store, runs, solver, entries } = await workspace();
    entries.remove({ kind: "support", id: activeStudyOf({ store }).constraints[0]!.id });
    await runs.start();
    expect(solver.calls).toHaveLength(0);
    expect(logOf({ store })[0]).toBe("Missing before it can run: hold the part.");
  });

  test("says that the check with finer meshes is what it waits for", async () => {
    const { store, runs, solver } = await workspace();
    store.update((state) => patchSlice(state, "mesh", { convergence: { studyId: activeStudyOf({ store }).id, caseId: "case-default", progress: "Mesh 2 of 3: solving." } }));
    await runs.start();
    expect(solver.calls).toHaveLength(0);
    expect(logOf({ store })[0]).toBe("The mesh check is still running. Stop it first.");
  });

  test("waits for the viewer to have measured the model", async () => {
    const { store, runs, solver, select } = await workspace();
    store.update((state) => patchSlice(state, "document", { displayModel: { ...state.document.displayModel!, dimensions: undefined } }));
    await runs.start();
    expect(solver.calls).toHaveLength(0);
    expect(select.runError(store.getState())).toBe("The part is still being measured. Wait until it appears, then run again.");
  });

  test("stopped while its results are read shows none of them", async () => {
    let hand = (_bundle: ReturnType<typeof computedResults>) => {};
    const { store, runs, solver } = await workspace({ results: () => new Promise((resolve) => { hand = resolve; }) as never });
    await runs.start();
    await solver.emit({ type: "complete", message: "Simulation complete." });
    await runs.stop();
    hand(computedResults("run-local-1"));
    await new Promise((resolve) => { setTimeout(resolve); });
    expect(sessionFor({ store })).toBeUndefined();
    expect(store.getState().run).toMatchObject({ active: null, stoppedStudyId: activeStudyOf({ store }).id });
  });

  test("asks again for the rule of its answer where that did not come", async () => {
    const { store, runs } = await workspace();
    store.update((state) => patchSlice(state, "answerRule", { failed: true }));
    await runs.start();
    expect(store.getState().answerRule.failed).toBe(false);
  });

  test("a second start while one runs is ignored", async () => {
    const { runs, solver } = await workspace();
    await runs.start();
    await runs.start();
    expect(solver.calls).toHaveLength(1);
  });

  test("a failed start and a failed solve both say why, on the study they belong to", async () => {
    const { store, runs, solver, select, documents } = await workspace();
    solver.services.runSimulation = async () => { throw new Error("No memory."); };
    await runs.start();
    expect(select.runError(store.getState())).toBe("No memory.");
    documents.duplicateStudy(activeStudyOf({ store }).id);
    expect(select.runError(store.getState())).toBeNull();

    const failing = await workspace();
    await failing.runs.start();
    await failing.solver.emit({ type: "error", message: "The stiffness matrix is singular." });
    expect(failing.select.runError(failing.store.getState())).toBe("The stiffness matrix is singular.");
    expect(failing.store.getState().run).toMatchObject({ active: null, progress: 0 });
  });

  test("a part that is free to move is explained, with a link to its supports", async () => {
    const { store, runs, solver, select } = await workspace();
    await runs.start();
    await solver.emit({ type: "error", message: "The stiffness matrix is singular.", code: "singular-system" });
    expect(select.strip(store.getState())).toMatchObject({ sign: "problem", word: "The run failed", reason: expect.stringContaining("free to move"), actions: [{ id: "go_to", step: "supports" }, { id: "run_again" }] });
    // The log keeps the solver's own words.
    expect(logOf({ store })[0]).toBe("The run failed: The stiffness matrix is singular.");
  });

  test("results that cannot be read are an error, not an empty Results step", async () => {
    const { store, runs, solver, select } = await workspace({ results: () => { throw new Error("Storage is gone."); } });
    await runs.start();
    await solver.emit({ type: "complete", message: "Done." });
    expect(select.runError(store.getState())).toBe("Storage is gone.");
    expect(store.getState().navigation.activeStep).toBe("model");
  });
});

describe("the results a study had before", () => {
  async function solvedOnce() {
    const setup = await workspace({ results: (runId, call) => staticResults(runId, call) });
    await setup.runs.start();
    await setup.solver.emit({ type: "complete" });
    return setup;
  }

  test("stay while the next run is running, and when it is stopped or fails", async () => {
    // Starting a run used to delete them, so Stop left the study with nothing.
    const { store, runs, solver } = await solvedOnce();
    await runs.start();
    expect(sessionFor({ store })?.data?.summary).toMatchObject({ maxStress: 1 });
    await runs.stop();
    expect(solver.cancelled).toEqual(["run-local-2"]);
    expect(store.getState().run).toMatchObject({ active: null, progress: 0, timing: null });
    expect(sessionFor({ store })?.data?.summary).toMatchObject({ maxStress: 1 });
    await runs.start();
    await solver.emit({ type: "error", message: "Failed." });
    expect(sessionFor({ store })?.data?.summary).toMatchObject({ maxStress: 1 });
    await runs.start();
    await solver.emit({ type: "complete" });
    expect(sessionFor({ store })?.data?.summary).toMatchObject({ maxStress: 4 });
  });

  test("a run stopped before the solver answered is cancelled once it does", async () => {
    const { store, runs, solver } = await workspace();
    let answer = () => {};
    const { runSimulation } = solver.services;
    solver.services.runSimulation = async (...args) => {
      await new Promise<void>((resolve) => { answer = resolve; });
      return runSimulation(...args);
    };
    const started = runs.start();
    await runs.stop();
    answer();
    await started;
    expect(solver.cancelled).toEqual(["run-local-1"]);
    expect(solver.isListening()).toBe(false);
    expect(store.getState().run.active).toBeNull();
  });
});

describe("the run history", () => {
  const solved = async () => {
    const context = await workspace({ results: (runId, call) => computedResults(runId, call === 1 ? 100 : 60) });
    const run = async () => {
      await context.runs.start();
      await context.solver.emit({ type: "complete" });
    };
    const history = () => context.store.getState().document.project?.runHistory ?? [];
    return { ...context, run, history };
  };

  test("records each finished run without an undo step", async () => {
    const { store, run, history, select, documents } = await solved();
    await run();
    documents.assignMaterial("mat-steel");
    await run();
    expect(history().map((record) => [record.runId, record.figures[0]!.value])).toEqual([["run-local-1", 100], ["run-local-2", 60]]);
    expect(store.getState().document.undo).toHaveLength(1);
    expect(sessionFor({ store })?.outdatedBy).toBeNull();
    expect(select.resultsOutdatedBy(store.getState())).toBeNull();
  });

  test("describes the setup that was solved, not the one edited meanwhile", async () => {
    const { store, runs, solver, history, entries } = await solved();
    await runs.start();
    solver.calls[0]!.options?.onStudyMeshed?.(withGeneratedMesh(solver.calls[0]!.study, 9999));
    entries.setQuantity({ kind: "load", id: activeStudyOf({ store }).loads[0]!.id }, "value", 5000);
    await solver.emit({ type: "complete" });
    expect(history()[0]!.setup.find((item) => item.label === "L1")!.parts[0]).toBe("Force 1,000 N");
  });

  test("stays when the edit before a run is undone, and when that is redone", async () => {
    const { run, history, documents } = await solved();
    await run();
    documents.assignMaterial("mat-steel");
    await run();
    documents.undo();
    expect(history()).toHaveLength(2);
    documents.redo();
    expect(history().map((record) => record.runId)).toEqual(["run-local-1", "run-local-2"]);
  });

  test("a stopped run leaves none", async () => {
    const { runs, history } = await solved();
    await runs.start();
    await runs.stop();
    expect(history()).toEqual([]);
  });
});

describe("undo after a run that built the mesh", () => {
  const solvedAfter = async (edit: (context: Awaited<ReturnType<typeof workspace>>, study: Study) => void) => {
    const context = await workspace();
    context.documents.setMeshSizing({ preset: "medium", targetSizeMm: 9 });
    edit(context, activeStudyOf(context));
    await context.runs.start();
    context.solver.calls[0]!.options?.onStudyMeshed?.(withGeneratedMesh(context.solver.calls[0]!.study, 9999));
    await context.solver.emit({ type: "complete" });
    return context;
  };
  const nodes = (context: Pick<WorkspaceRuntime, "store">) => activeStudyOf(context).meshSettings.summary?.nodes;

  test("a new name undone keeps the mesh and the results", async () => {
    const context = await solvedAfter(({ documents }) => documents.renameProject("Other"));
    context.documents.undo();
    expect(nodes(context)).toBe(9999);
    expect(sessionFor(context)?.outdatedBy).toBeNull();
    context.documents.redo();
    expect(nodes(context)).toBe(9999);
    expect(sessionFor(context)?.outdatedBy).toBeNull();
  });

  test("a load undone keeps the mesh, and the results are current once it is redone", async () => {
    const context = await solvedAfter(({ entries }, study) => entries.setQuantity({ kind: "load", id: study.loads[0]!.id }, "value", 42));
    context.documents.undo();
    expect(nodes(context)).toBe(9999);
    expect(sessionFor(context)?.outdatedBy).toBe("Undid: Edit load.");
    context.documents.redo();
    expect(sessionFor(context)?.outdatedBy).toBeNull();
  });

  test("another element size undone brings back the mesh of that size", async () => {
    const context = await solvedAfter(() => undefined);
    context.documents.undo();
    expect(nodes(context)).toBe(557);
    expect(sessionFor(context)?.outdatedBy).toBe("Undid: Edit mesh size.");
    context.documents.redo();
    expect(nodes(context)).toBe(9999);
    expect(sessionFor(context)?.outdatedBy).toBeNull();
  });
});

describe("edits while a run is running", () => {
  test("a stopped run that had built the mesh leaves the edit before it as what outdated the results", async () => {
    const { store, runs, solver, documents } = await workspace();
    await runs.start();
    await solver.emit({ type: "complete" });
    documents.setMeshSizing({ preset: "ultra" });
    const edited = sessionFor({ store })?.outdatedBy;
    expect(edited).toBeTruthy();
    await runs.start();
    solver.calls[1]!.options?.onStudyMeshed?.(withGeneratedMesh(solver.calls[1]!.study, 9999));
    expect(activeStudyOf({ store }).meshSettings.summary?.nodes).toBe(9999);
    await runs.stop();
    expect(sessionFor({ store })?.outdatedBy).toBe(edited);
  });

  test("results of the old setup arrive outdated", async () => {
    // They used to be shown as the current answer.
    const { store, runs, solver, entries } = await workspace();
    await runs.start();
    entries.setQuantity({ kind: "load", id: activeStudyOf({ store }).loads[0]!.id }, "value", 5000);
    await solver.emit({ type: "complete" });
    expect(sessionFor({ store })).toMatchObject({ outdatedBy: EDITED_DURING_RUN_REASON });
  });

  test("the mesh a run built is kept, and edits made since it started are not undone by it", async () => {
    // The run's copy of the study used to replace the whole study.
    const { store, runs, solver, documents } = await workspace();
    await runs.start();
    documents.renameStudy(activeStudyOf({ store }).id, "Renamed");
    const meshed = withGeneratedMesh(solver.calls[0]!.study, 9999);
    solver.calls[0]!.options?.onStudyMeshed?.({ ...meshed, solverSettings: { backend: "opencae_core_local" } } as never);
    expect(activeStudyOf({ store })).toMatchObject({ name: "Renamed", meshSettings: { summary: { nodes: 9999 } } });
    expect(activeStudyOf({ store }).solverSettings).not.toHaveProperty("backend");
    await solver.emit({ type: "complete" });
    expect(sessionFor({ store })?.outdatedBy).toBeNull();
  });

  test("another open study is not interrupted by results of the first", async () => {
    const { store, runs, solver, documents } = await workspace();
    const solvedStudy = activeStudyOf({ store }).id;
    await runs.start();
    documents.createStudyFromActive("modal_analysis");
    await solver.emit({ type: "complete" });
    expect(store.getState().navigation.activeStep).toBe("model");
    expect(sessionFor({ store }, solvedStudy)?.data).not.toBeNull();
    expect(sessionFor({ store })).toBeUndefined();
    expect(logOf({ store })[0]).toBe("Results for Static stress are ready.");
  });

  test("results of a project that was closed are dropped and the solver is told to stop", async () => {
    const { store, runs, solver } = await workspace();
    await runs.start();
    runs.abandon();
    expect(store.getState().run).toMatchObject({ active: null, progress: 0 });
    expect(solver.cancelled).toEqual(["run-local-1"]);
    expect(solver.isListening()).toBe(false);
  });
});

describe("what a finished run opens with", () => {
  test("a transient run shows stress in its worst frame", async () => {
    const { store, runs, solver } = await workspace({ type: "dynamic_structural", results: (runId) => dynamicResults(runId) });
    store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement" }));
    await runs.start();
    await solver.emit({ type: "complete" });
    expect(store.getState().viewer.resultMode).toBe("stress");
    expect(store.getState().playback).toMatchObject({ frameIndex: 3, playing: false });
  });

  test("a transient run without frames is refused", async () => {
    const { store, runs, solver, select } = await workspace({ type: "dynamic_structural" });
    await runs.start();
    await solver.emit({ type: "complete" });
    expect(select.runError(store.getState())).toBe("The results over time hold no saved moments.");
    expect(sessionFor({ store })).toBeUndefined();
  });

  test("results this browser could not store say so and offer recovery", async () => {
    const { store, runs, solver, onResultsNotStored } = await workspace({
      results: (runId) => {
        const bundle = staticResults(runId);
        return { ...bundle, summary: { ...bundle.summary, diagnostics: [{ id: "local-results-persistence", severity: "warning", source: "results", message: "", suggestedActions: [] }] } as never };
      }
    });
    await runs.start();
    await solver.emit({ type: "complete" });
    expect(onResultsNotStored).toHaveBeenCalledOnce();
    expect(logOf({ store })[0]).toContain("Save the project to a file to keep them.");
  });
});

describe("a load case that is not held with the results", () => {
  async function chooseSide(storedAs: string) {
    const { store, runs, solver, select } = await workspace();
    const studyId = activeStudyOf({ store }).id;
    const { summary, fields } = computedResults("run-1");
    const loadCase = (id: string) => ({ id, name: id, kind: "case" as const, summary, fields });
    const bundle = { ...computedResults("run-1"), variants: [loadCase("down")], variantRefs: ["down", "side"].map((id) => ({ id, name: id, kind: "case" as const })), activeVariantId: "down" };
    store.update((state) => {
      const referenced = resultSessionReducer(state.results, { type: "referenced", studyId, session: { runId: "run-1", storedAs, elapsedMs: null, inputsSignature: null, outdatedBy: null }, currentSignature: "s" });
      return { ...state, results: resultSessionReducer(referenced, { type: "loaded", studyId, runId: "run-1", bundle }) };
    });
    solver.services.getRunVariant = async (_runId, id) => loadCase(id);
    await runs.showVariant("side");
    return { shown: sessionFor({ store })?.data?.activeVariantId, error: select.notice(store.getState())?.message ?? null, failure: select.runError(store.getState()) };
  }

  test("is not taken from a run of this browser when the results came with a project file", async () => {
    expect(await chooseSide("file-1")).toEqual({ shown: "down", error: "The project file does not hold the results of this load case, so run the simulation to see them.", failure: null });
  });

  test("is read from the run when the results were only moved from an earlier version's autosave", async () => {
    expect(await chooseSide("autosave-2026-01-01:study")).toEqual({ shown: "side", error: null, failure: null });
  });
});

describe("run messages", () => {
  test("a reduced setting is reported with what was asked and what was solved", () => {
    expect(truncationMessageForDiagnostics([{ id: "core-local-resource-limits", truncation: { outputInterval: { requested: 0.0005, applied: 0.0125 + 1e-15 }, timeStep: { requested: 1e-9, applied: 1e-6 } } }]))
      .toBe("Adjusted to what this browser can solve: time step 0.000001 s instead of 1e-9 s, output interval 0.0125 s instead of 0.0005 s.");
    expect(truncationMessageForDiagnostics([{ id: "other" }])).toBeNull();
    expect(truncationMessageForDiagnostics(undefined)).toBeNull();
  });

  test("the last seconds are not counted down", () => {
    expect(messageWithEta(runEvent({ type: "progress", message: "Solving.", estimatedRemainingMs: 900 }))).toBe("Solving. Almost done.");
    expect(messageWithEta(runEvent({ type: "complete", message: "Done.", estimatedRemainingMs: 900 }))).toBe("Done.");
  });
});
