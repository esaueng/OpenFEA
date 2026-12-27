import type { SupportComponent } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { selectionFaceIds } from "../namedSelections";
import { setupFindings } from "../setupFindings";
import { closingAction } from "./answerStrip";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { watchSetup } from "./setupCheck";
import { activeStudyOf, computedResults, logOf, runtimeFor, sampleWorkspace, settled } from "./testSupport";
import { patchSlice, studyOf } from "./workspaceState";

/** The bracket, held along only some axes. */
async function bracketHeld(...components: SupportComponent[]) {
  const runtime = runtimeFor(await sampleWorkspace());
  const documents = createDocumentActions(runtime);
  const entries = createEntryActions(runtime, documents);
  const { store, select } = runtime;
  const hold = (held: SupportComponent[]) => {
    const [support] = activeStudyOf(runtime).constraints;
    entries.setHeld({ kind: "support", id: support!.id }, held, held.join(", "));
  };
  hold(components);
  return { ...runtime, documents, entries, hold, strip: () => select.strip(store.getState())!, row: (id: string) => select.outline(store.getState()).find((item) => item.id === id)!, study: () => activeStudyOf(runtime) };
}

const rule = async () => setupFindings;

describe("what the faces say about the setup", () => {
  test("is worked out after the rule is loaded, and kept up to date after that", async () => {
    const { store, select, hold, strip } = await bracketHeld("x", "y", "z");
    const stop = watchSetup({ store } as never, rule);
    expect(store.getState().setup).toMatchObject({ isChecking: true, findings: null });
    // Checking stops nobody.
    expect(strip().actions).toEqual([{ id: "run" }]);
    expect(select.canRun(store.getState())).toBe(true);
    await settled();
    expect(store.getState().setup).toMatchObject({ isChecking: false, findings: { isHeld: true, movement: null, totalForce: expect.closeTo(1000, 3) } });
    hold(["x"]);
    expect(store.getState().setup.findings?.movement).toMatchObject({ isRefused: true, step: "supports" });
    stop();
  });

  test("a part that can move is asked about, marked in its row, and held with one click that can be undone", async () => {
    const { store, select, documents, strip, row, study } = await bracketHeld("x", "z");
    watchSetup({ store } as never, rule);
    await settled();
    const { movement } = store.getState().setup.findings!;
    expect(strip()).toMatchObject({ sign: "question", sentence: movement!.title, reason: "Nothing holds it there, so a run has no single answer.", actions: [{ id: "hold_too", does: "FS 1 also holds Z" }] });
    expect(strip().sentence).toMatch(/^The part can slide along [XYZ]/);
    // The sample is drawn with its y up, which is Z everywhere the user reads.
    expect(row("step:supports")).toMatchObject({ status: "todo", detail: "Z free" });
    expect(row(`support:${study().constraints[0]!.id}`).detail).toBe("Fixed support (X, Y; Z free)");
    expect(select.canRun(store.getState())).toBe(false);
    const before = study();
    const steps = store.getState().document.undo.length;
    documents.holdThePart();
    expect(logOf({ store })[0]).toBe("FS 1 also holds Z.");
    expect(study().constraints[0]!.parameters.components ?? ["x", "y", "z"]).toHaveLength(3);
    expect(store.getState().document.undo).toHaveLength(steps + 1);
    expect(strip().word).toBe("Ready to run");
    documents.undo();
    expect(study()).toEqual(before);
    expect(strip().sentence).toBe(movement!.title);
  });

  test("a part the load does not push that way can run, with a word of warning", async () => {
    const { store, select, strip, row } = await bracketHeld("x", "y", "z");
    watchSetup({ store } as never, async () => (input) => ({ ...setupFindings(input), movement: { ...FREE, isRefused: input.wasRefused } }));
    await settled();
    expect(strip()).toMatchObject({ word: "Ready to run", reason: `${FREE.title} ${FREE.detail}` });
    expect(row("step:supports")).toMatchObject({ status: "none", detail: "Free along X" });
    expect(select.canRun(store.getState())).toBe(true);
    // A run that was refused for it knows better, and says it in the same words.
    const studyId = studyOf(store.getState())!.id;
    store.update((state) => patchSlice(state, "run", { failure: { studyId, message: "Something is free to move.", step: "supports", isFreeToMove: true } }));
    expect(strip()).toMatchObject({ sign: "question", sentence: FREE.title, actions: [{ id: "go_to", step: "supports" }] });
  });

  test("a run that was refused for what the rule cannot see keeps the general words", async () => {
    const { store, strip } = await bracketHeld("x", "y", "z");
    watchSetup({ store } as never, async () => () => ({ isHeld: false, conflict: null, movement: null, totalForce: null }));
    await settled();
    const studyId = studyOf(store.getState())!.id;
    store.update((state) => patchSlice(state, "run", { failure: { studyId, message: "Something is free to move.", step: "supports", isFreeToMove: true } }));
    expect(strip()).toMatchObject({ sign: "problem", word: "The run failed", reason: "Something is free to move." });
  });

  test("a study that is left keeps what was found, and one that was not opened yet says so", async () => {
    const { store, documents, row, study } = await bracketHeld("x", "z");
    watchSetup({ store } as never, rule);
    await settled();
    const loose = study();
    documents.createStudyFromActive("modal_analysis");
    await settled();
    expect(study().id).not.toBe(loose.id);
    expect(row(`study:${loose.id}`)).toMatchObject({ status: "todo" });
    // Without what was found it does not claim to be ready.
    store.update((state) => patchSlice(state, "setup", { known: [] }));
    expect(row(`study:${loose.id}`)).toMatchObject({ status: "none", note: "Not run yet" });
  });

  test("a result of just this setup shows that the part was held", async () => {
    const { store, select, study } = await bracketHeld("x", "z");
    watchSetup({ store } as never, rule);
    await settled();
    expect(select.movement(store.getState())).not.toBeNull();
    store.update((state) => {
      const signature = runInputsSignature(state.document.project!, study(), state.document.displayModel);
      return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: study().id, runId: "run-1", bundle: computedResults("run-1"), inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
    });
    expect(select.movement(store.getState())).toBeNull();
  });

  test("without the rule everything goes on as before", async () => {
    const { store, strip } = await bracketHeld("x");
    watchSetup({ store } as never, () => Promise.reject(new Error("offline")));
    await settled();
    expect(store.getState().setup).toMatchObject({ isChecking: false, findings: null });
    expect(strip().word).toBe("Ready to run");
  });

  test("a study without supports and loads is not looked at", async () => {
    const { store, documents } = await bracketHeld("x");
    documents.createStudy("modal_analysis");
    let isLoaded = false;
    watchSetup({ store } as never, () => { isLoaded = true; return rule(); });
    await settled();
    expect(isLoaded).toBe(false);
  });
});

