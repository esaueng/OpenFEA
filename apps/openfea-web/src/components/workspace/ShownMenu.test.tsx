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
import { ShownMenus } from "./ShownMenu";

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
  const view = (current: Workspace) => <WorkspaceContext value={current}><ShownMenus /></WorkspaceContext>;
  render(view(workspace));
  return { workspace, store, viewer: () => store.getState().viewer, viewMode: () => workspace.select.viewMode(store.getState()) };
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const inSwitch = () => within(screen.getByRole("group", { name: "What the part shows" })).getAllByRole<HTMLButtonElement>("button");
const isOn = () => inSwitch().filter((item) => item.getAttribute("aria-pressed") === "true").map((item) => item.getAttribute("aria-label"));
const more = () => fireEvent.click(button(/^The part shows/));
const choose = (role: "menuitem" | "menuitemradio" | "menuitemcheckbox", name: string | RegExp) => fireEvent.click(screen.getByRole(role, { name }));
const close = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
const names = () => [...screen.getByRole("menu").querySelectorAll("button")].map((item) => item.querySelector("span")!.firstChild!.textContent);

describe("what the part shows", () => {
  test("is one of a switch, and the menu beside it has the rest", async () => {
    const bundle = staticResults("run-1");
    const tensorValues = [1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0];
    const { viewer, viewMode } = await show({ ...bundle, fields: [{ ...bundle.fields[0]!, tensorValues }, bundle.fields[1]!] });
    expect(inSwitch().map((item) => item.getAttribute("aria-label"))).toEqual(["Part", "Stress", "Movement", "Safety factor"]);
    expect(isOn()).toEqual(["Stress"]);
    expect(button("The part shows: Stress, von Mises").textContent).toBe("More");
    more();
    expect(screen.getAllByRole("menuitemradio").map((item) => item.querySelector("span")!.firstChild!.textContent)).toEqual(["Stress, von Mises", "Stress, σ₁", "Stress, σ₃", "Stress, max shear", "Movement", "Safety factor", "Part", "Mesh"]);
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    choose("menuitemradio", /^Stress, max shear/);
    expect(viewer()).toMatchObject({ resultMode: "stress", stressComponent: "max_shear" });
    expect(isOn()).toEqual([]);
    expect(button("The part shows: Stress, max shear").textContent).toBe("Stress, max shear");
    fireEvent.click(button("Movement"));
    expect(viewer()).toMatchObject({ resultMode: "displacement", stressComponent: "max_shear" });
    fireEvent.click(button("Part"));
    expect(viewMode()).toBe("model");
    expect(isOn()).toEqual(["Part"]);
    more();
    choose("menuitemradio", /^Mesh/);
    expect(viewMode()).toBe("mesh");
    fireEvent.click(button("Stress"));
    expect(viewMode()).toBe("results");
  });

  test("lists only von Mises stress where the result has no tensor", async () => {
    await show();
    more();
    expect(screen.queryByRole("menuitemradio", { name: /σ/ })).toBeNull();
  });

  test("is the part or its mesh without a result, in every section", async () => {
    const { workspace, store, viewMode } = await show();
    act(() => void workspace.selection.goToStep("loads"));
    expect(isOn()).toEqual(["Stress"]);
    act(() => store.update((state) => ({ ...state, results: {} })));
    expect(inSwitch()).toEqual([button("Part"), button("Mesh")]);
    expect(isOn()).toEqual(["Part"]);
    // The surface of this mesh comes with a run, and the button that cannot show it says so.
    expect(button("Mesh").getAttribute("aria-disabled")).toBe("true");
    expect(button("Mesh").title).toBe("This mesh is drawn once the study has run");
    fireEvent.click(button("Mesh"));
    expect(viewMode()).toBe("model");
  });

  test("an outdated result can still be looked at", async () => {
    const { workspace, viewer } = await show();
    act(() => void workspace.entries.remove({ kind: "load", id: studyOf(workspace.store.getState())!.loads[0]!.id }));
    fireEvent.click(button("Movement"));
    expect(viewer().resultMode).toBe("displacement");
  });
});

/** Three cases with the stress of each part of the part, of which Side carries the most. */
function judgedCases(): LocalResultBundle {
  const solved = threeCases();
  return { ...computedResults("run-1"), ...solved, summary: computedResults("run-1").summary, variants: solved.variants!.map((variant, index) => ({ ...variant, summary: judged(variant.summary as StructuralResultSummary, [3, 69, 6, 69][index]!) })) } as LocalResultBundle;
}

