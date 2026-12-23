import { describe, expect, test, vi } from "vitest";
import { selectionRefsFor } from "@openfea/study-core";
import type { SampleAnalysisType } from "../lib/api";
import { selectionFaceIds } from "../namedSelections";
import { faceCardContent, runFaceKey } from "./faceActions";
import type { PickIntent } from "../components/viewer/selection";
import type { StepId } from "./steps";
import { activeStudyOf, logOf, sampleWorkspace } from "./testSupport";
import { createWorkspace } from "./workspace";
import { patchSlice } from "./workspaceState";

const at: [number, number, number] = [0, 0, 0];

/** The bracket with faces picked one after the other in a section, and their card open. */
async function picked(faceIds: string[], { step = "supports", type = "static_stress" }: { step?: StepId; type?: SampleAnalysisType } = {}) {
  const workspace = createWorkspace();
  const { store, selection } = workspace;
  const sample = await sampleWorkspace(type, { navigation: { activeStep: step } });
  store.update(() => sample);
  const pick = (id: string, { intent = "replace", probe }: { intent?: PickIntent; probe?: Parameters<typeof workspace.viewer.addProbe>[0] } = {}) => selection.pickFace(store.getState().document.displayModel!.faces.find((face) => face.id === id)!, undefined, undefined, { intent, card: { at, behind: [], probe } });
  faceIds.forEach((id) => pick(id, { intent: "toggle" }));
  const card = () => faceCardContent(workspace, store.getState())!;
  return { ...workspace, pick, card, state: store.getState, study: () => activeStudyOf(workspace), press: (key: string) => runFaceKey(workspace, key) };
}

const labels = (items: ReadonlyArray<{ label: string }>) => items.map(({ label }) => label);

describe("the card of a face", () => {
  test("offers what the analysis allows, the usual ones first", async () => {
    const structural = (await picked(["face-web-front"])).card();
    expect(structural.actions.map(({ label, key }) => [label, key])).toEqual([["Hold", "S"], ["Force", "F"], ["Pressure", "P"]]);
    expect(labels(structural.others)).toEqual(["Displacement", "Symmetry", "Elastic", "Surface traction", "Remote force", "Payload mass", "Bolt preload"]);

    const thermal = (await picked(["face-web-front"], { type: "steady_state_thermal" })).card();
    expect(labels(thermal.actions)).toEqual(["Temperature", "Convection", "Heat flux"]);
    // A modal study has no loads.
    expect(labels((await picked(["face-web-front"], { type: "modal_analysis" })).card().actions)).toEqual(["Hold"]);
  });

  test("offers a bearing load on a hole only, and a finer mesh on a face of a STEP part", async () => {
    const { store, card, pick } = await picked([]);
    store.update((state) => patchSlice(state, "document", {
      displayModel: { ...state.document.displayModel!, faces: [{ id: "step-face-1", label: "Hole wall", color: "#ffffff", center: [0, 0, 0], normal: [0, 0, 0], stressValue: 0, surfaceType: "cylindrical", surfaceRadius: 4, surfaceAxis: [0, 0, 1], interiorSurface: true }] }
    }));
    pick("step-face-1");
    expect(labels(card().others)).toEqual(expect.arrayContaining(["Bearing load", "Finer mesh here"]));
  });

  test.each([["supports", "Hold"], ["loads", "Force"], ["material", undefined]] as const)("fills the usual action of %s, which Enter does", async (step, label) => {
    expect((await picked(["face-web-front"], { step })).card().main?.label).toBe(label);
  });

  test("answers what the strip asks, in a section that has no use of its own for a face", async () => {
    const { card, study, documents } = await picked(["face-web-front"], { step: "material" });
    documents.removeLoad(study().loads[0]!.id);
    expect(card().main?.label).toBe("Force");
    documents.removeSupport(study().constraints[0]!.id);
    expect(card().main?.label).toBe("Hold");
  });

  test("in Results reads the value at the click", async () => {
    const { pick, card, state } = await picked([], { step: "results" });
    pick("face-web-front", { probe: { kind: "surface", surfaceMeshRef: "surface", nodes: [0, 1, 2], weights: [1, 0, 0] } as never });
    expect(card().main?.label).toBe("Read the value here");
    card().main!.run();
    expect(state().viewer.probes).toHaveLength(1);
    expect(state().selection).toMatchObject({ primaryFaceId: null, card: null });
  });
});

describe("Hold", () => {
  test("fixes every picked face at once, as one undo step, and uses up the picks", async () => {
    const { card, study, state, documents } = await picked(["face-web-front", "face-load-top"], { step: "material" });
    const [before, undoSteps] = [study().constraints.length, state().document.undo.length];
    card().actions[0]!.run();
    expect(study().constraints).toHaveLength(before + 1);
    const support = study().constraints.at(-1)!;
    expect(support.type).toBe("fixed");
    expect(selectionRefsFor(support).flatMap((ref) => selectionFaceIds(study(), ref))).toEqual(["face-web-front", "face-load-top"]);
    expect(state().document.undo).toHaveLength(undoSteps + 1);
    expect(state().selection).toMatchObject({ primaryFaceId: null, extraRefs: [], card: null });
    expect(state().navigation.activeStep).toBe("material");
    documents.undo();
    expect(study().constraints).toHaveLength(before);
  });

  test("on a held face adds nothing and says what holds it", async () => {
    const { store, press, study, card } = await picked(["face-base-left"]);
    const before = study().constraints;
    expect(card().actions[0]!.unavailable).toBe("FS 1 already acts here. Click it to change it.");
    expect(press("s")).toBe(true);
    expect(study().constraints).toBe(before);
    expect(logOf({ store })[0]).toBe("FS 1 already acts here. Click it to change it.");
  });
});

