import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { newConnection } from "../connections";
import { studyDiagnostics } from "../runReadiness";
import type { Answer } from "./answer";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { outlineRows, settingsRows, type OutlineRow } from "./outline";
import { resultSessionReducer } from "./resultSession";
import { createSelectionActions } from "./selectionActions";
import { runInputsSignature } from "./runInputs";
import { activeStudyOf, computedResults, runtimeFor, sampleWorkspace, staticResults } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

async function outlined(type: Parameters<typeof sampleWorkspace>[0] = "static_stress") {
  const runtime = runtimeFor(await sampleWorkspace(type));
  const documents = createDocumentActions(runtime);
  const rows = () => runtime.select.outline(runtime.store.getState());
  const row = (id: string) => rows().find((item) => item.id === id)!;
  const edit = (change: (study: Study) => Partial<Study>) => documents.editStudy("Edit", (study) => ({ study: { ...study, ...change(study) } as Study, message: "Edited." }));
  const entries = createEntryActions(runtime, documents);
  return { ...runtime, documents, entries, selection: createSelectionActions(runtime, documents, entries), rows, row, edit, study: () => activeStudyOf(runtime) };
}

// Values and their units are joined by a no-break space.
const shape = (rows: readonly OutlineRow[]) => rows.map(({ level, label, detail, status }) => [level, label, detail?.replaceAll("\u00a0", " "), status]);

