import type { DisplayFace, Load, Study, StudyGoal, SupportedStudyType } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import type { OcctMesh } from "occt-import-js";
import { describe, expect, test, vi } from "vitest";
import { buildStepFaceRegistry } from "../stepFaces";
import { planStepStructuralBodies } from "../stepStructuralBodies";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { runInputsSignature, setupFingerprint } from "./runInputs";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace } from "./testSupport";
import { patchSlice } from "./workspaceState";

async function workspace(type?: Parameters<typeof sampleWorkspace>[0]) {
  const runtime = runtimeFor(await sampleWorkspace(type));
  const studies = () => runtime.store.getState().document.project!.studies;
  const documents = createDocumentActions(runtime);
  return { ...runtime, documents, entries: createEntryActions(runtime, documents), studies };
}

describe("analysis types are studies of their own", () => {
  test("choosing another type adds a study and leaves the open one alone", async () => {
    // Switching the type used to rewrite the study in place: supports, loads
    // and results of the first analysis were gone.
    const { documents, studies, ...runtime } = await workspace();
    const original = activeStudyOf(runtime);
    documents.createStudyFromActive("steady_state_thermal");
    expect(studies()[0]).toBe(original);
    expect(activeStudyOf(runtime)).toMatchObject({ type: "steady_state_thermal", name: "Heat", constraints: [], loads: [] });
    expect(logOf(runtime)[0]).toBe("Heat study added from Static stress. Supports and loads were not copied because they do not apply to this analysis.");
  });

  test("a second study of a type gets a name of its own", async () => {
    const { documents, studies } = await workspace();
    documents.createStudyFromActive("modal_analysis");
    documents.activateStudy(studies()[0]!.id);
    documents.createStudyFromActive("modal_analysis");
    expect(studies().map((study) => study.name)).toEqual(["Static stress", "Vibration", "Vibration 2"]);
  });
});

describe("study actions", () => {
  test("a duplicate opens with the same setup under its own id and name", async () => {
    const { documents, entries, studies, ...runtime } = await workspace();
    const [source] = studies();
    documents.duplicateStudy(source!.id);
    const copy = activeStudyOf(runtime);
    expect(copy).toMatchObject({ name: "Static stress copy", constraints: source!.constraints, loads: source!.loads });
    entries.remove({ kind: "load", id: copy.loads[0]!.id });
    expect(studies()[0]).toBe(source);
  });

  test("an added study is empty and opens where its setup starts", async () => {
    const { documents, store, ...rest } = await workspace();
    documents.createStudy("static_stress");
    expect(activeStudyOf({ store })).toMatchObject({ name: "Static stress 2", constraints: [], loads: [], materialAssignments: [] });
    expect(store.getState().navigation.activeStep).toBe("material");
    expect(rest.studies()).toHaveLength(2);
  });

  test("a study with work running cannot be deleted", async () => {
    const { documents, studies, store } = await workspace();
    const [study] = studies();
    store.update((state) => patchSlice(state, "run", { active: { studyId: study!.id, runId: "run-1" } }));
    documents.deleteStudy(study!.id);
    expect(studies()).toHaveLength(1);
    expect(logOf({ store })[0]).toBe("Stop the running work on Static stress before deleting it.");
  });

  test("undo brings a deleted study back and names what it undid", async () => {
    const { documents, studies, store, select } = await workspace();
    documents.deleteStudy(studies()[0]!.id);
    expect(studies()).toHaveLength(0);
    expect(store.getState().document.undo.at(-1)?.label).toBe("Delete study");
    documents.undo();
    expect(studies()).toHaveLength(1);
    expect(logOf({ store })[0]).toBe("Undid: Delete study.");
    expect(select.canUndo(store.getState())).toBe(false);
  });

  test("a refused name is returned, not applied", async () => {
    const { documents, studies } = await workspace();
    expect(documents.renameStudy(studies()[0]!.id, "")).toBe("Enter a study name.");
    expect(documents.renameStudy(studies()[0]!.id, "Lift")).toBeNull();
    expect(studies()[0]?.name).toBe("Lift");
  });
});

