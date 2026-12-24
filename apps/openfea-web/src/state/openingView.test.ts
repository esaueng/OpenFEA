import { describe, expect, test } from "vitest";
import type { RunVariantResult, Study, StudyGoal } from "@openfea/schema";
import type { LocalResultBundle } from "../projectFile";
import { analysisAnswerFor, type AnalysisAnswer, type AnalysisGoal } from "./analysisAnswers";
import { watchOpeningView } from "./openingView";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { computedResults, dynamicResults, runtimeFor, sampleWorkspace, settled } from "./testSupport";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

const { provenance } = computedResults("run-1").summary;
const isComputed = (bundle: LocalResultBundle) => ({ ...bundle, summary: { ...bundle.summary, provenance } }) as LocalResultBundle;

/** A run that has just finished, while the rule that judges it is still on its way. */
async function finished(bundle: LocalResultBundle, goal: StudyGoal, type: "dynamic_structural" | "modal_analysis" | "static_stress" = "dynamic_structural", stored: readonly RunVariantResult[] = []) {
  const opened = await sampleWorkspace(type, { navigation: { activeStep: "results" } });
  const project = { ...opened.document.project!, studies: opened.document.project!.studies.map((study) => ({ ...study, goal }) as Study) };
  const state = patchSlice(opened, "document", { project });
  const signature = runInputsSignature(project, studyOf(state)!, state.document.displayModel);
  const results = resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 });
  const runtime = runtimeFor(state);
  runtime.store.update((current) => patchSlice({ ...current, results, answerRule: { judge: null, failed: false } }, "viewer", { opensOnGoal: true }));
  const stop = watchOpeningView(runtime, async (id) => {
    const { activeStudyId } = runtime.store.getState().document;
    runtime.store.update((current) => ({ ...current, results: resultSessionReducer(current.results, { type: "variantShown", studyId: activeStudyId!, runId: "run-1", variant: stored.find((variant) => variant.id === id)! }) }));
  });
  const now = () => runtime.store.getState();
  const judge = (rule: WorkspaceState["answerRule"]["judge"] = analysisAnswerFor) => runtime.store.update((current) => patchSlice(current, "answerRule", { judge: rule }));
  return { ...runtime, now, judge, stop, shownCase: () => runtime.select.resultData(now())?.activeVariantId };
}

/** Of a run that is judged by this one goal. */
const decidedBy = (goal: Partial<AnalysisGoal>) => (() => ({ kind: "yes", goals: [{ key: "maxDisplacementMm", decides: true, place: {}, readings: [], cases: [], ...goal }], figuresAreUnreal: false }) as unknown as AnalysisAnswer);

describe("a new run", () => {
  test("first shows the movement at its largest where that decides, once the rule is there", async () => {
    const { now, judge } = await finished(isComputed(dynamicResults("run-1")), { maxDisplacementMm: 0.001 });
    expect(now().viewer).toMatchObject({ resultMode: "stress", opensOnGoal: true });
    judge();
    expect(now()).toMatchObject({ viewer: { resultMode: "displacement", opensOnGoal: false }, playback: { frameIndex: 3 } });
  });

  test("shows the saved moment nearest to the one that decides, in its load case", async () => {
    const bundle = isComputed(dynamicResults("run-1"));
    const variants = ["down", "side"].map((id) => ({ id, name: id, kind: "case" as const, summary: bundle.summary, fields: bundle.fields }));
    const { now, judge, shownCase } = await finished({ ...bundle, variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "down" } as LocalResultBundle, {});
    judge(decidedBy({ timeSeconds: 0.0052, place: { variantId: "side", caseName: "side" } }));
    expect(shownCase()).toBe("side");
    expect(now().playback).toMatchObject({ frameIndex: 1, playing: false });
  });

  test("shows the stress where the safety factor decides", async () => {
    const { now, judge, store } = await finished(isComputed(dynamicResults("run-1")), { safetyFactor: 2 });
    store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement" }));
    judge();
    expect(now().viewer).toMatchObject({ resultMode: "stress", opensOnGoal: false });
  });

  test("reads the load case that decides where only another one is in memory", async () => {
    const bundle = isComputed(dynamicResults("run-1"));
    const [down, side] = ["down", "side"].map((id) => ({ id, name: id, kind: "case" as const, summary: bundle.summary, fields: bundle.fields })) as [RunVariantResult, RunVariantResult];
    const variantRefs = [down, side].map(({ id, name, kind, summary }) => ({ id, name, kind, summary, persistedSeparately: true }));
    const { now, judge, shownCase } = await finished({ ...bundle, variants: [down], variantRefs, activeVariantId: "down" } as LocalResultBundle, {}, "dynamic_structural", [down, side]);
    judge((() => ({ kind: "no", goals: [], limit: { key: "safetyFactor", found: "0.8", timeSeconds: 0.0052, place: { variantId: "side" } }, figuresAreUnreal: false })) as never);
    await settled();
    expect(shownCase()).toBe("side");
    expect(now()).toMatchObject({ viewer: { resultMode: "stress", opensOnGoal: false }, playback: { frameIndex: 1 } });
  });

  test("keeps to its highest stress where nothing is asked", async () => {
    const { now, judge } = await finished(isComputed(dynamicResults("run-1")), {});
    judge();
    expect(now()).toMatchObject({ viewer: { resultMode: "stress", opensOnGoal: false }, playback: { frameIndex: 3 } });
  });

  test("shows the shape that decides", async () => {
    const modes = [80, 120].map((frequencyHz, index) => ({ modeIndex: index + 1, frequencyHz, eigenvalue: 1, scaledResidual: 1e-8, fieldId: `mode-${index + 1}` }));
    const summary = { analysisType: "modal_analysis", requestedModeCount: 2, convergedModeCount: 2, modes, provenance };
    const { now, judge } = await finished({ ...computedResults("run-1"), summary } as unknown as LocalResultBundle, { clearBandHz: [110, 130] }, "modal_analysis");
    judge();
    expect(now().viewer.modeIndex).toBe(2);
  });

  test("leaves what the user looks at alone afterwards", async () => {
    const { now, judge, store } = await finished(isComputed(dynamicResults("run-1")), { maxDisplacementMm: 0.001 });
    judge();
    store.update((state) => patchSlice(patchSlice(state, "viewer", { resultMode: "stress" }), "playback", { frameIndex: 1 }));
    judge(decidedBy({ timeSeconds: 0 }));
    expect(now()).toMatchObject({ viewer: { resultMode: "stress" }, playback: { frameIndex: 1 } });
  });
});
