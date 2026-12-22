import { describe, expect, test } from "vitest";
import { createDocumentActions } from "./documentActions";
import { createSelectionActions } from "./selectionActions";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, sessionFor, staticResults } from "./testSupport";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { patchSlice, studyOf } from "./workspaceState";

async function workspace(step: "model" | "supports" | "loads" = "supports") {
  const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: step } }));
  const documents = createDocumentActions(runtime);
  const face = (id: string) => runtime.store.getState().document.displayModel!.faces.find((item) => item.id === id)!;
  return { ...runtime, documents, face, selection: createSelectionActions(runtime, documents), selected: () => runtime.store.getState().selection };
}

describe("picking a face", () => {
  test("only selects it; nothing is added until the panel's button is pressed", async () => {
    const { store, selection, selected, face } = await workspace();
    const before = store.getState().document;
    selection.pickFace(face("face-web-front"));
    expect(selected().primaryFaceId).toBe("face-web-front");
    expect(store.getState().document).toBe(before);
    expect(logOf({ store })[0]).toBe(`${face("face-web-front").label} selected.`);
  });

  test("with Ctrl or Cmd adds and removes faces while placing supports or loads", async () => {
    const { store, selection, selected, select, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front"]);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "model" }));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(selected()).toMatchObject({ primaryFaceId: "face-load-top", extraRefs: [] });
  });

  test("on the Loads step remembers where it was picked", async () => {
    const { selection, selected, face } = await workspace("loads");
    selection.pickFace(face("face-load-top"), [1, 2, 3]);
    expect(selected().loadPoint).toEqual([1, 2, 3]);
    selection.pickFace(face("face-load-top"));
    expect(selected().loadPoint).toEqual(face("face-load-top").center);
  });

  test("a face the model did not list yet is kept with it", async () => {
    const { store, selection, face } = await workspace();
    selection.pickFace({ ...face("face-load-top"), id: "face-new", label: "New" });
    expect(face("face-new").label).toBe("New");
    expect(store.getState().document.undo).toHaveLength(0);
  });
});

describe("steps", () => {
  test("another step starts without a selection and shows its own view", async () => {
    const { store, selection, selected, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.goToStep("results");
    expect(selected().primaryFaceId).toBeNull();
    expect(store.getState().viewer.viewMode).toBe("results");
    selection.goToStep("loads");
    expect(store.getState().viewer.viewMode).toBe("model");
    store.update((state) => patchSlice(state, "viewer", { viewMode: "mesh" }));
    selection.goToStep("supports");
    expect(store.getState().viewer.viewMode).toBe("mesh");
  });
});

describe("named selections", () => {
  test("are saved from the working selection, reused by the next support, and protected while in use", async () => {
    const { store, selection, documents, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(selection.createNamedSelection("Mount")).toBeNull();
    const id = store.getState().selection.namedSelectionId!;
    documents.addSupport("selection-web-face");
    expect(activeStudyOf({ store }).constraints.at(-1)?.selectionRef).toBe(id);
    expect(selection.deleteNamedSelection(id)).toMatch(/Mount|support/i);
    expect(selection.renameNamedSelection(id, "Bolt holes")).toBeNull();
    expect(activeStudyOf({ store }).namedSelections.find((item) => item.id === id)?.name).toBe("Bolt holes");
    expect(selection.createNamedSelection("bolt holes")).toBeTruthy();
  });

  test("saving one does not outdate results", async () => {
    const { store, selection, face } = await workspace();
    store.update((state) => {
      const signature = runInputsSignature(state.document.project!, studyOf(state)!, state.document.displayModel);
      return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "r", bundle: staticResults("r"), inputsSignature: signature, currentSignature: signature, elapsedMs: null }) };
    });
    selection.pickFace(face("face-web-front"));
    selection.createNamedSelection("Mount");
    expect(sessionFor({ store })?.outdatedBy).toBeNull();
  });
});