describe("the goal of a static study", () => {
  const staticStudyOf = (runtime: Parameters<typeof activeStudyOf>[0]) => activeStudyOf(runtime) as Extract<Study, { type: "static_stress" }>;

  test("changes in one undo step, and an empty one asks for nothing", async () => {
    const { documents, ...runtime } = await workspace();
    expect(staticStudyOf(runtime).goal).toBeUndefined();
    documents.setGoal({ safetyFactor: 3, maxDisplacementMm: 0.1 });
    documents.setGoal({});
    expect(staticStudyOf(runtime).goal).toEqual({});
    documents.undo();
    expect(staticStudyOf(runtime).goal).toEqual({ safetyFactor: 3, maxDisplacementMm: 0.1 });
    documents.undo();
    expect(staticStudyOf(runtime).goal).toBeUndefined();
    documents.redo();
    expect(staticStudyOf(runtime).goal).toEqual({ safetyFactor: 3, maxDisplacementMm: 0.1 });
  });

  test("leaves out what a file could not hold", async () => {
    const { documents, ...runtime } = await workspace();
    const before = activeStudyOf(runtime);
    documents.setGoal({ safetyFactor: 0 });
    expect(logOf(runtime)[0]).toBe("A goal needs a number above zero.");
    for (const reason of [" ", "x".repeat(501)]) {
      documents.acceptPoint("corner", reason);
      expect(logOf(runtime)[0]).toBe("Write down why this point does not matter, in 500 characters or fewer.");
    }
    expect(activeStudyOf(runtime)).toBe(before);
  });

  test("an accepted point is stored for the setup it was accepted in, and can be withdrawn", async () => {
    const { documents, ...runtime } = await workspace();
    const { project, displayModel } = runtime.store.getState().document;
    documents.acceptPoint("corner", " The casting has a fillet there ");
    expect(staticStudyOf(runtime).acceptedPoint).toEqual({ point: "corner", reason: "The casting has a fillet there", setupFingerprint: setupFingerprint(project!, activeStudyOf(runtime), displayModel) });
    documents.withdrawAcceptance();
    expect(activeStudyOf(runtime)).not.toHaveProperty("acceptedPoint");
    documents.undo();
    expect(staticStudyOf(runtime).acceptedPoint?.point).toBe("corner");
  });

  test("an accepted point stays accepted when a load case gets another name, in one step to undo", async () => {
    const { documents, ...runtime } = await workspace();
    documents.acceptPoint("corner", "The casting has a fillet there");
    const isAccepted = () => {
      const { project, displayModel } = runtime.store.getState().document;
      return staticStudyOf(runtime).acceptedPoint?.setupFingerprint === setupFingerprint(project!, activeStudyOf(runtime), displayModel);
    };
    const [column] = loadColumns(activeStudyOf(runtime));
    documents.loadTable.rename(column!.id, "Storm");
    expect(isAccepted()).toBe(true);
    documents.undo();
    expect(loadColumns(activeStudyOf(runtime))[0]!.name).toBe(column!.name);
    expect(isAccepted()).toBe(true);
    // One that had lapsed does not come back with a name.
    documents.setMeshSizing({ preset: "coarse" });
    documents.loadTable.setFactor(column!.id, activeStudyOf(runtime).loads[0]!.id, 2);
    expect(isAccepted()).toBe(false);
    documents.loadTable.rename(column!.id, "Storm");
    expect(isAccepted()).toBe(false);
  });

  test("a point is not accepted over a text that cannot be used", async () => {
    const { documents, ...runtime } = await workspace();
    const before = activeStudyOf(runtime);
    const off = runtime.edits.register({ commit: vi.fn(), problem: "Distance: Type a distance of 0 or more.", inSheet: true });
    expect(documents.acceptPoint("corner", "The casting has a fillet there")).toBe(false);
    expect(activeStudyOf(runtime)).toBe(before);
    off();
    expect(documents.acceptPoint("corner", " ")).toBe(false);
    expect(documents.acceptPoint("corner", "The casting has a fillet there")).toBe(true);
  });

  test("moving where the stress is judged from is one step to undo, and leaves the results as they are", async () => {
    const { documents, ...runtime } = await workspace();
    const { project, displayModel } = runtime.store.getState().document;
    const before = activeStudyOf(runtime);
    const inputs = runInputsSignature(project!, before, displayModel);
    documents.judgeStressFrom("corner", 8);
    documents.judgeStressFrom("held_edge", 0);
    expect(staticStudyOf(runtime).judgedFromMm).toEqual({ corner: 8, held_edge: 0 });
    expect(runInputsSignature(runtime.store.getState().document.project!, activeStudyOf(runtime), displayModel)).toBe(inputs);
    // It holds for the distance the answer was given for, which an older result does not take from the study.
    documents.acceptPoint("corner", "The casting has a fillet there", 8);
    expect(staticStudyOf(runtime).acceptedPoint!.judgedFromMm).toBe(8);
    documents.undo();
    documents.undo();
    expect(staticStudyOf(runtime).judgedFromMm).toEqual({ corner: 8 });
    documents.judgeStressFrom("corner", -1);
    expect(logOf(runtime)[0]).toBe("The distance needs a number of zero or more.");
    documents.judgeStressFrom("corner", undefined);
    expect(activeStudyOf(runtime)).not.toHaveProperty("judgedFromMm");
    expect(activeStudyOf(runtime)).toEqual(before);
  });

  test("a copy keeps goal and acceptance, a static study made from this one the goal", async () => {
    const { documents, ...runtime } = await workspace();
    documents.setGoal({ safetyFactor: 3 });
    documents.judgeStressFrom("corner", 8);
    documents.acceptPoint("corner", "The casting has a fillet there");
    const source = staticStudyOf(runtime);
    documents.duplicateStudy(source.id);
    expect(staticStudyOf(runtime)).toMatchObject({ goal: { safetyFactor: 3 }, acceptedPoint: source.acceptedPoint });
    documents.createStudyFromActive("static_stress");
    expect(staticStudyOf(runtime).goal).toEqual({ safetyFactor: 3 });
    expect(staticStudyOf(runtime).judgedFromMm).toEqual({ corner: 8 });
    expect(activeStudyOf(runtime)).not.toHaveProperty("acceptedPoint");
    documents.createStudyFromActive("modal_analysis");
    expect(activeStudyOf(runtime)).not.toHaveProperty("goal");
  });

  test("is not for other analyses", async () => {
    const { documents, ...runtime } = await workspace("modal_analysis");
    const before = activeStudyOf(runtime);
    documents.setGoal({ safetyFactor: 3 });
    documents.acceptPoint("corner", "The casting has a fillet there");
    documents.judgeStressFrom("corner", 8);
    expect(activeStudyOf(runtime)).toBe(before);
  });
});

