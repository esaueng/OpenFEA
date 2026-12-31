import { loadColumns } from "@openfea/study-core";
import { describe, expect, test } from "vitest";
import { phaseText, phoneButtons } from "./answerStrip";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { computedResults, dynamicResults, runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { IDLE_RUN, patchSlice, studyOf } from "./workspaceState";

type StudyType = "static_stress" | "dynamic_structural";

async function open(type: StudyType = "static_stress", bundle?: ReturnType<typeof staticResults>) {
  const runtime = runtimeFor(await sampleWorkspace(type, { navigation: { activeStep: "results" } }));
  const { store, select } = runtime;
  if (bundle) {
    store.update((state) => {
      const study = studyOf(state)!;
      const signature = runInputsSignature(state.document.project!, study, state.document.displayModel);
      return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
    });
  }
  const studyId = studyOf(store.getState())!.id;
  const strip = () => select.strip(store.getState())!;
  const documents = createDocumentActions(runtime);
  return { store, select, studyId, strip, buttons: () => select.answerActions(store.getState()).map(({ label }) => label), rest: () => select.panelActions(store.getState()).map(({ label }) => label), documents, entries: createEntryActions(runtime, documents) };
}

describe("before there are results", () => {
  test("names the first thing that is missing and goes there", async () => {
    const { store, strip, buttons, entries } = await open();
    for (const { id } of [...studyOf(store.getState())!.constraints]) entries.remove({ kind: "support", id });
    for (const { id } of [...studyOf(store.getState())!.loads]) entries.remove({ kind: "load", id });
    expect(strip()).toMatchObject({ sign: "question", sentence: "What holds it? Click that face.", reason: "Where it is bolted, welded or resting on something." });
    expect(strip().gaps).toHaveLength(2);
    expect(buttons()).toEqual(["Go to Supports"]);
  });

  test("says what is wrong with an entry that holds the run back", async () => {
    const { store, strip, documents } = await open();
    const [load] = studyOf(store.getState())!.loads;
    documents.editStudy("Edit", (study) => ({ study: { ...study, loads: [{ ...load!, parameters: { ...load!.parameters, value: -1 } }] }, message: "Edited." }));
    expect(strip().sentence).toMatch(/^Check L1\.$/);
    expect(strip().reason).toContain("size above zero");
  });

  test("a study that is ready says how large the run is and what is asked", async () => {
    const { strip, buttons } = await open();
    expect(strip().word).toBe("Ready to run");
    expect(strip().sentence).toMatch(/^557 nodes, .+\.$/);
    expect(strip().reason).toBe("Goal: safety factor 2, until you set your own.");
    expect(buttons()).toEqual(["Run simulation"]);
  });
});

describe("while something is being worked out", () => {
  test("a run says its phase once, and how far it is beside it", async () => {
    const { store, studyId, strip, buttons } = await open("static_stress", staticResults("run-1"));
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 42.4, phase: "Solving the equations (CG iteration 120, residual 1.0e-4).", timing: { estimatedRemainingMs: 8000 } }));
    expect(strip()).toEqual({ word: "Running", sentence: "Solving the equations.", progress: { text: "42%, about 8 s left", share: 0.42 }, actions: [{ id: "stop" }] });
    expect(buttons()).toEqual(["Stop"]);
  });

  test("work on another study is named, so that it can be stopped from here", async () => {
    const { store, studyId, strip, documents } = await open();
    documents.duplicateStudy(studyId);
    expect(store.getState().document.activeStudyId).not.toBe(studyId);
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 5, phase: "" }));
    expect(strip().sentence).toBe("Static stress: Starting simulation.");
    store.update((state) => patchSlice(patchSlice(state, "run", { active: null }), "mesh", { convergence: { studyId, caseId: "case-default", progress: "Mesh 2 of 3: solving." } }));
    expect(strip().sentence).toBe("Static stress: Mesh 2 of 3: solving.");
    store.update((state) => patchSlice(state, "mesh", { convergence: null, active: { studyId, progress: { phase: "mesh3d", phaseIndex: 4, phaseCount: 8, message: "Meshing the volume." } } }));
    expect(strip().sentence).toBe("Static stress: Meshing the volume.");
  });

  test("a mesh that nobody asked for leaves the run on offer, and only says that it is being made", async () => {
    const { store, studyId, strip, buttons, documents } = await open();
    documents.setMeshSizing({ preset: "fine" });
    expect(strip()).toMatchObject({ word: "Ready to run", sentence: "The mesh is made first." });
    store.update((state) => patchSlice(state, "mesh", { ahead: { studyId } }));
    expect(strip()).toMatchObject({ word: "Ready to run", sentence: "The part is being meshed." });
    expect(strip().progress).toBeUndefined();
    expect(buttons()).toEqual(["Run simulation"]);
  });

  test("the mesher says its phase without the attempt it is at", async () => {
    const { store, studyId, strip } = await open();
    store.update((state) => patchSlice(state, "mesh", { active: { studyId, progress: { phase: "mesh3d", phaseIndex: 4, phaseCount: 8, message: "Meshing the volume (attempt 3 at 8 mm)." } } }));
    expect(strip()).toMatchObject({ word: "Meshing", sentence: "Meshing the volume.", progress: { text: "Step 5 of 8" } });
  });

  test("the check with finer meshes says which mesh it is at", async () => {
    const { store, studyId, strip, buttons } = await open("static_stress", staticResults("run-1"));
    store.update((state) => patchSlice(state, "mesh", { convergence: { studyId, caseId: "case-default", progress: "Mesh 2 of 3: solving." } }));
    expect(strip()).toMatchObject({ word: "Checking with finer meshes", sentence: "Mesh 2 of 3: solving." });
    expect(buttons()).toEqual(["Stop"]);
  });

  test("the check with finer meshes names its load case, and how many are still open", async () => {
    const { store, studyId, strip, documents } = await open();
    const check = (caseId: string) => store.update((state) => patchSlice(state, "mesh", { convergence: { studyId, caseId, progress: "Solving the fine mesh." } }));
    const [column] = loadColumns(studyOf(store.getState())!);
    check(column!.id);
    expect(strip().reason).toMatch(/^The part is solved on a coarse, a medium and a fine mesh\. The results stay as they are\.$/);
    documents.loadTable.duplicate(column!.id);
    documents.loadTable.duplicate(column!.id);
    expect(strip().reason).toBe(`${column!.name} is solved on a coarse, a medium and a fine mesh. The results stay as they are. 2 more load cases are not checked yet.`);
  });

  test("a check of the answer says which of its solves it is at, and what that one does", async () => {
    const { store, studyId, strip, buttons, documents } = await open("static_stress", staticResults("run-1"));
    store.update((state) => ({ ...state, check: { studyId, number: 3, step: { id: "refine", sizing: { preset: "ultra" } } } }));
    // Between two solves.
    expect(strip()).toMatchObject({ word: "Checking this answer", sentence: "Step 3: solving with the ultra mesh.", brief: "step 3" });
    expect(buttons()).toEqual(["Stop"]);
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 42.4, phase: "Solving the equations (CG iteration 120).", timing: { estimatedRemainingMs: 8000 } }));
    expect(strip()).toMatchObject({ sentence: "Step 3: solving with the ultra mesh. Solving the equations.", brief: "step 3, 42%, about 8 s left", progress: { share: 0.42 } });
    documents.duplicateStudy(studyId);
    expect(strip().sentence).toBe("Static stress: Step 3: solving with the ultra mesh. Solving the equations.");
  });

  test("the phase has no counters, so a screen reader hears each phase once", () => {
    expect(phaseText("Solving the equations (CG iteration 12, residual 1.0e-3).")).toBe(phaseText("Solving the equations (CG iteration 13, residual 9.0e-4)."));
    expect(phaseText("Writing dynamic result frames 3 / 40.")).toBe("Writing dynamic result frames.");
    expect(phaseText("Calculating the stresses. About 4s remaining.")).toBe("Calculating the stresses.");
    expect(phaseText("")).toBe("Starting simulation.");
  });
});