describe("load cases", () => {
  const cases = () => {
    fireEvent.click(button(/^Load case/));
    return screen.getAllByRole("menuitemradio");
  };

  test("share one menu, whose button says how the shown one compares", async () => {
    const { workspace } = await show(threeCases());
    expect(button("Load case: Down, not the worst").textContent).toBe("Down");
    button(/^Load case/).focus();
    const items = cases();
    expect(items.slice(0, 3).map((item) => item.textContent)).toEqual(["DownSafety factor 92", "SideSafety factor 4, the worst", "WindSafety factor 46"]);
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false"]);
    await act(async () => { fireEvent.click(items[1]!); });
    expect(workspace.select.resultData(workspace.store.getState())!.activeVariantId).toBe("side");
    expect(button("Load case: Side, the worst")).toBeTruthy();
    expect(document.activeElement).toBe(button(/^Load case/));
  });

  test("a case that misses the goal has the sign of a miss and says so", async () => {
    await show(judgedCases(), {}, { safetyFactor: 5 });
    expect(button(/^Load case/).querySelector(".missed")).toBeNull();
    expect(cases()[1]!.textContent).toContain("misses the goal");
    await act(async () => choose("menuitemradio", /^Side/));
    expect(button("Load case: Side, the worst, misses the goal").querySelector(".missed")).toBeTruthy();
  });

  test("are not shown for one", async () => {
    await show();
    expect(screen.queryByRole("button", { name: /^Load case/ })).toBeNull();
  });

  test("keep the end of a name they shorten: it is what tells them apart", async () => {
    const bundle = threeCases();
    const renamed = <T extends { name: string }>(items: readonly T[]) => items.map((item, index) => (index ? item : { ...item, name: "Operating load, valve closed, hot" }));
    await show({ ...bundle, variants: renamed(bundle.variants!), variantRefs: renamed(bundle.variantRefs!) } as LocalResultBundle);
    expect(button(/^Load case: Operating load, valve closed, hot/).querySelector(".result-bar-case")!.lastElementChild!.textContent).toBe(" closed, hot");
  });

  test("one of them brings the result back on the plain part", async () => {
    const { workspace, viewMode } = await show(threeCases());
    fireEvent.click(button("Part"));
    const items = cases();
    await act(async () => { fireEvent.click(items[1]!); });
    expect(viewMode()).toBe("results");
    expect(workspace.select.resultData(workspace.store.getState())!.activeVariantId).toBe("side");
  });

  test("one that the last run did not solve is named, and none is chosen", async () => {
    const { workspace, store, viewMode } = await show(threeCases());
    act(() => {
      workspace.documents.loadTable.add();
      showLoadCase(workspace, loadColumns(studyOf(store.getState())!).at(-1)!.id);
    });
    expect(viewMode()).toBe("model");
    expect(button("Load case: Case 2, not solved").textContent).toBe("Case 2");
    expect(cases().some((item) => item.getAttribute("aria-checked") === "true")).toBe(false);
  });
});

