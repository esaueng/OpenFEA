import { describe, expect, test } from "vitest";
import type { Study } from "@openfea/schema";
import type { SampleAnalysisType } from "./lib/api";
import type { LocalResultBundle } from "./projectFile";
import { sectionContours, type SectionContoursInput } from "./sectionContours";
import { createDocumentActions } from "./state/documentActions";
import { openDocument } from "./state/projectDocument";
import { resultSessionReducer } from "./state/resultSession";
import { runtimeFor, sampleProject } from "./state/testSupport";
import { initialWorkspaceState, patchSlice } from "./state/workspaceState";
import { solveRecorded } from "./workers/recordedSolve";
import type { ResultMode, StressComponent } from "./workspaceViewTypes";

/** A cantilever, solved the way the worker does it, open on the results step with a section through it. */
async function cutResult(type: SampleAnalysisType, edit: (study: Study) => Study = (study) => study) {
  const { project, displayModel } = await sampleProject(type, "cantilever");
  const study = edit(project.studies[0]!);
  const solved = await solveRecorded({ study, sourceStudies: [], runId: "run-1", displayModel }, {});
  if (!solved.ok) throw new Error(solved.reason);
  const bundle = { completedRunId: "run-1", ...solved.result } as LocalResultBundle;
  const runtime = runtimeFor(initialWorkspaceState({ document: openDocument({ ...project, studies: [study] }, displayModel), navigation: { homeRequested: false, activeStep: "results" } }));
  runtime.store.update((state) => patchSlice({
    ...state,
    results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle, inputsSignature: "a", currentSignature: "a", elapsedMs: null })
  }, "viewer", { sectionPlane: { ...state.viewer.sectionPlane, enabled: true } }));
  const show = (viewer: { resultMode: ResultMode; stressComponent?: StressComponent; modeIndex?: number }, frameIndex?: number) => runtime.store.update((state) => {
    const viewed = patchSlice(state, "viewer", viewer);
    return frameIndex === undefined ? viewed : patchSlice(viewed, "playback", { frameIndex, framePosition: frameIndex });
  });
  return { ...runtime, show, bundle, state: () => runtime.store.getState(), documents: createDocumentActions(runtime) };
}

/** Each surface node's drawn value, and the value on its twin inside the part. The part has one material, so positions identify nodes. */
function edgeOfTheCut({ select, state }: Awaited<ReturnType<typeof cutResult>>) {
  const contours = select.sectionContours(state());
  if (!contours?.field) throw new Error(contours?.note ?? "No section is open.");
  const { nodePositions, scalar } = contours.field;
  const inside = new Map(Array.from(scalar, (value, node) => [Array.prototype.slice.call(nodePositions, node * 3, node * 3 + 3).join(), value]));
  const { surfaceMesh } = select.resultData(state())!;
  const drawn = select.activeResultSelection(state()).scalarField!.values;
  return surfaceMesh!.nodes.map((point, node) => ({ surface: drawn[node]!, inside: inside.get(point.map(Math.fround).join())! }));
}

function expectOneFieldAcrossTheEdge(cut: Awaited<ReturnType<typeof cutResult>>) {
  const pairs = edgeOfTheCut(cut);
  const largest = Math.max(...pairs.map(({ surface }) => Math.abs(surface)));
  expect(pairs.length).toBeGreaterThan(100);
  expect(largest).toBeGreaterThan(0);
  for (const { surface, inside } of pairs) expect(Math.abs(surface - inside)).toBeLessThanOrEqual(1e-6 * largest);
}

