// @vitest-environment happy-dom
import { loadColumns } from "@openfea/study-core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { harmonicSummary } from "../../newAnalysisFixtures";
import type { LocalResultBundle } from "../../projectFile";
import { showLoadCase } from "../../state/answerActions";
import { analysisAnswerFor } from "../../state/analysisAnswers";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { computedResults, sampleProject, staticResults } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext, type Workspace } from "../../state/workspace";
import { patchSlice, studyOf, type ViewerState } from "../../state/workspaceState";
import { ResultBar } from "./ResultBar";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Three cases and their envelope; the second is the worst. */
function threeCases(): LocalResultBundle {
  const cases = ([["down", "Down", "case", 3], ["side", "Side", "case", 69], ["wind", "Wind", "case", 6], ["all", "All cases", "envelope", 69]] as const)
    .map(([id, name, kind, maxStress]) => ({ id, name, kind, summary: staticResults("run-1", maxStress).summary, fields: staticResults("run-1", maxStress).fields }));
  return { ...staticResults("run-1"), variants: cases, variantRefs: cases.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "down" } as LocalResultBundle;
}

/** The summary of a solve that says where its stress is. */
function judged(summary: StructuralResultSummary, stress: number): StructuralResultSummary {
  const { provenance } = computedResults("run-1").summary as StructuralResultSummary;
  return { ...summary, provenance, solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 1, elements: 1, totalDofs: 3, freeDofs: 3 }, equations: { residual: 0, residualKind: "relative_residual", equilibriumError: 0 }, stress: { elementPeak: stress, regions: { rest: { stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] } } } } };
}

async function show(bundle = staticResults("run-1"), viewer: Partial<ViewerState> = {}, goal?: StudyGoal, type?: Parameters<typeof sampleProject>[0]) {
  const sample = await sampleProject(type);
  const { displayModel } = sample;
  const project = { ...sample.project, studies: sample.project.studies.map((study) => ({ ...study, ...(goal ? { goal } : {}) }) as Study) };
  const workspace = createWorkspace();
  const { store } = workspace;
  store.update((state) => ({ ...patchSlice(state, "viewer", viewer), document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "results", openEntry: null } }));
  store.update((state) => {
    const signature = runInputsSignature(project, studyOf(state)!, displayModel);
    return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
  });
  const view = (current: Workspace) => <WorkspaceContext value={current}><ResultBar /></WorkspaceContext>;
  render(view(workspace));
  return { workspace, store, viewer: () => store.getState().viewer, viewMode: () => workspace.select.viewMode(store.getState()) };
}

const bar = () => within(screen.getByRole("group", { name: "What the part shows" }));
const button = (name: string | RegExp) => bar().getByRole<HTMLButtonElement>("button", { name });
const cases = () => within(bar().getByRole("group", { name: "Load case" })).getAllByRole<HTMLButtonElement>("button");

/** Gives the bar this much room, where each of its buttons needs 100, each whole name of a case 20 and each figure 30. */
function roomFor(width: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    const figures = [...this.querySelectorAll("small")].filter((item) => /\d/.test(item.textContent!)).length;
    return 100 * this.querySelectorAll("button").length + 30 * figures + (this.classList.contains("short") ? 0 : 20 * this.querySelectorAll(".result-bar-case").length);
  });
}

describe("what the colors show", () => {
  test("is chosen from one menu, which joins the stress measures and the other quantities", async () => {
    const bundle = staticResults("run-1");
    const tensorValues = [1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0];
    const { viewer } = await show({ ...bundle, fields: [{ ...bundle.fields[0]!, tensorValues }, bundle.fields[1]!] });
    fireEvent.click(button("Colors show: Stress, von Mises"));
    const items = () => screen.getAllByRole("menuitemradio").map((item) => item.querySelector("span")!.firstChild!.textContent);
    expect(items()).toEqual(["Stress, von Mises", "Stress, σ₁", "Stress, σ₃", "Stress, max shear", "Displacement", "Safety factor", "Part", "Mesh"]);
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Stress, max shear/ }));
    expect(viewer()).toMatchObject({ resultMode: "stress", stressComponent: "max_shear" });
    fireEvent.click(button("Colors show: Stress, max shear"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Displacement/ }));
    expect(viewer()).toMatchObject({ resultMode: "displacement", stressComponent: "max_shear" });
    expect(button("Colors show: Displacement")).toBeTruthy();
  });

  test("lists only von Mises stress where the result has no tensor", async () => {
    await show();
    fireEvent.click(button("Colors show: Stress, von Mises"));
    expect(screen.queryByRole("menuitemradio", { name: /σ/ })).toBeNull();
  });
});

