// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DisplayFace } from "@openfea/schema";
import type { StepId } from "../../state/steps";
import { patchedStudy } from "../../state/studyEdit";
import { sampleWorkspace } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { useWorkspaceState } from "../../state/workspace";
import type { FaceCardPlace } from "../../workspaceViewTypes";
import { FaceCard } from "./FaceCard";
import { HiddenFaces } from "./HiddenFaces";

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => {
  cleanup();
  document.querySelector(".phone-over")?.remove();
  vi.unstubAllGlobals();
});

const nameOf = ({ label }: DisplayFace) => ({ name: label, size: "60 × 40 mm", label: `${label} in the lists` });

/** The card of these faces of the bracket, in Supports or another section. */
async function show(faceIds: string[], { behind = [], takesFocus = false, step = "supports", isPhone = false }: { behind?: string[]; takesFocus?: boolean; step?: StepId; isPhone?: boolean } = {}) {
  const workspace = createWorkspace();
  const { store, selection } = workspace;
  const sample = await sampleWorkspace("static_stress", { navigation: { activeStep: step } });
  store.update(() => sample);
  const face = (id: string) => sample.document.displayModel!.faces.find((item) => item.id === id)!;
  const place: FaceCardPlace = { at: [1, 2, 3], behind };
  faceIds.forEach((id) => selection.pickFace(face(id), undefined, undefined, { intent: "toggle", card: place }));
  const on = { onLeave: vi.fn(), onPoint: vi.fn(), onPickBehind: vi.fn() };
  const element = createRef<HTMLDivElement>();
  // The view takes the card away once nothing asks for it.
  const View = () => useWorkspaceState((state) => state.selection.card !== null) && <FaceCard place={place} element={element} nameOf={nameOf} takesFocus={takesFocus} isPhone={isPhone} {...on} />;
  // A phone has it over the sheet.
  if (isPhone) document.body.appendChild(document.createElement("div")).className = "phone-over";
  render(<StrictMode><WorkspaceContext value={workspace}><View /></WorkspaceContext></StrictMode>);
  return { ...on, ...workspace, face, place, study: () => store.getState().document.project!.studies[0]! };
}

const card = () => within(screen.getByRole("group", { name: /^Actions for/ }));
const button = (name: string | RegExp) => card().getByRole<HTMLButtonElement>("button", { name });

