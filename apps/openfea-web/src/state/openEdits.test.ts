import { describe, expect, test, vi } from "vitest";
import { ONE_COLUMN_QUERY, PHONE_QUERY } from "../hooks/useMediaQuery";
import { selectionFaceIds } from "../namedSelections";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import type { EntryRef } from "./entryCommands";
import { createSelectionActions } from "./selectionActions";
import { activeStudyOf, fakeSolver, logOf, runtimeFor, sampleWorkspace } from "./testSupport";
import { createWorkspace } from "./workspace";
import { patchSlice } from "./workspaceState";

/** The workspace with the form of its load open and another force typed in it. */
async function editing(value = 2500, problem: string | null = null) {
  const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
  const documents = createDocumentActions(runtime);
  const entries = createEntryActions(runtime, documents);
  const selection = createSelectionActions(runtime, documents, entries);
  const study = activeStudyOf(runtime);
  const load: EntryRef = { kind: "load", id: study.loads[0]!.id };
  selection.openEntry("load", load.id);
  const type = (typed: number, why: string | null = null) => runtime.edits.register({ commit: () => void entries.setQuantity(load, "value", typed), problem: why });
  type(value, problem);
  return {
    ...runtime, documents, selection, entries, study, load, type,
    state: () => runtime.store.getState(),
    storedForce: () => runtime.store.getState().document.project!.studies.find(({ id }) => id === study.id)!.loads[0]!.parameters.value
  };
}

type Editing = Awaited<ReturnType<typeof editing>>;

const WAYS_OUT: Array<[string, (open: Editing) => void]> = [
  ["another section", ({ selection }) => void selection.goToStep("mesh")],
  ["the section the form is in", ({ selection }) => void selection.goToStep("loads")],
  ["another entry", ({ selection, study }) => selection.openEntry("support", study.constraints[0]!.id)],
  ["the list, with Escape", ({ entries, load }) => entries.escape(load)],
  ["a new load", ({ entries }) => entries.add("pressure")],
  ["a copy of the study", ({ documents, study }) => documents.duplicateStudy(study.id)],
  ["a study made from this one", ({ documents }) => documents.createStudyFromActive("modal_analysis")],
  ["an empty study", ({ documents }) => documents.createStudy("static_stress")]
];

describe("leaving a form for", () => {
  test.each(WAYS_OUT)("%s stores what is typed, as one undo step of its own", async (_name, leave) => {
    // Only Next, Run and saving did so. The others threw the edit away without a word.
    const open = await editing();
    leave(open);
    expect(open.storedForce()).toBe(2500);
    expect(open.state().document.undo.filter(({ label }) => label === "Edit load")).toHaveLength(1);
  });

  test.each(WAYS_OUT)("%s goes on with a text that cannot be used, and says once that it was not taken", async (_name, leave) => {
    const open = await editing(-1, "Type a force, such as 1.5 kN.");
    const before = open.state();
    leave(open);
    expect(open.storedForce()).toBe(open.study.loads[0]!.parameters.value);
    expect(open.state().document !== before.document || open.state().navigation !== before.navigation).toBe(true);
    expect(logOf(open).filter((message) => message.startsWith("What you typed was not taken. Type a force, such as 1.5 kN."))).toHaveLength(1);
    expect(open.state().messages.status).toMatch(/^What you typed was not taken\. Type a force, such as 1\.5 kN\./);
    expect(open.edits.any()).toBe(false);
  });

  test("a study that is there already stores it in the study it was made in", async () => {
    const open = await editing();
    open.documents.duplicateStudy(open.study.id);
    const copy = activeStudyOf(open);
    expect(copy.loads[0]!.parameters.value).toBe(2500);
    open.edits.register({ commit: () => void open.entries.setQuantity({ kind: "load", id: copy.loads[0]!.id }, "value", 90) });
    open.documents.activateStudy(open.study.id);
    expect(open.storedForce()).toBe(2500);
    open.documents.activateStudy(copy.id);
    expect(activeStudyOf(open).loads[0]!.parameters.value).toBe(90);
  });
});

test("opening what is open already leaves the form as it is", async () => {
  const open = await editing();
  const before = open.state();
  open.selection.openEntry("load", open.load.id);
  open.documents.activateStudy(open.study.id);
  expect(open.state()).toBe(before);
  expect(open.edits.any()).toBe(true);
});

