// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createStore } from "../../../state/store";
import type { PlacedSceneLabel } from "./sceneLabels";
import { type LabelView, ViewLabels } from "./ViewLabels";

afterEach(cleanup);

const placed = (patch: Partial<PlacedSceneLabel> & Pick<PlacedSceneLabel, "label">): PlacedSceneLabel => ({
  id: patch.label.id, x: 10, y: 20, width: 90, height: 22, place: { x: 200, y: 31 }, lineStart: { x: 100, y: 31 }, side: "left", shift: 0, behind: false, ...patch
});

test("labels are text beside the part; one that is behind is a button that turns the part to it", () => {
  const turnTo = vi.fn();
  const frame = { x: 0, y: 0, width: 400, height: 300 };
  const load = placed({ label: { id: "load:a", name: "L1", text: "1,000 N × 1.35", tone: "load" }, title: "L1 1,000 N × 1.35" });
  const peak = placed({ label: { id: "peak", text: "Peak 146 MPa over the limit", tone: "over", peak: true }, behind: true });
  const store = createStore<LabelView>({ frame, labels: [load, peak], turnTo });
  render(<ViewLabels store={store} themeMode="dark" />);

  expect(screen.getByTitle("L1 1,000 N × 1.35").textContent).toBe(" L1 1,000 N × 1.35");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  const button = screen.getByRole("button", { name: /^Peak 146 MPa over the limit\s*behind$/ });
  expect(button.title).toMatch(/far side/);
  button.focus();
  fireEvent.click(button);
  expect(turnTo).toHaveBeenCalledWith("peak");

  // In sight again it keeps the focus of the person who pressed it.
  act(() => store.update((view) => ({ ...view, labels: [load, { ...peak, behind: false }] })));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Peak 146 MPa over the limit" }));
});