/** Three cases with the stress of each part of the part, of which Side carries the most. */
function judgedCases(): LocalResultBundle {
  const solved = threeCases();
  return { ...computedResults("run-1"), ...solved, summary: computedResults("run-1").summary, variants: solved.variants!.map((variant, index) => ({ ...variant, summary: judged(variant.summary as StructuralResultSummary, [3, 69, 6, 69][index]!) })) } as LocalResultBundle;
}

describe("load cases", () => {
  test("are tabs with their safety factor, the lowest marked as the worst", async () => {
    const { workspace } = await show(threeCases());
    expect(cases().map((tab) => tab.textContent)).toEqual(["Down92", "Side4 worst", "Wind46", "All cases · envelope"]);
    expect(cases().map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect(cases()[1]!.getAttribute("aria-label")).toBe("Side: Safety factor 4, the worst");
    expect(cases()[1]!.title).toBe("Side: Safety factor 4, the worst. Ctrl-click compares it with the shown case");
    await act(async () => { fireEvent.click(cases()[2]!); });
    expect(workspace.select.resultData(workspace.store.getState())!.activeVariantId).toBe("wind");
    expect(cases()[2]!.getAttribute("aria-pressed")).toBe("true");
  });

  test("a case that misses the goal has the sign of a miss and says so", async () => {
    await show(judgedCases(), {}, { safetyFactor: 5 });
    expect(cases().map((tab) => tab.className)).toEqual(["", "missed", "", ""]);
    expect(cases()[1]!.querySelector("svg")).toBeTruthy();
    expect(cases()[1]!.getAttribute("aria-label")).toBe("Side: Safety factor 4, the worst, misses the goal");
  });

  test("are not shown for one", async () => {
    await show();
    expect(bar().queryByRole("group", { name: "Load case" })).toBeNull();
  });

  // Ten buttons at most: the quantity, four cases, bent, its scale, mesh, compare and View.
  test.each([
    [1170, "whole names", ["Down92", "Side4 worst", "Wind46", "All cases · envelope"], false],
    [1090, "every figure", ["Down92", "Side4 worst", "Wind46", "All cases · envelope"], false],
    [990, "every figure, without the scale of the bent shape", ["Down92", "Side4 worst", "Wind46", "All cases · envelope"], false],
    [960, "the figures of the shown one and the worst", ["Down92", "Side4 worst", "Wind", "All cases · envelope"], false],
    [900, "the switches", ["Down", "Sideworst", "Wind", "All cases · envelope"], false],
    [600, "all cases", ["Down", "Sideworst", "Wind", "All cases · envelope"], true],
    [500, "the shown one and the worst", ["Down", "Sideworst", "+2"], true],
    [300, "the shown one", ["Downnot the worst"], true]
  ])("give way in a bar of %i, which keeps %s", async (room, _kept, words, switchesInMenu) => {
    roomFor(room);
    await show(threeCases(), { showDeformed: true });
    expect(cases().map((tab) => tab.textContent)).toEqual(words);
    expect(screen.getByRole("group", { name: "What the part shows" }).classList.contains("short")).toBe(room < 1170);
    expect(bar().queryByRole("button", { name: "Mesh" }) === null).toBe(switchesInMenu);
    const scale = { name: /^Scale of the bent shape/ };
    expect(bar().queryByRole("button", scale) !== null).toBe(room >= 1090);
    fireEvent.click(button("View"));
    expect(screen.queryByRole("menuitem", scale) !== null).toBe(room < 1090);
    expect(screen.queryByRole("menuitemcheckbox", { name: /^Mesh/ }) !== null).toBe(switchesInMenu);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    if (words.length === 4) return;
    fireEvent.click(cases().at(-1)!);
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(words.length === 1 ? 4 : 2);
  });

  test("where only the shown one fits, its button says how it compares", async () => {
    roomFor(300);
    await show(threeCases());
    expect(button("Load case: Down, not the worst").getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(button(/^Load case/));
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Side/ })); });
    expect(button("Load case: Side, the worst").textContent).toBe("Sidethe worst");
  });

  test("in the narrowest bar the words beside the name go, and the name stays", async () => {
    roomFor(290);
    await show(threeCases());
    const menu = button("Load case: Down, not the worst");
    expect(menu.textContent).toBe("Down");
    expect(menu.querySelector(".result-bar-case")!.classList.contains("whole")).toBe(true);
  });

  test("where only the shown one fits, a miss leaves room for its name", async () => {
    roomFor(300);
    await show(judgedCases(), {}, { safetyFactor: 100 });
    expect(button("Load case: Down, not the worst, misses the goal").textContent).toBe("Downnot the worst");
  });

  test("show the start of a short name where even that does not fit", async () => {
    await show(threeCases());
    expect(cases()[0]!.querySelector(".result-bar-case")!.firstElementChild!.textContent).toBe("Down");
  });

  test("keep the end of a name they shorten: it is what tells them apart", async () => {
    const bundle = threeCases();
    const names = ["Operating load, valve closed, hot", "Operating load, valve open, cold"];
    const renamed = <T extends { name: string }>(items: readonly T[]) => items.map((item, index) => ({ ...item, name: names[index] ?? item.name }));
    await show({ ...bundle, variants: renamed(bundle.variants!), variantRefs: renamed(bundle.variantRefs!) } as LocalResultBundle);
    expect(cases().slice(0, 2).map((tab) => tab.querySelector(".result-bar-case")!.lastElementChild!.textContent)).toEqual([" closed, hot", " open, cold"]);
    expect(cases()[0]!.getAttribute("aria-label")).toContain(names[0]);
  });

  test("stay while the part is shown without its result, and one of them brings it back", async () => {
    const { workspace, viewMode } = await show(threeCases());
    fireEvent.click(button(/^Colors show/));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Part/ }));
    expect(cases()).toHaveLength(4);
    await act(async () => { fireEvent.click(cases()[1]!); });
    expect(viewMode()).toBe("results");
    expect(workspace.select.resultData(workspace.store.getState())!.activeVariantId).toBe("side");
  });
});

