// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LYING_PHONE_QUERY, ONE_COLUMN_QUERY, PHONE_QUERY } from "../../hooks/useMediaQuery";
import type { ComparisonState } from "../../state/comparison";
import { openDocument } from "../../state/projectDocument";
import { sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../state/workspace";
import { studyOf, withMessage, withNews } from "../../state/workspaceState";
import { PhoneBar, PhoneNews } from "./PhoneBar";
import { PhoneSetup } from "./SettingsCard";
import { PhoneSheetEdge, phoneSheetHeights } from "./SheetEdge";
import { TableSheet } from "./TableSheet";

let queries: string[];

beforeEach(() => {
  queries = [ONE_COLUMN_QUERY, PHONE_QUERY];
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: queries.includes(query), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Phone() {
  const study = useWorkspaceState(studyOf)!;
  return <><PhoneNews /><PhoneSheetEdge /><PhoneSetup /><TableSheet study={study} onPhone /><PhoneBar study={study} /></>;
}

async function show() {
  const workspace = createWorkspace();
  const { project, displayModel } = await sampleProject();
  workspace.store.update((state) => ({ ...state, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "mesh", openEntry: null } }));
  render(<WorkspaceContext value={workspace}><Phone /></WorkspaceContext>);
  return workspace;
}

const places = () => within(screen.getByRole("group", { name: "Shown under the part" }));
const shown = () => places().getAllByRole("button").filter((item) => item.getAttribute("aria-pressed") === "true").map((item) => item.textContent);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const edge = () => screen.getByRole("separator", { name: "Height of the lower part" });
const height = () => Number(edge().getAttribute("aria-valuenow"));
/** Presses the edge, moves it down by each of these and lets go. */
function drag(...moves: number[]): void {
  Object.assign(edge(), { setPointerCapture() {}, hasPointerCapture: () => false });
  let y = 500;
  fireEvent.pointerDown(edge(), { pointerId: 1, clientY: y });
  for (const move of moves) fireEvent.pointerMove(edge(), { pointerId: 1, clientY: (y += move) });
  fireEvent.pointerUp(edge(), { pointerId: 1, clientY: y });
}

describe("the bar of a phone", () => {
  test("shows one of the setup, the form and the tables at a time", async () => {
    await show();
    expect(shown()).toEqual(["Setup"]);
    press("Tables");
    expect(shown()).toEqual(["Tables"]);
    press("Setup");
    expect(shown()).toEqual(["Setup"]);
    press("Tables");
    press("Details");
    expect(shown()).toEqual(["Details"]);
    expect(screen.queryByRole("region", { name: "Loads and cases" })).toBeNull();
  });

  test("opens the table that was open last, and a pressed tab stays open", async () => {
    await show();
    press("Tables");
    press(/^Runs/);
    press(/^Runs/);
    expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
    press("Details");
    press("Tables");
    expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
    press("Setup");
    press("Tables");
    expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
  });

  test("shows the form of an entry that is opened on the part, over a table and over the setup", async () => {
    const { openEntryOnPart, openSheet, store } = await show();
    const { id } = studyOf(store.getState())!.loads[0]!;
    act(() => openSheet("runs"));
    act(() => openEntryOnPart("load", id));
    expect(shown()).toEqual(["Details"]);
    press("Setup");
    act(() => openEntryOnPart("load", id));
    expect(shown()).toEqual(["Details"]);
  });

  test("folds the sheet away at a second press, and opens it with any place", async () => {
    const { foldSheet, showForm } = await show();
    for (const name of ["Setup", "Details", "Tables"]) {
      if (shown()[0] !== name) press(name);
      expect(height()).toBeGreaterThan(0);
      press(name);
      expect([height(), shown()]).toEqual([0, []]);
      press(name);
      expect([height() > 0, shown()]).toEqual([true, [name]]);
    }
    act(() => foldSheet(true));
    act(() => showForm());
    expect([height() > 0, shown()]).toEqual([true, ["Details"]]);
  });

  test.each([["Setup", "setup"], ["Details", "form"]])("%s ends a comparison, which has all of the sheet, and is shown then", async (name, id) => {
    const { store } = await show();
    press("Tables");
    const { viewer: { resultMode }, sheet } = store.getState();
    act(() => store.update((state) => ({ ...state, comparison: { before: { resultMode, tab: sheet.tab } } as unknown as ComparisonState })));
    expect(shown()).not.toContain(name);
    press(name);
    expect(store.getState().comparison).toBeNull();
    expect(shown()).toEqual([name]);
    expect(document.querySelector(`[data-place="${id}"]`)?.getAttribute("aria-pressed")).toBe("true");
  });

  test("turned on its side a phone shows the folded form, and all that acts on it knows at once", async () => {
    const workspace = await show();
    const Step = () => <output>{useWorkspaceState(workspace.select.shownStep) ?? "none"}</output>;
    render(<WorkspaceContext value={workspace}><Step /></WorkspaceContext>);
    const stop = workspace.start();
    act(() => workspace.showForm());
    act(() => workspace.foldSheet(true));
    expect(document.querySelector("output")!.textContent).toBe("none");
    const turn = () => act(() => void window.dispatchEvent(new Event("resize")));
    queries.push(LYING_PHONE_QUERY);
    turn();
    expect(document.querySelector("output")!.textContent).toBe("mesh");
    queries.pop();
    turn();
    expect(document.querySelector("output")!.textContent).toBe("none");
    stop();
  });

  test("a lying phone has its sheet beside the part, where nothing is folded", async () => {
    queries.push(LYING_PHONE_QUERY);
    const { foldSheet } = await show();
    press("Setup");
    act(() => foldSheet(true));
    expect([height() > 0, shown()]).toEqual([true, ["Setup"]]);
  });

  test("shows for a while what nothing else on the screen shows, and reads every message out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { store } = await show();
    const shownNews = () => document.querySelector(".phone-news > p")?.textContent;
    act(() => store.update((state) => withMessage(state, "Mesh size stored.")));
    expect(shownNews()).toBeUndefined();
    act(() => store.update((state) => withNews(state, "What you typed was not taken.")));
    expect(shownNews()).toBe("What you typed was not taken.");
    act(() => store.update((state) => withMessage(state, "Saved.")));
    expect(shownNews()).toBe("What you typed was not taken.");
    act(() => void vi.advanceTimersByTime(11_000));
    expect(shownNews()).toBeUndefined();
    act(() => store.update((state) => withNews(state, "These faces cannot be joined.")));
    press("Close the message");
    expect(shownNews()).toBeUndefined();
    expect(within(screen.getByRole("contentinfo")).getByRole("status").textContent).toContain("These faces cannot be joined.");
    vi.useRealTimers();
  });

  test("puts the card of a face away with the place under it", async () => {
    const { store, selection } = await show();
    const face = store.getState().document.displayModel!.faces[0]!;
    for (const name of ["Setup", "Details", "Tables"]) {
      act(() => selection.pickFace(face, undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } }));
      expect(store.getState().selection.card).not.toBeNull();
      press(name);
      expect(store.getState().selection.card).toBeNull();
    }
  });

  test("has the main button of the answer", async () => {
    await show();
    expect(screen.getByRole("button", { name: "Run simulation" }).className).toContain("primary");
  });
});

