// @vitest-environment happy-dom
import type { DisplayModel, NamedSelection, Project, Study } from "@openfea/schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { newConnection } from "../../connections";
import type { ModelBody } from "../../modelBodies";
import { ConnectionsPanel } from "./ConnectionsPanel";
import type { RightPanelProps } from "./RightPanelProps";

afterEach(cleanup);

const face = (id: string): NamedSelection => ({ id, name: `Face ${id}`, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label: `Face ${id}` }], fingerprint: id });
const modelBodies: ModelBody[] = [
  { id: "step-object-1", label: "Body 1", meshIndex: 0, faceIds: new Set(["top"]) },
  { id: "step-object-2", label: "Body 2", meshIndex: 1, faceIds: new Set(["bottom"]) }
];
const studyOf = (type: Study["type"], contacts: Study["contacts"] = []) => ({ type, namedSelections: [face("top"), face("bottom")], contacts }) as unknown as Study;

function show(study: Study, connectionPair?: RightPanelProps["connectionPair"]) {
  const onConnectionsChange = vi.fn<NonNullable<RightPanelProps["onConnectionsChange"]>>();
  const onConnectionPairChange = vi.fn();
  render(<ConnectionsPanel {...{ project: { unitSystem: "SI" } as Project, displayModel: { faces: [], bodyCount: 2 } as unknown as DisplayModel, study, modelBodies, connectionPair, onConnectionsChange, onConnectionPairChange } as unknown as RightPanelProps} />);
  return { onConnectionsChange, onConnectionPairChange };
}

test("adds a connection between the two chosen faces", () => {
  const { onConnectionsChange } = show(studyOf("static_stress"), ["top", "bottom"]);
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "contact" } });
  fireEvent.click(screen.getByRole("button", { name: "Add contact" }));
  expect(onConnectionsChange.mock.calls[0]![0]).toEqual([expect.objectContaining({ type: "contact", source: "top", target: "bottom", formulation: "frictionless" })]);
});

test("waits for both faces, which can be picked or chosen from a list by body", () => {
  const { onConnectionPairChange } = show(studyOf("static_stress"), ["top", null]);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add tie" }).disabled).toBe(true);
  const second = screen.getByLabelText("Second face");
  expect(within(second).getByRole("group", { name: "Body 2" }).textContent).toBe("Face bottom");
  fireEvent.change(second, { target: { value: "bottom" } });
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