describe("the goal of the other studies", () => {
  test.each<[SupportedStudyType, StudyGoal]>([
    ["linear_buckling", { minLoadFactor: 2.5 }],
    ["modal_analysis", { minFrequencyHz: 50, clearBandHz: [45, 55] }],
    ["harmonic_response", { maxDisplacementMm: 1 }],
    ["dynamic_structural", { safetyFactor: 3, maxDisplacementMm: 12 }],
    ["static_stress", { maxPlasticStrain: 0.02 }],
    ["steady_state_thermal", { maxTemperatureC: -10, minTemperatureC: -40 }]
  ])("%s takes one in one undo step, which leaves its run current and goes with a copy", async (type, goal) => {
    const { documents, ...runtime } = await workspace();
    documents.createStudyFromActive(type);
    if (goal.maxPlasticStrain) documents.updateSolverSettings({ yielding: true });
    const goalOfActive = () => (activeStudyOf(runtime) as { goal?: StudyGoal }).goal;
    const signatureNow = () => runInputsSignature(runtime.store.getState().document.project!, activeStudyOf(runtime), runtime.store.getState().document.displayModel);
    const [before, solved, steps] = [activeStudyOf(runtime), signatureNow(), runtime.store.getState().document.undo.length];
    documents.setGoal(goal);
    expect(goalOfActive()).toEqual(goal);
    expect(logOf(runtime)[0]).toBe("Goal changed. The results stay as they are.");
    expect(runtime.store.getState().document.undo).toHaveLength(steps + 1);
    expect(signatureNow()).toBe(solved);
    documents.undo();
    expect(activeStudyOf(runtime)).toEqual(before);
    documents.redo();
    expect(goalOfActive()).toEqual(goal);
    documents.duplicateStudy(activeStudyOf(runtime).id);
    expect(goalOfActive()).toEqual(goal);
  });

  test("a strain that was asked while the material could yield does not stand in the way of the other goals", async () => {
    const { documents, ...runtime } = await workspace();
    documents.updateSolverSettings({ yielding: true });
    documents.setGoal({ maxPlasticStrain: 0.02 });
    documents.updateSolverSettings({ yielding: false });
    documents.setGoal({ maxPlasticStrain: 0.02, safetyFactor: 3 });
    expect(activeStudyOf(runtime)).toMatchObject({ goal: { maxPlasticStrain: 0.02, safetyFactor: 3 } });
    documents.setGoal({ maxPlasticStrain: 0.03, safetyFactor: 3 });
    expect(activeStudyOf(runtime)).toMatchObject({ goal: { maxPlasticStrain: 0.02 } });
  });

  test.each<[SupportedStudyType, StudyGoal, string]>([
    ["modal_analysis", { clearBandHz: [55, 45] }, "The range needs two frequencies, the lower one first."],
    ["steady_state_thermal", { maxTemperatureC: -300 }, "A temperature goal has to be above absolute zero."],
    ["linear_buckling", { minLoadFactor: 0 }, "A goal needs a number above zero."],
    ["linear_buckling", { safetyFactor: 2 }, "This goal does not apply to a buckling study."],
    ["static_stress", { maxPlasticStrain: 0.02 }, 'Permanent strain is only known when the material can yield. Turn on "Material can yield" first.']
  ])("%s refuses one it cannot be judged by", async (type, goal, message) => {
    const { documents, ...runtime } = await workspace();
    documents.createStudyFromActive(type);
    const before = activeStudyOf(runtime);
    documents.setGoal(goal);
    expect(activeStudyOf(runtime)).toBe(before);
    expect(logOf(runtime)[0]).toBe(message);
  });
});