describe("the edge of the sheet", () => {
  test("folds it away at a tap and brings it back as high as it was", async () => {
    await show();
    drag(-40);
    const before = height();
    drag();
    expect(height()).toBe(0);
    // A finger is never quite still.
    drag(2);
    expect(height()).toBe(before);
  });

  test("is dragged to a height, and to its end to fold", async () => {
    await show();
    const before = height();
    drag(-30, -30);
    expect(height()).toBe(before + 60);
    drag(before, 60);
    expect(height()).toBe(0);
    drag(-150);
    expect(height()).toBe(150);
  });

  test("has the same from the keyboard", async () => {
    await show();
    const before = height();
    const key = (name: string) => fireEvent.keyDown(edge(), { key: name });
    key("ArrowUp");
    expect(height()).toBe(before + 24);
    for (const name of ["Enter", " "]) {
      key(name);
      expect(height()).toBe(0);
      key(name);
      expect(height()).toBe(before + 24);
    }
    key("Home");
    expect(height()).toBe(88);
  });
});

describe("the setup of a phone", () => {
  const tile = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

  test("has a tile for each setting, which opens its form", async () => {
    const { store } = await show();
    for (const name of ["Material", "Supports", "Loads", "Goal", "Mesh"]) expect(tile(name)).toBeTruthy();
    fireEvent.click(tile("Material"));
    expect(store.getState().navigation.activeStep).toBe("material");
    expect(shown()).toEqual(["Details"]);
  });

  test("leads to all settings and back", async () => {
    await show();
    fireEvent.click(tile("All settings"));
    expect(screen.getByRole("tree", { name: "Project outline" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New study" })).toBeTruthy();
    press("Back to the setup");
    expect(screen.queryByRole("tree")).toBeNull();
    expect(tile("All settings")).toBeTruthy();
  });
});

test("the sheet leaves room for the answer and the part, and is large enough to read in", () => {
  expect(phoneSheetHeights(844, null).height).toBe(204);
  expect(phoneSheetHeights(640, null).height).toBe(160);
  expect(phoneSheetHeights(1024, null).height).toBe(260);
  expect(phoneSheetHeights(844, 2000)).toEqual({ min: 88, max: 420, height: 420 });
  // With the keyboard open.
  expect(phoneSheetHeights(352, 400)).toEqual({ min: 88, max: 160, height: 160 });
  // At four times the size of a desktop window the bars, with Run in them, stay in it.
  expect(phoneSheetHeights(256, null)).toEqual({ min: 88, max: 88, height: 88 });
});
