// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { roundUp } from "../../roundUp";
import { fakeSolver, sampleProject, sampleWorkspace } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice, studyOf } from "../../state/workspaceState";
import { LoadSlider, sliderEnd } from "./LoadSlider";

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
  test("promises an answer as soon as there is a mesh to work one out with", async () => {
    const { state, store, select } = await show();
    expect(words()).toContain("Drag to set it");
    expect(slider().title).not.toContain("answer");
    // A plain bar is solved without a mesh of its own.
    const { displayModel } = await sampleProject("static_stress", "cantilever");
    act(() => store.update((current) => patchSlice(current, "document", { displayModel })));
    expect(state().results).toEqual({});
    expect(words()).toContain("Try another load");
    expect(slider().title).toContain("The answer follows it.");
    // The mesh is too large to keep the answer ready.
    act(() => store.update((current) => patchSlice(current, "live", { refused: { stiffnessKey: select.liveNeeds(current)!.stiffnessKey, refusal: "too_large" } })));
    expect(words()).toContain("Drag to set it");
    expect(slider().title).not.toContain("answer");
  });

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

  test("what is still pressed after Escape moves nothing, and the next press does again", async () => {
    const { state, size, undos } = await show();
    const [stored, before] = [size(), undos()];
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1500" } });
    fireEvent.keyDown(slider(), { key: "Escape" });
    for (const value of ["1550", "1600", "1700"]) fireEvent.change(slider(), { target: { value } });
    fireEvent.pointerUp(slider());
    expect([size(), undos(), state().viewer.pulled]).toEqual([stored, before, null]);
    expect(slider().value).toBe(String(stored));
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1500" } });
    fireEvent.pointerUp(slider());
    expect([size(), undos()]).toEqual([1500, before + 1]);
  });

  test("a run that starts while it is held solves the load on screen", async () => {
    const { state, size, undos, runs, entries } = await show();
    const before = undos();
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1500" } });
    await act(async () => { await runs.start(); });
    expect(state().run.active).not.toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect([size(), undos(), state().viewer.pulled]).toEqual([1500, before + 1, null]);
    // Nothing holds the load any more, so its arrow and its number can be stepped.
    entries.step({ kind: "load", id: studyOf(state())!.loads[0]!.id }, 1, false);
    entries.endSteps(false);
    expect(state().viewer.pulled).toBeNull();
  });

  test("a slider that goes while it is held gives the load back", async () => {
    const { state, size } = await show();
    const stored = size();
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1500" } });
    cleanup();
    expect([size(), state().viewer.pulled]).toEqual([stored, null]);
  });

  test("a held key is one step to undo", async () => {
    const { size, undos } = await show();
    const [stored, before] = [Number(size()), undos()];
    for (let count = 0; count < 4; count += 1) fireEvent.keyDown(slider(), { key: "ArrowRight" });
    expect(size()).toBe(stored);
    fireEvent.keyUp(slider(), { key: "ArrowRight" });
    expect(size()).toBeGreaterThan(stored);
    expect(undos()).toBe(before + 1);
  });

  test("a press while a key is held is a press, with one step to undo of its own", async () => {
    const { size, undos } = await show();
    const before = undos();
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    fireEvent.pointerDown(slider());
    fireEvent.keyUp(slider(), { key: "ArrowRight" });
    for (const value of ["1200", "1300", "1500"]) fireEvent.change(slider(), { target: { value } });
    fireEvent.pointerUp(slider());
    expect([size(), undos()]).toEqual([1500, before + 2]);
  });

  test("a press that was never let go does not stop a screen reader later", async () => {
    const { size } = await show();
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "1300" } });
    fireEvent.blur(slider());
    expect(size()).toBe(1300);
    fireEvent.focus(slider());
    fireEvent.change(slider(), { target: { value: "1600" } });
    expect(size()).toBe(1600);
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
    // With Tab it is the same: once the cursor has gone on, the memory can be given back.
    fireEvent.focus(slider());
    expect(state().live.isInvited).toBe(true);
    fireEvent.blur(slider());
    expect(state().live.isInvited).toBe(false);
    fireEvent.pointerEnter(area);
    cleanup();
    expect(state().live.isInvited).toBe(false);
  });

  test("is not there where no answer can follow a load, nor while a run or a check has the study", async () => {
    await show("modal_analysis");
    expect(screen.queryByRole("slider")).toBeNull();
    cleanup();
    const { store, state } = await show();
    expect(slider()).toBeTruthy();
    act(() => store.update((current) => patchSlice(current, "run", { active: { studyId: studyOf(state())!.id, runId: "run-2" } as never })));
    expect(screen.queryByRole("slider")).toBeNull();
    // Between the solves of a check it does not come back.
    act(() => store.update((current) => ({ ...patchSlice(current, "run", { active: null }), check: { studyId: studyOf(current)!.id, number: 1, step: { id: "solve" } } })));
    expect(screen.queryByRole("slider")).toBeNull();
    act(() => store.update((current) => ({ ...current, check: null })));
    expect(slider()).toBeTruthy();
  });
});
