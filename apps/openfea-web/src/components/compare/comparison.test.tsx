// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { RunVariantResult, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { deleteRunCopies, loadRunCopy } from "../../lib/runCopyStore";
import { nonlinearDetails } from "../../newAnalysisFixtures";
import { buildLocalProjectFile, type LocalResultBundle } from "../../projectFile";
import type { JudgedCase } from "../../state/answer";
import { showLoadCase, showPlace } from "../../state/answerActions";
import { offeredCases, offeredPair, type ComparisonState } from "../../state/comparison";
import { activeStudyOf, computedResults, fakeSolver, sessionFor, withGeneratedMesh } from "../../state/testSupport";
import { workspaceCommands } from "../../state/commands";
import { keepRunCopy } from "../../state/keepRunCopy";
import { workspaceUiSnapshot } from "../../state/projectRecord";
import { resultBundleForSession } from "../../state/resultSession";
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

/** Runs of a second page have other ids. */
async function start(page = 1) {
  const solver = fakeSolver();
  const solved = new Map<string, LocalResultBundle>();
  const lastRunId = () => `run-local-${page}${solver.calls.length}`;
  const workspace = createWorkspace({ services: {
    ...solver.services,
    runSimulation: async (...asked) => ({ ...await solver.services.runSimulation(...asked), run: { id: lastRunId() } as never }),
    getResults: async (runId) => solved.get(runId)!,
    generateMesh: (async (_id: string, _preset: string, study: Study) => ({ study: withGeneratedMesh(study), message: "Mesh generated." })) as never
  } });
  stops.push(workspace.start());
  await workspace.projects.loadSample();
  await workspace.meshes.generate();

  async function solve(maxStress: number, change: (bundle: LocalResultBundle) => LocalResultBundle = (bundle) => bundle): Promise<string> {
    await workspace.runs.start();
    const runId = lastRunId();
    const bundle = change(withMovement(computedResults(runId, maxStress)));
    solved.set(runId, bundle);
    await solver.emit({ type: "complete", elapsedMs: 1200 });
    await vi.waitFor(async () => expect((await loadRunCopy(runId))?.picturedCases.length).toBeGreaterThan(0));
    // A run opens on its worst load case. Here the first one is looked at.
    if (bundle.variants?.length) await workspace.runs.showVariant(bundle.activeVariantId!);
    return runId;
  }
  return { workspace, solve, solved };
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
const pressEscape = () => fireEvent.keyDown(document.body, { key: "Escape" });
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

  test("the worst load case is the one that the answer calls so", async () => {
    const { workspace, solve } = await start();
    await solve(20, cases(20, 30, 90));
    const judged = (side: number, wind: number) => [["case-2", side], ["case-3", wind]].map(([variantId, safetyFactor]) => ({ variantId, safetyFactor })) as JudgedCase[];
    const worst = (cases?: JudgedCase[]) => offeredCases(workspace.store.getState(), cases)?.otherName;
    // The stress of the whole part has a corner in it that is not judged.
    expect(worst(judged(1.5, 4))).toBe("Side");
    expect(worst(judged(4, 1.5))).toBe("Wind");
    expect(worst()).toBe("Wind");
    // It can hang on the movement of a case that has the higher factor.
    expect(worst(judged(1.5, 4).map((item) => ({ ...item, decides: item.variantId === "case-3" })))).toBe("Wind");
  });
});

