// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ONE_COLUMN_QUERY } from "../../hooks/useMediaQuery";
import { openDocument } from "../../state/projectDocument";
import { sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../state/workspace";
import { studyOf, withMessage, withNews } from "../../state/workspaceState";
import { PhoneBar, PhoneOverlay } from "./PhoneBar";
import { phoneSheetHeights } from "./SheetEdge";
import { TableSheet } from "./TableSheet";

beforeEach(() => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === ONE_COLUMN_QUERY, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Phone() {
  const study = useWorkspaceState(studyOf)!;
  return <><TableSheet study={study} onPhone /><PhoneOverlay hasNews /><PhoneBar study={study} /></>;
}

async function show() {
  const workspace = createWorkspace();
  const { project, displayModel } = await sampleProject();
  workspace.store.update((state) => ({ ...state, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "mesh", openEntry: null } }));
  render(<WorkspaceContext value={workspace}><Phone /></WorkspaceContext>);
  return workspace;
}

const shown = () => ["Outline", "Details", "Tables"].filter((name) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true");
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("the bar of a phone", () => {
  test("shows one of the outline, the panel and the tables at a time", async () => {
    await show();
    expect(shown()).toEqual(["Details"]);
    press("Tables");
    expect(shown()).toEqual(["Tables"]);
    press("Outline");
    expect(shown()).toEqual(["Outline"]);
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
    press("Outline");
    press("Tables");
    expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
  });

  test("shows the panel when an entry or a section opens", async () => {
    const { selection, openPopover, openSheet, store } = await show();
    act(() => openSheet("runs"));
    act(() => selection.openEntry("load", studyOf(store.getState())!.loads[0]!.id));
    expect(shown()).toEqual(["Details"]);
    act(() => openPopover("outline"));
    act(() => void selection.goToStep("material"));
    expect(shown()).toEqual(["Details"]);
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
    for (const name of ["Outline", "Details", "Tables"]) {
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

test("the sheet leaves room for the answer and the part, and is large enough to read in", () => {
  expect(phoneSheetHeights(844, null).height).toBe(260);
  expect(phoneSheetHeights(640, null).height).toBe(160);
  expect(phoneSheetHeights(1024, null).height).toBe(360);
  expect(phoneSheetHeights(844, 2000)).toEqual({ min: 88, max: 450, height: 450 });
  // With the keyboard open.
  expect(phoneSheetHeights(352, 400)).toEqual({ min: 88, max: 160, height: 160 });
  // At four times the size of a desktop window the bars, with Run in them, stay in it.
  expect(phoneSheetHeights(256, null)).toEqual({ min: 88, max: 88, height: 88 });
});
