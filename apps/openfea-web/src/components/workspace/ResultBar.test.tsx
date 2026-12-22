// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LocalResultBundle } from "../../projectFile";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { sampleProject, staticResults } from "../../state/testSupport";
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

async function show(bundle = staticResults("run-1"), viewer: Partial<ViewerState> = {}) {
  const { project, displayModel } = await sampleProject();
  const workspace = createWorkspace();
  const { store } = workspace;
  store.update((state) => ({ ...patchSlice(state, "viewer", { viewMode: "results", ...viewer }), document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "results", openEntry: null } }));
  store.update((state) => {
    const signature = runInputsSignature(project, studyOf(state)!, displayModel);
    return { ...state, results: resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run-1", bundle, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) };
  });
  const view = (current: Workspace) => <WorkspaceContext value={current}><ResultBar /></WorkspaceContext>;
  render(view(workspace));
  return { workspace, store, viewer: () => store.getState().viewer };
}

const bar = () => within(screen.getByRole("group", { name: "What the part shows" }));
const button = (name: string | RegExp) => bar().getByRole<HTMLButtonElement>("button", { name });
const cases = () => within(bar().getByRole("group", { name: "Load case" })).getAllByRole<HTMLButtonElement>("button");

/** Gives the bar this much room, where each of its buttons needs 100 and each figure 30. */
function roomFor(width: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return 100 * this.querySelectorAll("button").length + 30 * this.querySelectorAll("small:not(.result-bar-worst)").length;
  });
}

describe("what the colors show", () => {
  test("is chosen from one menu, which joins the stress measures and the other quantities", async () => {
    const bundle = staticResults("run-1");
    const tensorValues = [1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0];
    const { viewer } = await show({ ...bundle, fields: [{ ...bundle.fields[0]!, tensorValues }, bundle.fields[1]!] });
    fireEvent.click(button("Colors show: Stress, von Mises"));
    const items = () => screen.getAllByRole("menuitemradio").map((item) => item.querySelector("span")!.firstChild!.textContent);
    expect(items()).toEqual(["Stress, von Mises", "Stress, σ₁", "Stress, σ₃", "Stress, max shear", "Displacement", "Safety factor"]);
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

describe("load cases", () => {
  test("are tabs with their safety factor, the lowest marked as the worst", async () => {
    const { workspace } = await show(threeCases());
    expect(cases().map((tab) => tab.textContent)).toEqual(["Down92", "Side4worst", "Wind46", "All cases · envelope4"]);
    expect(cases().map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect(cases()[1]!.title).toBe("Side: Safety factor 4, the worst");
    await act(async () => { fireEvent.click(cases()[2]!); });
    expect(workspace.select.resultData(workspace.store.getState())!.activeVariantId).toBe("wind");
    expect(cases()[2]!.getAttribute("aria-pressed")).toBe("true");
  });

  test("are not shown for one", async () => {
    await show();
    expect(bar().queryByRole("group", { name: "Load case" })).toBeNull();
  });

  // Nine buttons at most: the quantity, four cases, bent, its scale, mesh and hide.
  test.each([
    [1020, ["Down92", "Side4worst", "Wind46", "All cases · envelope4"], false],
    [900, ["Down", "Sideworst", "Wind", "All cases · envelope"], false],
    [600, ["Down", "Sideworst", "Wind", "All cases · envelope"], true],
    [500, ["Down", "All cases · envelope", "+2"], true],
    [300, ["All cases · envelope"], true]
  ])("give way in a bar of %i, and the shown one always stands in it", async (room, words, switchesInMenu) => {
    roomFor(room);
    await show({ ...threeCases(), activeVariantId: "all" }, { showDeformed: true });
    expect(cases().map((tab) => tab.textContent)).toEqual(words);
    expect(Boolean(bar().queryByRole("button", { name: /^View/ }))).toBe(switchesInMenu);
    if (words.length === 4) return;
    fireEvent.click(cases().at(-1)!);
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(words.length === 1 ? 4 : 2);
  });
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
    expect(button("Bent").title).toContain("mesh does not match this geometry");
    expect(bar().queryByRole("button", { name: /^Scale/ })).toBeNull();
  });

  test("without the result, and the bar stays to bring it back", async () => {
    const { viewer } = await show();
    fireEvent.click(button("Hide"));
    expect(viewer().viewMode).toBe("model");
    expect(bar().getAllByRole("button")).toHaveLength(1);
    expect(document.activeElement).toBe(button("Show the result"));
    fireEvent.click(button("Show the result"));
    expect(viewer().viewMode).toBe("results");
  });

  test("from the View menu, which leaves the focus on what undoes it", async () => {
    roomFor(250);
    const { viewer } = await show(undefined, { showDeformed: true });
    fireEvent.click(button(/^View/));
    expect(screen.getByRole("menuitemcheckbox", { name: /^Bent shape/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^Mesh/ }));
    expect(viewer().showElementEdges).toBe(true);
    fireEvent.click(button(/^View/));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide the result" }));
    expect(document.activeElement).toBe(button("Show the result"));
  });
});

test("everything is held while the figures of a report are captured", async () => {
  const { store } = await show(threeCases(), { showDeformed: true });
  act(() => store.update((state) => patchSlice(state, "exports", { capturing: true })));
  const buttons = bar().getAllByRole<HTMLButtonElement>("button");
  expect(buttons).toHaveLength(9);
  expect(buttons.every((item) => item.disabled)).toBe(true);
});

test("an outdated result says so and can still be looked at", async () => {
  const { workspace, viewer } = await show();
  expect(bar().queryByText("Outdated")).toBeNull();
  act(() => workspace.documents.removeLoad(studyOf(workspace.store.getState())!.loads[0]!.id));
  expect(bar().getByText("Outdated")).toBeTruthy();
  fireEvent.click(button("Bent"));
  expect(viewer().showDeformed).toBe(true);
});

test("the bar is only over a result", async () => {
  const { workspace } = await show();
  act(() => void workspace.selection.goToStep("loads"));
  expect(screen.queryByRole("group", { name: "What the part shows" })).toBeNull();
});
