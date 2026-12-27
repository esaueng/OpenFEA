// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GUIDE_URL } from "../links";
import { createWorkspace, WorkspaceContext } from "../state/workspace";
import { KeysDialog, WORKSPACE_KEYS } from "./KeysDialog";

afterEach(cleanup);

function show() {
  const workspace = createWorkspace();
  const onClose = vi.fn();
  render(<WorkspaceContext value={workspace}><KeysDialog onClose={onClose} /></WorkspaceContext>);
  return { onClose, singleKeys: () => workspace.store.getState().preferences.singleKeyShortcuts };
}

describe("the keyboard shortcuts", () => {
  test("lists the active keys of the workspace", () => {
    expect(WORKSPACE_KEYS).toEqual([
      { keys: ["Ctrl/Cmd", "K"], label: "Search commands" },
      { keys: ["Ctrl/Cmd", "Enter"], label: "Run simulation" },
      { keys: ["H"], label: "Fit view / home view" },
      { keys: ["S"], label: "Picked face: hold it, or set its temperature" },
      { keys: ["F"], label: "Picked face: add a force or a heat flux" },
      { keys: ["P"], label: "Picked face: add a pressure" },
      { keys: ["Arrows"], label: "In the view: go through the faces" },
      { keys: ["Enter"], label: "In the view: pick the face, then do the filled action of its card" },
      { keys: ["Up", "Down"], label: "In the size of a load: larger or smaller, with Shift in fine steps, with Page Up and Page Down in large ones" },
      { keys: ["1"], label: "On a result: show stress" },
      { keys: ["2"], label: "On a result: show movement" },
      { keys: [","], label: "On a result: load case before" },
      { keys: ["."], label: "On a result: load case after" },
      { keys: ["B"], label: "On a result: bent shape" },
      { keys: ["E"], label: "On a result: mesh" },
      { keys: ["R"], label: "On a result: end the color scale at the limit or at this result" },
      { keys: ["C"], label: "On a result: compare two runs or load cases, and back" },
      { keys: ["X"], label: "While comparing: one at a time, at the same place" },
      { keys: ["Esc"], label: "Close the comparison, else take back what is typed or picked, else close the open form, else the table under the part" },
      { keys: ["Ctrl/Cmd", "S"], label: "Save project" },
      { keys: ["Ctrl/Cmd", "Z"], label: "Undo" },
      { keys: ["Shift", "Ctrl/Cmd", "Z"], label: "Redo" }
    ]);
    show();
    expect(screen.getByLabelText("Keys").textContent).toContain("Ctrl/CmdSSave project");
  });

  test("turns the single keys off and leads to the user guide", () => {
    const { onClose, singleKeys } = show();
    const before = singleKeys();
    fireEvent.click(screen.getByRole("checkbox", { name: "Single-key shortcuts" }));
    expect(singleKeys()).toBe(!before);
    expect(screen.getByRole("link", { name: "Read the user guide" }).getAttribute("href")).toBe(GUIDE_URL);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Keyboard shortcuts" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
