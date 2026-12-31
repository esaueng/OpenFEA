// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Study } from "@openfea/schema";
import { openDocument } from "../../state/projectDocument";
import { sampleProject } from "../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext, type Workspace } from "../../state/workspace";
import { patchSlice, studyOf } from "../../state/workspaceState";
import { SheetRow, TableSheet } from "./TableSheet";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Sheet() {
  const study = useWorkspaceState(studyOf);
  return <><TableSheet study={study} /><SheetRow study={study} /></>;
}

async function show({ withProject = true } = {}) {
  const workspace = createWorkspace();
  const { project, displayModel } = await sampleProject();
  if (withProject) workspace.store.update((state) => ({ ...state, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "mesh", openEntry: null } }));
  render(<WorkspaceContext value={workspace}><Sheet /></WorkspaceContext>);
  return workspace;
}

function say({ store }: Workspace, status: string) {
  act(() => store.update((state) => patchSlice(state, "messages", { status, logs: [{ message: status, at: 0 }, ...state.messages.logs] })));
}

const tabs = () => within(screen.getByRole("group", { name: "Tables" })).getAllByRole("button");
const tab = (name: RegExp) => within(screen.getByRole("group", { name: "Tables" })).getByRole("button", { name });
const openTab = ({ store }: Workspace) => store.getState().sheet.tab;

