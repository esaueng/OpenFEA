import { beforeEach, describe, expect, test, vi } from "vitest";
import type { EntryRef } from "./entryCommands";
import { resultSessionReducer } from "./resultSession";
import type { StepId } from "./steps";
import { activeStudyOf, computedResults, fakeSolver, sampleProject, sampleWorkspace } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { patchSlice, settingsView, settleSettings } from "./workspaceState";

const { project, displayModel, study } = await sampleProject();
const load = { kind: "load", id: study.loads[0]!.id } as const;
const support = { kind: "support", id: study.constraints[0]!.id } as const;

let isOneColumn = false;

beforeEach(() => {
  isOneColumn = false;
  vi.stubGlobal("window", { matchMedia: () => ({ matches: isOneColumn }), setTimeout, clearTimeout, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  return () => vi.unstubAllGlobals();
});

async function open(): Promise<Workspace> {
  const workspace = createWorkspace({ services: fakeSolver().services });
  const ready = await sampleWorkspace();
  workspace.store.update(() => ready);
  return workspace;
}
const view = ({ store }: Workspace) => settingsView(store.getState());
const labels = ({ store, select }: Workspace) => select.answerActions(store.getState()).map(({ label }) => label);

describe("the form of a section in a wide window", () => {
  test("the answer leads to the open section as long as its form is closed", async () => {
    const workspace = await open();
    workspace.documents.setGoal({});
    const { store, select } = workspace;
    workspace.selection.goToStep("loads");
    workspace.entries.remove(load);
    const lead = () => labels(workspace);
    const offered = lead();
    expect(offered.length).toBeGreaterThan(0);
    workspace.showForm();
    const step = select.shownStep(store.getState());
    expect(step).toBe("loads");
    expect(lead()).not.toEqual(offered);
    workspace.closeForm();
    expect(select.shownStep(store.getState())).toBeNull();
    expect(lead()).toEqual(offered);
    // Under the part of a narrow window the panel is always there.
    isOneColumn = true;
    expect(select.shownStep(store.getState())).toBe("loads");
  });

  test("a support is left with its form, and a load stays open at its arrow", async () => {
    const workspace = await open();
    const { store } = workspace;
    const top = displayModel.faces.find(({ id }) => id === "face-base-left") ?? displayModel.faces[0]!;
    workspace.openEntryOnPart(support.kind, support.id);
    workspace.closeForm();
    expect(store.getState().navigation.openEntry).toBeNull();
    const before = activeStudyOf(workspace).constraints;
    workspace.selection.pickFace(top, undefined, undefined, { intent: "toggle" });
    expect(activeStudyOf(workspace).constraints).toBe(before);
    expect(store.getState().selection.primaryFaceId).toBe(top.id);
    workspace.selection.clearPicks();
    workspace.openEntryOnPart(load.kind, load.id);
    workspace.showForm();
    workspace.closeForm();
    expect(store.getState().navigation.openEntry).toEqual(load);
  });

  test("Escape closes it, and leaves the panel of one column alone", async () => {
    const workspace = await open();
    workspace.selection.goToStep("connections");
    workspace.showForm();
    workspace.store.update((state) => patchSlice(state, "settings", { showsForm: true }));
    isOneColumn = true;
    const { activeStep } = workspace.store.getState().navigation;
    expect(workspace.closeForm()).toBe(false);
    expect(workspace.store.getState().navigation.activeStep).toBe(activeStep);
    isOneColumn = false;
    expect(workspace.closeForm()).toBe(true);
    expect(view(workspace)).toBeNull();
  });
});

describe("a project that opens again", () => {
  test("shows the form where nothing else says what a pick on the part does", async () => {
    const { store } = await open();
    const reopened = (step: StepId, openEntry: EntryRef | null) => {
      const state = { ...store.getState(), navigation: { ...store.getState().navigation, activeStep: step, openEntry } };
      return settingsView(settleSettings(state));
    };
    expect(reopened("connections", null)).toBe("form");
    expect(reopened("supports", support)).toBe("form");
    expect(reopened("loads", load)).toBeNull();
    expect(reopened("mesh", null)).toBeNull();
  });
});

describe("a pick on a result", () => {
  test("reads its value where no form and no box is open, whatever was open last", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "results" } });
    workspace.store.update(() => ({ ...ready, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run", bundle: computedResults("run"), inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
    const picked = () => workspace.select.pickedFor(workspace.store.getState());
    expect(workspace.select.viewMode(workspace.store.getState())).toBe("results");
    workspace.openEntryOnPart(load.kind, load.id);
    expect(picked()).toBe("loads");
    workspace.entries.escape(load, false);
    expect(workspace.store.getState().navigation.activeStep).toBe("loads");
    expect(picked()).toBe("results");
    workspace.showForm();
    expect(picked()).toBe("loads");
    workspace.closeForm();
    workspace.viewer.setPlainView("model");
    expect(picked()).toBe("loads");
  });
});

describe("the list of settings", () => {
  test("gives way to a table, and is there again with the next project", async () => {
    const workspace = await open();
    workspace.toggleOutline();
    expect(view(workspace)).toBe("list");
    workspace.hideSettings();
    expect(view(workspace)).toBeNull();
    expect(workspace.store.getState().preferences.outlineDocked).toBe(true);
    workspace.store.update((state) => patchSlice(state, "document", { project: { ...project, id: "another" } }));
    expect(view(workspace)).toBe("list");
  });

  test("is where the form leads back to, also when it was closed, and only for now", async () => {
    const workspace = await open();
    workspace.selection.goToStep("mesh");
    workspace.showForm();
    workspace.showSettings();
    expect(view(workspace)).toBe("list");
    workspace.store.update((state) => patchSlice(state, "document", { project: { ...project, id: "another" } }));
    expect(view(workspace)).toBeNull();
  });
});

describe("what more came of an edit than was asked for", () => {
  test("is shown, and not only logged", async () => {
    const workspace = await open();
    const news = () => workspace.store.getState().messages.news?.message;
    workspace.documents.updateSolverSettings({});
    const before = news();
    workspace.documents.createStudyFromActive("modal_analysis");
    expect(news()).not.toBe(before);
    expect(news()).toContain("Vibration study added from Static stress. Loads were not copied");
  });
});