const FREE = { isRefused: false, title: "The part can slide along X.", detail: "Nothing holds it there, but the load does not push that way: stresses are valid, movements are only relative.", short: "Free along X", step: "supports" as const, bodies: [], hold: null };

test("without a proposal the strip leads to where the part is held", () => {
  const gap = { id: "hold", missing: "hold" as const, task: "", question: "", detail: "", step: "connections" as const };
  expect(closingAction(gap, { findings: { isHeld: false, conflict: null, movement: FREE, totalForce: null } })).toEqual({ id: "go_to", step: "connections" });
});

describe("what closes a gap with one click", () => {
  test("a usual material goes to the whole part, or to every body that has none", async () => {
    const { store, documents, study } = await bracketHeld("x", "y", "z");
    documents.createStudy("static_stress");
    documents.giveMaterial("mat-pla");
    expect(study().materialAssignments).toMatchObject([{ materialId: "mat-pla", parameters: { printed: true } }]);
    expect(study().materialAssignments[0]!.bodyId).toBeUndefined();
    documents.undo();
    store.update((state) => patchSlice(state, "viewer", { modelBodies: [1, 2, 3].map((number) => ({ id: `step-object-${number}`, label: `Body ${number}`, meshIndex: number - 1, faceIds: new Set<string>() })) }));
    documents.assignMaterial("mat-aluminum-6061", {}, { bodyId: "step-object-2" });
    const steps = store.getState().document.undo.length;
    documents.giveMaterial("mat-steel");
    expect(study().materialAssignments.map(({ bodyId, materialId }) => [bodyId, materialId])).toEqual([["step-object-2", "mat-aluminum-6061"], ["step-object-1", "mat-steel"], ["step-object-3", "mat-steel"]]);
    expect(store.getState().document.undo).toHaveLength(steps + 1);
  });

  test("a new study is asked first about the material that another one has", async () => {
    const { documents, strip, study } = await bracketHeld("x", "y", "z");
    const source = study();
    documents.createStudy("static_stress");
    const [first, ...others] = strip().actions;
    expect(first).toMatchObject({ id: "take_material", study: { id: source.id }, label: `Aluminum 6061, as in ${source.name}` });
    // It is offered once.
    expect(others).toEqual([{ id: "give_material", materialId: "mat-steel" }, { id: "give_material", materialId: "mat-stainless-304" }, { id: "give_material", materialId: "mat-pla" }, { id: "all_materials" }]);
    documents.takeMaterial(source.id);
    expect(study().materialAssignments).toMatchObject(source.materialAssignments.map(({ materialId }) => ({ materialId })));
    expect(strip().sentence).toBe("What holds it? Click that face.");
    documents.undo();
    expect(study().materialAssignments).toEqual([]);
  });

  test("supports and loads come over from another study, without those this analysis has no use for", async () => {
    const { store, select, documents, entries, strip, study } = await bracketHeld("x", "y", "z");
    const source = study();
    documents.createStudy("static_stress");
    documents.giveMaterial("mat-steel");
    expect(strip().actions).toMatchObject([{ id: "take_over", study: { id: source.id } }, { id: "go_to", step: "supports" }]);
    const steps = store.getState().document.undo.length;
    documents.takeOver(source.id);
    expect(study()).toMatchObject({ constraints: source.constraints, loads: source.loads, loadCases: source.loadCases });
    for (const { selectionRef } of [...source.constraints, ...source.loads]) expect(selectionFaceIds(study(), selectionRef)).toEqual(selectionFaceIds(source, selectionRef));
    expect(store.getState().document.undo).toHaveLength(steps + 1);
    expect(select.gaps(store.getState())).toEqual([]);
    // Each study keeps its own.
    entries.remove({ kind: "load", id: study().loads[0]!.id });
    expect(store.getState().document.project!.studies.find(({ id }) => id === source.id)).toEqual(source);

    documents.createStudy("modal_analysis");
    documents.takeOver(source.id);
    expect(study().loads).toEqual([]);
    expect(logOf({ store })[0]).toBe(`Supports taken over from ${source.name}. Loads were not copied because they do not apply to this analysis.`);
    documents.createStudy("steady_state_thermal");
    expect(select.takeOver(store.getState())).toBeNull();
  });
});