describe("a load case that the last run did not solve", () => {
  const shown = async () => {
    const { workspace, store, viewMode } = await show(threeCases());
    act(() => {
      workspace.documents.loadTable.add();
      showLoadCase(workspace, loadColumns(studyOf(store.getState())!).at(-1)!.id);
    });
    return viewMode;
  };

  test("leaves the tabs of the others up", async () => {
    const viewMode = await shown();
    expect(viewMode()).toBe("model");
    expect(cases().map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "false"]);
    await act(async () => { fireEvent.click(cases()[0]!); });
    expect(cases()[0]!.getAttribute("aria-pressed")).toBe("true");
  });

  test("is named where there is one button for all", async () => {
    roomFor(300);
    await shown();
    expect(button("Load case: Case 2, not solved").textContent).toBe("Case 2not solved");
    fireEvent.click(button(/^Load case/));
    expect(screen.getAllByRole("menuitemradio").some((item) => item.getAttribute("aria-checked") === "true")).toBe(false);
  });
});

describe("the focus", () => {
  test("goes back to the menu of the load cases after a choice made the bar fit anew", async () => {
    roomFor(500);
    await show(threeCases());
    button("2 more load cases").focus();
    fireEvent.click(button("2 more load cases"));
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Wind/ })); });
    expect(cases().map((tab) => tab.textContent)).toEqual(["Sideworst", "Wind", "+2"]);
    expect(document.activeElement).toBe(button("Wind: Safety factor 46"));
  });

  test("stays at the end of the bar after Bent and after the scale of the bent shape", async () => {
    roomFor(250);
    const { viewer } = await show();
    button(/^View/).focus();
    fireEvent.click(button(/^View/));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^Bent shape/ }));
    expect(viewer().showDeformed).toBe(true);
    expect(document.activeElement).toBe(button(/^View/));

    fireEvent.click(button(/^View/));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Scale of the bent shape/ }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "True scale" }));
    fireEvent.keyDown(dialog.getByRole("button", { name: "True scale" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button(/^View/));
  });

  test("is not taken from elsewhere when the bar fits anew", async () => {
    const { workspace } = await show(threeCases());
    button("Bent").focus();
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    act(() => void workspace.entries.remove({ kind: "load", id: studyOf(workspace.store.getState())!.loads[0]!.id }));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});

