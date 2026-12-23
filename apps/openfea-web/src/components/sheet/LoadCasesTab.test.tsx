// @vitest-environment happy-dom
import type { ResultSummary, RunVariantResult, Study } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { openDocument } from "../../state/projectDocument";
import { runInputsSignature } from "../../state/runInputs";
import { computedResults, sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../state/workspace";
import { sessionOf, studyOf } from "../../state/workspaceState";
import { OpenEditsContext } from "../panels/useOpenEdit";
import { TableSheet } from "../workspace/TableSheet";
import { LoadCasesTab, plainFactor } from "./LoadCasesTab";

afterEach(cleanup);

const { project, displayModel, study: sample } = await sampleProject();
const [first] = sample.loads;
const force = (id: string, value: number | undefined, label: string) => ({ ...first!, id, parameters: { ...first!.parameters, value, label } });
const two = { ...sample, loads: [force("l1", 1000, "L1"), force("l2", 400, "L2")], loadCases: [{ id: "default", name: "Default", enabled: true, loadIds: ["l1", "l2"] }] } as Study;
const withCases = { ...two, loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["l1"] }, { id: "wind", name: "Wind", enabled: true, loadIds: ["l2"] }] } as Study;

type Values = { id: string; name: string; summary?: Partial<ResultSummary> };

function show(study: Study, results: Values[] = []) {
  const workspace = createWorkspace();
  const document = openDocument({ ...project, studies: [study] }, displayModel);
  workspace.store.update((state) => ({ ...state, document, navigation: { ...state.navigation, activeStep: "loads" }, sheet: { ...state.sheet, tab: "loads_and_cases" } }));
  if (results.length) {
    const { summary, fields } = computedResults("run");
    const signature = runInputsSignature(document.project!, study, displayModel);
    const variants = results.map(({ id, name, summary: patch }): RunVariantResult => ({ id: `case:${id}`, name, kind: "case", caseId: id, fields: [], summary: { ...summary, ...patch } as ResultSummary }));
    act(() => workspace.store.update((state) => ({
      ...state,
      results: { [study.id]: { runId: "run", outdatedBy: null, inputsSignature: signature, comparedSignature: signature, elapsedMs: 1, data: { surfaceMesh: { id: "s", nodes: [], triangles: [], coordinateSpace: "solver" }, summary: variants[0]!.summary, fields, variants, variantRefs: variants.map(({ id, name, kind, caseId }) => ({ id, name, kind, caseId })), activeVariantId: variants[0]!.id } } as never }
    })));
  }
  function Shown() {
    const active = useWorkspaceState(studyOf)!;
    return <OpenEditsContext value={workspace.edits}><LoadCasesTab study={active} /></OpenEditsContext>;
  }
  render(<WorkspaceContext value={workspace}><Shown /></WorkspaceContext>);
  const open = () => studyOf(workspace.store.getState())!;
  return { ...workspace, study: open, columns: () => loadColumns(open()).map(({ name, enabled, factors }) => [name, enabled, Object.fromEntries(factors)]), steps: () => workspace.store.getState().document.undo.length };
}

const grid = () => screen.getByRole("grid", { name: "Loads and cases" });
const cell = (key: string) => grid().querySelector<HTMLElement>(`[data-cell="${key}"]`)!;
const rows = () => within(grid()).getAllByRole("row").map((row) => [...(row as HTMLTableRowElement).cells].map((item) => item.textContent));
const box = () => screen.getByRole<HTMLInputElement>("textbox");
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.cell;
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
const type = (text: string, end = "Enter") => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: end });
};

describe("with one load case", () => {
  test("lists the loads without a word about factors, and a second case brings them", () => {
    const app = show(two);
    expect(rows()[0]).toEqual(["Load", "Direction and face", "Case"]);
    expect(rows()[1]!.slice(0, 2)).toEqual(["L1 Force", "1,000\u00a0N"]);
    expect(grid().textContent).not.toContain("×");
    fireEvent.click(screen.getByRole("button", { name: "Add a load case" }));
    expect(document.activeElement).toBe(box());
    type("Lift");
    expect(app.columns()).toEqual([["Default", true, { l1: 1, l2: 1 }], ["Lift", true, {}]]);
    expect(rows()[1]!.slice(3)).toEqual(["× 1", "–not in this case"]);
    // The new one is shown, so that the loads made next go into it.
    expect(app.select.newLoadCase(app.store.getState())?.name).toBe("Lift");
  });

  test("says that there is no load yet", () => {
    show({ ...sample, loads: [] } as Study);
    expect(grid().textContent).toContain("No loads yet.");
  });
});