describe("after a run", () => {
  test("a failed run keeps its text and its way out", async () => {
    const { store, studyId, strip, buttons } = await open();
    store.update((state) => patchSlice(state, "run", { failure: { studyId, message: "The part can still move.", step: "supports" } }));
    expect(strip()).toMatchObject({ sign: "problem", word: "The run failed", reason: "The part can still move." });
    expect(buttons()).toEqual(["Go to Supports", "Run again"]);
  });

  test("results that could not be read say why, and another run is offered until there is one", async () => {
    const { store, studyId, strip, buttons, documents } = await open();
    const session = { runId: "run-1", elapsedMs: null, inputsSignature: null, outdatedBy: null };
    const put = (action: Parameters<typeof resultSessionReducer>[1]) => store.update((state) => ({ ...state, results: resultSessionReducer(state.results, action) }));
    put({ type: "referenced", studyId, session, currentSignature: runInputsSignature(store.getState().document.project!, studyOf(store.getState())!, store.getState().document.displayModel) });
    expect([strip().sentence, buttons()]).toEqual(["Opening the stored results.", []]);
    put({ type: "readFailed", studyId, runId: "run-1", message: "Storage is gone." });
    const unread = { sign: "problem", word: "The stored results could not be opened", reason: "Storage is gone.", actions: [{ id: "run_again" }] };
    expect(strip()).toEqual(unread);
    // A run that is stopped and another goal bring nothing back.
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 5, phase: "" }));
    store.update((state) => ({ ...state, run: IDLE_RUN }));
    documents.setGoal({ safetyFactor: 3 });
    expect(strip()).toEqual(unread);
  });

  test("an edit makes the result outdated and says which one", async () => {
    const { store, studyId, strip, buttons, documents } = await open("static_stress", computedResults("run-1"));
    documents.setMeshSizing({ preset: "coarse" });
    expect(strip()).toMatchObject({ sign: "outdated", word: "Outdated" });
    expect(strip().sentence).toMatch(/The part still shows the last run\.$/);
    expect(buttons()).toEqual(["Run again"]);
    // It does not where the part is shown without its result, as for a load case that is not solved yet.
    store.update((state) => patchSlice(state, "viewer", { plainViews: { [studyId]: "model" } }));
    expect(strip().word).toBe("Outdated");
    expect(strip().sentence).not.toContain("still shows");
  });

  test("an edit that leaves something missing says that first, and that the part still shows the last run", async () => {
    const { store, strip, entries } = await open("static_stress", computedResults("run-1"));
    for (const { id } of [...studyOf(store.getState())!.loads]) entries.remove({ kind: "load", id });
    expect(strip()).toMatchObject({ sign: "question", sentence: expect.stringMatching(/^What pushes/), reason: expect.stringMatching(/ The part still shows the last run\.$/) });
  });

  test("a static study says its answer, and offers what the strip has no room for in the panel", async () => {
    const { store, strip, buttons, rest } = await open("static_stress", computedResults("run-1"));
    const answer = runtimeAnswer(store.getState());
    expect(strip()).toMatchObject({ word: answer.word, sentence: answer.sentence, reason: answer.reasons[0], actions: answer.next });
    expect([...buttons().slice(0, 2), ...rest()].every((label) => buttons().includes(label))).toBe(true);
  });

  test("an outdated result of another analysis says so in the same words", async () => {
    const { store, strip, entries } = await open("dynamic_structural", dynamicResults("run-1"));
    entries.setQuantity({ kind: "load", id: studyOf(store.getState())!.loads[0]!.id }, "value", 750);
    expect(strip()).toEqual({ sign: "outdated", word: "Outdated", sentence: "L1 force set to 750 N. The part still shows the last run.", actions: [{ id: "run_again", label: "Run again" }] });
  });

  test("an estimate never answers yes or no", async () => {
    const { strip } = await open("static_stress", staticResults("run-1"));
    expect(strip().sign).toBeUndefined();
    expect(strip().word).not.toMatch(/^(Yes|No|Probably|Undecided)$/);
    expect(strip().sentence).toMatch(/^Safety factor about /);
  });

  test("the other analyses answer with the shared rule", async () => {
    const { summary, ...bundle } = dynamicResults("run-1");
    const { strip } = await open("dynamic_structural", { ...bundle, summary: { ...summary, provenance: computedResults("run-1").summary.provenance } as typeof summary });
    expect(strip()).toMatchObject({ sign: "probable", word: "Probably", sentence: "Safety factor 69 at the worst saved moment, asked 2." });
  });
});