describe("the card of a face", () => {
  test("says which face it is and how large, with the name of the lists as a hint", async () => {
    await show(["face-web-front"]);
    const { label } = (await sampleWorkspace()).document.displayModel!.faces.find(({ id }) => id === "face-web-front")!;
    expect(screen.getByRole("group", { name: `Actions for ${label}, 60 × 40 mm` })).toBeTruthy();
    expect(card().getByTitle(`${label} in the lists`).textContent).toBe(`${label}60 × 40 mm`);
  });

  test("counts several faces", async () => {
    await show(["face-web-front", "face-load-top"]);
    expect(screen.getByRole("group", { name: "Actions for 2 faces" })).toBeTruthy();
  });

  test("shows its keys, and leaves them out where single keys are switched off", async () => {
    const { store } = await show(["face-web-front"]);
    expect(button("Hold").getAttribute("aria-keyshortcuts")).toBe("S");
    expect(button("Hold").querySelector("kbd")?.textContent).toBe("S");
    fireEvent.click(document.body);
    store.update((state) => ({ ...state, preferences: { ...state.preferences, singleKeyShortcuts: false } }));
    await screen.findByRole("button", { name: "Hold" });
    expect(document.querySelector("kbd")).toBeNull();
    expect(button("Hold").hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  test("holds the face, then goes", async () => {
    const { study } = await show(["face-web-front"]);
    const before = study().constraints.length;
    fireEvent.click(button("Hold"));
    expect(study().constraints).toHaveLength(before + 1);
    expect(screen.queryByRole("group", { name: /^Actions for/ })).toBeNull();
  });

  test("a held face lists its support, which a click opens, and says why it cannot be held again", async () => {
    const { store, study } = await show(["face-base-left"]);
    expect(button("Hold")).toMatchObject({ title: "FS 1 already acts here. Click it to change it." });
    expect(button("Hold").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(card().getByRole("group", { name: "Already here" })).getByRole("button", { name: /^FS 1/ }));
    expect(store.getState().navigation.openEntry).toEqual({ kind: "support", id: study().constraints[0]!.id });
  });

  test("shows a face behind through the part while it is pointed at or has the keyboard, and picks it with those behind it", async () => {
    const { onPoint, onPickBehind, face, place } = await show(["face-web-front"], { behind: ["face-load-top", "face-base-left"] });
    const first = within(card().getByRole("group", { name: "Behind it" })).getAllByRole("button")[0]!;
    fireEvent.pointerEnter(first);
    expect(onPoint).toHaveBeenLastCalledWith("face-load-top");
    fireEvent.pointerLeave(first);
    expect(onPoint).toHaveBeenLastCalledWith(null);
    fireEvent.focus(first);
    expect(onPoint).toHaveBeenLastCalledWith("face-load-top");
    fireEvent.click(first, { detail: 1 });
    expect(onPickBehind).toHaveBeenLastCalledWith(face("face-load-top"), { at: place.at, behind: ["face-base-left"] }, false);
  });

  test("on a phone shows one face behind and one entry, and the others in menus", async () => {
    const { onPickBehind, face, place, store, documents, selection } = await show(["face-load-top"], { behind: ["face-web-front", "face-base-left", "face-base-end"], isPhone: true });
    const behind = within(card().getByRole("group", { name: "Behind it" }));
    expect(behind.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([face("face-web-front").label, "+2"]);
    fireEvent.click(behind.getByRole("button", { name: "2 more behind it" }));
    const third = { name: `${face("face-base-left").label}, 60 × 40 mm` };
    fireEvent.click(screen.getByRole("menuitem", third), { detail: 1 });
    expect(onPickBehind).toHaveBeenLastCalledWith(face("face-base-left"), { at: place.at, behind: ["face-base-end"] }, false);
    // Chosen with a key, so the keyboard goes on in the new card.
    fireEvent.click(behind.getByRole("button", { name: "2 more behind it" }));
    fireEvent.click(screen.getByRole("menuitem", third));
    expect(onPickBehind).toHaveBeenLastCalledWith(face("face-base-left"), { at: place.at, behind: ["face-base-end"] }, true);
    documents.editStudy("Add a pressure", (current) => ({ study: patchedStudy(current, { loads: [...current.loads, { id: "load-2", type: "pressure" as const, selectionRef: "selection-load-face", parameters: { value: 2, units: "kPa" }, status: "complete" as const }] }), message: "" }));
    selection.pickFace(face("face-load-top"), undefined, undefined, { intent: "replace", card: place });
    const here = within(await screen.findByRole("group", { name: "Already here" }));
    expect(here.getAllByRole("button").map(({ textContent }) => textContent!.trim())).toEqual(["L1", "1 more"]);
    fireEvent.click(here.getByRole("button", { name: /^L1/ }));
    expect(store.getState().navigation.openEntry?.kind).toBe("load");
  });

  test("on a phone stands over the sheet, where it covers nothing of the part, and has a button to close it", async () => {
    const { store } = await show(["face-web-front"], { isPhone: true });
    expect(document.querySelector(".phone-over")!.contains(screen.getByRole("group", { name: /^Actions for/ }))).toBe(true);
    fireEvent.click(button("Close the actions"));
    expect(store.getState().selection.card).toBeNull();
    cleanup();
    await show(["face-web-front"]);
    expect(card().queryByRole("button", { name: "Close the actions" })).toBeNull();
  });

  test("its menu lets the next picks add faces, with the keyboard in the view", async () => {
    const { store, onLeave } = await show(["face-web-front"]);
    fireEvent.click(button("More for this face"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add faces" }));
    expect(store.getState().selection.card).toEqual({ at: [1, 2, 3], behind: [], adding: true });
    expect(onLeave).toHaveBeenCalled();
  });

  test("gives the faces a name of their own, and says why one is refused", async () => {
    const { study } = await show(["face-web-front"]);
    const rename = (from: string, to: string) => {
      fireEvent.click(button("More for this face"));
      fireEvent.click(screen.getByRole("menuitem", { name: from }));
      fireEvent.change(card().getByRole("textbox", { name: "Name" }), { target: { value: to } });
      fireEvent.click(button("Save"));
    };
    rename("Name this face…", " ");
    expect(card().getByRole("alert").textContent).toBeTruthy();
    fireEvent.change(card().getByRole("textbox", { name: "Name" }), { target: { value: "Lid" } });
    fireEvent.click(button("Save"));
    expect(screen.getByRole("group", { name: "Actions for Lid, 60 × 40 mm" })).toBeTruthy();
    expect(card().queryByRole("textbox")).toBeNull();
    rename("Rename…", "Cover");
    expect(study().namedSelections.map(({ name }) => name)).toContain("Cover");
    expect(study().namedSelections.map(({ name }) => name)).not.toContain("Lid");
  });

  test("takes the keyboard only when it was opened with it, at what Enter does, and gives it back", async () => {
    await show(["face-web-front"]);
    expect(document.activeElement).toBe(document.body);
    cleanup();
    const { selection, onLeave } = await show(["face-web-front"], { takesFocus: true });
    expect(document.activeElement).toBe(button("Hold"));
    selection.closeCard();
    await vi.waitFor(() => expect(onLeave).toHaveBeenCalledOnce());
  });

  test("in Loads takes the keyboard at Force, which puts one here and asks for its size at the arrow", async () => {
    const { store, study } = await show(["face-web-front"], { takesFocus: true, step: "loads" });
    const before = study().constraints;
    expect(document.activeElement).toBe(button("Force"));
    fireEvent.click(document.activeElement!);
    expect(study().loads.at(-1)).toMatchObject({ type: "force", selectionRef: "selection-web-face", parameters: { units: "N" } });
    expect(study().loads.at(-1)!.parameters).not.toHaveProperty("value");
    expect(store.getState()).toMatchObject({ drafts: { cursor: "box" }, navigation: { openEntry: { kind: "load", id: study().loads.at(-1)!.id } } });
    expect(study().constraints).toBe(before);
  });

  test("its menu gives the keyboard back to its button", async () => {
    await show(["face-web-front"], { takesFocus: true });
    button("More for this face").focus();
    fireEvent.click(button("More for this face"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button("More for this face"));
  });

  test("a press beside its controls leaves the keyboard where it is", async () => {
    await show(["face-web-front"]);
    expect(fireEvent.mouseDown(card().getByText("60 × 40 mm"))).toBe(false);
    expect(fireEvent.mouseDown(button("Hold").querySelector("span")!)).toBe(true);
  });

  test("lists three of many entries, and the others in a menu", async () => {
    const { store, documents, study, selection, face, place } = await show(["face-web-front"]);
    documents.editStudy("Add five pressures", (current) => ({ study: patchedStudy(current, { loads: [...current.loads, ...[2, 3, 4, 5, 6].map((number) => ({ id: `load-${number}`, type: "pressure" as const, selectionRef: "selection-web-face", parameters: { value: number, units: "kPa" }, status: "complete" as const }))] }), message: "" }));
    selection.pickFace(face("face-web-front"), undefined, undefined, { intent: "replace", card: place });
    const here = within(await screen.findByRole("group", { name: "Already here" }));
    expect(here.getAllByRole("button").map(({ textContent }) => textContent!.split(" ")[0])).toEqual(["L2", "L3", "L4", "2"]);
    fireEvent.click(here.getByRole("button", { name: "2 more here" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^L6/ }));
    expect(store.getState().navigation.openEntry).toEqual({ kind: "load", id: study().loads.at(-1)!.id });
  });
});

test("the faces that are not in sight are told apart by their size only where their names are the same", async () => {
  const { document: { displayModel } } = await sampleWorkspace();
  const [first, second, third] = displayModel!.faces;
  const [onPoint, onPick] = [vi.fn(), vi.fn()];
  render(<HiddenFaces walkedText={null} faces={[first!, { ...second!, label: first!.label }, third!]} pickedFaceIds={[third!.id]} nameOf={nameOf} onPoint={onPoint} onPick={onPick} />);
  const buttons = within(screen.getByRole("group", { name: "Faces that are not in sight" })).getAllByRole("button");
  expect(buttons.map((item) => [item.textContent, item.getAttribute("aria-pressed")])).toEqual([[`${first!.label}, 60 × 40 mm`, "false"], [`${first!.label}, 60 × 40 mm`, "false"], [third!.label, "true"]]);
  fireEvent.pointerEnter(buttons[1]!);
  expect(onPoint).toHaveBeenLastCalledWith(second!.id);
  fireEvent.click(buttons[1]!);
  expect(onPick.mock.lastCall![0]).toMatchObject({ id: second!.id });
});

test("while faces are added their number is shown, with the button that ends it", async () => {
  const { document: { displayModel } } = await sampleWorkspace();
  const onDone = vi.fn();
  const strip = (pickedFaceIds: string[], faces: DisplayFace[] = []) => <HiddenFaces walkedText={null} faces={faces} pickedFaceIds={pickedFaceIds} nameOf={nameOf} onPoint={vi.fn()} onPick={vi.fn()} onDone={onDone} />;
  const { rerender } = render(strip(["a"]));
  expect(screen.getByText("1 face. Pick the others.")).toBeTruthy();
  expect(screen.queryByRole("group")).toBeNull();
  rerender(strip(["a", "b", "c"], displayModel!.faces.slice(0, 1)));
  expect(screen.getByText("3 faces")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Faces that are not in sight" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(onDone).toHaveBeenCalledOnce();
});