describe("connections", () => {
  async function withContact() {
    const { documents, store } = await workspace();
    const [source, target] = activeStudyOf({ store }).namedSelections.filter((selection) => selection.entityType === "face");
    const contact = { id: "contact", type: "contact", source: source!.id, target: target!.id, formulation: "frictionless", kinematics: "small_sliding", status: "ready" } as const;
    store.update((state) => {
      const { project } = state.document;
      return patchSlice(state, "document", { project: { ...project!, studies: project!.studies.map((study) => ({ ...study, contacts: [contact] })) } as typeof project });
    });
    return { documents, store, contact, study: () => activeStudyOf({ store }) };
  }

  test("letting a contact open or rub keeps the mesh, which does not depend on it", async () => {
    const { documents, store, contact, study } = await withContact();
    const { meshSettings } = study();
    documents.setConnections([{ ...contact, separation: true, frictionCoefficient: 0.2 }]);
    expect(study().contacts[0]).toMatchObject({ separation: true, frictionCoefficient: 0.2 });
    expect(study().meshSettings).toBe(meshSettings);
    expect(logOf({ store })[0]).toBe("Contact updated.");
  });

  test("another kind of connection, or one less, needs a new mesh", async () => {
    for (const change of ["type", "remove"] as const) {
      const { documents, store, contact, study } = await withContact();
      const { id, source, target, kinematics, status } = contact;
      documents.setConnections(change === "remove" ? [] : [{ id, type: "tie", source, target, kinematics, status }]);
      expect(study().meshSettings.status).toBe("not_started");
      expect(logOf({ store })[0]).toContain("builds a new mesh");
    }
  });
});

