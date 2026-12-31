// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MeshConvergenceRecord, MeshConvergenceRung, RunVariantResult, StressCurve, StructuralResultSummary, StressRegions } from "@openfea/schema";
import { convergenceSetupFingerprint } from "../../meshConvergence";
import type { StaticStudy } from "../../state/meshCheck";
import type { OpenEdit } from "../../state/openEdits";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { computedResults, sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../state/workspace";
import { patchSlice, sessionOf, studyOf } from "../../state/workspaceState";
import type { UnitSystem } from "../../unitDisplay";
import { OpenEditsContext } from "../panels/useOpenEdit";
import { MeshCheckTab } from "./MeshCheckTab";

afterEach(cleanup);

/** Highest at the place, a second value from the usual 4 mm on, a third from 8 mm on. */
function curve([at, beyond, far]: readonly [number, number, number]): StressCurve {
  return { usualMm: 4, meshMm: 2, steps: ([[0, at], [4, beyond], [8, far]] as const).map(([fromMm, stress]) => ({ fromMm, stress, safetyFactor: 276 / stress, pointMm: [fromMm, 0, 0] })) };
}

const regionsOf = (values: readonly [number, number, number]): StressRegions => ({
  corner: { stress: values[0], safetyFactor: 276 / values[0], pointMm: [0, 0, 0], bandMm: 4, curve: curve(values) },
  rest: { stress: values[1], safetyFactor: 276 / values[1], pointMm: [9, 0, 0] }
});

const RUN = [110, 60, 40] as const;
const MESHES = [["coarse", 700, 0.51, 80, [80, 50, 36]], ["medium", 2300, 0.513, 110, RUN], ["fine", 5000, 0.5133, 160, [160, 70, 40.4]]] as const;

const rungsOf = ({ withCorner = true } = {}): MeshConvergenceRung[] => MESHES.map(([requestedPreset, nodes, movement, peak, values]) => ({
  requestedPreset, status: "complete", actualNodeCount: nodes, actualElementCount: nodes / 2, totalDofs: nodes * 3, freeDofs: nodes * 3 - 75, actualMeshSizeMm: 25.4, elementType: "Tet10",
  peakStressSite: withCorner ? "inside_corner" : "elsewhere", maxDisplacement: movement, displacementUnits: "mm", rawElementPeakVonMises: peak, stressUnits: "MPa",
  ...(withCorner ? { regions: regionsOf(values) } : {})
}));

async function show({ record, variants = false, solved = true, withCorner = true, knowsRest = true, isMoved = false, unitSystem = "SI" }: { record?: Partial<MeshConvergenceRecord>; /** Two load cases, their sum with more stress, and the envelope. */ variants?: boolean; solved?: boolean; withCorner?: boolean; /** Whether the mesh of the run is fine enough to tell the rest from the corner. */ knowsRest?: boolean; /** A moved face in the place of the loads. */ isMoved?: boolean; unitSystem?: UnitSystem } = {}) {
  const sample = await sampleProject();
  const { loadCases: [loaded] = [], ...others } = sample.study as StaticStudy;
  const first = isMoved ? { ...loaded!, loadIds: [] } : loaded;
  const rest = isMoved ? { ...others, loads: [], constraints: [...others.constraints, { ...others.constraints[0]!, id: "moved", type: "prescribed_displacement" as const, parameters: { value: 0.5, component: "z" } }] } : others;
  const study: StaticStudy = {
    ...rest,
    loadCases: [first!, ...(variants ? [{ ...first!, id: "side", name: "Side", loadIds: ["side"] }] : [])],
    ...(variants ? { loads: [...rest.loads, { ...rest.loads[0]!, id: "side" }], loadCombinations: [{ id: "both", name: "Both", enabled: true, factors: [{ caseId: first!.id, factor: 1 }, { caseId: "side", factor: 1 }] }] } : {})
  };
  const caseId = first!.id;
  const project = { ...sample.project, unitSystem, studies: [study] };
  const checked = record ? {
    ...project,
    convergenceRecords: [{
      id: "convergence-1", studyId: study.id, caseId, createdAt: "2026-07-14T12:00:00.000Z", completedAt: "2026-07-14T12:01:00.000Z", classification: "apparent_convergence" as const,
      setupFingerprint: convergenceSetupFingerprint({ project, study, caseId, displayModel: sample.displayModel }),
      rungs: rungsOf({ withCorner }), ...record
    } as MeshConvergenceRecord]
  } : project;
  const workspace = createWorkspace();
  const { store, select, meshes, edits } = workspace;
  const sheetEdits = { ...edits, register: (edit: OpenEdit) => edits.register({ ...edit, inSheet: true }) };
  store.update((state) => ({ ...state, document: openDocument(checked, sample.displayModel), navigation: { homeRequested: false, activeStep: "results", openEntry: null } }));
  if (solved) {
    const bundle = computedResults("run-1", 110);
    const summaryOf = (values: readonly [number, number, number]) => ({
      ...bundle.summary,
      solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 2300, elements: 1150, totalDofs: 6900, freeDofs: 6825 }, equations: { residual: 0, residualKind: "relative_residual", equilibriumError: 0 }, stress: { elementPeak: 110, peakSite: withCorner ? "inside_corner" : "elsewhere", regions: withCorner ? { corner: regionsOf(values).corner!, ...(knowsRest ? { rest: regionsOf(values).rest! } : {}) } : { rest: { stress: 110, safetyFactor: 2.5, pointMm: [0, 0, 0] } } } }
    } as StructuralResultSummary);
    const summary = summaryOf(RUN);
    const solvedCases: RunVariantResult[] = variants ? [
      { id: "one", name: first!.name, kind: "case", caseId, summary, fields: bundle.fields },
      { id: "two", name: "Side", kind: "case", caseId: "side", summary: summaryOf([60, 30, 20]), fields: bundle.fields },
      { id: "both", name: "Both", kind: "combination", combinationId: "both", summary: summaryOf([170, 90, 60]), fields: bundle.fields },
      { id: "worst", name: "Worst of all", kind: "envelope", summary: summaryOf([170, 90, 60]), fields: bundle.fields }
    ] : [];
    const signature = runInputsSignature(checked, study, sample.displayModel);
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle: { ...bundle, summary, ...(variants ? { variants: solvedCases, variantRefs: solvedCases, activeVariantId: "one" } : {}) }, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) }));
  }
  const runConvergence = vi.spyOn(meshes, "runConvergence").mockResolvedValue(undefined);
  const cancelConvergence = vi.spyOn(meshes, "cancelConvergence");
  const Tab = () => <MeshCheckTab study={useWorkspaceState(studyOf) as StaticStudy} />;
  const { unmount } = render(<WorkspaceContext value={workspace}><OpenEditsContext value={sheetEdits}><Tab /></OpenEditsContext></WorkspaceContext>);
  return { workspace, store, edits, documents: workspace.documents, runs: workspace.runs, unmount, notJudged: () => select.notJudgedWithin(store.getState()), caseId, runConvergence, cancelConvergence, answer: () => select.staticAnswer(store.getState())!, judged: () => studyOf(store.getState()) as StaticStudy };
}

