// @vitest-environment happy-dom
import type { DisplayModel, NamedSelection, Project, Study } from "@openfea/schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { newConnection } from "../../connections";
import type { ModelBody } from "../../modelBodies";
import { ConnectionsPanel } from "./ConnectionsPanel";
import type { RightPanelProps } from "./RightPanelProps";
import { createOpenEdits } from "../../state/openEdits";
import { createWorkspaceStore } from "../../state/workspaceState";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

const face = (id: string): NamedSelection => ({ id, name: `Face ${id}`, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label: `Face ${id}` }], fingerprint: id });
const modelBodies: ModelBody[] = [
  { id: "step-object-1", label: "Body 1", meshIndex: 0, faceIds: new Set(["top"]) },
  { id: "step-object-2", label: "Body 2", meshIndex: 1, faceIds: new Set(["bottom"]) }
];
const studyOf = (type: Study["type"], contacts: Study["contacts"] = []) => ({ type, namedSelections: [face("top"), face("bottom")], contacts }) as unknown as Study;

function show(study: Study, connectionPair?: RightPanelProps["connectionPair"], connectionType?: RightPanelProps["connectionType"]) {
  const onConnectionsChange = vi.fn<NonNullable<RightPanelProps["onConnectionsChange"]>>();
  const [onConnectionPairChange, onConnectionTypeChange, onConnectTouchingFaces] = [vi.fn(), vi.fn(), vi.fn()];
  const edits = createOpenEdits({ store: createWorkspaceStore() });
  render(<OpenEditsContext value={edits}><ConnectionsPanel {...{ project: { unitSystem: "SI" } as Project, displayModel: { faces: [], bodyCount: 2 } as unknown as DisplayModel, study, modelBodies, connectionPair, onConnectionsChange, onConnectionPairChange, onConnectionTypeChange, onConnectTouchingFaces, connectionType } as unknown as RightPanelProps} /></OpenEditsContext>);
  return { onConnectionsChange, onConnectionPairChange, onConnectionTypeChange, onConnectTouchingFaces, edits };
}

test("the type of the next connection is chosen before its faces", () => {
  const { onConnectionTypeChange, onConnectTouchingFaces } = show(studyOf("static_stress"), [null, null], "contact");
  const type = screen.getByLabelText("Type") as HTMLElement & { value: string };
  expect(type.value).toBe("contact");
  fireEvent.change(type, { target: { value: "tie" } });
  expect(onConnectionTypeChange).toHaveBeenCalledWith("tie");
  fireEvent.click(screen.getByRole("button", { name: "Add wherever bodies touch" }));
  expect(onConnectTouchingFaces).toHaveBeenCalledWith("contact");
});

test("a face can be chosen from a list by body, for the keyboard", () => {
  const { onConnectionPairChange } = show(studyOf("static_stress"), ["top", null]);
  expect(screen.getByText("Body 1 · Face top")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Choose the second face" }));
  expect(screen.getAllByRole("menuitem").map(({ textContent }) => textContent)).toEqual(["Body 1 · Face top", "Body 2 · Face bottom"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Body 2 · Face bottom" }));
  expect(onConnectionPairChange).toHaveBeenCalledWith(["top", "bottom"]);
});

test("changes, shows and removes a connection the study has", () => {
  const contact = newConnection("contact", "top", "bottom");
  const { onConnectionsChange, onConnectionPairChange } = show(studyOf("static_stress", [contact]));
  const between = "Body 1 · Face top and Body 2 · Face bottom";
  fireEvent.change(screen.getByLabelText(`Connection type between ${between}`), { target: { value: "tie" } });
  expect(onConnectionsChange).toHaveBeenLastCalledWith([expect.objectContaining({ id: contact.id, type: "tie" })]);
  fireEvent.click(screen.getByRole("button", { name: `Show the faces between ${between}` }));
  expect(onConnectionPairChange).toHaveBeenCalledWith(["top", "bottom"]);
  fireEvent.click(screen.getByRole("button", { name: `Remove the connection between ${between}` }));
  expect(onConnectionsChange).toHaveBeenLastCalledWith([]);
});

test("looking at the faces of a connection the study has is not setting up another one", () => {
  // A finished run did not open its results then, and said that something was not saved.
  const tie = newConnection("tie", "top", "bottom");
  const { edits } = show(studyOf("static_stress", [tie]), ["bottom", "top"]);
  expect(screen.getByText("These faces are already connected.")).toBeTruthy();
  expect(edits.any()).toBe(false);
});

test("a run that ends does not open its results over a half-chosen pair", () => {
  const { edits } = show(studyOf("static_stress"), ["top", null]);
  expect(edits.any()).toBe(true);
  // There is nothing in it to store, so it holds nothing back.
  expect(edits.commit()).toBe(true);
});

// Moved from the mesh panel, where connections used to be.
test("labels every existing contact as a penalty approximation, not just the draft", () => {
  show(studyOf("static_stress", [newConnection("contact", "top", "bottom"), newConnection("tie", "bottom", "top")]));
  const items = within(screen.getByRole("list", { name: "Connections in this study" })).getAllByRole("listitem");
  expect(items.map((item) => within(item).queryAllByText("Penalty contact (approximation)").length)).toEqual([1, 0]);
});

test("says what a connection means for heat in a thermal study", () => {
  show(studyOf("steady_state_thermal", [newConnection("contact", "top", "bottom")]));
  expect(screen.getByText("Heat passes from one face to the other as if the bodies were one.")).toBeTruthy();
  expect(screen.queryByText("Penalty contact (approximation)")).toBeNull();
});
