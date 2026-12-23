import { describe, expect, test } from "vitest";
import { newConnection } from "../connections";
import { faceSelectionForFace } from "../namedSelections";
import { createDocumentActions } from "./documentActions";
import { withPlainView } from "./navigation";
import { createSelectionActions } from "./selectionActions";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, sessionFor, staticResults } from "./testSupport";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { selectionPatchForFace } from "./studyEdit";
import { EMPTY_SELECTION, patchSlice, studyOf, withMessage } from "./workspaceState";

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

  test("with Ctrl or Cmd adds and removes faces in every section", async () => {
    const { store, selection, select, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front"]);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "model" }));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
    // Without a key the face is picked by itself.
    selection.pickFace(face("face-load-top"));
    expect(select.workingFaceIds(store.getState())).toEqual(["face-load-top"]);
  });

  test("opens its card, which acts on every picked face, and stays until something is added there or its face is gone", async () => {
    const { store, selection, selected, select, face, documents } = await workspace("model");
    const card = { at: [1, 2, 3] as [number, number, number], behind: ["face-base-bottom"] };
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card });
    expect(selected().card).toBe(card);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle", card });
    const again = { ...card, at: [3, 2, 1] as [number, number, number] };
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "keep", card: again });
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
    expect(selected().card).toBe(again);
    documents.renameStudy(activeStudyOf({ store }).id, "Other name");
    selection.createNamedSelection("Lid");
    documents.undo();
    expect(selected().card).toBe(again);
    documents.addLoad("pressure", 1, "selection-web-face", "Opposite normal");
    expect(selected()).toMatchObject({ primaryFaceId: "face-web-front", card: null });
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card });
    store.update((state) => patchSlice(state, "document", { displayModel: { ...state.document.displayModel!, faces: state.document.displayModel!.faces.slice(0, 2) } }));
    expect(selected().card).toBeNull();
  });

  test("again with Ctrl or Cmd lets go of it, and closes its card", async () => {
    const { selection, selected, face } = await workspace("model");
    const card = { at: [1, 2, 3] as [number, number, number], behind: [] };
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card });
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "toggle", card });
    expect(selected()).toMatchObject({ primaryFaceId: null, card: null });
  });

  test("with Ctrl or Cmd marks nothing while an editor is open, which moves an entry to one face", async () => {
    const { store, selection, selected, face } = await workspace("loads");
    const { loads, constraints } = activeStudyOf({ store });
    const toggle = () => selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "toggle" });
    selection.openEntry("load", loads[0]!.id);
    const before = selected();
    toggle();
    expect(selected()).toBe(before);
    expect(logOf({ store })[0]).toBe("Faces cannot be added to the selection while a load is edited. Click a face and choose Move L1 here, or close the form to select several.");
    selection.closeEntry();
    toggle();
    expect(selected().primaryFaceId).toBe("face-web-front");
    selection.openEntry("support", constraints[0]!.id);
    toggle();
    expect(selected().extraRefs).toEqual([]);
    expect(logOf({ store })[0]).toMatch(/while a support is edited/);
  });

  test("on the Loads step remembers where it was picked", async () => {
    const { selection, selected, face } = await workspace("loads");
    selection.pickFace(face("face-load-top"), [1, 2, 3]);
    expect(selected().loadPoint).toEqual([1, 2, 3]);
    selection.pickFace(face("face-load-top"));
    expect(selected().loadPoint).toEqual(face("face-load-top").center);
  });

  test("on another hole leaves the rest of the first behind while a bearing load is placed", async () => {
    const { store, selection, select, face } = await workspace("loads");
    const half = (x: number, side: 1 | -1, y = 0) => ({ surfaceType: "curved" as const, surfaceAxis: [0, 1, 0] as [number, number, number], surfaceRadius: 0.5, surfaceLength: 1, interiorSurface: true, center: [x + side / Math.PI, y, 0] as [number, number, number], normal: [-side * 2 / Math.PI, 0, 0] as [number, number, number] });
    const halves: Record<string, ReturnType<typeof half>> = { "face-web-front": half(0, 1), "face-load-top": half(0, -1), "face-base-left": half(5, 1), "face-base-bottom": half(0, 1, 12) };
    store.update((state) => patchSlice(state, "document", { displayModel: { ...state.document.displayModel!, faces: state.document.displayModel!.faces.map((item) => ({ ...item, ...halves[item.id] })) } }));
    const pickedAfterWholeHole = (loadType: "bearing_load" | "force", next: string) => {
      store.update((state) => patchSlice(state, "drafts", { loadType }));
      selection.pickFace(face("face-web-front"));
      if (select.workingFaceIds(store.getState()).length === 1) selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
      selection.pickFace(face(next));
      return select.workingFaceIds(store.getState());
    };
    expect(pickedAfterWholeHole("bearing_load", "face-base-left")).toEqual(["face-base-left"]);
    expect(pickedAfterWholeHole("bearing_load", "face-web-front")).toEqual(["face-web-front", "face-load-top"]);
    expect(pickedAfterWholeHole("force", "face-web-front")).toEqual(["face-web-front"]);
    // The load being edited counts, not the type the form for a new one was left at.
    const editing = (type: "bearing_load" | "force") => store.update((state) => patchSlice(state, "drafts", { loadEdit: { ...studyOf(state)!.loads[0]!, type } }));
    editing("bearing_load");
    expect(pickedAfterWholeHole("force", "face-web-front")).toEqual(["face-web-front", "face-load-top"]);
    editing("force");
    expect(pickedAfterWholeHole("bearing_load", "face-web-front")).toEqual(["face-web-front"]);
    store.update((state) => patchSlice(state, "drafts", { loadEdit: null }));
    // The next seat along the same axis is another hole, unless it was ticked first, for a pin through both.
    expect(pickedAfterWholeHole("bearing_load", "face-base-bottom")).toEqual(["face-base-bottom"]);
    selection.clearPicks();
    selection.toggleAdditionalRef(faceSelectionForFace(studyOf(store.getState())!, "face-base-bottom")!.id);
    selection.pickFace(face("face-web-front"));
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-base-bottom"]);
  });

  test("a face the model did not list yet is kept with it", async () => {
    const { store, selection, face } = await workspace();
    selection.pickFace({ ...face("face-load-top"), id: "face-new", label: "New" });
    expect(face("face-new").label).toBe("New");
    expect(store.getState().document.undo).toHaveLength(0);
  });
});