describe("contours on the cut face", () => {
  test("continue the surface in every result and stress measure, in either unit system", async () => {
    const cut = await cutResult("static_stress");
    expect(cut.select.sectionContours(cut.state())!.field!.scalar.length).toBeGreaterThan(cut.bundle.surfaceMesh!.nodes.length);
    for (const units of ["SI", "US"] as const) {
      cut.documents.setUnitSystem(units);
      for (const stressComponent of ["von_mises", "principal_max", "principal_min", "max_shear"] as const) {
        cut.show({ resultMode: "stress", stressComponent });
        expectOneFieldAcrossTheEdge(cut);
      }
      for (const resultMode of ["displacement", "safety_factor"] as const) {
        cut.show({ resultMode });
        expectOneFieldAcrossTheEdge(cut);
      }
    }
  });

  test("follow the strength that the safety factor divides by", async () => {
    const cut = await cutResult("static_stress");
    cut.show({ resultMode: "safety_factor" });
    const yielding = edgeOfTheCut(cut);
    cut.documents.setSafetyFactorBasis({ strength: "allowable", allowableStress: 50e6 });
    expectOneFieldAcrossTheEdge(cut);
    expect(edgeOfTheCut(cut)).not.toEqual(yielding);
  });

  test("continue temperature and heat flow", async () => {
    const cut = await cutResult("steady_state_thermal");
    for (const resultMode of ["temperature", "heat_flux"] as const) {
      cut.show({ resultMode });
      expectOneFieldAcrossTheEdge(cut);
    }
  });

  test("move with a mode shape through its cycle", async () => {
    const cut = await cutResult("modal_analysis");
    for (const frameIndex of [0, 5, 12]) {
      cut.show({ resultMode: "mode_shape", modeIndex: 2 }, frameIndex);
      expectOneFieldAcrossTheEdge(cut);
      const { displacement, scalar } = cut.select.sectionContours(cut.state())!.field!;
      expect(displacement).toHaveLength(scalar.length * 3);
    }
  });

  test("show the paused frame of a run over time, and say why they are gone while it plays", async () => {
    const cut = await cutResult("dynamic_structural", (study) => ({ ...study, solverSettings: { ...study.solverSettings, startTime: 0, endTime: 0.02, timeStep: 0.001, outputInterval: 0.005 } }) as Study);
    for (const frameIndex of [1, 3]) {
      cut.show({ resultMode: "stress" }, frameIndex);
      expectOneFieldAcrossTheEdge(cut);
    }
    cut.show({ resultMode: "velocity" });
    expect(cut.select.sectionContours(cut.state())).toEqual({ note: "Inside the part, a run over time keeps von Mises stress and displacement only, so the cut face has no contours of velocity." });
    cut.show({ resultMode: "stress" });
    cut.store.update((state) => patchSlice(state, "playback", { playing: true }));
    expect(cut.select.sectionContours(cut.state())!.note).toMatch(/while the animation is paused/);
  });

  test("cost nothing while no section is open", async () => {
    const cut = await cutResult("static_stress");
    cut.store.update((state) => patchSlice(state, "viewer", { sectionPlane: { ...state.viewer.sectionPlane, enabled: false } }));
    expect(cut.select.sectionContours(cut.state())).toBeNull();
  });
});

describe("a cut face without contours", () => {
  const input = (patch: Partial<SectionContoursInput>): SectionContoursInput => ({
    data: { summary: {} as never },
    resultMode: "stress", stressComponent: "von_mises", frameIndex: 0, modeIndex: 1, playing: false, unitSystem: "SI", ...patch
  });
  const volumeMesh = { nodePositions: new Float32Array(12), connectivity: new Uint32Array(4), nodesPerElement: 4 as const };

  test("of an older result asks for a new run", () => {
    expect(sectionContours(input({})).note).toMatch(/Run the simulation again/);
  });

  test("of a shape names it as the rest of the app does", () => {
    const noteOf = (analysisType: string) => sectionContours(input({ resultMode: "mode_shape", data: { summary: { analysisType } as never, volumeMesh: volumeMesh as never, volumeStates: [{ modeIndex: 1, fields: [] }] as never } })).note;
    expect(noteOf("modal_analysis")).toBe("This result has no vibration shape inside the part, so the cut face has no contours.");
    expect(noteOf("linear_buckling")).toContain("no buckling shape inside");
  });

  test("of contact pressure says that it acts on the surface", () => {
    expect(sectionContours(input({ resultMode: "contact_pressure" })).note).toMatch(/on the surface only/);
  });

  test("of a long run says which step has them", () => {
    const summary = { maxStress: 1, safetyFactor: 1, reactionForce: 1, transient: {} } as never;
    const volumeStates = [{ frameIndex: 4, fields: [{ type: "stress" as const, component: "von_mises" as const, units: "MPa", values: new Float32Array(4) }] }];
    expect(sectionContours(input({ data: { summary, volumeMesh, volumeStates }, frameIndex: 3 })).note).toMatch(/at the step with the highest stress/);
    expect(sectionContours(input({ data: { summary, volumeMesh, volumeStates }, frameIndex: 4 })).field).toBeDefined();
  });
});
