import { afterEach, describe, expect, test, vi } from "vitest";
import { newConnection } from "../connections";
import { ONE_COLUMN_QUERY, PHONE_QUERY } from "../hooks/useMediaQuery";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import { withPlainView } from "./navigation";
import { createSelectionActions } from "./selectionActions";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, sessionFor, staticResults } from "./testSupport";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { selectionPatchForFace } from "./studyEdit";
import { EMPTY_SELECTION, patchSlice, studyOf, withMessage, type WorkspaceState } from "./workspaceState";

async function workspace(step: "model" | "supports" | "loads" = "supports") {
  const runtime = runtimeFor(await sampleWorkspace("static_stress", { navigation: { activeStep: step } }));
  const documents = createDocumentActions(runtime);
  const face = (id: string) => runtime.store.getState().document.displayModel!.faces.find((item) => item.id === id)!;
  const entries = createEntryActions(runtime, documents);
  return { ...runtime, documents, entries, face, selection: createSelectionActions(runtime, documents, entries), selected: () => runtime.store.getState().selection };
}

afterEach(() => void vi.unstubAllGlobals());
const onPhone = () => vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === ONE_COLUMN_QUERY || query === PHONE_QUERY }) });

describe("picking a face", () => {
  test("only selects it; nothing is added until a type is chosen", async () => {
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
    const { store, selection, selected, select, face, documents, entries } = await workspace("model");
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
    entries.add("pressure");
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

  test("with Ctrl or Cmd adds it to the open entry and takes it off again, one undo step each", async () => {
    const { store, selection, select, documents, face } = await workspace("loads");
    const [load] = activeStudyOf({ store }).loads;
    const toggle = () => selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "toggle" });
    const steps = () => store.getState().document.undo.length;
    selection.openEntry("load", load!.id);
    toggle();
    expect(activeStudyOf({ store }).loads[0]!.selectionRefs).toEqual(["selection-web-face"]);
    // What the form is about is what is marked.
    expect(select.workingFaceIds(store.getState())).toEqual(["face-load-top", "face-web-front"]);
    expect([steps(), logOf({ store })[0]]).toEqual([1, `${face("face-web-front").label} added to L1.`]);
    toggle();
    expect(activeStudyOf({ store }).loads[0]).toEqual(load);
    expect([steps(), logOf({ store })[0]]).toEqual([2, `${face("face-web-front").label} taken off L1.`]);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect([steps(), logOf({ store })[0]]).toEqual([2, "L1 needs at least one face. Remove L1, or click another face to move it there."]);
    documents.undo();
    expect(select.workingFaceIds(store.getState())).toEqual(["face-load-top", "face-web-front"]);
  });

  test("while faces are added every pick adds one or takes it away, also with an entry open, until its card is asked for", async () => {
    const { store, selection, selected, select, face } = await workspace("loads");
    const before = activeStudyOf({ store }).loads;
    selection.openEntry("load", before[0]!.id);
    const at = (x: number) => ({ at: [x, 0, 0] as [number, number, number], behind: ["face-base-bottom"] });
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card: at(1) });
    selection.collectFaces(true);
    selection.pickFace(face("face-upright-left"), undefined, undefined, { intent: "replace", card: at(2) });
    selection.pickFace(face("face-base-end"), undefined, undefined, { intent: "toggle", card: at(3) });
    selection.pickFace(face("face-upright-left"), undefined, undefined, { intent: "keep", card: at(4) });
    // The arrow keys walk on to the next face.
    selection.closeCard();
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-base-end"]);
    expect(selected().card).toEqual({ at: [4, 0, 0], behind: [], adding: true });
    expect(activeStudyOf({ store }).loads).toBe(before);
    selection.collectFaces(false);
    expect(selected().card).toEqual({ at: [4, 0, 0], behind: [], adding: false });
    expect(select.workingFaceIds(store.getState())).toHaveLength(2);
    selection.closeCard();
    expect(selected().card).toBeNull();
    expect(store.getState().document.undo).toHaveLength(0);
  });

  test("the adding of faces ends with Escape, with the last face, and with another section", async () => {
    const { store, selection, selected, face } = await workspace();
    const start = () => {
      selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } });
      selection.collectFaces(true);
      expect(selected().card?.adding).toBe(true);
    };
    start();
    selection.escape();
    expect(selected()).toEqual(EMPTY_SELECTION);
    start();
    selection.pickFace(face("face-web-front"));
    expect(selected()).toMatchObject({ primaryFaceId: null, card: null });
    start();
    selection.goToStep("material");
    expect(selected().card).toBeNull();
    expect(store.getState().navigation.activeStep).toBe("material");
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