describe("results that came with a file", () => {
  /** A bracket solved elsewhere, saved with its results and opened here. */
  async function openedFile(change?: (bundle: LocalResultBundle) => LocalResultBundle) {
    const elsewhere = await start();
    await elsewhere.solve(20, change);
    const { document: { project, displayModel } } = elsewhere.workspace.store.getState();
    const file = JSON.stringify(buildLocalProjectFile(project!, displayModel!, undefined, resultBundleForSession(sessionFor(elsewhere.workspace))!));
    vi.stubGlobal("indexedDB", new IDBFactory());
    const here = await start(2);
    await here.workspace.projects.openFile(new File([file], "shared.json"));
    await vi.waitFor(() => expect(sessionFor(here.workspace)?.data).toBeTruthy());
    return here;
  }

  test("keep their picture when a run here takes their place, also after undo", async () => {
    const { workspace, solve } = await openedFile();
    pullBy(workspace, 1500);
    await solve(30);
    const { shown } = await opened(workspace);
    expect(shown.left).toMatchObject({ name: "Run 1", fromFile: true });
    expect(shown.left.picture).not.toBeNull();
    expect(originOf(shown)).toBe("Averaged at the nodes, one scale for both");
    act(() => workspace.comparison.close());

    act(() => workspace.documents.undo());
    expect((await opened(workspace)).shown.left.picture).not.toBeNull();
  });

  test("have load cases to compare as long as undo knows what they were solved with", async () => {
    const { workspace } = await openedFile(cases(20, 30, 90));
    pullBy(workspace, 1500);
    const { shown } = await opened(workspace);
    expect([shown.left.name, shown.right.name]).toEqual(["Down", "Wind"]);
    act(() => workspace.comparison.close());

    act(() => workspace.store.update((state) => ({ ...state, document: { ...state.document, undo: [] } })));
    await act(async () => {
      workspace.comparison.open();
      await vi.waitFor(() => expect(statusOf(workspace)).toBe("The load cases of Run 1 cannot be compared: what it was solved with is not known any more. Run again to compare them."));
    });
    expect(comparisonOf(workspace)).toBeNull();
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

  test("is not opened over a step that was gone to while it was read", async () => {
    const { workspace } = await twoRuns();
    workspace.comparison.open();
    workspace.selection.goToStep("mesh");
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(comparisonOf(workspace)).toBeNull();
    expect(workspace.store.getState().navigation.activeStep).toBe("mesh");
    // Nor when a run leaves its copies at that moment, and it is read again.
    act(() => workspace.selection.goToStep("results"));
    workspace.comparison.open();
    act(() => workspace.selection.goToStep("mesh"));
    act(() => workspace.store.update((state) => ({ ...state, copiesWritten: state.copiesWritten + 1 })));
    await new Promise((resolve) => { setTimeout(resolve, 80); });
    expect(comparisonOf(workspace)).toBeNull();
  });

  test("is read again when the project changes, and when a run has left its copies", async () => {
    const { workspace, first, solved } = await twoRuns();
    const { store, documents } = workspace;
    // Once for each run, when its copy can be read.
    expect(store.getState().copiesWritten).toBe(2);
    await deleteRunCopies([first]);
    expect((await opened(workspace)).shown.left.picture).toBeNull();
    const { project, displayModel } = store.getState().document;
    await keepRunCopy({ runId: first, bundle: solved.get(first)!, project: project!, study: activeStudyOf(workspace), displayModel: displayModel! }, store.getState().document, () => Promise.reject(new Error("There is one case.")));
    act(() => store.update((state) => ({ ...state, copiesWritten: 3 })));
    await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.left.picture).not.toBeNull());
    act(() => documents.setUnitSystem("US"));
    await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.comparison.quantities[0]!.left).toBe("2.901 ksi"));
  });

  test("keeps figures and words of a run whose picture is gone, and offers to run it again only where that gives it back", async () => {
    const { workspace, first } = await twoRuns();
    await deleteRunCopies([first]);
    const { shown } = await opened(workspace);
    expect(shown.left).toMatchObject({ picture: null, noPicture: "The picture of Run 1 is no longer kept in this browser. Its figures are.", canRunAgain: false });
    expect(shown.right.picture).not.toBeNull();
    expect(shown.comparison.quantities[0]).toMatchObject({ left: "20 MPa", right: "30 MPa" });

    act(() => workspace.comparison.close());
    act(() => void pullBy(workspace, 1000));
    await opened(workspace);
    expect(comparisonOf(workspace)!.shown.left.canRunAgain).toBe(true);
    const view = comparedView(workspace.store.getState());
    expect(placesOf(view.compared, false)).toEqual({ inScene: "right", isSplit: true });
    render(<WorkspaceContext value={workspace}><ComparedFrame compared={view.compared} isNarrow={false} copy={null} labels={createStore({ labels: [], areas: [] }) as never} themeMode="light" /></WorkspaceContext>);
    expect(screen.getByText(/^The picture of Run 1/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run it again" })).toBeTruthy();
    expect(document.querySelectorAll("canvas")).toHaveLength(0);
  });

  test("names the picture of the one side that has one, where the other gave way", async () => {
    const { workspace, solve } = await start();
    await solve(20, (bundle) => ({ ...bundle, summary: { ...bundle.summary, nonlinear: { ...nonlinearDetails, loadFraction: 0.5 } } as typeof bundle.summary }));
    pullBy(workspace, 800);
    await solve(10);
    const { shown } = await opened(workspace);
    expect([shown.left.picture, shown.right.picture]).toEqual([null, expect.anything()]);
    expect(shown.pictured).toEqual([{ mode: shown.mode, label: "Stress, von Mises" }]);
  });

  test("ends when the setup is edited, and says what was done", async () => {
    const { workspace } = await twoRuns();
    const { store, documents } = workspace;
    await opened(workspace);
    const { id } = activeStudyOf(workspace);
    act(() => void documents.renameStudy(id, "Bracket at work"));
    expect(comparisonOf(workspace)).not.toBeNull();

    act(() => void workspace.entries.remove({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id }));
    expect(comparisonOf(workspace)).toBeNull();
    expect(statusOf(workspace)).toMatch(/L1.* removed.* The comparison is closed\.$/);

    act(() => documents.undo());
    act(() => workspace.selection.goToStep("results"));
    await opened(workspace);
    act(() => documents.redo());
    expect(comparisonOf(workspace)).toBeNull();
    expect(statusOf(workspace)).toMatch(/ The comparison is closed\.$/);
    expect(activeStudyOf({ store }).loads).toHaveLength(0);
  });

  test("gives back how the result was drawn, and has no command that would not be seen", async () => {
    const { workspace } = await twoRuns();
    const { store } = workspace;
    const { showDeformed, showElementEdges } = store.getState().viewer;
    const ids = () => workspaceCommands(workspace, store.getState()).map((item) => item.id);
    expect(ids()).toEqual(expect.arrayContaining(["section", "mesh-view", "dimensions"]));
    await opened(workspace);
    expect(ids().filter((id) => ["section", "mesh-view", "dimensions"].includes(id))).toEqual([]);
    act(() => { command(workspace, "deformed").run(); command(workspace, "result-mesh").run(); });
    expect(store.getState().viewer).toMatchObject({ showDeformed: !showDeformed, showElementEdges: !showElementEdges });
    // Nor is a comparison stored with the project.
    expect(workspaceUiSnapshot(store.getState())).toMatchObject({ status: "Ready", showDeformed, showElementEdges });
    act(() => workspace.comparison.close());
    expect(store.getState().viewer).toMatchObject({ showDeformed, showElementEdges });
  });

  test("ends when a load case is asked for on the part, and the table that was asked in stays", async () => {
    const { workspace, solve } = await start();
    const { documents, openSheet, store } = workspace;
    documents.editStudy("Edit", (study) => ({
      study: { ...study, loads: [study.loads[0]!, { ...study.loads[0]!, id: "other" }], loadCases: [{ id: "1", name: "Down", enabled: true, loadIds: [study.loads[0]!.id] }, { id: "2", name: "Side", enabled: true, loadIds: ["other"] }] } as Study, message: "Edited."
    }));
    const withIds = (bundle: LocalResultBundle) => {
      const solved = cases(20, 30)(bundle);
      return { ...solved, variantRefs: solved.variants!.map(({ id, name, kind, caseId }) => ({ id, name, kind, caseId })) } as LocalResultBundle;
    };
    await solve(20, withIds);
    for (const ask of [() => showLoadCase(workspace, "2"), () => void showPlace(workspace, { variantId: "case-2" })]) {
      await workspace.runs.showVariant("case-1");
      await opened(workspace);
      act(() => openSheet("loads_and_cases"));
      act(ask);
      expect(comparisonOf(workspace)).toBeNull();
      expect(store.getState().sheet.tab).toBe("loads_and_cases");
      await vi.waitFor(() => expect(workspace.select.resultData(store.getState())?.activeVariantId).toBe("case-2"));
    }
  });

  test("is given up with Escape or a second C while it is still read", async () => {
    const { workspace } = await twoRuns();
    for (const giveUp of [() => pressEscape(), () => workspace.comparison.open()]) {
      workspace.comparison.open();
      giveUp();
      expect(statusOf(workspace)).toBe("Nothing is compared.");
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(comparisonOf(workspace)).toBeNull();
    }
  });

  test("keeps the load case that was asked for, and says where a run does not have it", async () => {
    const { workspace, solve } = await start();
    const first = await solve(20, cases(20, 30));
    pullBy(workspace, 1500);
    const second = await solve(40, cases(40, 60, 180));
    pullBy(workspace, 1800);
    const third = await solve(50, cases(50, 70, 210));
    const studyId = activeStudyOf(workspace).id;
    const { shown } = await opened(workspace, () => workspace.comparison.open({ left: { studyId, runId: second, caseId: "case-3" }, right: { studyId, runId: third, caseId: "case-3" } }));
    expect(shown.left).toMatchObject({ name: "Run 2", caseName: "Wind", own: "L1 Force 1,500 N" });
    const choose = (runId: string, name: string) => act(async () => {
      workspace.comparison.choose("left", { studyId, runId });
      await vi.waitFor(() => expect(comparisonOf(workspace)!.shown.left.name).toBe(name));
    });
    await choose(first, "Run 1");
    expect(comparisonOf(workspace)!.shown).toMatchObject({ left: { caseName: "Down" }, right: { caseName: "Down" } });
    expect(statusOf(workspace)).toBe("Comparing Run 1 and Run 3. The load case is Down, because Run 1 has no Wind.");
    await choose(second, "Run 2");
    expect(comparisonOf(workspace)!.shown).toMatchObject({ left: { caseName: "Wind" }, right: { caseName: "Wind" } });
    expect(statusOf(workspace)).toBe("Comparing Run 2 and Run 3.");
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
    // The bar has no search meanwhile.
    fireEvent.click(strip.getByRole("button", { name: "Search commands" }));
    expect(workspace.store.getState().popover).toBe("commands");
    act(() => workspace.openPopover(null));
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
    expect(items.map((item) => item.textContent)).toEqual(["Run 3L1: Force 1,500 N → Force 2,500 NIt is the other side already", "Run 2L1: Force 1,000 N → Force 1,500 N", "Run 1First run"]);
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
    expect(comparisonOf(workspace)!.shown.left.caseId).toBe("case-2");
    act(() => workspace.comparison.close());

    // Ctrl-click takes a load case beside the shown one.
    await opened(workspace, () => fireEvent.click(tab(), { ctrlKey: true }));
    expect(comparisonOf(workspace)!.shown).toMatchObject({ left: { name: "Down" }, right: { name: "Side" }, cases: [] });
    fireEvent.click(screen.getByRole("button", { name: "Second: Run 2, Side" }));
    expect(screen.getByRole("menuitemradio", { name: /^Down/ }).getAttribute("aria-disabled")).toBe("true");
  });

  test("goes on from a phone too with two load cases of one run while there are two runs", async () => {
    const { workspace, solve } = await start();
    await solve(20, cases(20, 30, 90));
    await solve(40, cases(40, 60, 180));
    expect([command(workspace, "compare").label, command(workspace, "compare-cases").label]).toEqual(["Compare with Run 1", "Compare with Wind"]);
    const { left, right, shown } = await opened(workspace, () => command(workspace, "compare-cases").run());
    expect([left.runId, shown.left.name, shown.right.name]).toEqual([right.runId, "Down", "Wind"]);
  });

  test("leaves the shown load case alone when it is pressed with Ctrl or for long", async () => {
    const { workspace, solve } = await start();
    await solve(20, cases(20, 30));
    show(workspace);
    const shownCase = screen.getByRole("button", { name: /^Down(?!load)/ });
    fireEvent.click(shownCase, { ctrlKey: true });
    expect(fireEvent.contextMenu(shownCase)).toBe(true);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(comparisonOf(workspace)).toBeNull();
    await opened(workspace, () => expect(fireEvent.contextMenu(screen.getByRole("button", { name: /^Side/ }))).toBe(false));
  });

  test("has what differs and what to beware of in lines of their own", async () => {
    const { workspace } = await twoRuns();
    show(workspace);
    await opened(workspace);
    const { shown } = comparisonOf(workspace)!;
    act(() => workspace.store.update((state) => ({ ...state, comparison: { ...state.comparison!, shown: { ...shown, comparison: { ...shown.comparison, changes: ["One", "Two", "Three", "Four"], limits: [{ id: "geometry", text: "Two parts." }, { id: "mesh", text: "Two meshes." }] } } } })));
    const strip = within(screen.getByRole("region", { name: "Comparison" }));
    expect(strip.getByText("Changed from Run 1 to Run 2: One; Two and 2 more.")).toBeTruthy();
    expect(strip.getByText("Two parts.")).toBeTruthy();
    expect(strip.queryByText("Two meshes.")).toBeNull();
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
