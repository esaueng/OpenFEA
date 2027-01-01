// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DisplayFace, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { StrictMode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { App } from "./App";
import type { CadViewer } from "./components/CadViewer";
import { loadLocalRunResults, saveLocalRunResults } from "./lib/localResultsStore";
import { buildLocalProjectFile, type LocalResultBundle } from "./projectFile";
import { defaultWorkspaceServices } from "./state/services";
import { computedResults, fakeSolver, meshCheckRecord, sampleProject, solvedStress, staticResults, withGeneratedMesh } from "./state/testSupport";

// The first test also loads the whole workspace, which takes seconds on a busy machine.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

type ViewerProps = Parameters<typeof CadViewer>[0];

const viewer = vi.hoisted(() => ({ props: null as unknown }));

// The 3D view needs WebGL. Its props are what the workspace shows in it. They
// are passed on in an effect: while React still renders, nothing on the page
// listens to the store yet, and a click made then shows only later.
vi.mock("./components/CadViewer", () => ({
  CadViewer: (props: unknown) => {
    useEffect(() => { viewer.props = props; });
    return <section aria-label="3D view" />;
  }
}));

const viewerProps = () => viewer.props as ViewerProps;
const sample = await sampleProject();
const realServices = { ...defaultWorkspaceServices };
let solver: ReturnType<typeof fakeSolver>;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  // Wide enough for the outline to stay docked beside the viewer.
  (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width: 1440, height: 900 });
  localStorage.clear();
  sessionStorage.clear();
  viewer.props = null;
  solver = fakeSolver();
  Object.assign(defaultWorkspaceServices, realServices, solver.services, {
    getResults: async (runId: string) => (await loadLocalRunResults<LocalResultBundle>(runId)) ?? Promise.reject(new Error("The results are not stored.")),
    generateMesh: async (_id: string, _preset: string, study: Study) => ({ study: withGeneratedMesh(study), message: "Mesh generated." })
  });
});

afterEach(cleanup);

async function openSample() {
  const view = render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Bracket, Static stress" }));
  await screen.findByRole("region", { name: "3D view" });
  return view;
}

/** Chooses a part on the start page, which makes a project of it. */
const newProject = () => fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File(["solid a\nendsolid a"], "New part.stl")] } });

/** Opens the setup where it is closed, and closes it where it is open. */
const toggleSetup = () => fireEvent.click(document.querySelector<HTMLElement>(".settings-open") ?? screen.getByRole("button", { name: "Close the setup" }));
/** Goes where all settings are listed, from the form or on a phone the table that takes their place. */
function outline() {
  if (!screen.queryByRole("tree", { name: "Project outline" })) {
    for (const name of [/^Back to all /, /^Setup/]) {
      const back = screen.queryByRole("button", { name });
      if (back && back.getAttribute("aria-pressed") !== "true") fireEvent.click(back);
    }
    const all = screen.queryByRole("button", { name: "All settings" });
    if (all && all.getAttribute("aria-pressed") !== "true") fireEvent.click(all);
  }
  return within(screen.getByRole("tree", { name: "Project outline" }));
}
const openProjectMenu = () => void fireEvent.click(projectButton());
const projectButton = () => screen.getByRole("button", { name: /^Project: / });
function backToStart() {
  fireEvent.click(screen.getByRole("button", { name: "Back to start page" }));
}
function openTable(name: RegExp) {
  outline();
  fireEvent.click(screen.getByRole("button", { name: "Tables" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));
}
/** How many loads the part shows. Unlike the outline, it can be asked while a form is open. */
const loadsOnPart = () => viewerProps().loadMarkers.length;
const item = (name: string) => outline().getByRole("treeitem", { name: new RegExp(`^${name}\\b`) });
const goTo = (section: string) => fireEvent.click(item(section));
/** What is open, without leaving its form. */
function openItem() {
  if (!document.querySelector(".settings-card .side-panel")) return outline().getByRole("treeitem", { selected: true }).querySelector(".outline-row-label")!.textContent;
  const entry = screen.queryByRole("group", { name: /^(L|FS) ?\d/ })?.getAttribute("aria-label");
  return entry ? /^\D+\d+/.exec(entry)![0] : document.querySelector(".side-panel h2")!.textContent;
}
/** Chooses from the menu of an outline row. */
function choose(name: string, action: string) {
  fireEvent.contextMenu(item(name));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: new RegExp(`^${action}`) }));
}
function addStudy(name: RegExp, { copy = true } = {}) {
  outline();
  fireEvent.click(screen.getByRole("button", { name: "New study" }));
  const dialog = within(screen.getByRole("dialog", { name: "New study" }));
  fireEvent.click(dialog.getByRole("radio", { name }));
  if (!copy) fireEvent.click(dialog.getByRole("checkbox", { name: /^Copy the setup/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add study" }));
  expect(screen.queryByRole("dialog", { name: "New study" })).toBeNull();
}

const strip = () => within(screen.getByRole("region", { name: "Answer" }));
const runButton = () => strip().getByRole<HTMLButtonElement>("button", { name: /^Run (simulation|again)$/ });
const face = (id: string): DisplayFace => sample.displayModel.faces.find((item) => item.id === id)!;
const statusBar = () => document.querySelector(".sheet-status")!.textContent;
const isOutdated = () => item("Results").classList.contains("outdated");

async function generateMesh() {
  goTo("Mesh");
  fireEvent.click(screen.getByRole("button", { name: /generate mesh/i }));
  await waitFor(() => expect(runButton().disabled).toBe(false));
}

async function startRun() {
  fireEvent.click(runButton());
  await waitFor(() => expect(solver.isListening()).toBe(true));
}

async function finishRun(maxStress = 3, results = staticResults) {
  const runId = `run-local-${solver.calls.length}`;
  await saveLocalRunResults(runId, results(runId, maxStress));
  await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
  await waitFor(() => expect(openItem()).toBe("Results"));
}

async function solveSample() {
  await openSample();
  await generateMesh();
  await startRun();
  await finishRun();
}

const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const undo = () => click("Undo last change");
const nothingToUndo = () => screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled;
/** The names of the loads and supports in the outline. */
const entriesIn = (pattern: RegExp) => outline().queryAllByRole("treeitem", { name: pattern }).length;

/** Changes a load the way a user does, so the results on screen no longer match. */
function removeLoad() {
  goTo("Loads");
  fireEvent.click(screen.getByRole("button", { name: "Remove L1" }));
}

describe("opening the workspace", () => {
  test("the first sample opens with its load ready to pull, and nothing to undo", async () => {
    await openSample();
    expect(openItem()).toBe("L1");
    expect(viewerProps().pulledLoadId).toBe("load-force");
    expect(nothingToUndo()).toBe(true);
    expect(statusBar()).toContain("Pull the arrow on the part to change the load, then press Run simulation.");
  });

  test("a reload keeps that load open, once more ready to pull", async () => {
    await openSample();
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    viewer.props = null;
    render(<App />);
    await waitFor(() => expect(viewerProps()?.pulledLoadId).toBe("load-force"));
    expect(openItem()).toBe("L1");
  });

  test("another sample opens on its geometry with the outline beside the viewer", async () => {
    await openSample();
    backToStart();
    fireEvent.click(await screen.findByRole("button", { name: "Cantilever, Static stress" }));
    await waitFor(() => expect(screen.queryByLabelText("Part file")).toBeNull());
    await screen.findByRole("region", { name: "3D view" });
    expect(openItem()).toBe("Part");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("OpenFEA: Cantilever Demo");
  });

  test("an action from the start screen is not lost when effects run twice", async () => {
    // StrictMode's simulated unmount used to abort the sample load that the
    // start screen had just asked for, so the click did nothing.
    render(<StrictMode><App /></StrictMode>);
    fireEvent.click(await screen.findByRole("button", { name: "Bracket, Static stress" }));
    await screen.findByRole("region", { name: "3D view" });
    expect(screen.queryByLabelText("Part file")).toBeNull();
  });

  test("a reload brings back the project, the step and the results", async () => {
    await solveSample();
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    viewer.props = null;
    render(<App />);
    expect(screen.getByRole("status").textContent).toContain("Opening the workspace…");
    await waitFor(() => expect(viewerProps()?.resultsEligible).toBe(true));
    expect(openItem()).toBe("Results");
    expect(isOutdated()).toBe(false);
  });

  test("a project without a study asks for the analysis type and then starts its setup", async () => {
    const file = buildLocalProjectFile({ ...sample.project, name: "Empty", studies: [] }, sample.displayModel);
    render(<App />);
    await screen.findByRole("button", { name: "Bracket, Static stress" });
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File([JSON.stringify(file)], "empty.json")] } });
    const add = await screen.findByRole("button", { name: "Add study" });
    fireEvent.click(screen.getByRole("radio", { name: /^Vibration/ }));
    fireEvent.click(add);
    await screen.findByRole("region", { name: "3D view" });
    expect(item("Vibration").getAttribute("aria-expanded")).toBe("true");
    expect(openItem()).toBe("Material");
  });

  test("a file that cannot be read says why on the start screen", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Bracket, Static stress" });
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File(["not a project"], "broken.json")] } });
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
  });

  test("the start page keeps what was ticked and typed when the first file does not open", async () => {
    // The page is mounted anew while the workspace loads: only the first question was ticked again.
    render(<App />);
    const question = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
    fireEvent.click(question(/At which frequencies/));
    fireEvent.click(question(/Does it hold/));
    fireEvent.click(screen.getByRole("button", { name: "Build a simple part from sizes" }));
    fireEvent.change(await screen.findByLabelText("Part type"), { target: { value: "ring" } });
    fireEvent.change(screen.getByLabelText(/^Ring outer diameter/), { target: { value: "77" } });
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File([], "empty.json")] } });
    expect((await screen.findByRole("alert")).textContent).toBe("empty.json is empty.");
    expect([question(/Does it hold/).checked, question(/At which frequencies/).checked]).toEqual([false, true]);
    expect((await screen.findByLabelText<HTMLInputElement>(/^Ring outer diameter/)).value).toBe("77");
    newProject();
    await screen.findByRole("region", { name: "3D view" });
    expect(item("Vibration").getAttribute("aria-expanded")).toBe("true");
  });

  test("the start page follows a run of the project that is still open", async () => {
    // Its row went on saying "Not run yet".
    await openSample();
    await generateMesh();
    await startRun();
    backToStart();
    expect(screen.getByText("Its simulation is running.")).toBeTruthy();
    const row = async () => (await screen.findByRole("button", { name: "Bracket Demo" })).closest("tr")!.textContent;
    expect(await row()).toContain("Not run yet");
    await saveLocalRunResults("run-local-1", staticResults("run-local-1"));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await screen.findByText("Its simulation is done.");
    await waitFor(async () => expect(await row()).toContain("Safety factor"));
  });
});