describe("clearing what is picked", () => {
  const payload = { id: "payload-1", label: "Part 1", center: [1, 2, 3] as [number, number, number] };

  test("lets go of every face, the place of the load and the object it carries", async () => {
    const { store, selection, selected, face } = await workspace("loads");
    selection.pickFace(face("face-web-front"), [1, 2, 3]);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    selection.clearPicks();
    expect(selected()).toEqual(EMPTY_SELECTION);
    expect(logOf({ store })[0]).toBe("Selection cleared.");
    store.update((state) => patchSlice(state, "drafts", { loadType: "gravity" }));
    selection.pickFace(face("face-load-top"), [1, 2, 3], payload);
    expect(selected().payloadObject).toEqual(payload);
    selection.clearPicks();
    expect(selected()).toEqual(EMPTY_SELECTION);
  });

  test("changes and says nothing when nothing is picked", async () => {
    const { store, selection } = await workspace();
    const before = store.getState();
    selection.clearPicks();
    expect(store.getState()).toBe(before);
  });

  test("leaves the faces of the open editor marked, and takes away the one picked beside them", async () => {
    const { store, selection, selected, face, select } = await workspace("loads");
    const [load] = activeStudyOf({ store }).loads;
    selection.openEntry("load", load!.id);
    const own = select.workingFaceIds(store.getState());
    expect(own).not.toEqual([]);
    selection.pickFace(face("face-web-front"));
    expect(selected().primaryFaceId).toBe("face-web-front");
    selection.clearPicks();
    expect(select.workingFaceIds(store.getState())).toEqual(own);
    expect(store.getState().navigation.openEntry).toEqual({ kind: "load", id: load!.id });
    expect(logOf({ store })[0]).toBe("Selection cleared.");
    store.update((state) => withMessage(state, "Something else."));
    selection.clearPicks();
    expect(logOf({ store })[0]).toBe("Something else.");
  });
});