describe("the outline", () => {
  test("lists the geometry and what the open study holds, with values and what is complete", async () => {
    const { rows } = await outlined();
    expect(shape(rows())).toEqual([
      [1, "Part", "Bracket sample", "done"],
      [1, "Static stress", undefined, "none"],
      [2, "Material", "Aluminum 6061", "done"],
      [2, "Supports", undefined, "done"],
      [3, "FS 1", "Fixed support (X, Y, Z)", "none"],
      [2, "Loads", undefined, "done"],
      [3, "L1", "Force 1,000 N", "none"],
      [2, "Mesh", "Medium · 557 nodes", "done"],
      [2, "Solver settings", undefined, "none"],
      [2, "Goal", "Safety factor 2", "none"],
      [2, "Results", "None yet", "none"]
    ]);
    expect(rows()[1]!.note).toBe("Ready to run");
  });

  test("has a row for the load cases only once there is more than one", async () => {
    const { documents, rows, row } = await outlined();
    expect(row("load_cases")).toBeUndefined();
    documents.loadTable.add();
    const at = rows().findIndex(({ id }) => id === "load_cases");
    expect(shape(rows().slice(at - 1, at + 1))).toEqual([[3, "L1", "Force 1,000 N", "none"], [3, "Load cases", "2", "none"]]);
  });

  test("follows the analysis type: a modal study has no loads, and a thermal one has heat", async () => {
    const { documents, rows } = await outlined();
    documents.createStudyFromActive("modal_analysis");
    expect(rows().filter((row) => row.level === 2).map((row) => row.label)).toEqual(["Material", "Supports", "Mesh", "Solver settings", "Goal", "Results"]);
    documents.createStudy("steady_state_thermal");
    const thermal = rows().filter((row) => row.level === 2).map((row) => row.label);
    expect(thermal[1]).toMatch(/thermal|temperature/i);
    expect(thermal[2]).toMatch(/heat/i);
    // Every study keeps a row, and only the open one is expanded.
    expect(rows().filter((row) => row.target.kind === "study")).toHaveLength(3);
  });

  test("says what is still missing, on the section and on its study", async () => {
    const { row, edit, rows } = await outlined();
    edit(() => ({ loads: [], materialAssignments: [] }));
    expect(row("step:loads")).toMatchObject({ status: "todo", detail: "Add a load" });
    expect(row("step:material")).toMatchObject({ status: "todo", detail: "Choose a material" });
    expect(row("step:loads").note).toBeTruthy();
    expect(rows()[1]).toMatchObject({ status: "todo", note: "2 missing" });
  });

  test("names each load that lacks its size, on the section too", async () => {
    const { row, edit } = await outlined();
    const unsized = (load: Study["loads"][number], id: string, type: string) => ({ ...load, id, type, parameters: { ...load.parameters, value: undefined } });
    edit(({ loads, loadCases }) => ({
      loads: [unsized(loads[0]!, "a", "force"), unsized(loads[0]!, "b", "pressure")] as never,
      loadCases: loadCases?.map((loadCase) => ({ ...loadCase, loadIds: ["a", "b"] }))
    }));
    expect(row("load:b")).toMatchObject({ status: "todo", detail: "Type the pressure", note: "With its unit, such as 2 MPa or 300 psi." });
    expect(row("step:loads")).toMatchObject({ status: "todo", detail: "Type the force of L1", note: "With its unit, such as 1.5 kN or 300 lbf. Type the pressure of L2. With its unit, such as 2 MPa or 300 psi." });
  });

  test("says of a load in no load case that no run solves it, which blocks nothing", async () => {
    const { row, edit } = await outlined();
    edit(({ loads, loadCases }) => ({ loads: [...loads, { ...loads[0]!, id: "spare" }], loadCases: [...loadCases!, { id: "load:spare", name: "spare", enabled: false, loadIds: ["spare"] }] }));
    expect(row("load:spare")).toMatchObject({ status: "none", note: "In no load case, so no run solves it." });
    expect(row("step:loads").status).toBe("done");
  });

  test("marks the one entry that is wrong", async () => {
    const { row, edit, study, rows } = await outlined();
    edit(({ loads }) => ({ loads: [...loads, { ...loads[0]!, id: "bad", parameters: { ...loads[0]!.parameters, value: -1 } }] }));
    expect(row("load:bad")).toMatchObject({ status: "problem" });
    expect(row("load:bad").note).toMatch(/size above zero/);
    expect(row(`load:${study().loads[0]!.id}`).status).toBe("none");
    expect(row("step:loads").status).toBe("problem");
    // It is in no load case either.
    expect(rows().find((item) => item.target.kind === "study")).toMatchObject({ status: "problem", note: "2 missing" });
  });

  test("reads the size of a load in the unit its file stores it in", async () => {
    // 0.5 MPa was listed as 0.5 kPa.
    const { edit, row } = await outlined();
    edit(({ loads }) => ({ loads: [{ ...loads[0]!, id: "old", type: "pressure", parameters: { ...loads[0]!.parameters, value: 0.5, units: "MPa" } }] }));
    expect(row("load:old").detail?.replaceAll("\u00a0", " ")).toBe("Pressure 500 kPa");
  });

  test("marks a bearing load that its face cannot take, before a run stops on it", async () => {
    const { row, edit, study, store, select } = await outlined();
    const [load] = study().loads;
    const missing = () => select.gaps(store.getState()).map(({ task, detail }) => [task, detail]);
    expect(missing()).toEqual([]);
    edit(({ loads }) => ({ loads: [{ ...loads[0]!, type: "bearing_load", parameters: { ...loads[0]!.parameters, label: "L1" } }] }));
    const note = "Bearing load L1: A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin.";
    expect(row(`load:${load!.id}`)).toMatchObject({ status: "problem", note });
    expect(row("step:loads")).toMatchObject({ status: "problem", note });
    expect(missing()).toEqual([["Check L1", note]]);
    expect(select.canRun(store.getState())).toBe(false);
    // A study that takes no loads is not held up by one it does not use.
    expect(studyDiagnostics({ ...study(), type: "modal_analysis" } as Study, [], { displayModel: store.getState().document.displayModel }).filter(({ id }) => id.startsWith("bearing-load"))).toEqual([]);
  });

  test("a mesh that is not there yet is not something to complete: the run builds it", async () => {
    const { row, edit, rows } = await outlined();
    edit(({ meshSettings }) => ({ meshSettings: { preset: meshSettings.preset, status: "not_started" } }));
    expect(row("step:mesh")).toMatchObject({ status: "none", detail: "Medium", note: "Built when you run." });
    expect(rows()[1]!.note).toBe("Ready to run");
  });

  test("shows a run, its results, and when an edit makes them outdated", async () => {
    const { row, store, entries, study } = await outlined();
    const { id } = study();
    store.update((state) => patchSlice(state, "run", { active: { studyId: id, runId: "run-1" } as never }));
    expect(row(`study:${id}`)).toMatchObject({ status: "busy", note: "Running" });
    expect(row("step:results").status).toBe("busy");
    store.update((state) => {
      const signature = runInputsSignature(state.document.project!, studyOf(state)!, state.document.displayModel);
      return { ...patchSlice(state, "run", { active: null }), results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
    });
    // An estimate is held against no goal, so it gets no mark.
    expect(row(`study:${id}`)).toMatchObject({ status: "current", note: "Results current" });
    expect(row("step:results")).toMatchObject({ status: "current", detail: "Current" });
    const { results } = store.getState();
    store.update((state) => ({ ...state, results: { ...results, [id]: { ...results[id]!, data: null, readError: "It is not in this browser any more." } } }));
    expect(row(`study:${id}`)).toMatchObject({ status: "problem", note: "Results not opened" });
    store.update((state) => ({ ...state, results }));
    entries.setQuantity({ kind: "load", id: study().loads[0]!.id }, "value", 750);
    expect(row("step:results")).toMatchObject({ status: "outdated", detail: "Outdated" });
    expect(row(`study:${id}`).note).toBe("Results outdated");
  });

  test("does not change while a run only progresses", async () => {
    const { rows, store } = await outlined();
    const before = rows();
    store.update((state) => patchSlice(state, "run", { progress: 40 }));
    expect(rows()).toBe(before);
  });

  test("a material that no longer exists is shown by its id instead of failing", async () => {
    const { row, edit } = await outlined();
    edit(({ materialAssignments }) => ({ materialAssignments: materialAssignments.map((assignment) => ({ ...assignment, materialId: "gone" })) }));
    expect(row("step:material")).toMatchObject({ detail: "gone", status: "problem" });
  });
});

describe("the settings, in a few rows", () => {
  const brief = (rows: readonly OutlineRow[]) => settingsRows(rows).map(({ label, detail }) => [label, detail?.replaceAll("\u00a0", " ")]);

  test("say what a usual study is made of, with a single support and load in the row of their section", async () => {
    const { rows, study } = await outlined();
    expect(brief(rows())).toEqual([
      ["Material", "Aluminum 6061"],
      ["Supports", "Fixed support (X, Y, Z)"],
      ["Loads", "Force 1,000 N"],
      ["Goal", "Safety factor 2"],
      ["Mesh", "Medium · 557 nodes"]
    ]);
    expect(settingsRows(rows()).find(({ label }) => label === "Loads")!.target).toEqual({ kind: "load", entryId: study().loads[0]!.id });
  });

  test("count several loads, and lead to their section", async () => {
    const { rows, edit, study } = await outlined();
    edit(({ loads }) => ({ loads: [...loads, { ...loads[0]!, id: "load-2" }] } as Partial<Study>));
    const loads = settingsRows(rows()).find(({ label }) => label === "Loads")!;
    expect([loads.detail, loads.target]).toEqual(["2", { kind: "step", step: "loads" }]);
    expect(study().loads).toHaveLength(2);
  });

  test("name the studies first once there are two, and still what is missing", async () => {
    const { documents, rows } = await outlined();
    documents.createStudy("modal_analysis");
    expect(settingsRows(rows()).map(({ label, status }) => [label, status])).toEqual([
      ["Static stress", "none"], ["Vibration", "todo"], ["Material", "todo"], ["Supports", "todo"], ["Goal", "none"], ["Mesh", "none"]
    ]);
  });
});

describe("connections in the outline", () => {
  const twoBodies = [1, 2].map((number) => ({ id: `step-object-${number}`, label: `Body ${number}`, meshIndex: number - 1, faceIds: new Set<string>() }));

  test("show between the loads and the mesh of an assembly, with what there is of each kind", async () => {
    const { store, rows, row, edit } = await outlined();
    expect(row("step:connections")).toBeUndefined();
    store.update((state) => patchSlice(state, "viewer", { modelBodies: twoBodies }));
    expect(shape([row("step:connections")])).toEqual([[2, "Connections", "Bodies joined", "none"]]);
    const ids = rows().map(({ id }) => id);
    expect(ids.indexOf("step:mesh")).toBe(ids.indexOf("step:connections") + 1);
    edit(() => ({ contacts: [newConnection("tie", "a", "b"), newConnection("tie", "b", "c"), newConnection("contact", "c", "d")] }));
    expect(row("step:connections").detail).toBe("2 ties, 1 contact");
  });
});

describe("what to do next", () => {
  test("is the first thing the study lacks, wherever the user is", async () => {
    const { select, store, edit, study } = await outlined();
    const gaps = () => select.gaps(store.getState());
    const { constraints, loads } = study();
    expect(gaps()).toEqual([]);
    edit(() => ({ loads: [] }));
    expect(gaps()).toMatchObject([{ step: "loads", task: "Add a load" }]);
    edit(() => ({ constraints: [] }));
    expect(gaps()).toMatchObject([{ step: "supports", task: "Hold the part" }, { step: "loads" }]);
    // What is there but wrong says why.
    edit(() => ({ constraints, loads: loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: -1 } })) }));
    expect(gaps()).toMatchObject([{ step: "loads", task: "Check L1", detail: expect.stringContaining("size above zero") }]);
  });
});