describe("a project this browser cannot store", () => {
  test("is not left before the user decides, on the start screen too", async () => {
    const save = vi.fn(async () => "saved" as const);
    defaultWorkspaceServices.prepareBlobSaveToDisk = async () => ({ save });
    await openSample();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    removeLoad();
    backToStart();
    newProject();
    const question = await screen.findByRole("dialog", { name: "Save this project first?" });
    expect(question.textContent).toContain("Starting a new project closes “Bracket Demo”.");
    fireEvent.click(within(question).getAllByRole("button", { name: "Keep this project" })[0]!);
    expect(screen.queryByRole("dialog")).toBeNull();
    newProject();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save to file" }));
    await screen.findByRole("button", { name: "Project: New part" });
    expect(save).toHaveBeenCalledOnce();
  });

  test("is not closed by a file that leaves its results out", async () => {
    defaultWorkspaceServices.prepareBlobSaveToDisk = async () => ({ save: async () => "saved" as const });
    await openSample();
    await startRun();
    await finishRun();
    removeLoad();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    backToStart();
    newProject();
    const question = await screen.findByRole("dialog", { name: "Save this project first?" });
    expect(question.textContent).toContain("This browser could not store its latest changes, so they are lost unless you save the project to a file.");
    fireEvent.click(within(question).getByRole("button", { name: "Save to file" }));
    const second = await screen.findByRole("dialog", { name: "Close this project?" });
    expect(second.textContent).toMatch(/The results of .* are not in the file because they are outdated\..* What neither the file nor this browser holds is lost when the project closes\./);
    expect(within(second).queryByRole("button", { name: "Save to file" })).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Close anyway" }));
    await screen.findByRole("button", { name: "Project: New part" });
  });

  test("can be saved again when a run finished while its file was written", async () => {
    // Only closing it without the results was offered, as if another file could not hold them either.
    let choosePlace = () => undefined as void;
    const save = vi.fn(async () => "saved" as const);
    defaultWorkspaceServices.prepareBlobSaveToDisk = async () => {
      await new Promise<void>((resolve) => { choosePlace = resolve; });
      return { save };
    };
    defaultWorkspaceServices.getResults = async (runId) => staticResults(runId);
    await openSample();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    await generateMesh();
    await startRun();
    backToStart();
    newProject();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Save this project first?" })).getByRole("button", { name: "Save to file" }));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    choosePlace();
    const second = await screen.findByRole("dialog", { name: "Close this project?" });
    expect(second.textContent).toContain("The project changed while the file was being written. What neither the file nor this browser holds is lost when the project closes.");
    fireEvent.click(within(second).getByRole("button", { name: "Save to file" }));
    choosePlace();
    await screen.findByRole("button", { name: "Project: New part" });
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("setting up a study", () => {
  test("a pick in the viewer selects a face and adds nothing until the button is pressed", async () => {
    await openSample();
    goTo("Supports");
    const supports = () => viewerProps().supportMarkers.length;
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    expect(viewerProps().selectedFaceId).toBe("face-web-front");
    expect(supports()).toBe(1);
    click("Fixed");
    expect(supports()).toBe(2);
    expect(openItem()).toBe("FS 2");
    undo();
    expect(supports()).toBe(1);
  });

  test("another step starts without the face picked for the last one", async () => {
    await openSample();
    goTo("Supports");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    goTo("Loads");
    expect(viewerProps().selectedFaceId).toBeNull();
  });

  test("the undo button names what it takes back", async () => {
    await openSample();
    removeLoad();
    expect(screen.getByRole("button", { name: "Undo last change" }).title).toBe("Undo: Remove load");
  });

  test("Ctrl+Z takes a change back from a list or a box too, but not from a field with typed text, which has its own", async () => {
    await openSample();
    const undoFrom = (target: Element) => fireEvent.keyDown(target, { key: "z", ctrlKey: true });
    for (const [section, target, left] of [
      ["Mesh", () => { type(field("Element size"), "7 mm"); return field("Element size"); }, 0],
      ["Mesh", () => { fireEvent.keyDown(field("Element size"), { key: "Escape" }); return field("Element size"); }, 1],
      ["Goal", () => screen.getByRole("combobox", { name: "Safety factor basis" }), 1],
      ["Solver settings", () => screen.getByRole("checkbox", { name: "Material can yield" }), 1]
    ] as const) {
      if (loadsOnPart() === 1) removeLoad();
      expect(loadsOnPart()).toBe(0);
      if (openItem() !== section) goTo(section);
      undoFrom(target());
      expect(loadsOnPart()).toBe(left);
    }
  });

  test("Ctrl+Z in a box of a dialog does not change the project behind it", async () => {
    await openSample();
    removeLoad();
    outline();
  fireEvent.click(screen.getByRole("button", { name: "New study" }));
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /^Copy the setup/ }), { key: "z", ctrlKey: true });
    expect(entriesIn(/^L\d/)).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Close new study" }));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(entriesIn(/^L\d/)).toBe(1);
  });

  test("the size of the part limits the mesh in inches as it does in millimetres", async () => {
    await openSample();
    openProjectMenu();
    fireEvent.click(screen.getByRole("radio", { name: "Imperial (in)" }));
    goTo("Mesh");
    const size = field("Element size");
    type(size, "20");
    fireEvent.blur(size);
    expect(screen.getByRole("alert").textContent).toBe("The largest element size on this part is 0.602 in.");
    type(size, "0.2");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the picked faces", () => {
  const escape = (target: Element | Window = document.body) => fireEvent.keyDown(target, { key: "Escape" });
  const picked = () => viewerProps().selectedFaceId;
  const pick = () => act(() => viewerProps().onSelectFace(face("face-web-front"), [0, 0, 0]));

  test("are let go by Escape and by a click on empty space", async () => {
    await openSample();
    goTo("Supports");
    const add = screen.getByRole("button", { name: "Fixed" });
    for (const clear of [() => escape(), () => escape(add), () => act(() => viewerProps().onViewerMiss())]) {
      pick();
      expect(picked()).toBe("face-web-front");
      clear();
      expect(picked()).toBeNull();
      expect(statusBar()).toContain("Selection cleared.");
    }
  });

  test("stay while Escape closes something else or is pressed in a field", async () => {
    await openSample();
    goTo("Material");
    pick();
    const help = screen.getByRole("button", { name: "Base material help" });
    fireEvent.focus(help);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    escape(help);
    expect(screen.queryByRole("tooltip")).toBeNull();
    openProjectMenu();
    escape(document.activeElement!);
    fireEvent.contextMenu(item("L1"));
    escape(screen.getByRole("menu"));
    expect(screen.queryByRole("menu")).toBeNull();
    openProjectMenu();
    fireEvent.click(screen.getByRole("button", { name: /^Storage/ }));
    escape(window);
    expect(document.getElementById("project-storage-notice")).toBeNull();
    expect(picked()).toBe("face-web-front");
    escape(item("L1"));
    expect(picked()).toBeNull();
  });

  test("stay when Undo brings a load back", async () => {
    await openSample();
    removeLoad();
    pick();
    undo();
    expect(statusBar()).toContain("Undid: Remove load.");
    expect(viewerProps().loadMarkers.map(({ id }) => id)).toContain("load-force");
    expect(picked()).toBe("face-web-front");
  });

  test("go with the second Escape, after what is typed and before the open form and the table", async () => {
    await openSample();
    openTable(/^Log/);
    goTo("L1");
    type(field("Force"), "2 mm");
    pick();
    const seen = () => [picked() === "face-web-front", screen.queryByRole("textbox", { name: "Force" }) !== null, screen.queryByRole("region", { name: "Log" }) !== null];
    const typed = () => field("Force").value;
    expect(seen()).toEqual([true, true, true]);
    escape(field("Force"));
    expect(typed()).toBe("1000");
    expect(seen()).toEqual([true, true, true]);
    escape();
    expect(seen()).toEqual([false, true, true]);
    escape();
    expect(seen()).toEqual([false, false, true]);
    escape();
    expect(seen()).toEqual([false, false, false]);
    // The section that the form was opened from.
    expect(openItem()).toBe("Loads");
    escape();
    expect(document.querySelector(".side-panel")).toBeNull();
  });
});

describe("running", () => {
  test("a question is answered in the strip, which goes on to the next with the keyboard still in it", async () => {
    await openSample();
    addStudy(/^Vibration/, { copy: false });
    const status = strip().getByRole("status");
    const steel = strip().getByRole("button", { name: "Steel" });
    steel.focus();
    fireEvent.click(steel);
    // The same element is read out again, once, and nothing of it is a button.
    expect(strip().getByRole("status")).toBe(status);
    expect(status.textContent).toBe("What holds it? Click that face.");
    expect(status.querySelector("button")).toBeNull();
    // The sample is held in another study.
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Take over from /));
    fireEvent.click(document.activeElement!);
    expect(status.textContent).toMatch(/^Ready to run\./);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(status.textContent).toBe("What holds it? Click that face.");
  });

  test("a blocked run says what is missing, also to assistive technology", async () => {
    await openSample();
    removeLoad();
    goTo("Material");
    expect(strip().getByRole("status").textContent).toBe("What pushes or pulls on it? Click that face.");
    expect(strip().queryByRole("button", { name: /^Run/ })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    expect(statusBar()).toMatch(/load/i);
    expect(solver.calls).toHaveLength(0);
    fireEvent.click(strip().getByRole("button", { name: "Go to Loads" }));
    expect(openItem()).toBe("Loads");
  });

  test("a part that can move shows how, also over the last result, and is held from the list of what is missing", async () => {
    await solveSample();
    expect(viewerProps().freeBodies).toBeUndefined();
    goTo("FS 1");
    click("Z");
    goTo("Results");
    await waitFor(() => expect(viewerProps().freeBodies).toHaveLength(1));
    expect(isOutdated()).toBe(true);
    expect(viewerProps().viewMode).toBe("results");
    const [missing] = strip().getAllByRole("button", { name: "1 missing" });
    fireEvent.click(missing!);
    // A row that changes the study at once says so.
    const row = screen.getByRole("menuitem", { name: /^The part can slide along Z.*Hold it there too$/ });
    fireEvent.click(row);
    expect(statusBar()).toContain("FS 1 also holds Z.");
    // That is the setup the result was solved with.
    expect(isOutdated()).toBe(false);
    expect(viewerProps().freeBodies).toBeUndefined();
  });

  test("a load without its size opens with the cursor in it", async () => {
    const [study] = structuredClone(sample.project.studies);
    delete study!.loads[0]!.parameters.value;
    const file = buildLocalProjectFile({ ...sample.project, studies: [study!] }, sample.displayModel);
    render(<App />);
    await screen.findByRole("button", { name: "Bracket, Static stress" });
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File([JSON.stringify(file)], "load.json")] } });
    await screen.findByRole("region", { name: "3D view" });
    fireEvent.click(strip().getByRole("button", { name: "Open L1" }));
    // In a wide window that is the box at its arrow, which has the cursor. A phone has the form.
    expect(document.querySelector(".side-panel")).toBeNull();
    expect(openItem()).toBe("L1");
  });

  test("Ctrl+Enter runs from a field too, and the strip shows the progress and stops the run", async () => {
    await openSample();
    goTo("L1");
    fireEvent.keyDown(field("Force"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(solver.isListening()).toBe(true));
    await act(async () => { await solver.emit({ type: "progress", progress: 42, message: "Solving." }); });
    // The strip shows it whichever step is open.
    goTo("Material");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(strip().getByRole("status").textContent).toBe("Running. Solving.");
    fireEvent.click(strip().getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(solver.cancelled).toHaveLength(1));
    expect(runButton().disabled).toBe(false);
  });

  test("a run that cannot start says so instead of leaving the button dead", async () => {
    defaultWorkspaceServices.runSimulation = async () => { throw new Error("The mesh is too large for this device."); };
    await openSample();
    await generateMesh();
    goTo("Solver settings");
    fireEvent.click(runButton());
    await waitFor(() => expect(screen.getAllByText(/The mesh is too large for this device\./).length).toBeGreaterThan(0));
    expect(runButton().disabled).toBe(false);
  });

  test("a finished run opens Results with the fields it computed", async () => {
    await solveSample();
    expect(viewerProps()).toMatchObject({ viewMode: "results", resultsEligible: true });
    expect(isOutdated()).toBe(false);
    expect(viewerProps().surfaceMesh?.id).toBe("surface");
  });

  test("the main button is Run, then the next step of the answer, then Run again", async () => {
    const main = () => [...document.querySelectorAll(".workspace button.primary")].map((button) => button.textContent);
    await openSample();
    goTo("Mesh");
    expect(main()).toEqual(["Run simulation"]);
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { rest: 60 }));
    expect(main()).toEqual(["Check"]);
    goTo("Mesh");
    fireEvent.change(screen.getByRole("textbox", { name: "Element size" }), { target: { value: "6" } });
    fireEvent.blur(screen.getByRole("textbox", { name: "Element size" }));
    expect(main()).toEqual(["Run again"]);
  });
});

