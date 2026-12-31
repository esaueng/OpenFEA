// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { ResultField } from "@openfea/schema";
import type { LocalResultBundle } from "../../projectFile";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { dynamicResults, sampleProject, staticResults } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice, studyOf, type WorkspaceState } from "../../state/workspaceState";
import { PlayRow } from "./PlayRow";
import { ResultBar } from "./ResultBar";

afterEach(cleanup);

/** Six saved moments, with the largest movement at the third. The solver counts them in twos. */
function overTime(): LocalResultBundle {
  const field = (type: ResultField["type"], position: number, value: number): ResultField => ({ id: `${type}-${position}`, runId: "run-1", type, location: "node", surfaceMeshRef: "surface-1", values: [0, value, value], min: 0, max: 9, units: type === "stress" ? "MPa" : "mm", frameIndex: position * 2, timeSeconds: position * 0.004 });
  const fields = [1, 2, 9, 4, 3, 2].flatMap((size, position) => [field("stress", position, size), field("displacement", position, size)]);
  return { ...dynamicResults("run-1"), fields };
}

function shape(): LocalResultBundle {
  const base = staticResults("run-1");
  return {
    ...base,
    summary: { analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ modeIndex: 1, frequencyHz: 80, eigenvalue: 1, scaledResidual: 1e-8, fieldId: "mode-1" }] },
    fields: [{ id: "mode-1", runId: "run-1", type: "mode_shape", location: "node", surfaceMeshRef: "surface-1", values: [0, 1, 1], vectors: [[0, 0, 0], [1, 0, 0], [1, 0, 0]], min: 0, max: 1, units: "normalized", modeIndex: 1, frequencyHz: 80 }]
  } as LocalResultBundle;
}

async function show(bundle: LocalResultBundle, type: "dynamic_structural" | "modal_analysis" = "dynamic_structural") {
  const { project, displayModel } = await sampleProject(type);
  const workspace = createWorkspace();
  const { store, playback } = workspace;
  store.update((state) => ({ ...state, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "results", openEntry: null } }));
  store.update((state) => {
    const signature = runInputsSignature(project, studyOf(state)!, displayModel);
    return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
  });
  playback.showFrame(0);
  render(<WorkspaceContext value={workspace}><ResultBar /><PlayRow /></WorkspaceContext>);
  return { ...workspace, state: () => store.getState() };
}

const row = () => within(screen.getByRole("toolbar"));
const slider = () => row().getByRole<HTMLInputElement>("slider");
const button = (name: string | RegExp) => row().getByRole<HTMLButtonElement>("button", { name });
const press = (key: string, options = {}) => fireEvent.keyDown(document.activeElement!, { key, ...options });

describe("the moments of a load over time", () => {
  test("are gone through one by one, round the ends, by their place and not by the count of the solver", async () => {
    const { state } = await show(overTime());
    expect(slider().getAttribute("aria-valuetext")).toBe("0 s, 1 of 6");
    fireEvent.click(button("Moment after"));
    expect(slider().getAttribute("aria-valuetext")).toBe("0.004 s, 2 of 6");
    expect(state().playback.frameIndex).toBe(2);
    fireEvent.click(button("Moment before"));
    fireEvent.click(button("Moment before"));
    expect(slider().getAttribute("aria-valuetext")).toBe("0.02 s, 6 of 6");
    fireEvent.click(button("Moment after"));
    expect(state().playback.frameIndex).toBe(0);
  });

  test("have a mark at the largest movement, and a way straight to it and to the last", async () => {
    await show(overTime());
    expect(slider().parentElement!.style.getPropertyValue("--play-mark")).toBe("0.4");
    expect(row().getByTitle("Largest movement, 0.008 s").tagName).toBe("I");
    fireEvent.click(button("Largest swing"));
    expect(slider().value).toBe("2");
    expect(button("Largest swing").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button("Last"));
    expect(slider().value).toBe("5");
    expect(button("Largest swing").getAttribute("aria-pressed")).toBe("false");
  });

  test("stand beside the load cases of the same run", async () => {
    const bundle = overTime();
    const cases = (["Down", "Side"] as const).map((name) => ({ id: name, name, kind: "case" as const, summary: bundle.summary, fields: bundle.fields }));
    const { select, state } = await show({ ...bundle, variants: cases, variantRefs: cases.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "Down" } as LocalResultBundle);
    fireEvent.click(button("Last"));
    fireEvent.click(screen.getByRole("button", { name: /^Load case: Down/ }));
    const side = screen.getByRole("menuitemradio", { name: /^Side/ });
    await act(async () => fireEvent.click(side));
    expect(select.resultData(state())?.activeVariantId).toBe("Side");
    fireEvent.click(button("Largest swing"));
    expect(state().playback.frameIndex).toBe(4);
    expect(screen.getByRole("button", { name: /^Load case: Side/ })).toBeTruthy();
  });

  test("play until one is chosen, at the chosen speed", async () => {
    const { state } = await show(overTime());
    fireEvent.click(button("Play"));
    expect(state()).toMatchObject({ playback: { playing: true }, viewer: { showDeformed: true } });
    fireEvent.change(slider(), { target: { value: "3" } });
    expect(state().playback).toMatchObject({ playing: false, frameIndex: 6 });
    fireEvent.click(button("Speed, 12 pictures a second"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "24 fps" }));
    fireEvent.click(button("Speed, 24 pictures a second"));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Back and forth" }));
    expect(state().playback).toMatchObject({ fps: 24, reverseLoop: true });
  });

  test("are out of the way while two results are compared as still pictures", async () => {
    const { select, state } = await show(overTime());
    expect(select.positions(state())).not.toBeNull();
    expect(select.positions({ ...state(), comparison: {} as NonNullable<WorkspaceState["comparison"]> })).toBeNull();
  });

  test("while playing the row says which saved moment was reached", async () => {
    const { store } = await show(overTime());
    act(() => store.update((state) => patchSlice(state, "playback", { playing: true, framePosition: 5, ordinalPosition: 2.5, frameIndex: 4 })));
    expect(button("Pause")).toBeTruthy();
    expect(slider().getAttribute("aria-valuetext")).toBe("0.008 s, 3 of 6");
    expect(slider().value).toBe("2.5");
  });

  test("show the result again where the plain part was looked at", async () => {
    const { select, state, viewer } = await show(overTime());
    act(() => viewer.setPlainView("mesh"));
    fireEvent.click(button("Play"));
    expect(select.viewMode(state())).toBe("results");
    act(() => viewer.setPlainView("model"));
    expect(state().playback.playing).toBe(false);
  });
});