test("keys are named only while single keys are on", async () => {
  const { store } = await show();
  const hints = () => [button("Bent").title, button("Bent").getAttribute("aria-keyshortcuts"), button("Mesh").title];
  expect(hints()).toEqual(["Draw the part as it moves (B)", "B", "Draw the edges of the elements over the colors (E)"]);
  act(() => store.update((state) => patchSlice(state, "preferences", { singleKeyShortcuts: false })));
  expect(hints()).toEqual(["Draw the part as it moves", null, "Draw the edges of the elements over the colors"]);
  fireEvent.click(button(/^Colors show/));
  expect(document.querySelector(".popup-menu kbd")).toBeNull();
});

describe("how the part is drawn", () => {
  test("bent, with its scale, and with the mesh", async () => {
    const { viewer } = await show();
    expect(bar().queryByRole("button", { name: /^Scale/ })).toBeNull();
    fireEvent.click(button("Bent"));
    fireEvent.click(button("Mesh"));
    expect(viewer()).toMatchObject({ showDeformed: true, showElementEdges: true });
    expect([button("Bent"), button("Mesh")].map((item) => item.getAttribute("aria-pressed"))).toEqual(["true", "true"]);

    fireEvent.click(button(/^Scale of the bent shape/));
    const dialog = within(screen.getByRole("dialog", { name: "Scale of the bent shape" }));
    expect(dialog.getByRole("button", { name: "Automatic" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(dialog.getByRole("button", { name: "True scale" }));
    expect(button("Scale of the bent shape: × 1.0")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Factor" }));
    const factor = dialog.getByRole<HTMLInputElement>("spinbutton", { name: /^Times the real movement/ });
    fireEvent.change(factor, { target: { value: "20 mm" } });
    fireEvent.blur(factor);
    expect(dialog.getByRole("alert").textContent).toContain("mm measures length");
    fireEvent.change(factor, { target: { value: "20×" } });
    fireEvent.blur(factor);
    expect(viewer().deformationScaleMode).toEqual({ factor: 20 });
    fireEvent.keyDown(factor, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a preview of a complex part is not bent, and the switch says why", async () => {
    const bundle = staticResults("run-1");
    const provenance = { kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" };
    await show({ ...bundle, summary: { ...bundle.summary, provenance } as LocalResultBundle["summary"] }, { showDeformed: true });
    expect(button("Bent").disabled).toBe(true);
    expect(button("Bent").title).toContain("not solved on the real shape of the part");
    expect(bar().queryByRole("button", { name: /^Scale/ })).toBeNull();
  });

  test("without the result, from the menu that also brings it back", async () => {
    const { viewMode } = await show();
    const choose = (from: string, name: RegExp) => {
      button(`Colors show: ${from}`).focus();
      fireEvent.click(button(`Colors show: ${from}`));
      fireEvent.click(screen.getByRole("menuitemradio", { name }));
    };
    choose("Stress, von Mises", /^Part/);
    expect(viewMode()).toBe("model");
    expect(bar().getAllByRole("button")).toEqual([button("Colors show: Part"), button("View")]);
    expect(document.activeElement).toBe(button("Colors show: Part"));
    choose("Part", /^Mesh/);
    expect(viewMode()).toBe("mesh");
    choose("Mesh", /^Displacement/);
    expect(viewMode()).toBe("results");
    expect(button("Bent")).toBeTruthy();
  });

  test("from the View menu, where the bar is narrow", async () => {
    roomFor(250);
    const { viewer } = await show(undefined, { showDeformed: true });
    fireEvent.click(button(/^View/));
    expect(screen.getByRole("menuitemcheckbox", { name: /^Bent shape/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^Mesh/ }));
    expect(viewer().showElementEdges).toBe(true);
  });
});

test("a frequency response says at which frequency the part is drawn, where there is room", async () => {
  const bundle = { ...computedResults("run-1"), summary: harmonicSummary } as LocalResultBundle;
  await show(bundle);
  expect(bar().getByText("at 120 Hz, where it moves most")).toBeTruthy();
  cleanup();
  roomFor(200);
  await show(bundle);
  expect(bar().queryByText(/where it moves most/)).toBeNull();
});

/** Shapes of a vibration run. */
function shapesOf(frequencies: readonly number[]): LocalResultBundle {
  const modes = frequencies.map((frequencyHz, index) => ({ modeIndex: index + 1, frequencyHz, eigenvalue: 1, scaledResidual: 1e-8, fieldId: `mode-${index + 1}` }));
  return {
    ...computedResults("run-1"),
    summary: { analysisType: "modal_analysis", requestedModeCount: modes.length, convergedModeCount: modes.length, modes, provenance: computedResults("run-1").summary.provenance },
    fields: modes.map(({ modeIndex, frequencyHz }) => ({ id: `mode-${modeIndex}`, runId: "run-1", type: "mode_shape", location: "node", surfaceMeshRef: "surface-1", values: [0, 1, 1], vectors: [[0, 0, 0], [1, 0, 0], [1, 0, 0]], min: 0, max: 1, units: "normalized", modeIndex, frequencyHz }))
  } as LocalResultBundle;
}

describe("shapes", () => {
  const shapes = () => within(bar().getByRole("group", { name: "Shape" })).getAllByRole<HTMLButtonElement>("button");

  test("are tabs with their frequency, and always drawn bent", async () => {
    const { store, workspace, viewer } = await show(shapesOf([30.92, 61.47, 192.2]), { resultMode: "mode_shape", showDeformed: false });
    expect(button("Colors show: Vibration shape")).toBeTruthy();
    expect(shapes().map((item) => [item.getAttribute("aria-label"), item.textContent])).toEqual([["Shape 1, 30.92 Hz", "130.92 Hz"], ["Shape 2, 61.47 Hz", "261.47 Hz"], ["Shape 3, 192.2 Hz", "3192.2 Hz"]]);
    act(() => workspace.viewer.setPlainView("mesh"));
    fireEvent.click(shapes()[1]!);
    expect(viewer().modeIndex).toBe(2);
    expect(workspace.select.viewMode(store.getState())).toBe("results");
    expect(shapes().map((item) => item.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(bar().queryByRole("button", { name: "Bent" })).toBeNull();
    expect(workspace.select.drawnBent(store.getState())).toBe(true);
    expect(button("How far the shape is drawn: Drawn × 1.8")).toBeTruthy();
  });

  test("that miss the goal say so", async () => {
    const { store } = await show(shapesOf([30.92, 61.47, 192.2]), { resultMode: "mode_shape" }, undefined, "modal_analysis");
    act(() => store.update((state) => patchSlice(state, "answerRule", { judge: analysisAnswerFor })));
    act(() => store.update((state) => patchSlice(state, "document", { project: { ...state.document.project!, studies: state.document.project!.studies.map((study) => ({ ...study, goal: { clearBandHz: [50, 70] } }) as Study) } })));
    expect(shapes().map((item) => item.getAttribute("aria-label"))).toEqual(["Shape 1, 30.92 Hz", "Shape 2, 61.47 Hz, misses the goal", "Shape 3, 192.2 Hz"]);
    expect(shapes()[1]!.querySelector("svg.missed, svg")).not.toBeNull();
  });

  test("leave their frequencies first in a narrow bar, then share one menu", async () => {
    roomFor(840);
    await show(shapesOf([1, 2, 3, 4]), { resultMode: "mode_shape" });
    expect(shapes().map((item) => item.textContent)).toEqual(["11 Hz", "2", "3", "4"]);
    cleanup();
    roomFor(400);
    const { viewer } = await show(shapesOf([1, 2, 3, 4]), { resultMode: "mode_shape" });
    expect(shapes()).toHaveLength(1);
    fireEvent.click(button("Shape 1, 1 Hz, 4 in all"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Shape 3/ }));
    expect(viewer().modeIndex).toBe(3);
    expect(button("Shape 3, 3 Hz, 4 in all").textContent).toBe("Shape 3 of 43 Hz");
  });

  test("are one menu from seven on, however wide the bar is", async () => {
    await show(shapesOf([1, 2, 3, 4, 5, 6]), { resultMode: "mode_shape" });
    expect(shapes()).toHaveLength(6);
    cleanup();
    await show(shapesOf([1, 2, 3, 4, 5, 6, 7]), { resultMode: "mode_shape" });
    expect(shapes()).toHaveLength(1);
  });
});

test("everything is held while the figures of a report are captured", async () => {
  const { store } = await show(threeCases(), { showDeformed: true });
  act(() => store.update((state) => patchSlice(state, "exports", { capturing: true })));
  const buttons = bar().getAllByRole<HTMLButtonElement>("button");
  expect(buttons).toHaveLength(10);
  expect(buttons.every((item) => item.disabled)).toBe(true);
});

test("an outdated result can still be looked at", async () => {
  const { workspace, viewer } = await show();
  act(() => void workspace.entries.remove({ kind: "load", id: studyOf(workspace.store.getState())!.loads[0]!.id }));
  fireEvent.click(button("Bent"));
  expect(viewer().showDeformed).toBe(true);
});

test("the bar stays in every section of a study with a result, and shows the part or its mesh without one", async () => {
  const { workspace, store, viewMode } = await show();
  act(() => void workspace.selection.goToStep("loads"));
  expect(button("Colors show: Stress, von Mises")).toBeTruthy();
  act(() => store.update((state) => ({ ...state, results: {} })));
  expect(bar().getAllByRole("button")).toEqual([button("Part"), button("Mesh"), button("View")]);
  expect(button("Part").getAttribute("aria-pressed")).toBe("true");
  // The surface of this mesh comes with a run, and the button that cannot show it says so.
  expect(button("Mesh").getAttribute("aria-disabled")).toBe("true");
  expect(button("Mesh").title).toBe("This mesh is drawn once the study has run");
  fireEvent.click(button("Mesh"));
  expect(viewMode()).toBe("model");
});

describe("the View menu", () => {
  const open = () => { fireEvent.click(button("View")); };
  const names = () => [...screen.getByRole("menu").querySelectorAll("button")].map((item) => item.querySelector("span")!.firstChild!.textContent);
  const camera = ["Fit the part", "Look along X", "Look along Y", "Look along Z", "Perspective", "Section"];

  test("has the camera and the section, and the dimensions where something draws them", async () => {
    const { store, workspace, viewer } = await show();
    open();
    expect(names()).toEqual(camera);
    expect(screen.getByRole("menuitem", { name: /^Fit the part/ }).querySelector("kbd")!.textContent).toBe("H");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Perspective" }));
    expect(viewer().projectionMode).toBe("orthographic");
    open();
    expect(screen.getByRole("menuitemcheckbox", { name: "Perspective" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("menuitem", { name: "Look along Y" }));
    act(() => workspace.viewer.setPlainView("model"));
    open();
    expect(names()).toEqual([...camera, "Dimensions"]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    act(() => store.update((state) => ({ ...state, results: {} })));
    open();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Dimensions" }));
    open();
    expect(screen.getByRole("menuitemcheckbox", { name: "Dimensions" }).getAttribute("aria-checked")).toBe("true");
  });

  test("is walked with the arrow keys, from the first to the last and round", async () => {
    await show();
    button("View").focus();
    open();
    const walked = camera.map(() => {
      const name = document.activeElement!.querySelector("span")!.firstChild!.textContent;
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      return name;
    });
    expect(walked).toEqual(camera);
    expect(document.activeElement!.textContent).toContain("Fit the part");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(button("View"));
  });
});