describe("the goal of a static study", () => {
  test("shows what is asked, in the units of the project, and that nothing is", async () => {
    const { row, documents } = await outlined();
    const shown = () => shape([row("step:goal")])[0];
    documents.setGoal({ safetyFactor: 1.5, maxDisplacementMm: 0.254 });
    expect(shown()).toEqual([2, "Goal", "Factor 1.5, 0.254 mm", "none"]);
    documents.setUnitSystem("US");
    expect(shown()).toEqual([2, "Goal", "Factor 1.5, 0.01 in", "none"]);
    documents.setGoal({ maxDisplacementMm: 0.254 });
    expect(shown()![2]).toBe("Movement 0.01 in");
    documents.setGoal({});
    expect(row("step:goal")).toMatchObject({ detail: "Nothing asked", status: "none", note: "The results give figures only." });
  });

  test("says how the last run answers it, and leaves nothing to complete", async () => {
    const { store, rows } = await outlined();
    const { document, results } = store.getState();
    const answered = (kind: Answer["kind"]) => outlineRows({ project: document.project!, displayModel: document.displayModel!, activeStudyId: document.activeStudyId, unitSystem: "SI", results, running: null, meshing: null, runFailure: null, meshFailure: null, answers: new Map([[document.activeStudyId!, { kind } as Answer]]) });
    const goal = (kind: Answer["kind"]) => answered(kind).find(({ id }) => id === "step:goal")!;
    expect((["not_run", "outdated", "about"] as const).map((kind) => goal(kind).note)).toEqual(["Open", "Open", "Open"]);
    expect(goal("yes")).toMatchObject({ status: "done", note: "Met" });
    expect(goal("probably")).toMatchObject({ status: "probable", note: "Probably met" });
    expect(goal("undecided")).toMatchObject({ status: "undecided", note: "Undecided" });
    expect(goal("no")).toMatchObject({ status: "missed", note: "Missed" });
    expect(answered("no")[1]!.note).toBe(rows()[1]!.note);
  });

  test("marks the study and its results with the answer, also where the study is folded", async () => {
    const { store, row, study, documents } = await outlined();
    const { id } = study();
    const solved = (bundle: ReturnType<typeof computedResults>) => store.update((state) => {
      const signature = runInputsSignature(state.document.project!, studyOf(state)!, state.document.displayModel);
      return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
    });
    solved(computedResults("run-1"));
    expect(row(`study:${id}`)).toMatchObject({ status: "probable", note: "Goal probably met" });
    expect(row("step:results")).toMatchObject({ status: "probable", detail: "Probably", note: expect.stringMatching(/^Safety factor /) });
    documents.setGoal({ maxDisplacementMm: 1e-9 });
    expect(row("step:results")).toMatchObject({ status: "missed", detail: "No" });
    documents.duplicateStudy(id);
    expect(study().id).not.toBe(id);
    expect(row(`study:${id}`)).toMatchObject({ status: "missed", note: "Goal missed" });
    documents.activateStudy(id);
    documents.setGoal({});
    expect(row(`study:${id}`)).toMatchObject({ status: "current", note: "Results current" });
  });

  test("results that could not be read back are something to look at", async () => {
    const { store, row, study } = await outlined();
    const session = { runId: "run-1", elapsedMs: null, inputsSignature: null, outdatedBy: null };
    store.update((state) => ({ ...state, results: resultSessionReducer(resultSessionReducer({}, { type: "referenced", studyId: study().id, session, currentSignature: "a" }), { type: "readFailed", studyId: study().id, runId: "run-1", message: "Storage is gone." }) }));
    expect(row("step:results")).toMatchObject({ status: "problem", detail: "Not opened", note: "Storage is gone." });
  });
});

