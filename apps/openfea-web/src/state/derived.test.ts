import { describe, expect, test } from "vitest";
import { createDocumentActions } from "./documentActions";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, dynamicResults, runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

async function solved(type: "static_stress" | "dynamic_structural" = "static_stress") {
  const runtime = runtimeFor(await sampleWorkspace(type, { navigation: { activeStep: "results" } }));
  const { store } = runtime;
  store.update((state) => {
    const study = studyOf(state)!;
    const signature = runInputsSignature(state.document.project!, study, state.document.displayModel);
    const bundle = type === "static_stress" ? staticResults("run-1") : dynamicResults("run-1");
    return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
  });
  return { ...runtime, documents: createDocumentActions(runtime), state: () => store.getState() };
}

const stress = (fields: ReturnType<Awaited<ReturnType<typeof solved>>["select"]["visibleFields"]>) => fields.find((field) => field.type === "stress")!;

describe("what the viewer and the panels are given", () => {
  test("fields are in the project's display units, while the stored ones stay in the solver's", async () => {
    const { select, state, documents } = await solved();
    expect(stress(select.visibleFields(state()))).toMatchObject({ units: "MPa", max: 3 });
    documents.setUnitSystem("US");
    const shown = stress(select.visibleFields(state()));
    expect(shown.units).toBe("ksi");
    // 1 MPa is 0.1450377 ksi.
    expect(shown.max).toBeCloseTo(3 * 0.1450377, 6);
    expect(Math.max(...shown.values)).toBeCloseTo(3 * 0.1450377, 6);
    expect(stress(select.resultData(state())!.fields as never)).toMatchObject({ units: "MPa", max: 3 });
  });

  test("the headline and the legend name the peak the same way", async () => {
    const { select, state } = await solved();
    expect(select.resultPeaks(state()).stress).toMatch(/3(\.0+)? MPa$/);
    expect(select.resultPeaks(state()).displacement).toMatch(/0\.01(0+)? mm$/);
  });

  test("the peak of an envelope says it may come from any case", async () => {
    const { select, state, store } = await solved();
    const { id } = activeStudyOf({ store });
    const { summary, fields } = staticResults("run-1", 5);
    store.update((current) => ({
      ...current,
      results: resultSessionReducer(current.results, { type: "loaded", studyId: id, runId: "run-1", bundle: { ...staticResults("run-1"), variantRefs: [{ id: "envelope", name: "Envelope", kind: "envelope" }], variants: [{ id: "envelope", name: "Envelope", kind: "envelope", summary, fields }], activeVariantId: "envelope" } as never })
    }));
    expect(select.resultPeaks(state()).stress).toMatch(/^Peak, any case /);
  });

  test("a transient result opens at the frame with the highest stress, also when its study is opened again", async () => {
    const { state, documents, store } = await solved("dynamic_structural");
    expect(state().playback).toMatchObject({ frameIndex: 3, framePosition: 3 });
    const { id } = activeStudyOf({ store });
    documents.openStudyOfType("static_stress");
    expect(state().playback.frameIndex).toBe(0);
    documents.openStudyOfType("dynamic_structural");
    expect(state().playback.frameIndex).toBe(3);
  });

  test("a frame of a transient result shows that frame's values", async () => {
    const { select, state, store } = await solved("dynamic_structural");
    store.update((current) => patchSlice(current, "playback", { frameIndex: 3 }));
    expect(stress(select.visibleFields(state())).values).toEqual([0, 2, 4]);
    store.update((current) => patchSlice(current, "playback", { playing: true, framePosition: 2.5, ordinalPosition: 2.5 }));
    expect(Math.max(...stress(select.visibleFields(state())).values)).toBeCloseTo(3);
  });

  test("results are never shown for another study", async () => {
    const { select, state, documents } = await solved();
    expect(select.resultDisplayEligible(state())).toBe(true);
    documents.openStudyOfType("modal_analysis");
    expect(select.resultDisplayEligible(state())).toBe(false);
    expect(select.visibleFields(state())).toEqual([]);
  });

  test("a value nobody changed keeps its identity, so nothing renders again for it", async () => {
    const { select, state, store } = await solved();
    const before = [select.visibleFields(state()), select.loadMarkers(state()), select.assignedFaceTints(state()), select.readiness(state())];
    store.update((current) => patchSlice(current, "run", { progress: 50 }));
    const after = [select.visibleFields(state()), select.loadMarkers(state()), select.assignedFaceTints(state()), select.readiness(state())];
    before.forEach((value, index) => expect(after[index]).toBe(value));
    expect(activeStudyOf({ store }).loads.length).toBe(select.loadMarkers(state()).length);
  });
});
