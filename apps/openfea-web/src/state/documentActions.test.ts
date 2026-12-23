import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { createDocumentActions } from "./documentActions";
import { setupFingerprint } from "./runInputs";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace } from "./testSupport";
import { patchSlice } from "./workspaceState";

async function workspace(type?: Parameters<typeof sampleWorkspace>[0]) {
  const runtime = runtimeFor(await sampleWorkspace(type));
  const studies = () => runtime.store.getState().document.project!.studies;
  return { ...runtime, documents: createDocumentActions(runtime), studies };
}

describe("analysis types are studies of their own", () => {
  test("choosing another type adds a study and leaves the open one alone", async () => {
    // Switching the type used to rewrite the study in place: supports, loads
    // and results of the first analysis were gone.
    const { documents, studies, ...runtime } = await workspace();
    const original = activeStudyOf(runtime);
    documents.createStudyFromActive("steady_state_thermal");
    expect(studies()[0]).toBe(original);
    expect(activeStudyOf(runtime)).toMatchObject({ type: "steady_state_thermal", name: "Steady-State Thermal", constraints: [], loads: [] });
    expect(logOf(runtime)[0]).toBe("Steady-State Thermal study added from Static Stress. Supports and loads were not copied because they do not apply to this analysis.");
  });

  test("a second study of a type gets a name of its own", async () => {
    const { documents, studies } = await workspace();
    documents.createStudyFromActive("modal_analysis");
    documents.activateStudy(studies()[0]!.id);
    documents.createStudyFromActive("modal_analysis");
    expect(studies().map((study) => study.name)).toEqual(["Static Stress", "Modal Analysis", "Modal Analysis 2"]);
  });
});

describe("study actions", () => {
  test("a duplicate opens with the same setup under its own id and name", async () => {
    const { documents, studies, ...runtime } = await workspace();
    const [source] = studies();
    documents.duplicateStudy(source!.id);
    const copy = activeStudyOf(runtime);
    expect(copy).toMatchObject({ name: "Static Stress copy", constraints: source!.constraints, loads: source!.loads });
    documents.removeLoad(copy.loads[0]!.id);
    expect(studies()[0]).toBe(source);
  });

  test("an added study is empty and opens where its setup starts", async () => {
    const { documents, store, ...rest } = await workspace();
    documents.createStudy("static_stress");
    expect(activeStudyOf({ store })).toMatchObject({ name: "Static Stress 2", constraints: [], loads: [], materialAssignments: [] });
    expect(store.getState().navigation.activeStep).toBe("material");
    expect(rest.studies()).toHaveLength(2);
  });

  test("a study with work running cannot be deleted", async () => {
    const { documents, studies, store } = await workspace();
    const [study] = studies();
    store.update((state) => patchSlice(state, "run", { active: { studyId: study!.id, runId: "run-1" } }));
    documents.deleteStudy(study!.id);
    expect(studies()).toHaveLength(1);
    expect(logOf({ store })[0]).toBe("Stop the running work on Static Stress before deleting it.");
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

  test("a copy keeps goal and acceptance, a static study made from this one the goal", async () => {
    const { documents, ...runtime } = await workspace();
    documents.setGoal({ safetyFactor: 3 });
    documents.acceptPoint("corner", "The casting has a fillet there");
    const source = staticStudyOf(runtime);
    documents.duplicateStudy(source.id);
    expect(staticStudyOf(runtime)).toMatchObject({ goal: { safetyFactor: 3 }, acceptedPoint: source.acceptedPoint });
    documents.createStudyFromActive("static_stress");
    expect(staticStudyOf(runtime).goal).toEqual({ safetyFactor: 3 });
    expect(activeStudyOf(runtime)).not.toHaveProperty("acceptedPoint");
    documents.createStudyFromActive("modal_analysis");
    expect(activeStudyOf(runtime)).not.toHaveProperty("goal");
  });

  test("is not for other analyses", async () => {
    const { documents, ...runtime } = await workspace("modal_analysis");
    const before = activeStudyOf(runtime);
    documents.setGoal({ safetyFactor: 3 });
    documents.acceptPoint("corner", "The casting has a fillet there");
    expect(activeStudyOf(runtime)).toBe(before);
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