test("a text is stored once, though its field is still on screen", async () => {
  const { edits } = runtimeFor(await sampleWorkspace());
  const [commit, goOn] = [vi.fn(), vi.fn()];
  edits.register({ commit });
  expect(edits.commit()).toBe(true);
  edits.leave(goOn);
  expect(commit).toHaveBeenCalledOnce();
  expect(goOn).toHaveBeenCalledOnce();
});

test("a way that turns out to be closed leaves the text in its field, so no run starts without it", async () => {
  const open = await editing(-1, "Type a force, such as 1.5 kN.");
  open.edits.leave(() => false);
  expect(open.edits.any()).toBe(true);
  expect(logOf(open).some((message) => message.startsWith("What you typed was not taken."))).toBe(false);
  // From the card of a face that is held already, so the form of the load stays open.
  const { faces } = open.state().document.displayModel!;
  const held = selectionFaceIds(open.study, open.study.constraints[0]!.selectionRef).find((id) => faces.some((face) => face.id === id))!;
  open.store.update((state) => patchSlice(state, "selection", { primaryFaceId: held, card: { at: [0, 0, 0], behind: [] } }));
  open.entries.add("fixed");
  expect(open.state().navigation.openEntry).toEqual(open.load);
  expect(open.edits.commit()).toBe(false);
});

test("a page that closes stores what can be used, and says nothing about the rest", async () => {
  const open = await editing();
  const refused = vi.fn();
  open.edits.register({ commit: refused, problem: "The size is not a number." });
  const log = logOf(open).length;
  open.edits.storeUsable();
  expect(open.storedForce()).toBe(2500);
  expect(refused).not.toHaveBeenCalled();
  expect(logOf(open)).toHaveLength(log + 1);
});

test("what would go on with other numbers than are on screen waits, puts the user at the field and says why", async () => {
  const open = await editing();
  const showProblem = vi.fn();
  open.edits.register({ commit: vi.fn(), problem: "mm measures length.", showProblem });
  expect(open.edits.commit()).toBe(false);
  expect(showProblem).toHaveBeenCalledOnce();
  expect(logOf(open)[0]).toBe("Correct what is typed first. mm measures length.");
  // The one that can be used is stored all the same.
  expect(open.storedForce()).toBe(2500);
});