describe("a mesh of a linear static study, which can be larger than those of others", () => {
  async function meshedWith(nodes: number, density?: { isAtNodeBudget: true }) {
    const { documents, store } = await workspace();
    store.update((state) => {
      const { project } = state.document;
      return patchSlice(state, "document", { project: { ...project!, studies: project!.studies.map(({ meshSettings, ...study }) => ({ ...study, meshSettings: { ...meshSettings, summary: { ...meshSettings.summary!, nodes, ...(density ? { density } : {}) } } })) } as typeof project });
    });
    const study = () => activeStudyOf({ store });
    expect(study()).toMatchObject({ type: "static_stress", meshSettings: { status: "complete" } });
    return { documents, store, study };
  }
  type Meshed = Awaited<ReturnType<typeof meshedWith>>;
  function addLoadCases({ documents, study }: Meshed, count: number) {
    while (loadColumns(study()).filter(({ enabled }) => enabled).length < count) documents.loadTable.add();
  }

  test("goes when an edit needs a solver without the memory for it", async () => {
    const meshed = await meshedWith(200_000);
    const { meshSettings } = meshed.study();
    meshed.documents.updateSolverSettings({ yielding: true });
    expect(meshed.study().meshSettings).toEqual({ preset: meshSettings.preset, status: "not_started" });
    expect(logOf(meshed)[0]).toContain("The next run builds a new mesh.");
    meshed.documents.undo();
    expect(meshed.study().meshSettings).toBe(meshSettings);

    addLoadCases(meshed, 10);
    expect(meshed.study().meshSettings).toBe(meshSettings);
    addLoadCases(meshed, 11);
    expect(meshed.study().meshSettings.status).toBe("not_started");
  });

  test("goes from a study of another type made from it, but not from a copy", async () => {
    const meshed = await meshedWith(200_000);
    const { id, meshSettings } = meshed.study();
    meshed.documents.duplicateStudy(id);
    expect(meshed.study().meshSettings).toBe(meshSettings);
    meshed.documents.createStudyFromActive("modal_analysis");
    expect(meshed.study().meshSettings.status).toBe("not_started");
  });

  test("does not come back to a study that has no room for it, however the edits are undone and redone", async () => {
    const meshed = await meshedWith(200_000);
    meshed.documents.updateSolverSettings({ yielding: true });
    meshed.documents.undo();
    meshed.documents.redo();
    expect(meshed.study()).toMatchObject({ solverSettings: { yielding: true }, meshSettings: { status: "not_started" } });
  });

  test("goes when it had to be coarser than was asked for and an edit leaves room for more", async () => {
    const meshed = await meshedWith(60_000, { isAtNodeBudget: true });
    const { meshSettings } = meshed.study();
    addLoadCases(meshed, 10);
    expect(meshed.study().meshSettings).toBe(meshSettings);
    // As it is after a run with yielding, whose mesh had to be coarser.
    const yielding = { ...meshed.study(), solverSettings: { yielding: true } } as Study;
    meshed.store.update((state) => patchSlice(state, "document", { project: { ...state.document.project!, studies: [yielding] } }));
    meshed.documents.updateSolverSettings({ yielding: false });
    expect(meshed.study().meshSettings.status).toBe("not_started");
    expect(logOf(meshed)[0]).toContain("The next run builds a new mesh.");
    meshed.documents.undo();
    expect(meshed.study().meshSettings).toBe(meshSettings);
  });

  test("stays while every solver has room for it", async () => {
    const meshed = await meshedWith(60_000);
    const { meshSettings } = meshed.study();
    meshed.documents.updateSolverSettings({ yielding: true });
    addLoadCases(meshed, 11);
    expect(meshed.study().meshSettings).toBe(meshSettings);
    meshed.documents.createStudyFromActive("modal_analysis");
    expect(meshed.study().meshSettings).toBe(meshSettings);
  });
});

