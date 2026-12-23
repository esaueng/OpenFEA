// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { RunVariantResult, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { deleteRunCopies, loadRunCopy } from "../../lib/runCopyStore";
import type { LocalResultBundle } from "../../projectFile";
import { offeredPair, type ComparisonState } from "../../state/comparison";
import { activeStudyOf, computedResults, fakeSolver, sessionFor, withGeneratedMesh } from "../../state/testSupport";
import { workspaceCommands } from "../../state/commands";
import { createWorkspace, WorkspaceContext, type Workspace } from "../../state/workspace";
import { AnswerStrip } from "../workspace/AnswerStrip";
import { ResultBar } from "../workspace/ResultBar";
import { TableSheet } from "../workspace/TableSheet";
import { comparedView, originOf, placesOf } from "./comparedView";
import { ComparedFrame } from "./CompareParts";
import { createStore } from "../../state/store";

const stops: Array<() => void> = [];

beforeEach(() => vi.stubGlobal("indexedDB", new IDBFactory()));
afterEach(() => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

async function start() {
  const solver = fakeSolver();
  const solved = new Map<string, LocalResultBundle>();
  const workspace = createWorkspace({ services: {
    ...solver.services,
    getResults: async (runId) => solved.get(runId)!,
    generateMesh: (async (_id: string, _preset: string, study: Study) => ({ study: withGeneratedMesh(study), message: "Mesh generated." })) as never
  } });
  stops.push(workspace.start());
  await workspace.projects.loadSample();
  await workspace.meshes.generate();

  async function solve(maxStress: number, change: (bundle: LocalResultBundle) => LocalResultBundle = (bundle) => bundle): Promise<string> {
    await workspace.runs.start();
    const runId = `run-local-${solver.calls.length}`;
    const bundle = change(withMovement(computedResults(runId, maxStress)));
    solved.set(runId, bundle);
    await solver.emit({ type: "complete", elapsedMs: 1200 });
    await vi.waitFor(async () => expect((await loadRunCopy(runId))?.picturedCases.length).toBeGreaterThan(0));
    return runId;
  }
  return { workspace, solve };
}

/** A tip that moves, by as much as the results say. */
const withMovement = (bundle: LocalResultBundle): LocalResultBundle => ({ ...bundle, fields: bundle.fields.map((field) => (field.type === "displacement" ? { ...field, vectors: field.values.map((value): [number, number, number] => [0, 0, value]) } : field)) });

const pullBy = ({ documents }: Workspace, value: number) => documents.editStudy("Edit", (study) => ({ study: { ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value } })) } as Study, message: "Edited." }));

/** Two runs, of which the second has more load. */
async function twoRuns() {
  const started = await start();
  const first = await started.solve(20);
  pullBy(started.workspace, 1500);
  return { ...started, first, second: await started.solve(30) };
}

const cases = (...stresses: number[]) => (bundle: LocalResultBundle): LocalResultBundle => {
  const variants = stresses.map((maxStress, index) => ({ ...computedResults(bundle.completedRunId!, maxStress), id: `case-${index + 1}`, name: ["Down", "Side", "Wind"][index]!, kind: "case" as const, caseId: `${index + 1}` })) as unknown as RunVariantResult[];
  return { ...bundle, variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "case-1" };
};

const comparisonOf = ({ store }: Workspace) => store.getState().comparison;
async function opened(workspace: Workspace, open: () => void = () => workspace.comparison.open()): Promise<ComparisonState> {
  await act(async () => {
    open();
    await vi.waitFor(() => expect(comparisonOf(workspace)).not.toBeNull());
  });
  return comparisonOf(workspace)!;
}
const statusOf = ({ store }: Workspace) => store.getState().messages.status;
const command = (workspace: Workspace, id: string) => workspaceCommands(workspace, workspace.store.getState()).find((item) => item.id === id)!;

describe("what Compare opens", () => {
  test("says why there is nothing to compare", async () => {
    const { workspace, solve } = await start();
    const why = () => offeredPair(workspace.store.getState());
    expect(why()).toEqual({ unavailable: "There is no result to compare yet" });
    await solve(20);
    expect(why()).toEqual({ unavailable: "There is nothing to compare with yet. Change something and run again" });
    expect(command(workspace, "compare")).toMatchObject({ shortcut: "C", unavailable: "There is nothing to compare with yet. Change something and run again" });
    workspace.comparison.open();
    expect(statusOf(workspace)).toBe("There is nothing to compare with yet. Change something and run again.");
    expect(comparisonOf(workspace)).toBeNull();
  });

  test("is the shown run and the one before it", async () => {
    const { workspace, first, second } = await twoRuns();
    expect(command(workspace, "compare").label).toBe("Compare with Run 1");
    const { left, right, shown } = await opened(workspace);
    expect([left.runId, right.runId]).toEqual([first, second]);
    expect([shown.left.name, shown.right.name]).toEqual(["Run 1", "Run 2"]);
    expect(shown.comparison.changes).toEqual(["L1: Force 1,000 N → Force 1,500 N"]);
  });

  test("with one run is the shown load case and the worst other one", async () => {
    const { workspace, solve } = await start();
    await solve(20, cases(20, 30, 90));
    const { left, right, shown } = await opened(workspace);
    expect([left.caseId, right.caseId]).toEqual(["case-1", "case-3"]);
    expect([shown.left.name, shown.right.name]).toEqual(["Down", "Wind"]);
    expect(shown.cases).toEqual([]);
  });
});