describe("a factor", () => {
  test.each([["1.5", 1.5], ["x 1.5", 1.5], ["× 1.5", 1.5], ["150 %", 1.5], ["-50%", -0.5], ["-0.5", -0.5]])("typed as %s", (text, factor) => {
    const app = show(withCases);
    fireEvent.click(cell("factor|down|l1"));
    type(text);
    expect(app.columns()[0]).toEqual(["Down", true, { l1: factor }]);
    expect(app.steps()).toBe(1);
    expect(focused()).toBe("factor|down|l1");
  });

  test.each(["", "-", "–", "0"])("typed as '%s' takes the load out of the case", (text) => {
    const app = show(withCases);
    fireEvent.click(cell("factor|down|l1"));
    type(text);
    expect(app.columns()[0]).toEqual(["Down", true, {}]);
    expect(cell("size|l1").parentElement!.textContent).toContain("in no case");
  });

  test("that cannot be used is refused with the reason, and nothing starts over it", () => {
    const app = show(withCases);
    fireEvent.click(cell("factor|down|l1"));
    type("1.5 kN");
    expect(screen.getByRole("alert").textContent).toContain("kN");
    expect(app.steps()).toBe(0);
    act(() => void expect(app.edits.commit()).toBe(false));
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(cell("factor|down|l1").textContent).toBe("× 1");
    expect(focused()).toBe("factor|down|l1");
  });

  test("a minus sign typed first stays while the rest is typed", () => {
    const app = show(withCases);
    fireEvent.click(cell("factor|down|l1"));
    fireEvent.change(box(), { target: { value: "-" } });
    expect(box().value).toBe("-");
    expect(app.steps()).toBe(0);
    type("-1.5");
    expect(app.columns()[0]).toEqual(["Down", true, { l1: -1.5 }]);
  });

  test("reads a decimal comma like every other field", () => {
    expect(plainFactor("x1,5")).toBe("1,5");
    expect(plainFactor("15,5 %")).toBe("0.155");
    expect(plainFactor("a %")).toBe("a %");
  });
});

test("the size of a load is typed with its unit, in one step", () => {
  const app = show(withCases);
  fireEvent.click(cell("size|l1"));
  type("2 kN");
  expect(app.study().loads[0]!.parameters.value).toBe(2000);
  expect(app.steps()).toBe(1);
  expect(cell("size|l1").textContent).toBe("2,000\u00a0N");
  fireEvent.click(cell("size|l1"));
  type("5 mm");
  expect(screen.getByRole("alert").textContent).toContain("mm");
});

describe("by keyboard", () => {
  const stops = () => [...grid().querySelectorAll<HTMLElement>("*")].filter((item) => item.tabIndex === 0 && (item.hasAttribute("tabindex") || item.tagName === "INPUT"));

  test("is one stop, and the arrow keys walk through every cell", () => {
    show(withCases);
    expect(stops()).toHaveLength(1);
    act(() => stops()[0]!.focus());
    expect(focused()).toBe("head:load");
    press("ArrowDown");
    press("ArrowRight");
    expect(focused()).toBe("size|l1");
    expect(stops()).toEqual([document.activeElement]);
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowDown");
    expect(focused()).toBe("factor|down|l2");
    press("Home");
    expect(focused()).toBe("load:l2");
    press("End", { ctrlKey: true });
    expect(focused()).toBe("factor|wind|l2");
    press("ArrowUp", { ctrlKey: true });
    expect(focused()).toBe("case:wind");
    press("ArrowRight");
    expect(focused()).toBe("add");
  });

  test("a digit starts typing without reaching the shortcuts of the app, and Delete takes the load out", () => {
    const app = show(withCases);
    let heard = 0;
    const listen = () => { heard += 1; };
    window.addEventListener("keydown", listen);
    act(() => cell("factor|wind|l1").focus());
    press("2");
    expect(document.activeElement).toBe(box());
    window.removeEventListener("keydown", listen);
    expect(heard).toBe(0);
    type("2");
    expect(app.columns()[1]).toEqual(["Wind", true, { l1: 2, l2: 1 }]);
    press("Delete");
    expect(app.columns()[1]).toEqual(["Wind", true, { l2: 1 }]);
    press("Enter");
    press("Escape");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(focused()).toBe("factor|wind|l1");
  });

  test("a load case is renamed with F2, has a menu, and goes with Delete", () => {
    const app = show(withCases);
    act(() => cell("case:wind").focus());
    press("F2");
    type(" ");
    expect(screen.getByRole("alert").textContent).toBe("A load case needs a name.");
    type("Storm");
    expect(app.columns()[1]![0]).toBe("Storm");
    expect(focused()).toBe("case:wind");
    press("F10", { shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Switch off/ }));
    expect(app.columns()[1]![1]).toBe(false);
    expect(cell("case:wind").textContent).toBe("Stormoff");
    act(() => cell("case:wind").focus());
    press("Delete");
    expect(app.columns().map(([name]) => name)).toEqual(["Down"]);
    act(() => app.documents.undo());
    expect(app.columns().map(([name]) => name)).toEqual(["Down", "Storm"]);
  });
});