describe("a field in the sheet under the part", () => {
  const problem = "Distance: Type a distance of 0 or more.";

  test("keeps its text for another section or entry, but not for another study", async () => {
    const open = await editing();
    open.edits.register({ commit: vi.fn(), problem, inSheet: true });
    open.selection.goToStep("mesh");
    open.selection.openEntry("support", open.study.constraints[0]!.id);
    expect(open.edits.any()).toBe(true);
    expect(logOf(open).some((message) => message.startsWith("What you typed was not taken."))).toBe(false);
    open.documents.duplicateStudy(open.study.id);
    expect(open.edits.any()).toBe(false);
    expect(logOf(open)).toContain(`What you typed was not taken. ${problem}`);
  });

  test("goes with the sheet, and the form in the panel keeps its own", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    workspace.openSheet("mesh_check");
    const [inPanel, inSheet] = [vi.fn(), vi.fn()];
    workspace.edits.register({ commit: inPanel, problem: "Force: mm measures length." });
    workspace.edits.register({ commit: inSheet, problem, inSheet: true });
    workspace.openSheet("runs");
    expect(workspace.store.getState().sheet.tab).toBe("runs");
    expect(workspace.store.getState().messages.status).toBe(`What you typed was not taken. ${problem}`);
    expect(workspace.edits.commit()).toBe(false);
    expect(workspace.store.getState().messages.status).toBe("Correct what is typed first. Force: mm measures length.");
  });

  test("keeps a finished run from opening Results only where they take the place of the sheet", async () => {
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "mesh" } });
    for (const isOneColumn of [false, true]) {
      vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: isOneColumn && query === ONE_COLUMN_QUERY }) });
      const solver = fakeSolver();
      const { store, runs, edits } = createWorkspace({ services: solver.services });
      store.update(() => ready);
      await runs.start();
      edits.register({ inSheet: true });
      await solver.emit({ type: "complete" });
      expect(store.getState().navigation.activeStep).toBe(isOneColumn ? "mesh" : "results");
    }
    vi.unstubAllGlobals();
  });

  test("closes for a field of the panel that holds a run back, where the sheet stands in its place", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    let isOneColumn = false;
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: isOneColumn && query === ONE_COLUMN_QUERY }) });
    workspace.openSheet("mesh_check");
    const off = workspace.edits.register({ commit: vi.fn(), problem: "Force: mm measures length." });
    expect(workspace.edits.commit()).toBe(false);
    expect(workspace.store.getState().sheet.tab).toBe("mesh_check");
    isOneColumn = true;
    expect(workspace.edits.commit()).toBe(false);
    expect(workspace.store.getState().sheet.tab).toBeNull();
    off();
    workspace.openSheet("mesh_check");
    workspace.edits.register({ commit: vi.fn(), problem, inSheet: true });
    expect(workspace.edits.commit()).toBe(false);
    expect(workspace.store.getState().sheet.tab).toBe("mesh_check");
    vi.unstubAllGlobals();
  });

  test("unfolds on a phone for a field of its own that holds a run back, before one of the form behind it", async () => {
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === ONE_COLUMN_QUERY || query === PHONE_QUERY }) });
    const workspace = createWorkspace({ services: fakeSolver().services });
    const [inForm, inSheet] = [vi.fn(), vi.fn()];
    workspace.openSheet("mesh_check");
    workspace.edits.register({ problem: "Force: mm measures length.", showProblem: inForm });
    workspace.edits.register({ problem, inSheet: true, showProblem: inSheet });
    workspace.foldSheet(true);
    expect(workspace.edits.commit()).toBe(false);
    expect(workspace.store.getState().sheet).toMatchObject({ tab: "mesh_check", isFolded: false });
    expect([inForm.mock.calls.length, inSheet.mock.calls.length]).toEqual([0, 1]);
    vi.unstubAllGlobals();
  });

  test.each<[string, (open: Editing) => void]>([
    ["a new support, which has a form", ({ entries, selection, state }) => {
      selection.pickFace(state().document.displayModel!.faces.find(({ id }) => id === "face-web-front")!);
      entries.add("prescribed_displacement");
    }],
    ["an entry at its number", ({ entries, study }) => entries.open({ kind: "load", id: study.loads[0]!.id }, "form")]
  ])("closes on a phone for %s, and says what was not taken there", async (_name, bring) => {
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === ONE_COLUMN_QUERY || query === PHONE_QUERY }) });
    const open = await editing();
    open.selection.goToStep("mesh");
    open.store.update((state) => patchSlice(state, "sheet", { tab: "loads_and_cases" }));
    open.edits.register({ commit: vi.fn(), problem, inSheet: true });
    bring(open);
    expect(open.state().sheet.tab).toBeNull();
    expect(open.edits.any()).toBe(false);
    expect(logOf(open).filter((message) => message.startsWith(`What you typed was not taken. ${problem}`))).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

describe("one click that answers what the strip asks", () => {
  const CLICKS: Array<[string, (open: Editing, source: string) => void]> = [
    ["Hold it there too", ({ documents }) => documents.holdThePart()],
    ["a usual material", ({ documents }) => documents.giveMaterial("mat-steel")],
    ["the material of another study", ({ documents }, source) => documents.takeMaterial(source)],
    ["the supports and loads of another study", ({ documents }, source) => documents.takeOver(source)]
  ];
  /** Free along X, without a material, and beside a study that has all of it. */
  async function lacking(...typed: Parameters<typeof editing>) {
    const open = await editing(...typed);
    const source = structuredClone(open.study);
    open.store.update((state) => ({
      ...patchSlice(state, "setup", { findings: { isHeld: false, conflict: null, totalForce: null, movement: { isRefused: true, title: "", detail: "", short: "", step: "supports", bodies: [], hold: { constraints: open.study.constraints, does: "FS 1 also holds X" } } } }),
      document: { ...state.document, project: { ...state.document.project!, studies: [{ ...open.study, materialAssignments: [], constraints: [{ ...open.study.constraints[0]!, parameters: { components: ["y", "z"] } }] } as never, { ...source, id: "source" }] } }
    }));
    return open;
  }

  test.each(CLICKS)("%s waits for a text that cannot be used", async (_name, click) => {
    const open = await lacking(-1, "Type a force, such as 1.5 kN.");
    const before = open.state().document;
    click(open, "source");
    expect(open.state().document).toBe(before);
    expect(logOf(open)[0]).toBe("Correct what is typed first. Type a force, such as 1.5 kN.");
  });

  test.each(CLICKS)("%s stores what is typed first, and is one undo step after it", async (_name, click) => {
    const open = await lacking();
    click(open, "source");
    const { undo } = open.state().document;
    expect(undo).toHaveLength(2);
    expect(undo[0]!.label).toBe("Edit load");
    expect(undo[1]!.project.studies[0]!.loads[0]!.parameters.value).toBe(2500);
  });
});
