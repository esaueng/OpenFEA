// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PHONE_QUERY } from "../../hooks/useMediaQuery";
import { sampleWorkspace } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { ResultBar } from "./ResultBar";
import { SectionControls } from "./SectionControls";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function show() {
  const workspace = createWorkspace();
  const ready = await sampleWorkspace();
  workspace.store.update(() => ready);
  render(<WorkspaceContext value={workspace}><ResultBar /><SectionControls /></WorkspaceContext>);
  return { workspace, plane: () => workspace.store.getState().viewer.sectionPlane };
}

test("cuts along an axis, at a place and from either side, until it is closed", async () => {
  const { workspace, plane } = await show();
  expect(screen.queryByRole("group", { name: "Section" })).toBeNull();
  act(() => workspace.toggleSection());
  fireEvent.click(screen.getByRole("button", { name: "Z" }));
  fireEvent.click(screen.getByRole("button", { name: "Flip" }));
  const slider = screen.getByRole("slider", { name: "Place of the section" });
  fireEvent.change(slider, { target: { value: "0.37" } });
  expect(plane()).toEqual({ enabled: true, axis: "z", offset: 0.37, flipped: true });
  expect(slider.getAttribute("aria-valuetext")).toBe("37%");
  expect(screen.getByRole("button", { name: "Z" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close the section" }));
  expect(plane()).toEqual({ enabled: false, axis: "z", offset: 0.37, flipped: true });
  // The row went with its button, so the focus is at the menu that brings it back.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /^The part shows/ }));
});

test("on a phone the table makes way for the controls in the panel", async () => {
  const { workspace } = await show();
  const openTab = () => workspace.store.getState().sheet.tab;
  let isPhone = false;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: isPhone && [PHONE_QUERY, "(max-width: 980px)"].includes(query) }) as MediaQueryList);
  act(() => workspace.openSheet("mesh_check"));
  act(() => workspace.toggleSection());
  expect(openTab()).toBe("mesh_check");
  act(() => workspace.toggleSection());
  isPhone = true;
  act(() => workspace.toggleSection());
  expect(openTab()).toBeNull();
});