describe("joining two bodies", () => {
  const twoBodies = [1, 2].map((number) => ({ id: `step-object-${number}`, label: `Body ${number}`, meshIndex: number - 1, faceIds: new Set<string>() }));

  async function assembly() {
    const base = await workspace("supports");
    base.store.update((state) => {
      const { displayModel } = state.document;
      const study = studyOf(state)!;
      const named = displayModel!.faces.map((face) => selectionPatchForFace(study, face).selection);
      const project = { ...state.document.project!, studies: [{ ...study, namedSelections: named }] };
      return patchSlice(patchSlice(patchSlice(state, "document", { project }), "viewer", { modelBodies: twoBodies }), "navigation", { activeStep: "connections" });
    });
    return { ...base, pair: () => base.store.getState().drafts.connectionPair, refOf: (id: string) => activeStudyOf(base).namedSelections.find((item) => item.geometryRefs[0]!.entityId === id)!.id };
  }

  test("two picks choose the two faces, and both are marked in the model", async () => {
    const { store, select, selection, face, pair, refOf } = await assembly();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"));
    expect(pair()).toEqual([refOf("face-web-front"), refOf("face-load-top")]);
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
  });

  test("a face that is held from its card meanwhile leaves the chosen side chosen and marked", async () => {
    const { store, select, selection, documents, face, pair, refOf } = await assembly();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } });
    documents.holdFaces([face("face-load-top")]);
    expect(pair()).toEqual([refOf("face-web-front"), null]);
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front"]);
  });

  test("both sides are free again once the picks are cleared", async () => {
    const { selection, selected, face, pair } = await assembly();
    selection.pickFace(face("face-web-front"));
    selection.clearPicks();
    expect(pair()).toEqual([null, null]);
    expect(selected()).toEqual(EMPTY_SELECTION);
  });

  test("adding the connection, or leaving, starts with no faces again", async () => {
    const { store, documents, selection, selected, face, pair, refOf } = await assembly();
    selection.setConnectionPair([refOf("face-web-front"), refOf("face-load-top")]);
    documents.setConnections([newConnection("tie", refOf("face-web-front"), refOf("face-load-top"))]);
    expect(pair()).toEqual([null, null]);
    expect(selected().primaryFaceId).toBeNull();
    selection.pickFace(face("face-web-front"));
    selection.goToStep("mesh");
    expect(pair()).toEqual([null, null]);
    expect(store.getState().navigation.activeStep).toBe("mesh");
  });

  test("a part that is no longer an assembly has no connections to show", async () => {
    const { store } = await assembly();
    store.update((state) => patchSlice(state, "viewer", { modelBodies: twoBodies.slice(1) }));
    expect(store.getState().navigation.activeStep).toBe("loads");
  });
});

describe("steps", () => {
  test("another step starts without a selection", async () => {
    const { selection, selected, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.goToStep("results");
    expect(selected().primaryFaceId).toBeNull();
  });

  test("every step shows the result, until the user looks at the part or its mesh instead", async () => {
    const { store, select, selection, documents } = await workspace();
    const { id } = activeStudyOf({ store });
    const shown = () => select.viewMode(store.getState());
    expect(shown()).toBe("model");
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: "a", currentSignature: "a", elapsedMs: 1 }) }));
    const inEverySection = (["model", "loads", "results"] as const).map((step) => [selection.goToStep(step), shown()]);
    expect(inEverySection).toEqual([[true, "results"], [true, "results"], [true, "results"]]);
    store.update((state) => withPlainView(state, "mesh"));
    selection.goToStep("supports");
    expect(shown()).toBe("mesh");
    documents.duplicateStudy(id);
    expect(shown()).toBe("model");
    documents.activateStudy(id);
    expect(shown()).toBe("mesh");
    store.update((state) => withPlainView(state, null));
    expect(shown()).toBe("results");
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
