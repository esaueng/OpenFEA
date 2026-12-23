// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MeshConvergenceRecord, MeshConvergenceRung, StressCurve, StructuralResultSummary, StressRegions } from "@openfea/schema";
import { convergenceSetupFingerprint } from "../../meshConvergence";
import type { StaticStudy } from "../../state/meshCheck";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { computedResults, sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../state/workspace";
import { patchSlice, studyOf } from "../../state/workspaceState";
import type { UnitSystem } from "../../unitDisplay";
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

async function show({ record, solved = true, withCorner = true, unitSystem = "SI" }: { record?: Partial<MeshConvergenceRecord>; solved?: boolean; withCorner?: boolean; unitSystem?: UnitSystem } = {}) {
  const sample = await sampleProject();
  const study = sample.study as StaticStudy;
  const caseId = study.loadCases![0]!.id;
  const project = { ...sample.project, unitSystem };
  const checked = record ? {
    ...project,
    convergenceRecords: [{
      id: "convergence-1", studyId: study.id, caseId, createdAt: "2026-07-14T12:00:00.000Z", completedAt: "2026-07-14T12:01:00.000Z", classification: "apparent_convergence" as const,
      setupFingerprint: convergenceSetupFingerprint({ project, study, caseId, displayModel: sample.displayModel }),
      rungs: rungsOf({ withCorner }), ...record
    } as MeshConvergenceRecord]
  } : project;
  const workspace = createWorkspace();
  const { store, select, meshes } = workspace;
  store.update((state) => ({ ...state, document: openDocument(checked, sample.displayModel), navigation: { homeRequested: false, activeStep: "results", openEntry: null } }));
  if (solved) {
    const bundle = computedResults("run-1", 110);
    const summary = {
      ...bundle.summary,
      solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 2300, elements: 1150, totalDofs: 6900, freeDofs: 6825 }, equations: { residual: 0, residualKind: "relative_residual", equilibriumError: 0 }, stress: { elementPeak: 110, peakSite: withCorner ? "inside_corner" : "elsewhere", regions: withCorner ? regionsOf(RUN) : { rest: { stress: 110, safetyFactor: 2.5, pointMm: [0, 0, 0] } } } }
    } as StructuralResultSummary;
    const signature = runInputsSignature(checked, study, sample.displayModel);
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle: { ...bundle, summary }, inputsSignature: signature, currentSignature: signature, elapsedMs: 1 }) }));
  }
  const runConvergence = vi.spyOn(meshes, "runConvergence").mockResolvedValue(undefined);
  const cancelConvergence = vi.spyOn(meshes, "cancelConvergence");
  const Tab = () => <MeshCheckTab study={useWorkspaceState(studyOf) as StaticStudy} />;
  render(<WorkspaceContext value={workspace}><Tab /></WorkspaceContext>);
  return { store, notJudged: () => select.notJudgedWithin(store.getState()), caseId, runConvergence, cancelConvergence, answer: () => select.answer(store.getState())!, judged: () => studyOf(store.getState()) as StaticStudy };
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

  test("says in plain words from where the meshes agree, that nearer they never will, and what to do", async () => {
    await show({ record: {} });
    expect(text()).toContain("From 8 mm on the two finest meshes agree. Nearer to the sharp inside corner they never will.");
    expect(text()).toContain("Give the part its real fillets to know the stress there, or accept the corner if it does not matter.");
    expect(screen.getByRole("button", { name: "Use a part with fillets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept the corner…" })).toBeTruthy();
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
    expect(text()).toContain("Displacement converged, peak stress not converging");
    expect(text()).toContain("Max displacement is mesh independent to about 0.2%. It is heading to 0.514 mm.");
    expect(text()).toContain("It sits at the edge of a rigid support, where linear elasticity has no finite stress.");
    expect(text()).toContain("not a solved result");
    expect(text()).not.toContain("Run it again");
  });

  test("before any check says why one is needed", async () => {
    await show({ withCorner: false });
    expect(text()).toContain("One mesh cannot tell how close its result is.");
  });

  test("a mesh that was not solved leaves its reason, and what is not known reads --", async () => {
    const [coarse, medium, fine] = rungsOf({ withCorner: false });
    const skipped = { requestedPreset: "fine", status: "skipped", actualNodeCount: 170_000, actualElementCount: 510_000, totalDofs: 510_000, freeDofs: 509_970, actualMeshSizeMm: fine!.actualMeshSizeMm, skipReason: "Generated mesh exceeds the 500,000 DOF cap." } as MeshConvergenceRung;
    const { totalDofs: _total, freeDofs: _free, actualNodeCount: _nodes, actualMeshSizeMm: _size, ...sparse } = coarse!;
    await show({ record: { classification: "inconclusive", rungs: [sparse, medium!, skipped] }, withCorner: false, unitSystem: "US" });
    const [, first, second, last] = within(table("Meshes of the check")).getAllByRole("row");
    expect(cells(first!).slice(0, 5)).toEqual(["--", "350Tet10", "--", "--", "--"]);
    expect(cells(second!)).toContain("1.000 in");
    expect(cells(last!)).toContain("Generated mesh exceeds the 500,000 DOF cap.");
    expect(text()).toContain("The fine mesh is too large to solve in the browser. Simplify the part and check again.");
    expect(text()).not.toMatch(/ mm\b|—/);
  });
});

describe("the check itself", () => {
  test("shows how far it is and can be stopped", async () => {
    const { store, cancelConvergence } = await show();
    act(() => store.update((state) => patchSlice(state, "mesh", { convergence: { ...({} as NonNullable<typeof state.mesh.convergence>), progress: "Solving the medium mesh." } })));
    expect(screen.getByText("Solving the medium mesh.").getAttribute("role")).toBe("status");
    fireEvent.click(screen.getByRole("button", { name: "Stop the check" }));
    expect(cancelConvergence).toHaveBeenCalled();
  });

  test("tracks the movement of a point only when asked, with the point given", async () => {
    const { runConvergence, caseId } = await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Also track movement at a point" }));
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check with finer meshes" });
    expect(button.disabled).toBe(true);
    for (const [index, axis] of ["X", "Y", "Z"].entries()) {
      const field = screen.getByRole("textbox", { name: axis });
      fireEvent.change(field, { target: { value: String(index + 1) } });
      fireEvent.blur(field);
    }
    fireEvent.click(button);
    expect(runConvergence).toHaveBeenCalledWith(caseId, { point: [1, 2, 3] });
  });

  test("says when it is of another setup or came with a file", async () => {
    await show({ record: { setupFingerprint: "other" } });
    expect(text()).toContain("Run it again for the study as it is now.");
    cleanup();
    await show({ record: { importedFromFile: true } });
    expect(text()).toContain("This convergence check came with a project file. Run it again to confirm it.");
  });

  test("works before the first run, too", async () => {
    await show({ solved: false });
    expect(text()).toContain("No check yet.");
    expect(screen.getByRole("button", { name: "Check with finer meshes" })).toBeTruthy();
  });
});