describe("the other actions", () => {
  test("open their form on the picked faces, with a new load of that type", async () => {
    const { press, state, card } = await picked(["face-web-front", "face-base-bottom"]);
    expect(press("p")).toBe(true);
    expect(state().navigation).toMatchObject({ activeStep: "loads", openEntry: null });
    expect(state().drafts).toMatchObject({ askedForm: "pressure", loadType: "pressure" });
    expect(labels(card().faces)).toHaveLength(2);
    expect(state().selection.card).toBeNull();
  });

  test("keep what was typed for a load of the same type", async () => {
    const { viewer, press, state } = await picked(["face-web-front"], { step: "loads" });
    viewer.setDraft({ loadValue: 1234 });
    press("f");
    expect(state().drafts).toMatchObject({ askedForm: "force", loadValue: 1234 });
  });

  test("a payload is carried by the object that was clicked", async () => {
    const { selection, card, state } = await picked([]);
    const payloadObject = { id: "body-1", label: "Body 1", center: [1, 2, 3] as [number, number, number] };
    selection.pickFace(state().document.displayModel!.faces[0]!, undefined, undefined, { intent: "replace", card: { at, behind: [], payloadObject } });
    card().others.find(({ label }) => label === "Payload mass")!.run();
    expect(state().selection).toMatchObject({ payloadObject, loadPoint: [1, 2, 3] });
  });

  test("a key does nothing to the faces chosen for a connection, but to a face with its card open", async () => {
    const { store, selection, state, study, press, pick } = await picked([]);
    store.update((current) => patchSlice(patchSlice(current, "viewer", { modelBodies: [1, 2].map((number) => ({ id: `body-${number}`, label: `Body ${number}`, meshIndex: number - 1, faceIds: new Set<string>() })) }), "navigation", { activeStep: "connections" }));
    const before = study().constraints.length;
    selection.pickFace(state().document.displayModel!.faces.find(({ id }) => id === "face-load-top")!);
    expect(state().selection.primaryFaceId).toBe("face-load-top");
    expect(press("s")).toBe(false);
    pick("face-web-front");
    expect(press("s")).toBe(true);
    expect(study().constraints).toHaveLength(before + 1);
  });

  test("a key does nothing without a picked face, or to the faces of the entry that is open", async () => {
    expect((await picked([])).press("s")).toBe(false);
    const { selection, press, study } = await picked([]);
    selection.openEntry("support", study().constraints[0]!.id);
    expect(press("s")).toBe(false);
    expect(press("x")).toBe(false);
  });
});

describe("what is on the face already", () => {
  test("is listed as the outline shows it", async () => {
    expect((await picked(["face-load-top"])).card().entries).toEqual([expect.objectContaining({ kind: "load", label: "L1", detail: expect.stringContaining("N") })]);
    expect((await picked(["face-web-front"])).card().entries).toEqual([]);
  });

  test("a name given to exactly these faces is the name of the card", async () => {
    const { selection, card, pick } = await picked(["face-web-front", "face-load-top"]);
    selection.createNamedSelection("Lid");
    expect(card().named?.name).toBe("Lid");
    pick("face-load-top");
    expect(card().named?.name).not.toBe("Lid");
  });
});

describe("while an entry is open", () => {
  test("moving it here comes first, and is what Enter does", async () => {
    const { selection, pick, card, edits, state, study } = await picked([], { step: "loads" });
    const move = vi.fn();
    selection.openEntry("load", study().loads[0]!.id);
    edits.registerMove(move);
    pick("face-web-front");
    expect(labels(card().actions)).toEqual(["Move L1 here", "Hold", "Force", "Pressure"]);
    card().main!.run();
    expect(move).toHaveBeenCalledOnce();
    expect(state().selection.card).toBeNull();
    expect(state().navigation.openEntry?.kind).toBe("load");
  });

  test("moving one with several faces says which stay, before and after", async () => {
    const { selection, pick, card, study, documents, store } = await picked(["face-web-front", "face-upright-left", "face-base-end"]);
    card().actions[0]!.run();
    const support = study().constraints.at(-1)!;
    selection.openEntry("support", support.id);
    pick("face-load-top");
    expect(card().main).toMatchObject({ label: "Move FS 2 here", detail: "the other 2 faces stay" });
    documents.updateSupport({ ...support, selectionRefs: support.selectionRefs!.slice(1) }, card().faces[0]);
    expect(study().constraints.at(-1)!.selectionRefs).toHaveLength(1);
    expect(logOf({ store })[0]).toBe("Support moved to Top load face; the other face stays.");
  });

  test("a face it acts on already is no place to move it to", async () => {
    const { selection, pick, card, study } = await picked([], { step: "loads" });
    selection.openEntry("load", study().loads[0]!.id);
    pick("face-load-top");
    expect(labels(card().actions)).toEqual(["Hold", "Force", "Pressure"]);
  });
});