describe("how the part is drawn", () => {
  test("bent, with its scale, and with the mesh, from the menu that keeps the focus", async () => {
    const { viewer } = await show();
    button(/^The part shows/).focus();
    more();
    expect(screen.queryByRole("menuitem", { name: /^Scale/ })).toBeNull();
    choose("menuitemcheckbox", /^Bent shape/);
    more();
    choose("menuitemcheckbox", /^Mesh over the colors/);
    expect(viewer()).toMatchObject({ showDeformed: true, showElementEdges: true });
    expect(document.activeElement).toBe(button(/^The part shows/));

    more();
    choose("menuitem", /^Scale of the bent shape/);
    const dialog = within(screen.getByRole("dialog", { name: "Scale of the bent shape" }));
    expect(dialog.getByRole("button", { name: "Automatic" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(dialog.getByRole("button", { name: "True scale" }));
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
    more();
    expect(screen.getByRole("menuitem", { name: /^Scale of the bent shape/ }).textContent).toContain("× 20");
  });

  test("a preview of a complex part is not bent, and the menu says why", async () => {
    const bundle = staticResults("run-1");
    const provenance = { kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" };
    await show({ ...bundle, summary: { ...bundle.summary, provenance } as LocalResultBundle["summary"] }, { showDeformed: true });
    more();
    expect(screen.getByRole("menuitemcheckbox", { name: /^Bent shape/ }).textContent).toContain("not solved on the real shape of the part");
    expect(screen.queryByRole("menuitem", { name: /^Scale/ })).toBeNull();
  });

  test("keys are named only while single keys are on", async () => {
    const { store } = await show();
    more();
    expect([...document.querySelectorAll(".popup-menu kbd")].map((key) => key.textContent)).toEqual(expect.arrayContaining(["B", "E", "C", "H"]));
    close();
    act(() => store.update((state) => patchSlice(state, "preferences", { singleKeyShortcuts: false })));
    more();
    expect(document.querySelector(".popup-menu kbd")).toBeNull();
  });

  test("has the camera and the section, and the dimensions where something draws them", async () => {
    const { workspace, viewer } = await show();
    const camera = ["Fit the part", "Look along X", "Look along Y", "Look along Z", "Perspective", "Section"];
    const help = ["All labels", "Faces not in sight"];
    more();
    expect(names().slice(names().indexOf("Fit the part"))).toEqual([...camera, ...help]);
    choose("menuitemcheckbox", "Perspective");
    expect(viewer().projectionMode).toBe("orthographic");
    act(() => workspace.viewer.setPlainView("model"));
    more();
    expect(names().slice(names().indexOf("Fit the part"))).toEqual([...camera, "Dimensions", ...help]);
    choose("menuitemcheckbox", /^Faces not in sight/);
    expect(viewer().showHiddenFaces).toBe(true);
  });

  test("is walked with the arrow keys, from the first to the last and round", async () => {
    await show();
    button(/^The part shows/).focus();
    more();
    const all = names();
    const first = document.activeElement;
    const walked = all.map(() => {
      const name = document.activeElement!.querySelector("span")!.firstChild!.textContent;
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      return name;
    });
    expect(walked).toEqual(all);
    expect(document.activeElement).toBe(first);
    close();
    expect(document.activeElement).toBe(button(/^The part shows/));
  });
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
  test("share one menu with their frequency, and are always drawn bent", async () => {
    const { store, workspace, viewer } = await show(shapesOf([30.92, 61.47, 192.2]), { resultMode: "mode_shape", showDeformed: false });
    expect(button("Shape 1, 30.92 Hz, 3 in all").textContent).toBe("Shape 130.92 Hz");
    act(() => workspace.viewer.setPlainView("mesh"));
    fireEvent.click(button(/^Shape 1/));
    choose("menuitemradio", /^Shape 2/);
    expect(viewer().modeIndex).toBe(2);
    expect(workspace.select.viewMode(store.getState())).toBe("results");
    expect(workspace.select.drawnBent(store.getState())).toBe(true);
    more();
    expect(screen.queryByRole("menuitemcheckbox", { name: /^Bent shape/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /^How far the shape is drawn/ }).textContent).toContain("Drawn × 1.8");
  });

  test("that miss the goal say so", async () => {
    const { store } = await show(shapesOf([30.92, 61.47, 192.2]), { resultMode: "mode_shape" }, undefined, "modal_analysis");
    act(() => store.update((state) => patchSlice(state, "answerRule", { judge: analysisAnswerFor })));
    act(() => store.update((state) => patchSlice(state, "document", { project: { ...state.document.project!, studies: state.document.project!.studies.map((study) => ({ ...study, goal: { clearBandHz: [50, 70] } }) as Study) } })));
    fireEvent.click(button("Shape 1, 30.92 Hz, 3 in all"));
    choose("menuitemradio", /^Shape 2.*misses the goal/);
    expect(button("Shape 2, 61.47 Hz, misses the goal, 3 in all").querySelector(".missed")).toBeTruthy();
  });
});

test("everything is held while the figures of a report are captured", async () => {
  const { store } = await show(threeCases(), { showDeformed: true });
  act(() => store.update((state) => patchSlice(state, "exports", { capturing: true })));
  const buttons = screen.getAllByRole<HTMLButtonElement>("button");
  expect(buttons).toHaveLength(6);
  expect(buttons.every((item) => item.disabled)).toBe(true);
});