describe("the swing of a shape", () => {
  test("has 24 positions for a full turn, with its ends named and nothing else to press", async () => {
    await show(shape(), "modal_analysis");
    expect(slider().max).toBe("23");
    expect(slider().getAttribute("aria-label")).toBe("Swing");
    const nameAt = (value: number) => {
      fireEvent.change(slider(), { target: { value: `${value}` } });
      return slider().getAttribute("aria-valuetext");
    };
    expect([1, 6, 12, 23, 0].map(nameAt)).toEqual(["On the way", "Middle", "Other end", "On the way", "One end"]);
    expect(row().getAllByRole("button").map((item) => item.getAttribute("aria-label"))).toEqual(["Play", "Speed, 12 pictures a second"]);
    expect(row().queryByTitle(/Largest/)).toBeNull();
  });
});

describe("the keyboard", () => {
  test("comes to the row once, and the arrows go on from there", async () => {
    await show(overTime());
    const stops = () => [...screen.getByRole("toolbar").querySelectorAll("button, input")].filter((item) => item.getAttribute("tabindex") === "0");
    expect(stops()).toEqual([button("Play")]);
    act(() => button("Play").focus());
    press("ArrowRight");
    expect(document.activeElement).toBe(button("Moment after"));
    press("ArrowRight");
    expect(document.activeElement).toBe(slider());
    expect(stops()).toEqual([slider()]);
    press("ArrowDown");
    expect(document.activeElement).toBe(button("Largest swing"));
    press("End");
    expect(document.activeElement).toBe(button(/^Speed/));
    press("ArrowRight");
    expect(document.activeElement).toBe(button("Moment before"));
  });

  test("moves the slider by one, by ten with Shift, and to its ends", async () => {
    await show(shape(), "modal_analysis");
    act(() => slider().focus());
    press("ArrowRight");
    expect(slider().value).toBe("1");
    press("ArrowRight", { shiftKey: true });
    expect(slider().value).toBe("11");
    press("End");
    expect(slider().value).toBe("23");
    press("ArrowRight");
    expect(slider().value).toBe("23");
    press("Home");
    press("ArrowLeft");
    expect(slider().value).toBe("0");
    press("ArrowUp");
    expect(document.activeElement).toBe(button("Play"));
  });

  test("keeps its letters: nothing in the row takes one", async () => {
    await show(overTime());
    act(() => button("Play").focus());
    for (const key of ["b", ",", ".", "p", "r"]) expect(press(key)).toBe(true);
  });
});

test("a result with one state has no row", async () => {
  await show(staticResults("run-1"));
  expect(screen.queryByRole("toolbar")).toBeNull();
});

test("the row stays in every section, and is held while the figures of a report are captured", async () => {
  const { store, selection } = await show(overTime());
  act(() => void selection.goToStep("loads"));
  fireEvent.click(button("Play"));
  expect(store.getState().playback.playing).toBe(true);
  act(() => store.update((state) => patchSlice(state, "exports", { capturing: true })));
  expect([...row().getAllByRole<HTMLButtonElement>("button"), slider()].every((item) => item.disabled)).toBe(true);
});