describe("a comparison", () => {
  test("ends with what it is about, and gives back the tab that was open", async () => {
    const { workspace, second } = await twoRuns();
    const { store } = workspace;
    act(() => workspace.openSheet("runs"));

    await opened(workspace);
    expect(store.getState().sheet.tab).toBeNull();
    act(() => workspace.comparison.close());
    expect([comparisonOf(workspace), store.getState().sheet.tab, sessionFor(workspace)!.runId]).toEqual([null, "runs", second]);

    await opened(workspace);
    act(() => workspace.selection.goToStep("material"));
    expect([comparisonOf(workspace), statusOf(workspace)]).toEqual([null, "The comparison is closed."]);

    act(() => workspace.selection.goToStep("results"));
    await opened(workspace);
    const { project } = store.getState().document;
    act(() => store.update((state) => ({ ...state, document: { ...state.document, project: { ...project!, runHistory: project!.runHistory!.slice(1) } } })));
    expect([comparisonOf(workspace), statusOf(workspace)]).toEqual([null, "The comparison is closed: one of its runs is no longer in the project."]);

    act(() => store.update((state) => ({ ...state, document: { ...state.document, project } })));
    await opened(workspace);
    await act(async () => { await workspace.runs.start(); });
    expect(comparisonOf(workspace)).toBeNull();
  });

  test("is not opened any more when the user went on before it was read", async () => {
    const { workspace } = await twoRuns();
    workspace.comparison.open();
    workspace.comparison.close();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(comparisonOf(workspace)).toBeNull();
  });

  test("keeps figures and words of a run whose picture is gone, and offers to run it again only where that gives it back", async () => {
    const { workspace, first } = await twoRuns();
    await deleteRunCopies([first]);
    const { shown } = await opened(workspace);
    expect(shown.left).toMatchObject({ picture: null, noPicture: "The picture of Run 1 is no longer kept in this browser. Its figures are.", canRunAgain: false });
    expect(shown.right.picture).not.toBeNull();
    expect(shown.comparison.quantities[0]).toMatchObject({ left: "20 MPa", right: "30 MPa" });

    act(() => void pullBy(workspace, 1000));
    await act(async () => { await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.left.canRunAgain).toBe(true)); });
    const view = comparedView(workspace.store.getState());
    expect(placesOf(view.compared, false)).toEqual({ inScene: "right", isSplit: true });
    render(<WorkspaceContext value={workspace}><ComparedFrame compared={view.compared} isNarrow={false} copy={null} labels={createStore({ labels: [], areas: [] }) as never} themeMode="light" /></WorkspaceContext>);
    expect(screen.getByText(/^The picture of Run 1/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run it again" })).toBeTruthy();
    expect(document.querySelectorAll("canvas")).toHaveLength(0);
  });

  test("goes on with the last of two quick changes, and keeps the first", async () => {
    const { workspace } = await twoRuns();
    await opened(workspace);
    const { runId } = comparisonOf(workspace)!.left;
    const { studyId } = comparisonOf(workspace)!.left;
    await act(async () => {
      workspace.comparison.choose("right", { studyId, runId });
      workspace.comparison.choose("left", { studyId, runId: comparisonOf(workspace)!.right.runId });
      await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.left.name).toBe("Run 2"));
    });
    expect(comparisonOf(workspace)!.shown.right.name).toBe("Run 1");
  });
});

describe("the view of a comparison", () => {
  test("has one scale and one exaggeration for both, and nothing to pick or edit", async () => {
    const { workspace } = await twoRuns();
    await opened(workspace);
    const view = comparedView(workspace.store.getState());
    expect(view.resultColorScale).toBe(comparisonOf(workspace)!.shown.scale);
    expect(view.compared.own).toBe("right");
    expect(view.surfaceMesh).toBe(sessionFor(workspace)!.data!.surfaceMesh);
    expect(view).toMatchObject({ loadMarkers: [], supportMarkers: [], resultProbes: [], selectedFaceId: null, deformationScaleMode: { factor: expect.any(Number) } });
    expect(comparedView(workspace.store.getState())).toBe(view);
    const { shown } = comparisonOf(workspace)!;
    expect([originOf(shown), originOf({ ...shown, mode: "displacement" })]).toEqual(["Computed, averaged at the nodes, one scale for both", "Computed, one scale for both"]);
  });

  test("shows both, one of them, or in a narrow window always one", async () => {
    const { workspace } = await twoRuns();
    await opened(workspace);
    const places = (isNarrow = false) => placesOf(comparedView(workspace.store.getState()).compared, isNarrow);
    expect([places(), places(true)]).toEqual([{ inScene: "left", isSplit: true }, { inScene: "left", isSplit: false }]);
    act(() => command(workspace, "flip").run());
    expect([places(), places(true)]).toEqual([{ inScene: "right", isSplit: false }, { inScene: "right", isSplit: false }]);
    act(() => command(workspace, "flip").run());
    expect(places()).toEqual({ inScene: "left", isSplit: false });
  });
});

