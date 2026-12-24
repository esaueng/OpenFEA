import { describe, expect, test } from "vitest";
import type { Study, SupportedLoadType } from "@openfea/schema";
import type { ViewerLoadMarker } from "../workspaceViewTypes";
import { createDocumentActions } from "./documentActions";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, dynamicResults, runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { resultLoadMarkersFor } from "./viewerMarkers";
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

  test("the von Mises peak is not shown beside another stress measure", async () => {
    const { select, state, store } = await solved();
    for (const stressComponent of ["principal_max", "principal_min", "max_shear"] as const) {
      store.update((current) => patchSlice(current, "viewer", { stressComponent }));
      expect(select.resultPeaks(state()).stress).toBeUndefined();
      expect(select.resultPeaks(state()).displacement).toMatch(/mm$/);
    }
  });

  test("the peak of an envelope says it may come from any case", async () => {
    const { select, state, store } = await solved();
    const { id } = activeStudyOf({ store });
    const { summary, fields } = staticResults("run-1", 5);
    store.update((current) => ({
      ...current,
      results: resultSessionReducer(current.results, { type: "loaded", studyId: id, runId: "run-1", bundle: { ...staticResults("run-1"), variantRefs: [{ id: "envelope", name: "Envelope", kind: "envelope" }], variants: [{ id: "envelope", name: "Envelope", kind: "envelope", summary, fields }], activeVariantId: "envelope" } as never })
    }));
    expect(select.resultPeaks(state()).stress).toMatch(/^Highest, any case /);
  });

  test("a probe on an envelope names the case behind the shown stress, and only for the stress that case is known for", async () => {
    const { select, state, store } = await solved();
    const { id } = activeStudyOf({ store });
    const results = staticResults("run-1");
    const principal = { ...results.fields[0]!, id: "sigma-1", component: "principal_max" as const };
    const envelope = { id: "envelope", name: "Envelope", kind: "envelope", summary: results.summary, fields: [...results.fields, principal], governingVariantIndices: { variantIds: ["case:a", "case:b"], stress: [1, 1, 1], displacement: [0, 0, 0] } };
    store.update((current) => ({
      ...current,
      results: resultSessionReducer(current.results, { type: "loaded", studyId: id, runId: "run-1", bundle: { ...results, fields: envelope.fields, variantRefs: [{ id: "case:b", name: "Side load", kind: "case" }, { id: "envelope", name: "Envelope", kind: "envelope" }], variants: [envelope], activeVariantId: "envelope" } as never })
    }));
    store.update((current) => patchSlice(current, "viewer", { probes: [{ id: "probe-1", anchor: { kind: "surface", surfaceMeshId: "surface", triangle: [0, 1, 2], barycentric: [1, 0, 0] } }] }));
    expect(select.resolvedProbes(state())).toMatchObject([{ value: 1, governingVariantName: "Side load" }]);
    store.update((current) => patchSlice(current, "viewer", { stressComponent: "principal_max" }));
    expect(select.resolvedProbes(state())).toHaveLength(1);
    expect(select.resolvedProbes(state())[0]).not.toHaveProperty("governingVariantName");
  });

  test("a transient result opens at the frame with the highest stress, also when its study is opened again", async () => {
    const { state, documents, store } = await solved("dynamic_structural");
    expect(state().playback).toMatchObject({ frameIndex: 3, framePosition: 3 });
    const { id } = activeStudyOf({ store });
    documents.createStudyFromActive("static_stress");
    expect(state().playback.frameIndex).toBe(0);
    documents.activateStudy(id);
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
    documents.createStudyFromActive("modal_analysis");
    expect(select.resultDisplayEligible(state())).toBe(false);
    expect(select.visibleFields(state())).toEqual([]);
  });

  test("a click on the rim of a hole picks its wall for the load whose form is open, not for the type of the next one", async () => {
    const { select, state, store, documents } = await solved();
    const picks = (step: "supports" | "loads", nextType: SupportedLoadType, openType?: SupportedLoadType) => {
      const [load] = activeStudyOf({ store }).loads;
      if (openType) documents.editStudy("Edit", (study) => ({ study: { ...study, loads: [{ ...load!, type: openType }] } as Study, message: "Edited." }));
      const openEntry = openType ? { kind: "load" as const, id: load!.id } : null;
      store.update((current) => patchSlice(patchSlice(current, "navigation", { activeStep: step, openEntry }), "drafts", { nextType }));
      return select.holeWallPicking(state());
    };
    expect(picks("supports", "force")).toBe(true);
    expect(picks("loads", "force")).toBe(false);
    expect(picks("loads", "bearing_load")).toBe(true);
    expect(picks("loads", "force", "bearing_load")).toBe(true);
    expect(picks("loads", "bearing_load", "force")).toBe(false);
  });

  test("the loads on a result are those of the case it shows, with their factors in a combination", async () => {
    const { select, state } = await solved();
    const marker = (id: string): ViewerLoadMarker => ({ ...select.loadMarkers(state())[0]!, id });
    const markers = ["down", "side", "wind", "off"].map(marker);
    const study = {
      ...studyOf(state())!,
      loads: ["down", "side", "wind", "off"].map((id) => ({ ...studyOf(state())!.loads[0]!, id })),
      loadCases: [
        { id: "case-down", name: "Down", enabled: true, loadIds: ["down"] },
        { id: "case-side", name: "Side", enabled: true, loadIds: ["side"] },
        { id: "case-wind", name: "Wind", enabled: false, loadIds: ["wind"] },
        { id: "case-off", name: "Off", enabled: false, loadIds: ["off"] }
      ],
      loadCombinations: [{ id: "both", name: "1.35 Down + 1.5 Wind", enabled: true, factors: [{ caseId: "case-down", factor: 1.35 }, { caseId: "case-wind", factor: 1.5 }, { caseId: "case-side", factor: 0 }] }]
    } as Study;
    const shown = (variant: Parameters<typeof resultLoadMarkersFor>[2], of: Study = study) => resultLoadMarkersFor(markers, of, variant).map(({ id, factor }) => [id, factor]);

    expect(shown({ id: "v1", name: "Side", kind: "case", caseId: "case-side" })).toEqual([["side", 1]]);
    expect(shown({ id: "v2", name: "Both", kind: "combination", combinationId: "both" })).toEqual([["down", 1.35], ["wind", 1.5]]);
    // The envelope covers what was solved: a case that is switched off counts only through a combination.
    expect(shown({ id: "v3", name: "Envelope", kind: "envelope" })).toEqual([["down", 1], ["side", 1], ["wind", 1]]);
    expect(shown(undefined, { ...study, loadCases: undefined, loadCombinations: undefined } as Study)).toEqual([["down", 1], ["side", 1], ["wind", 1], ["off", 1]]);
  });

  test("a value nobody changed keeps its identity, so nothing renders again for it", async () => {
    const { select, state, store } = await solved();
    const before = [select.visibleFields(state()), select.loadMarkers(state()), select.resultLoadMarkers(state()), select.assignedFaceTints(state()), select.gaps(state())];
    store.update((current) => patchSlice(current, "run", { progress: 50 }));
    const after = [select.visibleFields(state()), select.loadMarkers(state()), select.resultLoadMarkers(state()), select.assignedFaceTints(state()), select.gaps(state())];
    before.forEach((value, index) => expect(after[index]).toBe(value));
    expect(activeStudyOf({ store }).loads.length).toBe(select.loadMarkers(state()).length);
  });
});