const line = () => screen.getByRole("slider", { name: "Judge the stress from" });
const text = () => document.body.textContent;
const table = (name: string) => screen.getByRole("table", { name });
const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);

describe("around a sharp corner", () => {
  test("one line for each mesh, named by its nodes and told apart by its dashes", async () => {
    await show({ record: {} });
    const lines = [...document.querySelectorAll(".curve-lines > g")];
    expect(lines.map((one) => one.querySelector("text")!.textContent)).toEqual(["700 nodes", "2,300 nodes", "5,000 nodes"]);
    expect(new Set(lines.map((one) => one.querySelector("path")!.getAttribute("stroke-dasharray"))).size).toBe(3);
    expect(line().getAttribute("aria-valuetext")).toBe("4 mm");
    // The table has the same values as the lines.
    const [, coarse, medium, fine] = within(table("Meshes of the check")).getAllByRole("row");
    expect(cells(fine!).slice(-2)).toEqual(["160 MPa", "70 MPa"]);
    expect(cells(coarse!).slice(-2)).toEqual(["80 MPa", "50 MPa"]);
    expect(medium!.textContent).toContain("shown on the part");
  });

  test("says in plain words from where the meshes agree, that at the corner they do not settle, and what to do", async () => {
    await show({ record: {} });
    expect(text()).toContain("From 8 mm on the two finest meshes agree. Nearer they differ, and right at the corner they do not settle.");
    expect(text()).toContain("Give the part its real fillets to know the stress there, or accept the corner if it does not matter.");
    expect(screen.getByRole("button", { name: "Use a part with fillets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept the corner…" })).toBeTruthy();
  });

  test.each([
    ["past the check where stress still rises", true],
    ["on from the run where that one is too coarse to tell the rest from the corner", false]
  ])("a finer mesh goes %s, as the check of the answer does", async (_name, goesOn) => {
    const rungs = rungsOf().map((rung) => ({ ...rung, ...(rung.requestedPreset === "fine" ? { regions: regionsOf([240, 130, 100]), rawElementPeakVonMises: 240 } : {}) }));
    const { answer, workspace } = await show({ record: { rungs }, knowsRest: goesOn });
    expect(text()).toContain("do not agree yet");
    expect(answer().next.find(({ id }) => id === "use_finer_mesh")).toEqual({ id: "use_finer_mesh", ...(goesOn ? { beyondCheck: true } : {}) });
    expect(text()!.includes("goes on where this check ended")).toBe(goesOn);
    const finer = goesOn ? "ultra" : "fine";
    expect(screen.getByRole("button", { name: /^Run with/ }).textContent).toBe(`Run with the ${finer} mesh`);
    // The strip has one button for all solves on finer meshes, and that one is next in it.
    expect(workspace.select.answerActions(workspace.store.getState())[0]!.label).toBe("Check this answer");
    expect(workspace.select.checkStep(workspace.store.getState())).toEqual({ id: "refine", sizing: { preset: finer } });
  });

  test("the line follows the arrow keys and is stored once, when the key is let go", async () => {
    const { store, judged, answer, notJudged } = await show({ record: {} });
    expect(notJudged()).toEqual({ corner: 4 });
    for (let press = 0; press < 5; press += 1) fireEvent.keyDown(line(), { key: "PageUp" });
    const { judgeLine } = store.getState().viewer;
    expect(judgeLine!.place).toBe("corner");
    expect(judgeLine!.mm).toBeGreaterThan(8);
    expect(judged().judgedFromMm).toBeUndefined();
    // The hatching on the part goes with it.
    expect(notJudged()).toEqual({ corner: judgeLine!.mm });
    expect(text()).toContain("40 MPa, safety factor");
    fireEvent.keyUp(line(), { key: "PageUp" });
    expect(store.getState().viewer.judgeLine).toBeNull();
    expect(judged().judgedFromMm).toEqual({ corner: judgeLine!.mm });
    expect(answer().openPoints[0]!.judgedFrom!.mm).toBe(judgeLine!.mm);
    fireEvent.click(screen.getByRole("button", { name: "Back to the usual 4 mm" }));
    expect(judged().judgedFromMm).toBeUndefined();
    // Where the part shows its movement there is nothing that is not judged.
    act(() => store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement" })));
    expect(notJudged()).toBeUndefined();
  });

  test("passing over the line with the keyboard stores nothing", async () => {
    const { judged } = await show();
    act(() => line().focus());
    fireEvent.keyDown(line(), { key: "Tab" });
    fireEvent.keyUp(line(), { key: "Tab" });
    act(() => line().blur());
    expect(judged().judgedFromMm).toBeUndefined();
  });

  test("the distance can be typed, in the units of the project", async () => {
    const { judged } = await show({ unitSystem: "US" });
    const field = screen.getByRole("textbox", { name: "Judge the stress from" });
    fireEvent.change(field, { target: { value: "0.4" } });
    fireEvent.blur(field);
    expect(judged().judgedFromMm?.corner).toBeCloseTo(10.16, 6);
    expect(document.querySelector(".curve-axes")!.textContent).toContain("Distance, in");
  });

  test("at zero the corner itself is judged, and the line stays to be moved back", async () => {
    const { judged, answer } = await show({ record: {} });
    line().focus();
    fireEvent.keyDown(line(), { key: "Home" });
    fireEvent.keyUp(line(), { key: "Home" });
    expect(judged().judgedFromMm).toEqual({ corner: 0 });
    expect(answer().openPoints).toEqual([]);
    expect(document.activeElement).toBe(line());
    expect(line().getAttribute("aria-valuenow")).toBe("0");
    expect(text()).toContain("Nothing is left out: the stress of the sharp inside corner itself is judged. It rises with every finer mesh.");
    expect(text()).toContain("Highest110 MPa, safety factor");
    // No second column with the same values.
    expect(within(table("Meshes of the check")).queryByRole("columnheader", { name: /^From/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to the usual 4 mm" }));
    expect(judged().judgedFromMm).toBeUndefined();
  });

  test("the first Escape takes a moved line back, only the next one closes the table", async () => {
    const { store, judged } = await show({ record: {} });
    // What the sheet and the shortcuts of the workspace get to hear.
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    const escapes = (element: HTMLElement) => {
      outside.mockClear();
      fireEvent.keyDown(element, { key: "Escape" });
      return outside.mock.calls.length;
    };
    line().focus();
    fireEvent.keyDown(line(), { key: "PageUp" });
    expect(escapes(line())).toBe(0);
    fireEvent.keyUp(line(), { key: "PageUp" });
    act(() => line().blur());
    expect(store.getState().viewer.judgeLine).toBeNull();
    expect(judged().judgedFromMm).toBeUndefined();
    expect(escapes(line())).toBe(1);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Judge the stress from" });
    for (const typed of ["9", "abc"]) {
      fireEvent.change(field, { target: { value: typed } });
      expect(escapes(field)).toBe(0);
      expect(field.value).toBe("4");
      expect(escapes(field)).toBe(1);
    }
    document.removeEventListener("keydown", outside);
    fireEvent.blur(field);
    expect(judged().judgedFromMm).toBeUndefined();
  });

  test("a distance that cannot be used holds the line back until it is put right, and stays for every load case", async () => {
    const { runs, store, judged } = await show({ record: {}, variants: true });
    const showVariant = vi.spyOn(runs, "showVariant");
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Judge the stress from" });
    fireEvent.change(field, { target: { value: "21" } });
    fireEvent.blur(field);
    line().setPointerCapture = vi.fn();
    fireEvent.keyDown(line(), { key: "PageUp" });
    fireEvent.pointerDown(line(), { pointerId: 1, clientX: 40 });
    fireEvent.click(screen.getByRole("button", { name: "Look at it" }));
    expect(store.getState().viewer.judgeLine).toBeNull();
    expect(showVariant).not.toHaveBeenCalled();
    expect(store.getState().messages.status).toBe("Correct what is typed first. Distance: The stress is kept up to 20 mm from it. Type that or less.");
    await waitFor(() => expect(document.activeElement).toBe(field));
    // The distance is the same for all cases, chosen here or above the part.
    fireEvent.change(screen.getByRole("combobox", { name: "Load case" }), { target: { value: "side" } });
    await waitFor(() => expect(text()).toContain("From 4 mm on: 30 MPa"));
    await act(() => runs.showVariant("both"));
    expect(text()).toContain("From 4 mm on: 90 MPa");
    expect(screen.getByRole("textbox", { name: "Judge the stress from" })).toBe(field);
    expect(field.value).toBe("21");
    expect(judged().judgedFromMm).toBeUndefined();
  });

  test("a touch that the browser takes over stores nothing, and neither does a table that is closed", async () => {
    const { store, judged, unmount } = await show({ record: {} });
    line().setPointerCapture = vi.fn();
    vi.spyOn(document.querySelector(".curve-hit")!, "getBoundingClientRect").mockReturnValue({ left: 0, width: 120 } as DOMRect);
    fireEvent.pointerDown(line(), { pointerId: 1, clientX: 40 });
    fireEvent.pointerMove(line(), { pointerId: 1, clientX: 80 });
    expect(store.getState().viewer.judgeLine).toEqual({ place: "corner", mm: 8 });
    fireEvent.pointerCancel(line(), { pointerId: 1 });
    expect(store.getState().viewer.judgeLine).toBeNull();
    fireEvent.pointerDown(line(), { pointerId: 1, clientX: 40 });
    fireEvent.pointerMove(line(), { pointerId: 1, clientX: 80 });
    unmount();
    expect(store.getState().viewer.judgeLine).toBeNull();
    expect(judged().judgedFromMm).toBeUndefined();
  });

  test("a load case with factors has its own line and check, and another one that decides is named", async () => {
    const { runs, store, runConvergence } = await show({ record: {}, variants: true });
    // The part shows the first case, and the combination of both has more stress.
    expect(text()).toContain("Both has the highest stress that is judged.");
    const showVariant = vi.spyOn(runs, "showVariant");
    fireEvent.click(screen.getByRole("button", { name: "Look at it" }));
    expect(showVariant).toHaveBeenCalledWith("both");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Load case" })).toHaveProperty("value", "both"));
    expect(document.querySelectorAll(".curve-lines > g")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Check with finer meshes" }));
    expect(runConvergence).toHaveBeenCalledWith("both", undefined);
    // The envelope is of no case of its own, so the one that decides stands for it.
    act(() => store.update((state) => ({ ...state, results: resultSessionReducer(state.results, { type: "variantShown", studyId: state.document.activeStudyId!, runId: "run-1", variant: sessionOf(state)!.data!.variants.find(({ kind }) => kind === "envelope")! }) })));
    expect(screen.getByRole("combobox", { name: "Load case" })).toHaveProperty("value", "both");
    expect(text()).toContain("The part shows Worst of all. This is about Both, which has the highest stress that is judged.");
  });

  test("one mesh has one line, and the check stands before the distance", async () => {
    const { runConvergence, caseId } = await show();
    expect(document.querySelectorAll(".curve-lines > g")).toHaveLength(1);
    expect(text()).toContain("One mesh cannot tell from where on its stress near the sharp inside corner holds.");
    const button = screen.getByRole("button", { name: "Check with finer meshes" });
    expect(button.compareDocumentPosition(line())).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(button.compareDocumentPosition(screen.getByRole("textbox", { name: "Judge the stress from" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(button);
    expect(runConvergence).toHaveBeenCalledWith(caseId, undefined);
  });
});

describe("a part without a corner or held edge", () => {
  test("shows how movement and stress settle, on one scale and in the table", async () => {
    await show({ record: {}, withCorner: false });
    expect(screen.queryByRole("slider")).toBeNull();
    const chart = screen.getByRole("img", { name: /in percent of the finest one/ });
    expect(chart.querySelectorAll("circle")).toHaveLength(3);
    expect(chart.querySelectorAll("[data-series=stress] rect")).toHaveLength(3);
    expect(chart.querySelector("[data-series=movement] polyline")!.getAttribute("stroke-dasharray")).toBeNull();
    expect(chart.querySelector("[data-series=stress] polyline")!.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(cells(within(table("Meshes of the check")).getAllByRole("row")[3]!)).toEqual(["5,000", "2,500Tet10", "25.40 mm", "15,000", "14,925", "0.5133 mm", "160.0 MPa"]);
  });

  test("states what a finished check means for movement and for the highest stress", async () => {
    const ladder = [[775, 0.51059, 45.11], [2303, 0.5126, 47.18], [4941, 0.51326, 48.4]] as const;
    const rungs = rungsOf({ withCorner: false }).map((rung, index) => {
      const [actualNodeCount, maxDisplacement, rawElementPeakVonMises] = ladder[index]!;
      return { ...rung, actualNodeCount, totalDofs: actualNodeCount * 3, freeDofs: actualNodeCount * 3 - 75, peakStressSite: "support_edge" as const, maxDisplacement, rawElementPeakVonMises };
    });
    await show({ record: { rungs }, withCorner: false });
    expect(text()).toContain("Movement settled, highest stress keeps rising");
    expect(text()).toContain("Largest movement has settled to within about 0.2%. It is heading to 0.514 mm.");
    expect(text()).toContain("It sits at the edge of a rigid support, where the calculated stress grows without limit.");
    expect(text()).toContain("not a solved result");
    expect(text()).not.toContain("Run it again");
  });

  test("before any check says why one is needed", async () => {
    await show({ withCorner: false });
    expect(text()).toContain("One mesh cannot tell how close its result is.");
  });

  test("a mesh that was not solved leaves its reason, and what is not known reads --", async () => {
    const [coarse, medium, fine] = rungsOf({ withCorner: false });
    const skipped = { requestedPreset: "fine", status: "skipped", actualNodeCount: 340_000, actualElementCount: 1_020_000, totalDofs: 1_020_000, freeDofs: 1_019_970, actualMeshSizeMm: fine!.actualMeshSizeMm, skipReason: "Generated mesh exceeds the 1,000,000 DOF cap." } as MeshConvergenceRung;
    const { totalDofs: _total, freeDofs: _free, actualNodeCount: _nodes, actualMeshSizeMm: _size, ...sparse } = coarse!;
    await show({ record: { classification: "inconclusive", rungs: [sparse, medium!, skipped] }, withCorner: false, unitSystem: "US" });
    const [, first, second, last] = within(table("Meshes of the check")).getAllByRole("row");
    expect(cells(first!).slice(0, 5)).toEqual(["--", "350Tet10", "--", "--", "--"]);
    expect(cells(second!)).toContain("1.000 in");
    expect(cells(last!)).toContain("Generated mesh exceeds the 1,000,000 DOF cap.");
    expect(text()).toContain("The fine mesh is too large to solve in the browser. Simplify the part and check again.");
    expect(text()).not.toMatch(/ mm\b|—/);
  });
});

describe("the check itself", () => {
  test("shows how far it is and can be stopped", async () => {
    const { store, cancelConvergence } = await show();
    act(() => store.update((state) => patchSlice(state, "mesh", { convergence: { ...({} as NonNullable<typeof state.mesh.convergence>), progress: "Solving the medium mesh." } })));
    // The strip above the part says it aloud.
    expect(screen.getByText("Solving the medium mesh.").closest("[role=status]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop the check" }));
    expect(cancelConvergence).toHaveBeenCalled();
  });

  test("says why it cannot start, with the button that closes the gap", async () => {
    const { documents, store } = await show();
    act(() => { documents.editStudy("Edit", (study) => ({ study: { ...study, constraints: [] }, message: "Support removed." })); });
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check with finer meshes" });
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toMatch(/^Missing for the check: .*hold/i);
    fireEvent.click(screen.getByRole("button", { name: "Go to Supports" }));
    expect(store.getState().navigation.activeStep).toBe("supports");
    // There the way is no longer needed, but the reason is.
    expect(screen.queryByRole("button", { name: "Go to Supports" })).toBeNull();
    expect(screen.getByText(/^Missing for the check/)).toBeTruthy();
  });

  test("tracks the movement of a point only when asked, with the point given", async () => {
    const { edits, runConvergence, caseId } = await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Also track movement at a point" }));
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check with finer meshes" });
    expect(button.disabled).toBe(true);
    for (const [index, axis] of ["X", "Y", "Z"].entries()) {
      const field = screen.getByRole("textbox", { name: axis });
      fireEvent.change(field, { target: { value: String(index + 1) } });
      fireEvent.blur(field);
    }
    expect(edits.any()).toBe(true);
    fireEvent.click(button);
    expect(runConvergence).toHaveBeenCalledWith(caseId, { point: [1, 2, 3] });
  });

  test("says when it is of another setup or came with a file", async () => {
    await show({ record: { setupFingerprint: "other" } });
    expect(text()).toContain("Run it again for the study as it is now.");
    // The run alone is drawn, and nothing is said of how the other meshes agree.
    expect([...document.querySelectorAll(".curve-lines > g text")].map((one) => one.textContent)).toEqual(["2,300 nodes"]);
    expect(text()).toContain("One mesh cannot tell from where on");
    expect(text()).not.toMatch(/two finest meshes|shown on the part|mesh independent/);
    expect(within(table("Meshes of the check")).getAllByRole("row")).toHaveLength(4);
    cleanup();
    // Without a current result either, the old check is still one.
    await show({ record: { setupFingerprint: "other" }, solved: false });
    expect(text()).not.toContain("No check yet.");
    cleanup();
    await show({ record: { importedFromFile: true } });
    expect(text()).toContain("This mesh check came with a project file. Run it again to confirm it.");
  });

  test("shows and repeats the check of a part that only a moved face drives", async () => {
    const { runConvergence, caseId } = await show({ record: {}, isMoved: true });
    expect(within(table("Meshes of the check")).getAllByRole("row")).toHaveLength(4);
    expect(text()).not.toMatch(/No check yet|Switch a load case on/);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(runConvergence).toHaveBeenCalledWith(caseId, undefined);
  });

  test("works before the first run, too", async () => {
    await show({ solved: false });
    expect(text()).toContain("No check yet.");
    expect(screen.getByRole("button", { name: "Check with finer meshes" })).toBeTruthy();
  });
});