test("the menu of a load case duplicates it, and its name shows it on the part", () => {
  const app = show(withCases);
  fireEvent.click(within(grid()).getByRole("button", { name: "Down" }));
  expect(app.select.shownCase(app.store.getState())?.id).toBe("down");
  expect(app.select.caseLoadMarkers(app.store.getState()).map(({ id, isOutOfCase }) => [id, isOutOfCase])).toEqual([["l1", undefined], ["l2", true]]);
  fireEvent.contextMenu(cell("case:down"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  type("Down 2");
  expect(app.columns()).toEqual([["Down", true, { l1: 1 }], ["Wind", true, { l2: 1 }], ["Down 2", true, { l1: 1 }]]);
  expect(cell("case:down").getAttribute("aria-pressed")).toBe("false");
  expect(app.select.shownCase(app.store.getState())?.name).toBe("Down 2");
});

test("a click on a load opens its form", () => {
  const app = show(withCases);
  fireEvent.click(cell("load:l2"));
  expect(app.store.getState().navigation.openEntry).toEqual({ kind: "load", id: "l2" });
});

test("in a dynamic study a load moves between the cases, without factors and copies", () => {
  const dynamic = { ...withCases, type: "dynamic_structural", solverSettings: { startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, dampingRatio: 0.02 } } as unknown as Study;
  const app = show(dynamic);
  fireEvent.click(cell("factor|wind|l1"));
  expect(app.columns()).toEqual([["Down", true, {}], ["Wind", true, { l1: 1, l2: 1 }]]);
  expect(cell("factor|wind|l1").textContent).toBe("acts");
  fireEvent.contextMenu(cell("case:down"));
  expect(screen.queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
});

describe("after a run", () => {
  const solved: Values[] = [
    { id: "down", name: "Down", summary: { maxStress: 60, maxStressUnits: "MPa", safetyFactor: 4.6, maxDisplacement: 0.05, maxDisplacementUnits: "mm", reactionForce: 1000, reactionForceUnits: "N" } as Partial<ResultSummary> },
    { id: "wind", name: "Wind", summary: { maxStress: 200, maxStressUnits: "MPa", safetyFactor: 1.38, maxDisplacement: 0.2, maxDisplacementUnits: "mm", reactionForce: 400, reactionForceUnits: "N" } as Partial<ResultSummary> }
  ];
  const asked = { ...withCases, goal: { safetyFactor: 2, maxDisplacementMm: 0.1 } } as Study;
  const figure = (row: string, id: string) => cell(`figure:${row}:${id}`).textContent;

  test("each case has its figures, what misses the goal says so, and the worst is named", () => {
    show(asked, solved);
    expect([figure("safety_factor", "down"), figure("movement", "down"), figure("reaction", "down")]).toEqual(["4.6", "0.05", "1,000"]);
    expect(figure("movement", "wind")).toBe("0.2, misses the goal");
    expect(cell("row:safety_factor").textContent).toContain("goal 2 or more");
    expect(cell("row:movement").textContent).toContain("mm, goal 0.1 or less");
    expect(cell("case:wind").textContent).toBe("Windworst");
  });

  test("none before one, and none for a case that was not solved", () => {
    show(asked);
    expect(grid().textContent).not.toContain("Safety factor");
    cleanup();
    show({ ...asked, loadCases: [...(asked as { loadCases: object[] }).loadCases, { id: "late", name: "Late", enabled: true, loadIds: [] }] } as unknown as Study, solved);
    expect(figure("safety_factor", "late")).toBe("–not solved");
  });

  test("a changed study keeps them, marked as outdated and missing nothing", () => {
    const app = show(asked, solved);
    fireEvent.click(cell("factor|down|l1"));
    type("3");
    expect(sessionOf(app.store.getState())?.outdatedBy).toBeTruthy();
    expect(grid().textContent).toContain("Outdated.");
    expect(figure("movement", "wind")).toBe("0.2");
    expect(grid().querySelector(".cases-results.is-outdated")).toBeTruthy();
  });

  test("another name for a case is taken over by its results, which stay valid", () => {
    const app = show(asked, solved);
    act(() => void app.documents.loadTable.rename("wind", "Storm"));
    expect(app.select.cases(app.store.getState()).map(({ name }) => name)).toEqual(["Down", "Storm"]);
    expect(sessionOf(app.store.getState())?.outdatedBy).toBeFalsy();
  });

  test("a click on a figure shows its quantity in its case", async () => {
    const app = show(asked, solved);
    await act(async () => { fireEvent.click(cell("figure:movement:wind")); });
    expect(app.store.getState().viewer.resultMode).toBe("displacement");
    expect(sessionOf(app.store.getState())?.data?.activeVariantId).toBe("case:wind");
  });

  test("a single case has its figures under the sizes", () => {
    show({ ...two, goal: { safetyFactor: 2 } } as Study, [{ ...solved[0]!, id: "default", name: "Default" }]);
    const factor = rows().find(([name]) => name?.startsWith("Safety factor"))!;
    expect(factor.slice(1)).toEqual(["4.6goal 2 or more"]);
  });
});

test("the tab is there for the analyses that have load cases", () => {
  const app = show({ ...sample, type: "modal_analysis", loads: [] } as unknown as Study);
  cleanup();
  render(<WorkspaceContext value={app as never}><TableSheet study={app.study()} /></WorkspaceContext>);
  expect(screen.queryByRole("region", { name: "Loads and cases" })).toBeNull();
});