describe("loads and supports that decide which bodies are meshed", () => {
  /** A tray (step-face-0) that carries a motor (step-face-1). Only the tray is meshed: it has the support, and the motor is a payload. */
  async function meshedTray(payloadId = "step-object-2") {
    const { documents, entries, store } = await workspace();
    const box = (z: number) => ({ attributes: { position: { array: [-2, -2, z, 2, -2, z, 0, 2, z, 0, 0, z + 1] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0 }] }) as unknown as OcctMesh;
    const registry = buildStepFaceRegistry([box(0), box(2)]);
    const [tray, motor] = registry.displayFaces as [DisplayFace, DisplayFace];
    const selection = (face: DisplayFace): Study["namedSelections"][number] => ({ id: `selection-${face.id}`, name: face.label, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: face.id, label: face.label }], fingerprint: face.id });
    const load = (id: string, type: Load["type"], face: DisplayFace, parameters: Load["parameters"]): Load => ({ id, type, selectionRef: `selection-${face.id}`, parameters: { direction: [0, 0, -1], ...parameters }, status: "complete" });
    store.update((state) => {
      const { project, displayModel } = state.document;
      const study = {
        ...project!.studies[0]!,
        namedSelections: [selection(tray), selection(motor)],
        constraints: [{ id: "support", type: "fixed", selectionRef: `selection-${tray.id}`, parameters: {}, status: "complete" }],
        loads: [
          load("payload", "gravity", motor, { value: 5, units: "kg", payloadObject: { id: payloadId, label: "Motor", center: motor.center } }),
          load("push", "force", tray, { value: 100, units: "N" })
        ],
        loadCases: [{ id: "all", name: "All", enabled: true, loadIds: ["payload", "push"] }]
      } as Study;
      return patchSlice(state, "document", { project: { ...project!, studies: [study] }, displayModel: { ...displayModel!, faces: registry.displayFaces } });
    });
    const study = () => activeStudyOf({ store });
    return { documents, entries, store, study, tray, motor, load: (id: string) => study().loads.find((item) => item.id === id)!, meshedBodies: () => planStepStructuralBodies(study(), registry)?.structuralMeshIndices ?? "all" };
  }
  type Tray = Awaited<ReturnType<typeof meshedTray>>;
  const [PUSH, PAYLOAD, SUPPORT] = [{ kind: "load", id: "push" }, { kind: "load", id: "payload" }, { kind: "support", id: "support" }] as const;
  const pick = (store: Tray["store"], face: DisplayFace) => store.update((state) => patchSlice(state, "selection", { primaryFaceId: face.id }));

  test.each<[string, (tray: Tray) => void]>([
    ["moving a load to a body that was only carried", ({ entries, motor }) => entries.move(PUSH, motor)],
    ["adding a face of it to a load", ({ entries, motor }) => entries.toggleFace(PUSH, motor)],
    ["adding a load to it", ({ entries, store, motor }) => { pick(store, motor); entries.add("force"); }],
    ["removing the payload", ({ entries }) => entries.remove(PAYLOAD)],
    ["adding a support to it", ({ entries, store, motor }) => { pick(store, motor); entries.add("fixed"); }],
    ["moving the support to it", ({ entries, motor }) => entries.move(SUPPORT, motor)],
    ["removing the support and the load of the meshed body", ({ entries }) => { entries.remove(PUSH); entries.remove(SUPPORT); }]
  ])("%s discards the mesh, and undo brings it back", async (_name, edit) => {
    const tray = await meshedTray();
    const { meshSettings } = tray.study();
    expect(tray.meshedBodies()).toEqual([0]);

    edit(tray);

    expect(tray.meshedBodies()).not.toEqual([0]);
    expect(tray.study().meshSettings).toEqual({ preset: meshSettings.preset, status: "not_started" });
    expect(logOf(tray).join()).toContain("The next run builds a new mesh.");
    while (tray.study().meshSettings.status !== "complete") tray.documents.undo();
    expect(tray.study().meshSettings).toBe(meshSettings);
    expect(tray.meshedBodies()).toEqual([0]);
  });

  test.each<[string, SupportedStudyType, number[] | "all", boolean]>([
    ["modal analysis, which has no loads,", "modal_analysis", "all", false],
    ["thermal study, which has neither its loads nor its supports,", "steady_state_thermal", "all", false],
    ["dynamic study, which has all of them,", "dynamic_structural", [0], true],
    ["buckling study, which has all of them,", "linear_buckling", [0], true]
  ])("a %s keeps the mesh only while the same bodies are meshed", async (_name, type, bodies, keeps) => {
    const tray = await meshedTray();
    const source = tray.study();

    tray.documents.createStudyFromActive(type);

    expect(tray.study().type).toBe(type);
    expect(tray.meshedBodies()).toEqual(bodies);
    expect(tray.study().meshSettings).toEqual(keeps ? source.meshSettings : { preset: source.meshSettings.preset, status: "not_started" });
    expect(logOf(tray).join().includes("The next run builds a new mesh.")).toBe(!keeps);
    expect(tray.store.getState().document.project!.studies[0]).toBe(source);
  });

  test("a copy keeps the mesh, and so does a study of another type where no body is left out", async () => {
    const tray = await meshedTray();
    const { id, meshSettings } = tray.study();
    tray.documents.duplicateStudy(id);
    expect(tray.study().id).not.toBe(id);
    expect(tray.study().meshSettings).toBe(meshSettings);
    expect(tray.meshedBodies()).toEqual([0]);

    const beam = await meshedTray("payload-display-plate");
    const { meshSettings: beamMesh } = beam.study();
    beam.documents.createStudyFromActive("modal_analysis");
    expect(beam.study().meshSettings).toBe(beamMesh);
  });

  test("another size of a load keeps the mesh, and so does every edit where no body is left out", async () => {
    const tray = await meshedTray();
    const { meshSettings } = tray.study();
    for (const ref of [PAYLOAD, PUSH]) tray.entries.setQuantity(ref, "value", 7);
    expect(tray.study().meshSettings).toBe(meshSettings);
    expect(logOf(tray)[0]).toBe("L2 force set to 7 N.");

    // The payload of the beam sample is drawn, but it is no body of a STEP part: the beam's mesh never depends on it.
    const beam = await meshedTray("payload-display-plate");
    beam.entries.move(PUSH, beam.motor);
    beam.entries.remove(PAYLOAD);
    expect(beam.study().meshSettings.status).toBe("complete");
  });
});
