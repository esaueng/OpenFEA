import { describe, expect, test, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createSelectionActions } from "./selectionActions";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace } from "./testSupport";

/** The workspace with the editor of its load open and another force typed in it. */
async function editing(value = 2500, problem: string | null = null) {
  const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: "loads" } }));
  const documents = createDocumentActions(runtime);
  const selection = createSelectionActions(runtime, documents);
  const load = activeStudyOf(runtime).loads[0]!;
  selection.openEntry("load", load.id);
  const showProblem = vi.fn();
  const study = activeStudyOf(runtime);
  runtime.edits.register({ commit: () => documents.updateLoad({ ...load, parameters: { ...load.parameters, value } }), problem, showProblem });
  return {
    ...runtime, documents, selection, showProblem, study, load,
    state: () => runtime.store.getState(),
    storedForce: () => runtime.store.getState().document.project!.studies.find(({ id }) => id === study.id)!.loads[0]!.parameters.value
  };
}

type Editing = Awaited<ReturnType<typeof editing>>;

const WAYS_OUT: Array<[string, (open: Editing) => void]> = [
  ["another section", ({ selection }) => void selection.goToStep("mesh")],
  ["the section the editor is in", ({ selection }) => void selection.goToStep("loads")],
  ["another entry", ({ selection, study }) => selection.openEntry("support", study.constraints[0]!.id)],
  ["a copy of the study", ({ documents, study }) => documents.duplicateStudy(study.id)],
  ["a study made from this one", ({ documents }) => documents.createStudyFromActive("modal_analysis")],
  ["an empty study", ({ documents }) => documents.createStudy("static_stress")]
];

describe("leaving an editor for", () => {
  test.each(WAYS_OUT)("%s stores the edit, as one undo step of its own", async (_name, leave) => {
    // Only Next, Run and saving did so. The others threw the edit away without a word.
    const open = await editing();
    leave(open);
    expect(open.storedForce()).toBe(2500);
    expect(open.state().document.undo.filter(({ label }) => label === "Edit load")).toHaveLength(1);
  });

  test.each(WAYS_OUT)("%s is refused while the edit cannot be used", async (_name, leave) => {
    const open = await editing(-1, "The force must be above zero.");
    const before = open.state();
    leave(open);
    expect(open.showProblem).toHaveBeenCalledOnce();
    expect(logOf(open)[0]).toBe("Correct the open edit first. The force must be above zero.");
    expect(open.state().document).toBe(before.document);
    expect(open.state().navigation).toBe(before.navigation);
  });

  test("a study that is there already stores it in the study it was made in", async () => {
    const open = await editing();
    open.documents.duplicateStudy(open.study.id);
    const copy = activeStudyOf(open);
    expect(copy.loads[0]!.parameters.value).toBe(2500);
    open.edits.register({ commit: () => open.documents.updateLoad({ ...copy.loads[0]!, parameters: { ...copy.loads[0]!.parameters, value: 90 } }) });
    open.documents.activateStudy(open.study.id);
    expect(open.storedForce()).toBe(2500);
    open.documents.activateStudy(copy.id);
    expect(activeStudyOf(open).loads[0]!.parameters.value).toBe(90);
  });
});

test("opening what is open already leaves the editor as it is", async () => {
  const open = await editing();
  const before = open.state();
  open.selection.openEntry("load", open.load.id);
  open.documents.activateStudy(open.study.id);
  expect(open.state()).toBe(before);
  expect(open.edits.any()).toBe(true);
});

test("an edit is stored once, though its form is still on screen", async () => {
  const { edits } = runtimeFor(await sampleWorkspace());
  const [commit, goOn] = [vi.fn(), vi.fn()];
  edits.register({ commit });
  expect([edits.commit(), edits.finishStep(goOn)]).toEqual([true, true]);
  expect(commit).toHaveBeenCalledOnce();
  expect(goOn).toHaveBeenCalledOnce();
});

test("a page that closes stores what can be used, and says nothing about the rest", async () => {
  const open = await editing();
  const refused = vi.fn();
  open.edits.register({ commit: refused, problem: "The size is not a number." });
  const log = logOf(open).length;
  open.edits.commitUsable();
  expect(open.storedForce()).toBe(2500);
  expect(refused).not.toHaveBeenCalled();
  expect(logOf(open)).toHaveLength(log + 1);
});

test("a button that stores the form by itself is refused for the same reason, and stores nothing else", async () => {
  const open = await editing();
  expect(open.edits.check()).toBe(true);
  open.edits.register({ commit: vi.fn(), problem: "Infill density: mm measures length." });
  expect(open.edits.check()).toBe(false);
  expect(logOf(open)[0]).toBe("Correct the open edit first. Infill density: mm measures length.");
  expect(open.storedForce()).toBe(open.load.parameters.value);
});

test("a form that goes on with the picked faces leaves nothing behind, unless more than its face was chosen", async () => {
  const { edits, store } = runtimeFor(await sampleWorkspace());
  const adds = { noun: "support", button: "Add support" };
  const goOn = vi.fn();
  const leave = edits.register({ adds, onlyPlaced: true });
  const told = () => logOf({ store }).filter((message) => message.startsWith("The new support was not added.")).length;
  edits.finishStep(goOn, { usesPick: true });
  expect(told()).toBe(0);
  edits.finishStep(goOn);
  expect(told()).toBe(1);
  leave();
  edits.register({ adds });
  edits.finishStep(goOn, { usesPick: true });
  expect(told()).toBe(2);
  expect(goOn).toHaveBeenCalledTimes(3);
});
