// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeSolver, sampleWorkspace } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice, studyOf } from "../../state/workspaceState";
import { LoadSlider, roundUp, sliderEnd } from "./LoadSlider";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function show(type: "static_stress" | "modal_analysis" = "static_stress") {
  const workspace = createWorkspace({ services: fakeSolver().services });
  const ready = await sampleWorkspace(type);
  workspace.store.update(() => ready);
  render(<WorkspaceContext value={workspace}><LoadSlider /></WorkspaceContext>);
  const { store } = workspace;
  return { ...workspace, state: () => store.getState(), size: () => studyOf(store.getState())!.loads[0]!.parameters.value, undos: () => store.getState().document.undo.length };
}
const slider = () => screen.getByRole<HTMLInputElement>("slider");
const words = () => slider().closest(".load-slider")!.textContent;

describe("the end of the slider", () => {
  test("is a round number with room for twice the load", () => {
    expect([0.03, 1, 1.4, 700, 5001].map(roundUp)).toEqual([0.05, 1, 2, 1000, 10000]);
    expect(sliderEnd(1000, undefined)).toBe(2000);
  });

  test("has the size the part holds to on it, unless that is far off", () => {
    expect(sliderEnd(1000, 3690)).toBe(5000);
    expect(sliderEnd(1000, 300)).toBe(2000);
    expect(sliderEnd(1000, 90_000)).toBe(2000);
  });
});

describe("the load under the answer", () => {
  test("follows the hand on the part, and is stored once it is let go, as one step", async () => {
    const { state, size, undos } = await show();
    const [stored, before] = [size(), undos()];
    fireEvent.pointerDown(slider());
    for (const value of ["300", "900", "1240"]) fireEvent.change(slider(), { target: { value } });
    expect(state().viewer.pulled).toMatchObject({ stored: 1240 });
    expect(size()).toBe(stored);
    expect(words()).toContain("1,240 N");
    fireEvent.pointerUp(slider());
    expect(size()).toBe(1240);
    expect(undos()).toBe(before + 1);
    expect(state().viewer.pulled).toBeNull();
  });

  test("Escape gives it back as it was", async () => {
    const { state, size, undos } = await show();
    const [stored, before] = [size(), undos()];
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1500" } });
    fireEvent.keyDown(slider(), { key: "Escape" });
    fireEvent.pointerUp(slider());
    expect([size(), undos(), state().viewer.pulled]).toEqual([stored, before, null]);
  });

  test("the arrow keys step it, and never to nothing", async () => {
    const { size } = await show();
    const stored = Number(size());
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    fireEvent.keyUp(slider(), { key: "ArrowRight" });
    expect(size()).toBeGreaterThan(stored);
    fireEvent.change(slider(), { target: { value: "0" } });
    expect(size()).toBeGreaterThan(0);
  });

  test("has the live answer started while the pointer is at it, and promises it only after a run", async () => {
    const { state } = await show();
    expect(words()).toContain("Drag to set it");
    const area = slider().closest(".load-slider")!;
    fireEvent.pointerEnter(area);
    expect(state().live.isInvited).toBe(true);
    fireEvent.pointerLeave(area);
    expect(state().live.isInvited).toBe(false);
    fireEvent.pointerEnter(area);
    cleanup();
    expect(state().live.isInvited).toBe(false);
  });

  test("is not there where no answer can follow a load, nor while a run has the study", async () => {
    await show("modal_analysis");
    expect(screen.queryByRole("slider")).toBeNull();
    cleanup();
    const { store, state } = await show();
    expect(slider()).toBeTruthy();
    act(() => store.update((current) => patchSlice(current, "run", { active: { studyId: studyOf(state())!.id, runId: "run-2" } as never })));
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