describe("the screen of a comparison", () => {
  const show = (workspace: Workspace) => render(<WorkspaceContext value={workspace}><AnswerStrip /><ResultBar /><TableSheet study={activeStudyOf(workspace)} /></WorkspaceContext>);

  test("says how the two differ and never whether either holds", async () => {
    const { workspace } = await twoRuns();
    show(workspace);
    await opened(workspace, () => fireEvent.click(screen.getByRole("button", { name: "Compare with Run 1" })));
    const strip = within(screen.getByRole("region", { name: "Comparison" }));
    expect(strip.getByRole("status").textContent).toMatch(/^Run 2 is stressed 1\.5 times as high as Run 1/);
    expect(strip.getByText(/^Changed from Run 1 to Run 2: L1: Force 1,000 N → Force 1,500 N\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\b(Yes|No)\./);
    expect(workspace.select.outline(workspace.store.getState()).find((row) => row.id === "step:results")).toMatchObject({ detail: "Comparing", status: "current" });

    await act(async () => { fireEvent.click(strip.getByRole("button", { name: "Table" })); });
    const table = within(await screen.findByRole("table", { name: "Run 1 and Run 2" }, { timeout: 5000 }));
    expect(table.getAllByRole("row").slice(1).map((row) => row.textContent)).toContainEqual(expect.stringMatching(/20 MPa30 MPa\+50%$/));
    expect(screen.getByRole("heading", { name: "What was changed" })).toBeTruthy();

    fireEvent.click(strip.getByRole("button", { name: /^Close/ }));
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    expect(screen.getByRole("button", { name: "Compare with Run 1" })).toBeTruthy();
  });

  test("has both sides in the bar, each a menu that says what was different", async () => {
    const { workspace, solve } = await twoRuns();
    pullBy(workspace, 2500);
    await solve(50);
    show(workspace);
    await opened(workspace);
    const bar = within(screen.getByRole("group", { name: "What is compared" }));
    fireEvent.click(bar.getByRole("button", { name: "First: Run 2" }));
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Run 3L1: Force 1,500 N → Force 2,500 N", "Run 2L1: Force 1,000 N → Force 1,500 N", "Run 1First run"]);
    expect(items.map((item) => [item.getAttribute("aria-checked"), item.getAttribute("aria-disabled")])).toEqual([["false", "true"], ["true", null], ["false", null]]);
    await act(async () => {
      fireEvent.click(items[2]!);
      await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.left.name).toBe("Run 1"));
    });
    expect(bar.getByRole("button", { name: "First: Run 1" })).toBeTruthy();
    expect(bar.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(bar.getByRole("button", { name: "Flip to Run 3" }));
    expect(bar.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("false");
    expect(bar.getByRole("button", { name: "Flip to Run 1" })).toBeTruthy();
  });

  test("has one load case for both where they share some, and one for each side where not", async () => {
    const { workspace, solve } = await start();
    await solve(20, cases(20, 30, 90));
    await solve(40, cases(40, 60, 180));
    show(workspace);
    const tab = () => screen.getByRole("button", { name: /^Side(?! by)/ });
    await opened(workspace);
    expect(within(screen.getByRole("group", { name: "Load case of both" })).getAllByRole("button").map((item) => [item.textContent, item.getAttribute("aria-pressed")])).toEqual([["Down", "true"], ["Side", "false"], ["Wind", "false"]]);
    await act(async () => {
      fireEvent.click(tab());
      await vi.waitFor(() => expect(comparisonOf(workspace)!.right.caseId).toBe("case-2"));
    });
    expect(comparisonOf(workspace)!.left.caseId).toBe("case-2");
    act(() => workspace.comparison.close());

    // Ctrl-click takes a load case beside the shown one.
    await opened(workspace, () => fireEvent.click(tab(), { ctrlKey: true }));
    expect(comparisonOf(workspace)!.shown).toMatchObject({ left: { name: "Down" }, right: { name: "Side" }, cases: [] });
    fireEvent.click(screen.getByRole("button", { name: "Second: Run 2, Side" }));
    expect(screen.getByRole("menuitemradio", { name: /^Down/ }).getAttribute("aria-disabled")).toBe("true");
  });

  test("closes with Escape in the table", async () => {
    const { workspace } = await twoRuns();
    show(workspace);
    await opened(workspace);
    await act(async () => { workspace.openSheet("comparison"); });
    fireEvent.keyDown(await screen.findByRole("table", { name: "Run 1 and Run 2" }, { timeout: 5000 }), { key: "Escape" });
    expect(comparisonOf(workspace)).toBeNull();
  });
});
