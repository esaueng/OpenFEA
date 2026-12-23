// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { computeTetMeshQuality } from "@openfea/core";
import type { MeshQualityMetrics, StructuralResultSummary, Study } from "@openfea/schema";
import { elementMeasures, elementsOfBar } from "../../elementShapes";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { computedResults, sampleProject } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { ElementShapesTab } from "./ElementShapesTab";

afterEach(cleanup);

// One regular tet, one sliver, one inverted copy of the regular tet.
const COORDINATES = [1, 1, 1, -1, 1, -1, 1, -1, -1, -1, -1, 1, 0, 0, 0, 1, 0, 1e-4, 1, 1, 0, 0, 1, 1e-4];
const CONNECTIVITY = [0, 1, 2, 3, 4, 5, 6, 7, 1, 0, 2, 3];
const QUALITY = computeTetMeshQuality({ coordinates: COORDINATES, connectivity: CONNECTIVITY, elementType: "Tet4" })!;
const MODEL = { nodes: { coordinates: COORDINATES }, elementBlocks: [{ type: "Tet4", connectivity: CONNECTIVITY }] };

async function show(qualityMetrics?: MeshQualityMetrics, { withMesh = true, source = "wasm_gmsh" } = {}) {
  const { project, displayModel, study: bare } = await sampleProject();
  const summary = { ...bare.meshSettings.summary, source, qualityMetrics, ...(withMesh ? { artifacts: { actualCoreModel: { model: MODEL } } } : {}) };
  const study = { ...bare, meshSettings: { ...bare.meshSettings, summary } } as unknown as Study;
  const workspace = createWorkspace();
  workspace.store.update((state) => ({ ...state, document: openDocument({ ...project, studies: [study] }, displayModel) }));
  render(<WorkspaceContext value={workspace}><ElementShapesTab study={study} /></WorkspaceContext>);
  return { workspace, marked: () => workspace.store.getState().viewer.markedElements, viewMode: () => workspace.select.viewMode(workspace.store.getState()) };
}

const bars = () => within(screen.getByRole("group", { name: /elements in each step$/ })).getAllByRole<HTMLButtonElement>("button");
const row = (name: RegExp) => screen.getByRole("row", { name });

describe("the shapes of the elements", () => {
  test("start with the measure that has the most poor elements, and any other can be chosen", async () => {
    await show(QUALITY);
    expect(screen.getByRole("figure").textContent).toContain("Scaled Jacobian2 past the limit");
    expect(screen.getByRole("figure").textContent).toContain("Limit 0.2");
    expect(screen.getByText("3 Tet4 elements, 2 of them are poor.")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(5);
    expect(within(row(/^Aspect ratio/)).getAllByRole("cell").map((cell) => cell.textContent)).toContain("> 3");
    fireEvent.click(screen.getByRole("button", { name: /^Aspect ratio/ }));
    expect(screen.getByRole("figure").textContent).toContain("Limit 3");
  });

  test("a bar shows its elements on the part, and again hides them", async () => {
    const { marked, viewMode } = await show(QUALITY);
    const { histogram } = QUALITY.metrics.scaledJacobian;
    const bar = histogram.counts.findIndex(Boolean);
    expect(bars()[bar]!.getAttribute("aria-label")).toMatch(/: 2 elements, past the limit$/);
    fireEvent.click(bars()[bar]!);
    expect(marked()?.indices).toEqual(elementsOfBar(elementMeasures(MODEL, "scaledJacobian"), histogram, bar));
    expect(marked()!.indices.length).toBe(histogram.counts[bar]);
    expect(viewMode()).toBe("mesh");
    expect(bars()[bar]!.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(bars()[bar]!);
    expect(marked()).toBeNull();
  });

  test("the arrow keys go from bar to bar, past the empty ones", async () => {
    await show(QUALITY);
    const filled = QUALITY.metrics.scaledJacobian.histogram.counts.flatMap((count, bar) => (count ? [bar] : []));
    expect(bars().filter((bar) => bar.tabIndex === 0)).toEqual([bars()[filled[0]!]]);
    act(() => bars()[filled[0]!]!.focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(bars()[filled[1]!]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(bars()[filled[0]!]);
  });

  test("the worst elements are shown with one switch", async () => {
    const { marked } = await show(QUALITY);
    fireEvent.click(screen.getByRole("button", { name: `Show worst ${QUALITY.worstElements.length} elements`, pressed: false }));
    expect(marked()).toEqual({ by: "worst", indices: QUALITY.worstElements });
    fireEvent.click(screen.getByRole("button", { name: /^Show worst/, pressed: true }));
    expect(marked()).toBeNull();
  });

  test("a mesh that did not come with the file keeps its figures and says why nothing can be shown", async () => {
    await show(QUALITY, { withMesh: false });
    expect(bars().every((bar) => bar.disabled)).toBe(true);
    expect(screen.queryByRole("button", { name: /^Show worst/ })).toBeNull();
    expect(screen.getByText(/A mesh is not kept in the project file\.$/)).toBeTruthy();
  });

  test("warn when a Tet10 element has a det J that is not positive", async () => {
    await show({ ...QUALITY, elementType: "Tet10", flagged: { ...QUALITY.flagged, tet10NonPositiveDetJ: 3, tet10DetJRatio: 3 } });
    expect(screen.getByText("3 Tet10 elements have det J ≤ 0 at a solver Gauss point: they are folded over, and the solver will reject them. Generate the mesh at another element size.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("do not stop a run");
  });

  test("without a mesh say how many poor elements the result has, and offer the run that makes the mesh", async () => {
    const { workspace } = await show(undefined, { withMesh: false, source: "estimate" });
    expect(screen.getByText(/has no mesh here yet/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    const start = vi.spyOn(workspace.runs, "start").mockResolvedValue(undefined);
    const bundle = computedResults("run-1");
    const solve = (mesh: object) => act(() => workspace.store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: state.document.activeStudyId!, runId: "run-1", bundle: { ...bundle, summary: { ...bundle.summary, solveRecord: { mesh } } as StructuralResultSummary }, inputsSignature: "s", currentSignature: "s", elapsedMs: 1 }) })));
    solve({ flaggedElements: 3, elements: 1200 });
    expect(screen.getByText(/^3 of the 1,200 elements behind this result are poorly shaped\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    expect(start).toHaveBeenCalled();
    solve({ elements: 1200 });
    expect(document.body.textContent).toMatch(/^The mesh behind this result was not kept here\./);
  });

  test("say what to do for a mesh that was not measured", async () => {
    await show(undefined);
    expect(screen.getByText(/were not measured/)).toBeTruthy();
  });
});