describe("on a phone", () => {
  test("every action of every answer has one place, and the main one is in the bar", async () => {
    const seen = new Map<string, { bar?: string; missing: boolean; strip: string[] }>();
    const look = (name: string, { store, select }: Awaited<ReturnType<typeof open>>) => {
      const state = store.getState();
      const buttons = select.answerActions(state);
      const placed = phoneButtons(select.strip(state)!, buttons);
      const elsewhere = new Set(["accept", "use_part_with_fillets", "report"]);
      const panel = select.phonePanelActions(state);
      for (const button of buttons) {
        const places = [placed.bar === button, placed.strip.includes(button), panel.includes(button)].filter(Boolean).length;
        const isElsewhere = elsewhere.has(button.action.id) || (placed.listsGaps && button === buttons[0]);
        expect([name, button.label, places || Number(isElsewhere)]).toEqual([name, button.label, 1]);
      }
      seen.set(name, { bar: placed.bar?.label, missing: placed.listsGaps, strip: placed.strip.map(({ label }) => label) });
    };

    const setup = await open();
    look("ready", setup);
    setup.store.update((state) => patchSlice(state, "run", { active: { studyId: setup.studyId, runId: "run-1" } as never, progress: 1, phase: "" }));
    look("running", setup);
    setup.store.update((state) => patchSlice(state, "run", { active: null, failure: { studyId: setup.studyId, message: "The part can still move.", step: "supports" } }));
    look("failed", setup);
    setup.store.update((state) => ({ ...state, run: IDLE_RUN }));
    for (const { id } of [...studyOf(setup.store.getState())!.loads]) setup.entries.remove({ kind: "load", id });
    look("no load", setup);
    setup.documents.editStudy("Edit", (study) => ({ study: { ...study, materialAssignments: [] }, message: "Edited." }));
    look("no material", setup);

    look("estimate", await open("static_stress", staticResults("run-1")));
    look("computed", await open("static_stress", computedResults("run-1")));
    look("dynamic", await open("dynamic_structural", dynamicResults("run-1")));
    const outdated = await open("static_stress", computedResults("run-1"));
    outdated.documents.setMeshSizing({ preset: "coarse" });
    look("outdated", outdated);
    const failed = await open("static_stress", computedResults("run-1"));
    failed.store.update((state) => patchSlice(state, "run", { failure: { studyId: failed.studyId, message: "The part can still move.", step: "supports" } }));
    look("failed again", failed);

    expect(Object.fromEntries(seen)).toMatchObject({
      ready: { bar: "Run simulation", missing: false, strip: [] },
      running: { bar: "Stop", missing: false, strip: [] },
      failed: { bar: "Go to Supports", missing: false, strip: ["Run again"] },
      "no load": { bar: undefined, missing: true, strip: [] },
      "no material": { bar: undefined, missing: true, strip: expect.arrayContaining(["All materials"]) },
      outdated: { bar: "Run again", missing: false, strip: [] },
      "failed again": { bar: "Go to Supports", missing: false, strip: ["Run again"] }
    });
    expect(["estimate", "computed", "dynamic"].every((name) => seen.get(name)!.bar && !seen.get(name)!.strip.length)).toBe(true);
  });
});

function runtimeAnswer(state: Parameters<ReturnType<typeof runtimeFor>["select"]["answer"]>[0]) {
  return runtimeFor(state).select.staticAnswer(state)!;
}
