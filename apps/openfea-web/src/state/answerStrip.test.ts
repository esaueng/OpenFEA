import { describe, expect, test } from "vitest";
import { solvePhaseText } from "./answerStrip";
import { createDocumentActions } from "./documentActions";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { computedResults, dynamicResults, runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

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
  return { store, studyId, strip, buttons: () => select.answerActions(store.getState()).map(({ label }) => label), rest: () => select.panelActions(store.getState()).map(({ label }) => label), documents: createDocumentActions(runtime) };
}

describe("before there are results", () => {
  test("names the first thing that is missing and goes there", async () => {
    const { store, strip, buttons, documents } = await open();
    for (const { id } of [...studyOf(store.getState())!.constraints]) documents.removeSupport(id);
    for (const { id } of [...studyOf(store.getState())!.loads]) documents.removeLoad(id);
    expect(strip()).toMatchObject({ sign: "missing", word: "Not ready to run", reason: "1 more to complete." });
    expect(strip().sentence).toMatch(/support/i);
    expect(buttons()).toEqual(["Go to Supports"]);
  });

  test("says what is wrong with an entry that holds the run back", async () => {
    const { store, strip, documents } = await open();
    const [load] = studyOf(store.getState())!.loads;
    documents.updateLoad({ ...load!, parameters: { ...load!.parameters, value: -1 } });
    expect(strip().sentence).toMatch(/^Check the loads\.$/);
    expect(strip().reason).toContain("positive finite magnitude");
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
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 42.4, phase: "Solving OpenFEA Core sparse system (CG iteration 120, residual 1.0e-4).", timing: { estimatedRemainingMs: 8000 } }));
    expect(strip()).toEqual({ word: "Running", sentence: "Solving OpenFEA Core sparse system.", progress: { text: "42%, about 8 s left", share: 0.42 }, actions: [{ id: "stop" }] });
    expect(buttons()).toEqual(["Stop"]);
  });

  test("a run of another study is named, so that it can be stopped from here", async () => {
    const { store, studyId, strip, documents } = await open();
    documents.duplicateStudy(studyId);
    expect(store.getState().document.activeStudyId).not.toBe(studyId);
    store.update((state) => patchSlice(state, "run", { active: { studyId, runId: "run-2" } as never, progress: 5, phase: "" }));
    expect(strip().sentence).toBe("Static Stress: Starting simulation.");
  });

  test("the check with finer meshes says which mesh it is at", async () => {
    const { store, studyId, strip, buttons } = await open("static_stress", staticResults("run-1"));
    store.update((state) => patchSlice(state, "mesh", { convergence: { studyId, progress: "Mesh 2 of 3: solving." } }));
    expect(strip()).toMatchObject({ word: "Checking with finer meshes", sentence: "Mesh 2 of 3: solving." });
    expect(buttons()).toEqual(["Stop"]);
  });

  test("the phase has no counters, so a screen reader hears each phase once", () => {
    expect(solvePhaseText("Solving OpenFEA Core sparse system (CG iteration 12, residual 1.0e-3).")).toBe(solvePhaseText("Solving OpenFEA Core sparse system (CG iteration 13, residual 9.0e-4)."));
    expect(solvePhaseText("Writing dynamic result frames 3 / 40.")).toBe("Writing dynamic result frames.");
    expect(solvePhaseText("Recovering OpenFEA Core element stresses. About 4s remaining.")).toBe("Recovering OpenFEA Core element stresses.");
    expect(solvePhaseText("")).toBe("Starting simulation.");
  });
});

describe("after a run", () => {
  test("a failed run keeps its text and its way out", async () => {
    const { store, studyId, strip, buttons } = await open();
    store.update((state) => patchSlice(state, "run", { failure: { studyId, message: "The part can still move.", step: "supports" } }));
    expect(strip()).toMatchObject({ sign: "problem", word: "The run failed", reason: "The part can still move." });
    expect(buttons()).toEqual(["Go to Supports", "Run again"]);
  });

  test("an edit makes the result outdated and says which one", async () => {
    const { strip, buttons, documents } = await open("static_stress", computedResults("run-1"));
    documents.setMeshSizing({ preset: "coarse" });
    expect(strip()).toMatchObject({ sign: "outdated", word: "Outdated" });
    expect(strip().sentence).toMatch(/The part still shows the last run\.$/);
    expect(buttons()).toEqual(["Run again"]);
  });

  test("an edit that leaves something missing says that first, and that the part still shows the last run", async () => {
    const { store, strip, documents } = await open("static_stress", computedResults("run-1"));
    for (const { id } of [...studyOf(store.getState())!.loads]) documents.removeLoad(id);
    expect(strip()).toMatchObject({ sign: "missing", reason: "The part still shows the last run." });
  });

  test("a static study says its answer, and offers what the strip has no room for in the panel", async () => {
    const { store, strip, buttons, rest } = await open("static_stress", computedResults("run-1"));
    const answer = runtimeAnswer(store.getState());
    expect(strip()).toMatchObject({ word: answer.word, sentence: answer.sentence, reason: answer.reasons[0], actions: answer.next });
    expect([...buttons().slice(0, 2), ...rest()].every((label) => buttons().includes(label))).toBe(true);
  });

  test("an estimate never answers yes or no", async () => {
    const { strip } = await open("static_stress", staticResults("run-1"));
    expect(strip().sign).toBeUndefined();
    expect(strip().word).not.toMatch(/^(Yes|No|Probably|Undecided)$/);
    expect(strip().sentence).toMatch(/^Safety factor about /);
  });

  test("the other analyses keep their own sentence, without a goal", async () => {
    const { strip, buttons } = await open("dynamic_structural", dynamicResults("run-1"));
    expect(strip().sign).toBeUndefined();
    expect(strip().reason).toMatch(/^Stress up to 4 MPa, movement up to 0\.01 mm, safety factor \d+\.$/);
    expect(buttons()[0]).toBe("Download report");
  });
});

function runtimeAnswer(state: Parameters<ReturnType<typeof runtimeFor>["select"]["answer"]>[0]) {
  return runtimeFor(state).select.answer(state)!;
}