describe("what is typed in a form", () => {
  const number = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("spinbutton", { name });
  const solvedStudy = () => solver.calls.at(-1)!.study;
  const solvedLoad = () => solvedStudy().loads[0]!.parameters.value;
  const form = (name: RegExp) => screen.queryByRole("group", { name });
  function runFromSearch(command = "run simulation") {
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const search = screen.getByRole("combobox", { name: "Search commands" });
    fireEvent.change(search, { target: { value: command } });
    fireEvent.keyDown(search, { key: "Enter" });
  }
  function typeLoad(value: string) {
    goTo("L1");
    type(field("Force"), value);
  }

  test("is solved, as one undo step, and drawn once it is stored", async () => {
    await openSample();
    typeLoad("2500");
    expect(viewerProps().loadMarkers?.[0]?.value).toBe(1000);
    await startRun();
    expect(viewerProps().loadMarkers?.[0]?.value).toBe(2500);
    expect(solvedLoad()).toBe(2500);
    expect(screen.getByRole("button", { name: "Undo last change" }).title).toBe("Undo: Edit load");
    // The form is still there.
    expect(form(/^L1 Force/)).toBeTruthy();
    await finishRun();
    undo();
    expect(nothingToUndo()).toBe(true);
    expect(isOutdated()).toBe(true);
  });

  test("is solved too when the run is started from the command search", async () => {
    await openSample();
    typeLoad("2500");
    runFromSearch();
    await waitFor(() => expect(solver.isListening()).toBe(true));
    expect(solvedLoad()).toBe(2500);
  });

  test("a form that was only opened changes nothing", async () => {
    await openSample();
    goTo("L1");
    fireEvent.focus(field("Force"));
    fireEvent.blur(field("Force"));
    await startRun();
    expect(nothingToUndo()).toBe(true);
    await finishRun();
    goTo("L1");
    fireEvent.blur(field("Force"));
    goTo("Results");
    expect(isOutdated()).toBe(false);
  });

  /** Every way on from a form, and what is open after it. */
  const waysOut: Array<[string, () => void, string]> = [
    ["another section in the outline", () => goTo("Mesh"), "Mesh"],
    ["its own section in the outline", () => goTo("Loads"), "Loads"],
    ["another entry in the outline", () => goTo("FS 1"), "FS 1"],
    ["a command for a new entry", () => runFromSearch("add pressure"), "Loads"],
    ["a copy of the study", () => runFromSearch("duplicate"), "Loads"]
  ];

  test.each(waysOut)("is stored on leaving by %s, as one undo step", async (way, leave, opened) => {
    await openSample();
    typeLoad("2500");
    leave();
    expect(openItem()).toBe(opened);
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    if (way !== "a copy of the study") {
      undo();
      expect(nothingToUndo()).toBe(true);
    }
  });

  test("1.5 kN typed for a new load is there after a click on Supports", async () => {
    await openSample();
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    click("Force");
    expect(viewerProps().loadMarkers?.[1]).not.toHaveProperty("value");
    expect(document.activeElement).toBe(field("Force"));
    type(field("Force"), "1.5 kN");
    goTo("Supports");
    expect(openItem()).toBe("Supports");
    expect(item("L2").textContent).toMatch(/1,500\sN/);
    await startRun();
    expect(solvedStudy().loads.map(({ parameters }) => parameters.value)).toEqual([1000, 1500]);
  });

  test("is stored by Enter, and Escape then leads to its row", async () => {
    await openSample();
    typeLoad("2500");
    field("Force").focus();
    fireEvent.keyDown(field("Force"), { key: "Enter" });
    expect(viewerProps().loadMarkers?.[0]?.value).toBe(2500);
    expect(document.activeElement).toBe(field("Force"));
    fireEvent.keyDown(field("Force"), { key: "Escape" });
    expect(form(/^L1 Force/)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^L1 · Force/ })));
  });

  test("is not stored while it cannot be used, and Escape takes it back", async () => {
    await openSample();
    typeLoad("abc");
    fireEvent.keyDown(field("Force"), { key: "Enter" });
    expect(field("Force").value).toBe("abc");
    expect(screen.getByRole("alert").textContent).toBe("Type a force, such as 1.5 kN.");
    expect(viewerProps().loadMarkers?.[0]?.value).toBe(1000);
    fireEvent.keyDown(field("Force"), { key: "Escape" });
    expect(field("Force").value).toBe("1000");
    expect(nothingToUndo()).toBe(true);
  });

  test("holds a run back when it cannot be used, and says why at the field", async () => {
    await openSample();
    typeLoad("abc");
    for (const run of [() => fireEvent.click(runButton()), runFromSearch]) {
      (document.activeElement as HTMLElement).blur();
      run();
      await waitFor(() => expect(document.activeElement).toBe(field("Force")));
      expect(field("Force").value).toBe("abc");
      expect(statusBar()).toContain("Correct what is typed first. Force: Type a force, such as 1.5 kN.");
    }
    expect(solver.calls).toHaveLength(0);
    expect(nothingToUndo()).toBe(true);
  });

  test.each(waysOut)("does not hold the user back when it cannot be used, who is told once on leaving by %s", async (_way, leave, opened) => {
    await openSample();
    typeLoad("abc");
    leave();
    expect(openItem()).toBe(opened);
    expect(statusBar()).toContain("What you typed was not taken. Force: Type a force, such as 1.5 kN.");
    expect(item("L1").textContent).toMatch(/1,000\sN/);
    goTo("Goal");
    expect(statusBar()!.match(/was not taken/g)).toHaveLength(1);
  });

  test("covers supports, materials, mesh sizes and solver settings", async () => {
    await openSample();
    // Free along Y, across the load, the part is still held enough to run. The sample's Y is the solver's z.
    goTo("FS 1");
    click("Y");
    await startRun();
    expect(solvedStudy().constraints[0]!.parameters.components).toEqual(["x", "y"]);
    await finishRun();

    goTo("Mesh");
    type(field("Element size"), "6");
    await startRun();
    expect(solvedStudy().meshSettings.targetSizeMm).toBe(6);
    await finishRun();

    goTo("Solver settings");
    fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
    type(number("Load steps"), "7");
    await startRun();
    expect(solvedStudy().solverSettings).toMatchObject({ loadSteps: 7 });
    await finishRun();
  });

  test("a material is stored for the study once it is chosen, and leaving Material chooses none", async () => {
    await openSample();
    addStudy(/^Vibration/, { copy: false });
    goTo("Material");
    goTo("Mesh");
    expect(item("Material").getAttribute("aria-label")).toContain("Choose a material");
    goTo("Material");
    click("Choose a material");
    const library = within(screen.getByRole("dialog", { name: "Material library" }));
    fireEvent.click(library.getByRole("button", { name: /^Aluminum 6061/ }));
    fireEvent.click(library.getByRole("button", { name: "Select material" }));
    expect(item("Material").textContent).toContain("Aluminum 6061");
  });

  test("undo while its form is open shows the stored value again", async () => {
    await openSample();
    typeLoad("2500");
    goTo("Mesh");
    goTo("L1");
    expect(field("Force").value).toBe("2500");
    undo();
    expect(field("Force").value).toBe("1000");
    await startRun();
    expect(solvedLoad()).toBe(1000);
  });

  test("undo and redo work from its field once it is stored", async () => {
    await openSample();
    typeLoad("2500");
    fireEvent.keyDown(field("Force"), { key: "z", ctrlKey: true });
    expect(field("Force").value).toBe("2500");
    fireEvent.keyDown(field("Force"), { key: "Enter" });
    fireEvent.keyDown(field("Force"), { key: "z", ctrlKey: true });
    expect(field("Force").value).toBe("1000");
    fireEvent.keyDown(field("Force"), { key: "y", ctrlKey: true });
    expect(field("Force").value).toBe("2500");
  });

  test("is what Undo takes back first, not the load it is made to", async () => {
    await openSample();
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    click("Force");
    type(field("Force"), "500");
    fireEvent.blur(field("Force"));
    type(field("Force"), "900");
    const list = within(form(/^L2 Force/)!).getByRole("combobox", { name: "Type" });
    fireEvent.keyDown(list, { key: "z", ctrlKey: true });
    expect(statusBar()).toContain("Undid: Edit load.");
    expect(item("L2").textContent).toMatch(/500\sN/);
    click("Redo last change");
    expect(item("L2").textContent).toMatch(/900\sN/);
  });

  describe("in a copy of a study, whose entries have the same ids,", () => {
    const [original, copy] = ["Static stress(?! copy)", "Static stress copy"];
    /** What the outline says about the open study. */
    const setup = () => outline().getAllByRole("treeitem").filter((row) => row.getAttribute("aria-level") !== "1").map((row) => row.getAttribute("aria-label"));
    /** Opens the copy of a study that was changed since, and returns the setup of that study. */
    async function openCopy() {
      await openSample();
      choose("Static stress", "Duplicate");
      goTo(original);
      goTo("Loads");
      act(() => viewerProps().onSelectFace(face("face-web-front")));
      click("Force");
      const setupOfOriginal = setup();
      goTo(copy);
      return setupOfOriginal;
    }
    const forms: Array<[string, () => void]> = [
      ["a number that is still typed", () => typeLoad("7777")],
      ["a direction that a support no longer holds", () => {
        goTo("FS 1");
        click("X");
      }]
    ];

    test.each(forms)("%s is what Undo takes back before it leads to the other study", async (_form, edit) => {
      const setupOfOriginal = await openCopy();
      const before = setup();
      edit();
      click("Undo last change");
      expect(statusBar()).toContain("Undid: Edit");
      expect(setup()).toEqual(before);
      click("Redo last change");
      expect(setup()).not.toEqual(before);
      goTo(original);
      expect(setup()).toEqual(setupOfOriginal);
    });

    test.each(forms)("%s is a new change, so that Redo no longer leads to the other study", async (_form, edit) => {
      await openCopy();
      goTo(original);
      undo();
      const setupOfOriginal = setup();
      goTo(copy);
      const before = setup();
      edit();
      if (_form === "a number that is still typed") click("Redo last change");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Redo last change" }).disabled).toBe(true);
      expect(setup()).not.toEqual(before);
      goTo(original);
      expect(setup()).toEqual(setupOfOriginal);
    });

    test.each(forms)("%s goes with its study when that is deleted, and comes back with it", async (_form, edit) => {
      const setupOfOriginal = await openCopy();
      const before = setup();
      edit();
      choose(copy, "Delete");
      expect(form(/^(L1|FS 1) /)).toBeNull();
      goTo("Mesh");
      expect(setup()).toEqual(setupOfOriginal);
      click("Undo last change");
      expect(statusBar()).toContain("Undid: Delete study.");
      expect(setup()).not.toEqual(before);
    });

    test("a mesh size or a setting that cannot be used is not shown for the other study", async () => {
      await openCopy();
      goTo("Mesh");
      type(field("Element size"), "-3");
      choose(copy, "Delete");
      goTo("Mesh");
      expect(field("Element size").value).not.toBe("-3");
      click("Undo last change");
      goTo("Solver settings");
      fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
      goTo(original);
      goTo("Solver settings");
      fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
      goTo(copy);
      goTo("Solver settings");
      type(number("Load steps"), "abc");
      choose(copy, "Delete");
      goTo("Solver settings");
      expect(number("Load steps").value).not.toBe("abc");
    });
  });

  test("a setting the solver cannot take holds the run back until it is corrected", async () => {
    await openSample();
    goTo("Mesh");
    type(field("Element size"), "-3");
    fireEvent.blur(field("Element size"));
    fireEvent.click(runButton());
    await waitFor(() => expect(document.activeElement).toBe(field("Element size")));
    expect(statusBar()).toContain("Enter a size above zero.");
    expect(solver.calls).toHaveLength(0);
    type(field("Element size"), "6");
    await startRun();
    expect(solvedStudy().meshSettings.targetSizeMm).toBe(6);
  });

  test("a finished run does not close it, and says that the results are ready", async () => {
    await openSample();
    await startRun();
    typeLoad("2500");
    const runId = "run-local-1";
    await saveLocalRunResults(runId, staticResults(runId, 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    const notice = await screen.findByText("Results are ready");
    expect(field("Force").value).toBe("2500");
    expect(openItem()).toBe("L1");
    expect(statusBar()).toContain("Results ready. Go to Results to see the finished run.");
    expect(notice.parentElement!.textContent).toBe("Results are ready. You were typing, so they were not opened over your work.");
    fireEvent.click(within(notice.closest<HTMLElement>(".workspace-notice")!).getByRole("button", { name: "Go to Results" }));
    expect(openItem()).toBe("Results");
    expect(isOutdated()).toBe(true);
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    goTo("Loads");
    expect(screen.queryByText("Results are ready")).toBeNull();
  });

  test("a finished run does not close a dialog that is in use", async () => {
    await openSample();
    goTo("Material");
    await startRun();
    fireEvent.click(screen.getByRole("button", { name: /^Change base material/ }));
    await saveLocalRunResults("run-local-1", staticResults("run-local-1", 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await screen.findByText("Results are ready");
    expect(screen.getByRole("dialog", { name: "Material library" })).toBeTruthy();
  });
});

describe("a load without its size", () => {
  const addForce = () => {
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    click("Force");
  };

  test("is there, asks for it everywhere and is not solved", async () => {
    await openSample();
    addForce();
    expect(openItem()).toBe("L2");
    expect(viewerProps().loadMarkers?.[1]).toMatchObject({ label: "L2", edited: true });
    expect(viewerProps().loadMarkers?.[1]).not.toHaveProperty("value");
    expect(item("L2").textContent).toContain("Type the force");
    expect(strip().queryByRole("button", { name: /^Run/ })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    expect(solver.calls).toHaveLength(0);
    // It waits while the user is elsewhere.
    goTo("Material");
    goTo("L2");
    expect(field("Force").value).toBe("");
    type(field("Force"), "300 lbf");
    // Typed is enough: it is stored before the study is checked.
    fireEvent.keyDown(field("Force"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(solver.isListening()).toBe(true));
    expect(solver.calls[0]!.study.loads.map(({ parameters }) => parameters.value)).toEqual([1000, expect.closeTo(1334.466, 3)]);
  });

  test("once it has one, its open form does not hold the results back", async () => {
    await openSample();
    addForce();
    type(field("Force"), "300 lbf");
    fireEvent.keyDown(field("Force"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(solver.isListening()).toBe(true));
    expect(openItem()).toBe("L2");
    await saveLocalRunResults("run-local-1", staticResults("run-local-1", 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await waitFor(() => expect(openItem()).toBe("Results"));
    expect(screen.queryByText("Results are ready")).toBeNull();
  });

  test("goes again with Escape or Undo, with the face still picked", async () => {
    await openSample();
    for (const takeBack of [() => fireEvent.keyDown(field("Force"), { key: "Escape" }), undo]) {
      addForce();
      expect(loadsOnPart()).toBe(2);
      takeBack();
      expect(loadsOnPart()).toBe(1);
      expect(openItem()).toBe("Loads");
      expect(nothingToUndo()).toBe(true);
      expect(viewerProps().selectedFaceId).toBe("face-web-front");
    }
  });

  test("goes to the load case that is shown, a new one at first", async () => {
    await openSample();
    goTo("Loads");
    openTable(/^Loads and cases/);
    fireEvent.click(await screen.findByRole("button", { name: "Add a load case" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name of the load case" }), { key: "Enter" });
    addForce();
    expect(screen.getByText("Load cases: Case 2")).toBeTruthy();
    fireEvent.keyDown(field("Force"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Default" }));
    addForce();
    expect(screen.getByText("Load cases: Default")).toBeTruthy();
  });
});

describe("a finished run", () => {
  const complete = async () => {
    const runId = `run-local-${solver.calls.length}`;
    await saveLocalRunResults(runId, staticResults(runId, 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
  };

  test("a part being built is not lost to a finished run", async () => {
    await openSample();
    await startRun();
    goTo("Part");
    const lengths = () => within(screen.getByText("Build a simple part").closest("details")!).getAllByRole<HTMLInputElement>("textbox");
    fireEvent.change(lengths()[0]!, { target: { value: "77" } });
    await complete();
    expect(await screen.findByText("Results are ready")).toBeTruthy();
    expect(openItem()).toBe("Part");
    expect(lengths()[0]!.value).toBe("77");
  });
});

describe("the next step of the answer", () => {
  /** The highest stress is at a sharp corner whose elements are larger than the wall is thick. */
  const coarsely = (runId: string) => solvedStress(runId, { corner: 180, rest: 60 }, true);
  const mainButton = () => document.querySelector<HTMLButtonElement>(".answer-actions .primary")!;

  const failedCheck = async () => { throw new Error("The fine mesh has no volume."); };

  test("is one button, that checks the answer with finer meshes", async () => {
    defaultWorkspaceServices.runMeshConvergence = failedCheck;
    await openSample();
    await startRun();
    await finishRun(3, coarsely);
    expect(strip().getByRole("status").textContent).toMatch(/^Undecided\. Safety factor 4\.6 away from the sharp corner, asked 2\.$/);
    expect(mainButton().textContent).toBe("Check");
    expect(mainButton().title).toBe("Check this answer");
    fireEvent.click(mainButton());
    // One that fails ends it there, says why, and can be asked for again.
    expect(await screen.findByText(/The fine mesh has no volume\./, { selector: ".workspace-notice *" })).toBeTruthy();
    expect(solver.calls).toHaveLength(1);
    expect(mainButton().textContent).toBe("Check");
    // Results that no longer belong to the study offer nothing but a new run.
    goTo("L1");
    fireEvent.change(screen.getByRole("textbox", { name: "Force" }), { target: { value: "2500" } });
    goTo("Results");
    expect([...document.querySelectorAll(".answer-actions button")].map((button) => button.textContent)).toEqual(["Run again"]);
  });

  test("a check with finer meshes shows how far it is, and Stop ends it", async () => {
    const checks: Array<{ signal: AbortSignal; caseId: string }> = [];
    defaultWorkspaceServices.runMeshConvergence = (_study, caseId, _probe, _model, options) => {
      checks.push({ signal: options.signal!, caseId });
      return new Promise((_resolve, reject) => options.signal!.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError"))));
    };
    await openSample();
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { rest: 60 }));
    fireEvent.click(strip().getByRole("button", { name: "Check" }));
    await waitFor(() => expect(checks).toHaveLength(1));
    expect(strip().getByRole("status").textContent).toBe("Checking this answer. Step 1: comparing three meshes. Mesh 1 of 3: meshing.");
    expect(strip().getByRole("button", { expanded: false }).textContent).toBe("Checking this answer, step 1, mesh 1 of 3");
    expect(isOutdated()).toBe(false);
    fireEvent.click(strip().getByRole("button", { name: "Stop" }));
    expect(checks[0]!.signal.aborted).toBe(true);
    await waitFor(() => expect(strip().getByRole("button", { name: "Check" })).toBeTruthy());
  });

  test("the check ends with the question about the corner, with the cursor in its reason", async () => {
    defaultWorkspaceServices.runMeshConvergence = async (study, caseId, _probe, displayModel, { project }) =>
      meshCheckRecord({ study: study as never, caseId, project: project!, displayModel: displayModel! }, [{ corner: 100, rest: 58 }, { corner: 140, rest: 60 }, { corner: 200, rest: 60 }]);
    await openSample();
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { corner: 140, rest: 60 }));
    fireEvent.click(strip().getByRole("button", { name: "Check" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Why does the stress there not matter?" })));
    expect(strip().getByRole("status").textContent).toMatch(/^Undecided\./);
    // Nothing is left to check, so the answer offers what is.
    expect(strip().queryByRole("button", { name: "Check" })).toBeNull();
  });

  /** The view is 800 px high, and the answer as high as `answer` says. */
  function giveHeights(answer: () => number): void {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(answer);
    onTestFinished(() => void vi.restoreAllMocks());
  }

  test("the open answer says why it can be trusted, and puts the settings away where little of them would be left", async () => {
    let height = 200;
    giveHeights(() => height);
    await openSample();
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { rest: 60 }));
    const toggle = () => fireEvent.click(document.querySelector(".answer-toggle")!);
    toggle();
    const reasons = within(strip().getByRole("list", { name: "Can it be trusted?" })).getAllByRole("listitem");
    expect(reasons.map(({ textContent }) => textContent)).toEqual(["Mesh checkNot compared", "Force balance errorless than 0.1%", "Stress against yield22%"]);
    expect(within(reasons[2]!).getByRole("img", { name: "Pass" })).toBeTruthy();
    fireEvent.click(strip().getByRole("button", { name: "All results" }));
    const isShown = () => [document.querySelector(".settings-card"), strip().queryByRole("list")].map(Boolean);
    expect(isShown()).toEqual([true, false]);
    toggle();
    expect(isShown()).toEqual([true, true]);
    toggle();
    height = 500;
    toggle();
    expect(isShown()).toEqual([false, true]);
  });

  test.each([
    ["makes the settings go", false],
    ["never takes a form away from somebody who is in it", true]
  ])("an open answer that grows %s", async (_name, isInForm) => {
    let height = 100;
    giveHeights(() => height);
    const isShown = () => ({ settings: document.querySelector(".settings-card") !== null, answer: document.querySelector(".answer-card.open") !== null });
    await openSample();
    outline();
    if (isInForm) goTo("L1");
    await startRun();
    fireEvent.click(document.querySelector(".answer-toggle")!);
    expect(isShown()).toEqual({ settings: true, answer: true });
    if (isInForm) {
      field("Force").focus();
      type(field("Force"), "25");
    }
    height = 500;
    await saveLocalRunResults("run-local-1", solvedStress("run-local-1", { rest: 60 }));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await waitFor(() => expect(isShown()).toEqual({ settings: isInForm, answer: !isInForm }));
    if (isInForm) expect(field("Force").value).toBe("25");
  });

  test("an open point is accepted with a reason, which counts until it is taken back", async () => {
    await openSample();
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { corner: 180, rest: 60 }));
    goTo("Results");
    const accept = screen.getByText("Accept…", { selector: "summary" }).closest("details")!;
    accept.open = true;
    const reason = within(accept).getByRole("textbox", { name: "Why does the stress there not matter?" });
    fireEvent.change(reason, { target: { value: "  " } });
    fireEvent.click(within(accept).getByRole("button", { name: "Accept this point" }));
    expect(within(accept).getByRole("alert").textContent).toBe("Write a reason.");
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: "The real part has a radius of 3 mm." } });
    fireEvent.click(within(accept).getByRole("button", { name: "Accept this point" }));
    expect(strip().getByRole("status").textContent).toMatch(/^Probably\. With 1 point you accepted\. /);
    expect(screen.getByText(/The real part has a radius of 3 mm\./)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Take it back" })));
    fireEvent.click(screen.getByRole("button", { name: "Take it back" }));
    expect(strip().getByRole("status").textContent).toMatch(/^Undecided\./);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Accept…", { selector: "summary" })));
  });
});

describe("results after an edit", () => {
  test("stay, marked outdated, until the edit is undone or the study is solved again", async () => {
    await solveSample();
    removeLoad();
    goTo("Results");
    expect(viewerProps()).toMatchObject({ resultsEligible: true });
    expect(isOutdated()).toBe(true);
    expect(statusBar()).toContain("Results outdated");
    expect(strip().getByText(/The part still shows the last run\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    expect(isOutdated()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Redo last change" }));
    expect(viewerProps()).toMatchObject({ resultsEligible: true });
    expect(isOutdated()).toBe(true);
  });
});

describe("studies", () => {
  test("another analysis is another study, and the first keeps its setup and results", async () => {
    await solveSample();
    addStudy(/^Heat/);
    expect(item("Heat(?! loads)").getAttribute("aria-expanded")).toBe("true");
    expect(item("Static stress").getAttribute("aria-label")).toContain("Results current");
    expect(viewerProps().resultsEligible).toBe(false);
    goTo("Static stress");
    goTo("Results");
    expect(viewerProps()).toMatchObject({ resultsEligible: true });
    expect(isOutdated()).toBe(false);
  });

  test("are renamed in place, duplicated and deleted from their menu", async () => {
    await openSample();
    choose("Static stress", "Rename");
    const field = () => screen.getByRole("textbox", { name: "Study name" });
    fireEvent.change(field(), { target: { value: " " } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(outline().getByRole("alert").textContent).toBe("Enter a study name.");
    fireEvent.change(field(), { target: { value: "Lift case" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "Study name" })).toBeNull();
    choose("Lift case", "Duplicate");
    expect(item("Lift case copy").getAttribute("aria-expanded")).toBe("true");
    choose("Lift case copy", "Delete");
    expect(item("Lift case").getAttribute("aria-expanded")).toBe("true");
  });

  test("an empty study starts at its material and says what it lacks", async () => {
    await openSample();
    addStudy(/^Vibration/, { copy: false });
    expect(openItem()).toBe("Material");
    expect(item("Vibration").getAttribute("aria-label")).toContain("2 missing");
    expect(strip().getByRole("status").textContent).toBe("What is it made of?");
    // The strip has a button that goes there, until its form is open.
    fireEvent.click(strip().getByRole("button", { name: "All materials" }));
    expect(document.querySelector(".settings-card .side-panel h2")!.textContent).toBe("Material");
    expect(strip().queryByRole("button", { name: "All materials" })).toBeNull();
    fireEvent.click(strip().getByRole("button", { name: "2 missing" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hold the part" }));
    expect(openItem()).toBe("Supports");
  });
});

describe("the outline", () => {
  const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
  const focused = () => document.activeElement?.getAttribute("data-row");

  test("is one tab stop, and the arrow keys walk through it", async () => {
    await openSample();
    const items = outline().getAllByRole("treeitem");
    expect(items.filter((element) => element.tabIndex === 0)).toHaveLength(1);
    items[0]!.focus();
    press("ArrowDown");
    press("ArrowDown");
    expect(focused()).toBe("step:material");
    press("ArrowLeft");
    expect(focused()).toMatch(/^study:/);
    press("ArrowRight");
    expect(focused()).toBe("step:material");
    press("End");
    expect(focused()).toBe("step:results");
    press("Enter");
    expect(openItem()).toBe("Results");
  });

  test("Delete removes the entry and leaves the focus above it", async () => {
    await openSample();
    item("L1").focus();
    press("Delete");
    expect(outline().queryByRole("treeitem", { name: /^L1/ })).toBeNull();
    expect(focused()).toBe("step:loads");
    expect(item("Loads").getAttribute("aria-label")).toContain("Add a load");
  });

  test("an entry marks its face in the viewer", async () => {
    await openSample();
    goTo("L1");
    expect(openItem()).toBe("L1");
    expect(viewerProps().selectedFaceId).toBe("face-load-top");
    goTo("Loads");
    expect(viewerProps().selectedFaceId).toBeNull();
  });

  test("an entry opens its form, and closing it goes back to its section", async () => {
    await openSample();
    const form = () => screen.queryByRole("group", { name: /^L1 Force/ });
    goTo("L1");
    expect(form()).toBeTruthy();
    click("Back to all loads");
    expect(form()).toBeNull();
    expect(openItem()).toBe("Loads");
    // The same entry opens again, also from its menu.
    choose("L1", "Edit L1");
    expect(form()).toBeTruthy();
    goTo("FS 1");
    expect(screen.getByRole("group", { name: /^FS 1 / })).toBeTruthy();
    expect(openItem()).toBe("FS 1");
    goTo("Loads");
    expect(form()).toBeNull();
  });

  test("the menu opens from the keyboard and gives the focus back", async () => {
    await openSample();
    item("L1").focus();
    press("F10", { shiftKey: true });
    expect(document.activeElement?.textContent).toContain("Edit L1");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("Remove L1");
    press("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(focused()).toMatch(/^load:/);
  });

  test("is there until it is closed, which is remembered", async () => {
    await openSample();
    const settings = () => screen.queryByRole("complementary", { name: "Setup" });
    for (const isOpen of [false, true]) {
      expect(settings() !== null).toBe(!isOpen);
      toggleSetup();
      // A reload opens the project again, whether it was saved by then or not.
      window.dispatchEvent(new Event("pagehide"));
      cleanup();
      viewer.props = null;
      render(<App />);
      await waitFor(() => expect(viewerProps()).toBeTruthy());
      expect(settings() !== null).toBe(isOpen);
    }
  });
});

describe("the cards over the part", () => {
  const settings = () => screen.queryByRole("complementary", { name: "Setup" });
  const row = (name: string) => within(settings()!).getByRole("button", { name: new RegExp(`^${name}\\b`) });
  const form = () => document.querySelector(".settings-card .side-panel h2")?.textContent;
  const escape = () => fireEvent.keyDown(document.body, { key: "Escape" });

  test("the form of a setting takes the place of the list, and leads back to it", async () => {
    await openSample();
    fireEvent.click(row("Mesh"));
    expect([settings(), form()]).toEqual([null, "Mesh"]);
    click("Setup");
    expect(form()).toBeUndefined();
    fireEvent.click(row("Loads"));
    expect(openItem()).toBe("L1");
    click("Close the form");
    expect(settings()).toBeTruthy();
    toggleSetup();
    expect(settings()).toBeNull();
  });

  test("Escape closes a form that was opened from the part, and leaves nothing in the place of a closed setup", async () => {
    await openSample();
    toggleSetup();
    act(() => viewerProps().onOpenEntry("support", viewerProps().supportMarkers[0]!.id));
    expect(openItem()).toBe("FS 1");
    escape();
    escape();
    expect([form(), settings()]).toEqual([undefined, null]);
  });

  test("a form that closes gives the keyboard back to what opened it", async () => {
    await openSample();
    for (const [name, leave] of [["Mesh", escape], ["Goal", () => click("Close the form")], ["Material", () => click("Setup")]] as const) {
      row(name).focus();
      fireEvent.click(row(name));
      await waitFor(() => expect(document.activeElement?.closest(".settings-card.form")).toBeTruthy());
      leave();
      await waitFor(() => expect(document.activeElement).toBe(row(name)));
    }
  });

  test("Escape in a field takes back what is typed, and then closes the form", async () => {
    await openSample();
    fireEvent.click(row("Goal"));
    const factor = () => document.querySelector<HTMLInputElement>("[data-goal] input")!;
    factor().focus();
    const stored = factor().value;
    type(factor(), "3");
    fireEvent.keyDown(factor(), { key: "Escape" });
    expect(factor().value).toBe(stored);
    fireEvent.keyDown(factor(), { key: "Escape" });
    expect(form()).toBeUndefined();
  });

  test("what is typed in a form waits behind a comparison", async () => {
    await openSample();
    await generateMesh();
    for (const stress of [3, 5]) {
      await startRun();
      await finishRun(stress, computedResults);
      goTo("L1");
      type(field("Force"), `${stress}00`);
      fireEvent.blur(field("Force"));
    }
    type(field("Force"), "2x");
    fireEvent.keyDown(document.body, { key: "c" });
    const close = await screen.findByRole("button", { name: /^Close/ });
    expect(document.querySelector(".side-panel")).toBeNull();
    fireEvent.click(close);
    expect(field("Force").value).toBe("2x");
  });

  test("a result from a file is marked as one, also in the one line", async () => {
    const file = buildLocalProjectFile(sample.project, sample.displayModel, undefined, computedResults("run-elsewhere"));
    render(<App />);
    await screen.findByRole("button", { name: "Bracket, Static stress" });
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [new File([JSON.stringify(file)], "with-results.json")] } });
    await waitFor(() => expect(document.querySelector(".answer-toggle")).toBeTruthy());
    // Beside the line and not at its end, where it could be cut.
    expect(document.querySelector(".answer-toggle > .result-source")!.textContent).toBe("From project file");
  });

  test("a project with two studies opens with them listed", async () => {
    await openSample();
    addStudy(/^Vibration/);
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    window.localStorage.removeItem("openfea.setup.docked");
    viewer.props = null;
    render(<App />);
    await waitFor(() => expect(viewerProps()).toBeTruthy());
    fireEvent.click(row("Static stress"));
    expect(row("Static stress").getAttribute("aria-current")).toBe("true");
    expect(row("Loads")).toBeTruthy();
  });

  test("a table that is chosen from the setup takes its room, for now", async () => {
    await openSample();
    openTable(/^Log/);
    expect(settings()).toBeNull();
    toggleSetup();
    expect(settings()).toBeTruthy();
  });

  test("the answer is one line until it is pressed, and a question is there whole", async () => {
    await solveSample();
    const toggle = () => document.querySelector(".answer-toggle");
    const reason = () => document.querySelector(".answer-card .answer-reason");
    expect(reason()).toBeNull();
    fireEvent.click(toggle()!);
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    expect(reason()).toBeTruthy();
    fireEvent.click(toggle()!);
    expect(reason()).toBeNull();
    removeLoad();
    expect(toggle()).toBeNull();
    expect(reason()).toBeTruthy();
  });
});

describe("searching for a command", () => {
  test("Ctrl K finds and runs one from the keyboard", async () => {
    await openSample();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const field = await screen.findByRole("combobox", { name: "Search commands" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "pressure" } });
    expect(within(screen.getByRole("listbox", { name: "Commands" })).getByRole("option", { selected: true }).textContent).toContain("Add pressure");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("combobox", { name: "Search commands" })).toBeNull();
    expect(openItem()).toBe("Loads");
    // The keyboard goes on in what was opened.
    screen.getByRole("button", { name: "Search commands" }).focus();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByRole("combobox", { name: "Search commands" }), { target: { value: "goal" } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search commands" }), { key: "Enter" });
    await waitFor(() => expect(document.activeElement?.closest(".side-panel h2")).toBeTruthy());
  });

  test("a command that cannot run now stays open and says why", async () => {
    await openSample();
    fireEvent.click(screen.getByRole("button", { name: "Search commands" }));
    const field = await screen.findByRole("combobox", { name: "Search commands" });
    fireEvent.change(field, { target: { value: "redo" } });
    expect(within(screen.getByRole("listbox", { name: "Commands" })).getByRole("option", { selected: true }).textContent).toContain("Nothing to redo.");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("combobox", { name: "Search commands" })).toBe(field);
  });
});

describe("the top bar", () => {
  test("only one of its panels is open at a time, and Escape closes it", async () => {
    await openSample();
    const dialogs = () => screen.queryAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-label") ?? dialog.id);
    openProjectMenu();
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialogs()).toEqual(["Keyboard shortcuts"]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(dialogs()).toEqual([]);
    const menuButton = projectButton();
    menuButton.focus();
    fireEvent.click(menuButton);
    fireEvent.click(screen.getByRole("button", { name: /^Storage/ }));
    expect(screen.queryByRole("dialog", { name: "Project" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close project storage" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.getElementById("project-storage-notice")).toBeNull();
    expect(document.activeElement).toBe(menuButton);
  });

  test("the project is renamed through a named field", async () => {
    await openSample();
    const menuButton = projectButton();
    menuButton.focus();
    fireEvent.click(menuButton);
    const field = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(field, { target: { value: "Lift arm" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(projectButton().textContent).toBe("Project: Lift arm");
    expect(document.activeElement).toBe(menuButton);
  });

  test("the storage card keeps the remembered choice and saves the project to a file", async () => {
    const saved: string[] = [];
    defaultWorkspaceServices.prepareBlobSaveToDisk = async (name) => ({ save: async () => { saved.push(name); return "saved"; } });
    localStorage.setItem("opencae.workspace.cloud-backup.preference.v1", "local");
    await openSample();
    openProjectMenu();
    fireEvent.click(screen.getByRole("button", { name: "Storage Local only" }));
    fireEvent.click(screen.getByRole("button", { name: /Download project file/ }));
    await waitFor(() => expect(saved).toEqual([expect.stringMatching(/\.json$/)]));
  });

  test("the skip link moves the focus to the workspace", async () => {
    await openSample();
    fireEvent.click(screen.getByRole("link", { name: "Skip to main content" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  test("the Project menu opens a stored project from Recent", async () => {
    await openSample();
    const openMenu = () => openProjectMenu();
    openMenu();
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "First" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Project name" }), { key: "Enter" });
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: /^New project/ }));
    newProject();
    await screen.findByRole("button", { name: "Project: New part" });
    openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /^First/ }));
    expect(await screen.findByRole("button", { name: "Project: First" })).toBeTruthy();
  });
});

describe("on a phone", () => {
  const setWindow = (width: number, height: number) => act(async () => (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height }));
  beforeEach(() => {
    // The test page wants all queries of a list to match, not one of them.
    const { matchMedia } = window;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => matchMedia.call(window, query.split(",")[0]!));
    return setWindow(390, 844);
  });
  afterEach(() => vi.restoreAllMocks());

  const place = () => ["Setup", "Details", "Tables"].filter((name) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true").join();
  const escapeHere = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  const isIn = (selector: string) => document.activeElement!.closest(selector) !== null;
  const table = () => screen.queryByRole("region", { name: "Loads and cases" });
  const startMainRun = async () => {
    fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: /^Run (simulation|again)$/ }));
    await waitFor(() => expect(solver.isListening()).toBe(true));
  };
  const finishMainRun = async (maxStress: number) => {
    const runId = `run-local-${solver.calls.length}`;
    await saveLocalRunResults(runId, computedResults(runId, maxStress));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  };

  test("a tile of the setup and a row of all settings lead to their form, with the keyboard in it", async () => {
    await openSample();
    expect(place()).toBe("Setup");
    click(/^Loads/);
    expect(place()).toBe("Details");
    await waitFor(() => expect(isIn(".side-panel h2")).toBe(true));
    goTo("L1");
    expect(place()).toBe("Details");
    expect(field("Force").value).toBe("1000");
    await waitFor(() => expect(isIn(".side-panel h2")).toBe(true));
  });

  test("Escape closes the form to the setup it was opened from", async () => {
    await openSample();
    goTo("L1");
    await waitFor(() => expect(isIn(".side-panel h2")).toBe(true));
    escapeHere();
    escapeHere();
    expect(place()).toBe("Setup");
    expect(screen.getByRole("tree", { name: "Project outline" })).toBeTruthy();
  });

  test("a new study that is given up leads back to the button that asks for one", async () => {
    await openSample();
    outline();
    screen.getByRole("button", { name: "New study" }).focus();
    click("New study");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "New study" }), { key: "Escape" });
    expect(place()).toBe("Setup");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "New study" })));
  });

  test("Escape in a table closes the table, not the form under it", async () => {
    await openSample();
    goTo("L1");
    click("Tables");
    table()!.focus();
    escapeHere();
    expect(table()).toBeNull();
    expect(place()).toBe("Details");
    expect(field("Force")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Tables" }));
  });

  test("a press on a label opens its form over a table, and a load without its size gets the cursor", async () => {
    await openSample();
    click("Tables");
    act(() => viewerProps().onOpenEntry("load", "load-force"));
    expect(table()).toBeNull();
    expect(field("Force")).toBeTruthy();
    // The same label again: nothing opens, but the table has to make way.
    click("Tables");
    act(() => viewerProps().onOpenEntry("load", "load-force"));
    expect(place()).toBe("Details");
  });

  test("a load put on a face while a table is open is asked for its size, with the cursor there", async () => {
    await openSample();
    goTo("Loads");
    await waitFor(() => expect(isIn(".side-panel h2")).toBe(true));
    click("Tables");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.keyDown(document.body, { key: "f" });
    expect(place()).toBe("Details");
    expect(field("Force").value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(field("Force")));
  });

  test("Close ends a comparison, and the keyboard goes back to where it was asked for", async () => {
    await openSample();
    for (const stress of [3, 6]) {
      await startMainRun();
      await finishMainRun(stress);
      goTo("L1");
      type(field("Force"), `${stress}00`);
      fireEvent.blur(field("Force"));
    }
    fireEvent.keyDown(document.body, { key: "c" });
    const close = await screen.findByRole("button", { name: "Close" });
    // The words over the part, and the table under it.
    expect(screen.getAllByRole("region", { name: "Comparison" })).toHaveLength(2);
    close.focus();
    // Something changed just before, so the page already looks after the focus in the next frame.
    await new Promise((resolve) => {
      new MutationObserver(resolve).observe(close, { childList: true });
      close.appendChild(document.createElement("i"));
    });
    fireEvent.click(close);
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^The part shows/ })));
  });

  test("a wide window takes over what is open, and gives it back", async () => {
    await setWindow(1440, 900);
    await openSample();
    await setWindow(390, 844);
    expect(place()).toBe("Setup");
    await setWindow(1440, 900);
    expect(document.querySelector(".phone-bar")).toBeNull();
    goTo("L1");
    await setWindow(390, 844);
    expect(place()).toBe("Details");
    expect(field("Force")).toBeTruthy();
    click("Tables");
    await setWindow(1440, 900);
    expect(table()).toBeTruthy();
    expect(within(table()!.closest<HTMLElement>(".sheet")!).getByRole("button", { name: /^Loads and cases/ }).getAttribute("aria-pressed")).toBe("true");
    expect(field("Force")).toBeTruthy();
  });

  test("what is typed stays when the window gets wide or narrow, also in the material library", async () => {
    await openSample();
    goTo("L1");
    type(field("Force"), "2500");
    await setWindow(1440, 900);
    expect(field("Force").value).toBe("2500");
    type(field("Force"), "abc");
    await setWindow(390, 844);
    expect(field("Force").value).toBe("abc");
    fireEvent.keyDown(field("Force"), { key: "Escape" });
    goTo("Material");
    click(/^Change base material/);
    click(/Duplicate/);
    type(field("Name"), "Mine");
    await setWindow(1440, 900);
    expect(field("Name").value).toBe("Mine");
  });

  test("what the first sample says is gone when another one opens", async () => {
    await openSample();
    expect(document.querySelector(".phone-news")!.textContent).toContain("Pull the arrow");
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Back to start page" }).textContent).toContain("Beta");
    backToStart();
    fireEvent.click(await screen.findByRole("button", { name: "Cantilever, Static stress" }));
    await waitFor(() => expect(screen.queryByLabelText("Part file")).toBeNull());
    expect(document.querySelector(".phone-news")).toBeNull();
  });

  test("has the status in the bar, and what is refused also over the sheet", async () => {
    await openSample();
    goTo("L1");
    type(field("Force"), "2 mm");
    goTo("Material");
    expect(within(screen.getByRole("contentinfo")).getByRole("status").textContent).toMatch(/not taken/);
    expect(document.querySelector(".phone-news")!.textContent).toMatch(/not taken/);
  });
});