describe("opening a row", () => {
  test("an entry opens its section with its faces marked, and closing it clears them", async () => {
    const { store, selection, study, entries, select } = await outlined();
    const [load] = study().loads;
    selection.openEntry("load", load!.id);
    expect(store.getState().navigation).toMatchObject({ activeStep: "loads", openEntry: { kind: "load", id: load!.id } });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-load-top"]);
    entries.escape({ kind: "load", id: load!.id });
    expect(store.getState().navigation).toMatchObject({ activeStep: "loads", openEntry: null });
    expect(select.workingFaceIds(store.getState())).toEqual([]);

    selection.openEntry("load", load!.id);
    entries.remove({ kind: "load", id: load!.id });
    expect(store.getState().navigation.openEntry).toBeNull();
  });

  test("the section itself closes the entry open in it, and another step too", async () => {
    const { store, selection, study } = await outlined();
    const [support] = study().constraints;
    selection.openEntry("support", support!.id);
    selection.goToStep("supports");
    expect(store.getState().navigation.openEntry).toBeNull();
    selection.openEntry("support", support!.id);
    selection.goToStep("mesh");
    expect(store.getState().navigation).toMatchObject({ activeStep: "mesh", openEntry: null });
  });

  test("an entry on several faces marks all of them", async () => {
    const { store, selection, entries, select, study } = await outlined();
    const face = (id: string) => store.getState().document.displayModel!.faces.find((item) => item.id === id)!;
    selection.goToStep("supports");
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    entries.add("fixed");
    selection.goToStep("loads");
    selection.openEntry("support", study().constraints.at(-1)!.id);
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
  });

  test("an entry that is not there leaves everything as it was", async () => {
    const { store, selection } = await outlined();
    const before = store.getState();
    selection.openEntry("load", "missing");
    expect(store.getState()).toBe(before);
  });
});

test("a project without a study outlines its geometry alone", async () => {
  const state = await sampleWorkspace();
  const project = { ...state.document.project!, studies: [] };
  const rows = outlineRows({ project, displayModel: state.document.displayModel!, activeStudyId: null, unitSystem: "SI", results: {}, running: null, meshing: null, runFailure: null, meshFailure: null, answers: new Map() });
  expect(rows.map((row) => row.id)).toEqual(["geometry"]);
});