describe("the sheet under the part", () => {
  test("has one tab for each table, and only the log without a study", async () => {
    await show();
    expect(tabs().map((item) => item.querySelector("svg")!.nextSibling!.textContent)).toEqual(["Loads and cases", "Mesh check", "Runs", "Element shapes", "Log"]);
    cleanup();
    await show({ withProject: false });
    expect(tabs().map((item) => item.querySelector("svg")!.nextSibling!.textContent)).toEqual(["Log"]);
  });

  test("says how many entries stand behind a tab", async () => {
    const workspace = await show();
    say(workspace, "Support added.");
    expect(tab(/^Log/).textContent).toBe("Log2 lines");
    say(workspace, "Load added.");
    expect(tab(/^Log/).textContent).toBe("Log3 lines");
  });

  test("opens with a click, closes with a second one or with Escape, and gives the keyboard back to its tab", async () => {
    const workspace = await show();
    fireEvent.click(tab(/^Runs/));
    expect(tab(/^Runs/).getAttribute("aria-expanded")).toBe("true");
    const sheet = screen.getByRole("region", { name: "Runs" });
    expect(await within(sheet).findByText(/^No finished run yet/)).toBeTruthy();
    fireEvent.click(tab(/^Log/));
    expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();
    fireEvent.click(tab(/^Log/));
    expect(openTab(workspace)).toBeNull();
    fireEvent.click(tab(/^Log/));
    const edge = screen.getByRole("separator", { name: "Height of the table" });
    edge.focus();
    fireEvent.keyDown(edge, { key: "Escape" });
    expect(openTab(workspace)).toBeNull();
    expect(document.activeElement).toBe(tab(/^Log/));
    fireEvent.click(tab(/^Log/));
    fireEvent.click(screen.getByRole("button", { name: "Close log" }));
    expect(openTab(workspace)).toBeNull();
    expect(document.activeElement).toBe(tab(/^Log/));
  });

  test("Escape in it takes back what is picked first, then closes the form, then the table", async () => {
    const workspace = await show();
    const state = workspace.store.getState;
    const { constraints: [support] } = studyOf(state())!;
    const freeFace = state().document.displayModel!.faces.find(({ id }) => id === "face-web-front")!;
    act(() => {
      workspace.selection.openEntry("support", support!.id);
      workspace.openSheet("log");
      workspace.selection.pickFace(freeFace, [0, 0, 0]);
    });
    const edge = screen.getByRole("separator", { name: "Height of the table" });
    const seen = () => [state().selection.primaryFaceId === freeFace.id, state().navigation.openEntry !== null, state().sheet.tab !== null];
    const steps = [seen()];
    while (state().sheet.tab !== null && steps.length < 6) {
      fireEvent.keyDown(edge, { key: "Escape" });
      steps.push(seen());
    }
    expect(steps).toEqual([[true, true, true], [false, true, true], [false, false, true], [false, false, false]]);
  });

  test("takes the keyboard where a link elsewhere opened it", async () => {
    const workspace = await show();
    act(() => workspace.openSheet("log"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Log" })));
  });

  test("leaves the keyboard where it is when what is in the open table changes, and when it opened by itself", async () => {
    const workspace = await show();
    act(() => workspace.documents.createStudy("modal_analysis"));
    render(<input aria-label="A field" />);
    const field = screen.getByRole("textbox", { name: "A field" });
    act(() => workspace.store.update((state) => patchSlice(state, "sheet", { tab: "runs", isChosen: false })));
    field.focus();
    // Each key in a form replaces the study.
    const type = (name: string) => act(() => void workspace.documents.renameStudy(studyOf(workspace.store.getState())!.id, name));
    type("Stres");
    expect(document.activeElement).toBe(field);
    act(() => workspace.openSheet("log"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Log" })));
    act(() => workspace.openSheet("analysis"));
    field.focus();
    type("Stress");
    expect(document.activeElement).toBe(field);
  });

  test("the load steps stay open where the contacts beside them are removed, and go over to the next study", async () => {
    const workspace = await show();
    const change = (patch: (study: Study) => object) => act(() => workspace.store.update((state) => patchSlice(state, "document", { project: { ...state.document.project!, studies: state.document.project!.studies.map((study) => ({ ...study, ...patch(study) }) as Study) } })));
    change((study) => ({ contacts: [{ id: "contact-1", type: "contact", separation: true, source: study.namedSelections[0]!.id, target: study.namedSelections[1]!.id }], solverSettings: { ...study.solverSettings, yielding: true } }));
    expect(tabs().slice(0, 2).map((item) => item.querySelector("svg")!.nextSibling!.textContent)).toEqual(["Contacts", "Load steps"]);
    act(() => workspace.openSheet("load_steps"));
    change(() => ({ contacts: [] }));
    expect(screen.getByRole("region", { name: "Load steps" })).toBeTruthy();
    expect(tab(/^Load steps/).getAttribute("aria-expanded")).toBe("true");
    act(() => workspace.documents.createStudy("modal_analysis"));
    expect(screen.getByRole("region", { name: "Natural frequencies" })).toBeTruthy();
  });

  test("the table of an analysis that opened by itself waits for a result of the next study, one that was chosen does not", async () => {
    const workspace = await show();
    act(() => workspace.documents.createStudy("modal_analysis"));
    act(() => workspace.store.update((state) => patchSlice(state, "sheet", { tab: "analysis", isChosen: false })));
    expect(screen.queryByRole("region", { name: "Natural frequencies" })).toBeNull();
    expect(tab(/^Natural frequencies/).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(tab(/^Natural frequencies/));
    expect(await within(screen.getByRole("region", { name: "Natural frequencies" })).findByText(/^Run the study/)).toBeTruthy();
  });

  test("is as high as what is in it until its height is chosen", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(210);
    const workspace = await show();
    act(() => workspace.store.update((state) => patchSlice(state, "sheet", { tab: "runs", isChosen: false })));
    const sheet = screen.getByRole("region", { name: "Runs" });
    expect(sheet.hasAttribute("data-fits")).toBe(true);
    const edge = screen.getByRole("separator");
    expect(edge.getAttribute("aria-valuenow")).toBe("210");
    fireEvent.keyDown(edge, { key: "ArrowUp" });
    expect(sheet.hasAttribute("data-fits")).toBe(false);
    expect(workspace.store.getState().sheet).toMatchObject({ height: 234, isChosen: true });
  });

  test("changes its height with the arrow keys and leaves room for the part", async () => {
    // The workspace, here without an answer above the part, on a window 768 high.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    const workspace = await show();
    act(() => workspace.openSheet("log"));
    const edge = screen.getByRole("separator");
    const height = () => Number(screen.getByRole("separator").getAttribute("aria-valuenow"));
    const before = height();
    fireEvent.keyDown(edge, { key: "ArrowUp" });
    expect(height()).toBe(before + 24);
    fireEvent.keyDown(edge, { key: "End" });
    expect(height()).toBe(400);
    expect(edge.getAttribute("aria-valuemax")).toBe("400");
    // Set higher on a larger window, it starts from the height it has.
    act(() => workspace.resizeSheet(650));
    fireEvent.keyDown(edge, { key: "ArrowDown" });
    expect(height()).toBe(376);
    fireEvent.keyDown(edge, { key: "Home" });
    fireEvent.keyDown(edge, { key: "ArrowDown" });
    expect(height()).toBe(Number(edge.getAttribute("aria-valuemin")));
  });

  test("is never lower than its least height, also after a phone made it so", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    const workspace = await show();
    act(() => { workspace.openSheet("log"); workspace.resizeSheet(88); });
    const edge = screen.getByRole("separator");
    expect(edge.getAttribute("aria-valuenow")).toBe(edge.getAttribute("aria-valuemin"));
    expect(screen.getByRole("region", { name: "Log" }).style.getPropertyValue("--sheet-h")).toBe("180px");
  });

  test("keeps the status and announces it politely", async () => {
    const workspace = await show();
    say(workspace, "Support added.");
    const live = within(screen.getByRole("group", { name: "Status" })).getByRole("status");
    expect(live.textContent).toBe("Support added.");
    expect(live.getAttribute("aria-live")).toBe("polite");
    say(workspace, "Could not open local project.");
    expect(screen.getByRole("group", { name: "Status" }).textContent).toContain("Needs attention");
  });
});