describe("clearing what is picked", () => {
  const payload = { id: "payload-1", label: "Part 1", center: [1, 2, 3] as [number, number, number] };

  test("lets go of every face, the place of the load and the object it carries", async () => {
    const { store, selection, selected, face } = await workspace("loads");
    selection.pickFace(face("face-web-front"), [1, 2, 3]);
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    selection.clearPicks();
    expect(selected()).toEqual(EMPTY_SELECTION);
    expect(logOf({ store })[0]).toBe("Selection cleared.");
    store.update((state) => patchSlice(state, "drafts", { nextType: "gravity" }));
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
      return patchSlice(patchSlice(patchSlice(patchSlice(state, "document", { project }), "viewer", { modelBodies: twoBodies }), "navigation", { activeStep: "connections" }), "settings", { showsForm: true });
    });
    return { ...base, pair: () => base.store.getState().drafts.connectionPair, refOf: (id: string) => activeStudyOf(base).namedSelections.find((item) => item.geometryRefs[0]!.entityId === id)!.id };
  }

  test("the second pick connects the two faces with the chosen type, as one undo step, and starts anew", async () => {
    const { store, documents, select, selection, face, pair, refOf } = await assembly();
    store.update((state) => patchSlice(state, "drafts", { connectionType: "contact" }));
    selection.pickFace(face("face-web-front"));
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front"]);
    selection.pickFace(face("face-load-top"));
    expect(activeStudyOf({ store }).contacts).toEqual([expect.objectContaining({ type: "contact", source: refOf("face-web-front"), target: refOf("face-load-top") })]);
    expect(pair()).toEqual([null, null]);
    documents.undo();
    expect(activeStudyOf({ store }).contacts).toEqual([]);
  });

  test.each<[string, Partial<WorkspaceState["sheet"]>]>([
    ["a table", { tab: "runs" }],
    ["the folded sheet", { isFolded: true }]
  ])("a pick only brings the form back from under %s of a phone, and the next one chooses a side", async (_name, sheet) => {
    onPhone();
    const { store, select, selection, edits, face, pair, refOf } = await assembly();
    selection.pickFace(face("face-load-top"));
    store.update((state) => patchSlice(state, "sheet", sheet));
    expect(select.shownStep(store.getState())).toBeNull();
    if (sheet.tab) edits.register({ inSheet: true, problem: "Type a force, such as 1.5 kN." });
    selection.pickFace(face("face-web-front"));
    expect(select.shownStep(store.getState())).toBe("connections");
    expect(pair()).toEqual([refOf("face-load-top"), null]);
    expect(activeStudyOf({ store }).contacts).toEqual([]);
    expect(store.getState().messages.status).toMatch(/Click the two faces to connect\.$/);
    selection.pickFace(face("face-web-front"));
    expect(activeStudyOf({ store }).contacts).toHaveLength(1);
    expect(logOf({ store }).some((message) => message.startsWith("What you typed was not taken."))).toBe(Boolean(sheet.tab));
  });

  test("a pair that is connected already, or lies on one body, stays chosen and marked", async () => {
    const { store, select, selection, face, pair, refOf } = await assembly();
    const connect = () => { selection.pickFace(face("face-web-front")); selection.pickFace(face("face-load-top")); };
    connect();
    connect();
    expect(activeStudyOf({ store }).contacts).toHaveLength(1);
    expect(pair()).toEqual([refOf("face-web-front"), refOf("face-load-top")]);
    expect(select.workingFaceIds(store.getState())).toEqual(["face-web-front", "face-load-top"]);
  });

  test("a face that is held from its card meanwhile opens the form of its support, and the pair ends with its section", async () => {
    const { store, select, selection, entries, face, pair, refOf } = await assembly();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } });
    entries.add("fixed");
    expect(activeStudyOf({ store }).constraints.at(-1)).toMatchObject({ selectionRef: refOf("face-load-top") });
    expect(activeStudyOf({ store }).contacts).toEqual([]);
    expect(pair()).toEqual([null, null]);
    expect(select.workingFaceIds(store.getState())).toEqual(["face-load-top"]);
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
    const inEverySection = (["model", "loads", "results"] as const).map((step) => (selection.goToStep(step), shown()));
    expect(inEverySection).toEqual(["results", "results", "results"]);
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
    const { store, selection, entries, face } = await workspace();
    selection.pickFace(face("face-web-front"));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "toggle" });
    expect(selection.createNamedSelection("Mount")).toBeNull();
    const id = store.getState().selection.namedSelectionId!;
    entries.add("fixed");
    expect(activeStudyOf({ store }).constraints.at(-1)?.selectionRef).toBe(id);
    selection.deleteNamedSelection(id);
    expect(activeStudyOf({ store }).namedSelections.some((item) => item.id === id)).toBe(true);
    expect(logOf({ store })[0]).toMatch(/Mount.*FS 2/);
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
