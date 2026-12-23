// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DisplayFace, SolveRecord, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./App";
import type { CadViewer } from "./components/CadViewer";
import { loadLocalRunResults, saveLocalRunResults } from "./lib/localResultsStore";
import { buildLocalProjectFile, type LocalResultBundle } from "./projectFile";
import { defaultWorkspaceServices } from "./state/services";
import { computedResults, fakeSolver, sampleProject, staticResults, withGeneratedMesh } from "./state/testSupport";

// The first test also loads the whole workspace, which takes seconds on a busy machine.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

type ViewerProps = Parameters<typeof CadViewer>[0];

const viewer = vi.hoisted(() => ({ props: null as unknown }));

// The 3D view needs WebGL. Its props are what the workspace shows in it.
vi.mock("./components/CadViewer", () => ({
  CadViewer: (props: unknown) => {
    viewer.props = props;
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

const outline = () => within(screen.getByRole("tree", { name: "Project outline" }));
const item = (name: string) => outline().getByRole("treeitem", { name: new RegExp(`^${name}\\b`) });
const goTo = (section: string) => fireEvent.click(item(section));
const openItem = () => outline().getByRole("treeitem", { selected: true }).querySelector(".outline-row-label")!.textContent;
/** Chooses from the menu of an outline row. */
function choose(name: string, action: string) {
  fireEvent.contextMenu(item(name));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: new RegExp(`^${action}`) }));
}
function addStudy(name: RegExp, { copy = true } = {}) {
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
const statusBar = () => document.querySelector("footer")!.textContent;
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

/** Results of a solve that tells apart where the stress is, in MPa. */
function solvedStress(runId: string, stresses: { corner?: number; rest: number }, meshTooCoarse = false): LocalResultBundle {
  const bundle = computedResults(runId);
  const peak = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] as [number, number, number] });
  const maxStress = Math.max(...Object.values(stresses));
  const solveRecord: SolveRecord = {
    version: 1,
    mesh: { elementType: "Tet10", nodes: 2_000, elements: 900, totalDofs: 6_000, freeDofs: 5_900 },
    equations: { residual: 1e-10, residualKind: "relative_residual", equilibriumError: 1e-10 },
    stress: { elementPeak: maxStress, regions: { ...(stresses.corner ? { corner: { ...peak(stresses.corner), bandMm: 5, ...(meshTooCoarse ? { meshTooCoarse } : {}) } } : {}), rest: peak(stresses.rest) } }
  };
  return { ...bundle, summary: { ...bundle.summary, maxStress, safetyFactor: 276 / maxStress, solveRecord } as LocalResultBundle["summary"] };
}

async function solveSample() {
  await openSample();
  await generateMesh();
  await startRun();
  await finishRun();
}

/** Changes a load the way a user does, so the results on screen no longer match. */
function removeLoad() {
  goTo("Loads");
  fireEvent.click(screen.getByRole("button", { name: /^Remove .* load$/ }));
}

describe("opening the workspace", () => {
  test("a sample opens on its geometry with the outline beside the viewer", async () => {
    await openSample();
    expect(openItem()).toBe("Geometry");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("OpenFEA: Bracket Demo");
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Back to start menu" }).textContent).toContain("Beta");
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
    expect(screen.getByRole("status").textContent).toContain("Restoring your workspace");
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
    fireEvent.click(screen.getByRole("radio", { name: /^Modal/ }));
    fireEvent.click(add);
    await screen.findByRole("region", { name: "3D view" });
    expect(item("Modal Analysis").getAttribute("aria-expanded")).toBe("true");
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
    expect(item("Modal Analysis").getAttribute("aria-expanded")).toBe("true");
  });

  test("the start page follows a run of the project that is still open", async () => {
    // Its row went on saying "Not run yet".
    await openSample();
    await generateMesh();
    await startRun();
    fireEvent.click(screen.getByRole("button", { name: "Back to start menu" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Back to start menu" }));
    newProject();
    const question = await screen.findByRole("dialog", { name: "Save this project first?" });
    expect(question.textContent).toContain("Starting a new project closes “Bracket Demo”.");
    fireEvent.click(within(question).getAllByRole("button", { name: "Keep this project" })[0]!);
    expect(screen.queryByRole("dialog")).toBeNull();
    newProject();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save to file" }));
    await screen.findByRole("button", { name: "New part" });
    expect(save).toHaveBeenCalledOnce();
  });

  test("is not closed by a file that leaves its results out", async () => {
    defaultWorkspaceServices.prepareBlobSaveToDisk = async () => ({ save: async () => "saved" as const });
    await openSample();
    await startRun();
    await finishRun();
    removeLoad();
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("Browser storage is full."); });
    fireEvent.click(screen.getByRole("button", { name: "Back to start menu" }));
    newProject();
    const question = await screen.findByRole("dialog", { name: "Save this project first?" });
    expect(question.textContent).toContain("This browser could not store its latest changes, so they are lost unless you save the project to a file.");
    fireEvent.click(within(question).getByRole("button", { name: "Save to file" }));
    const second = await screen.findByRole("dialog", { name: "Close this project?" });
    expect(second.textContent).toMatch(/The results of .* are not in the file because they are outdated\..* What neither the file nor this browser holds is lost when the project closes\./);
    expect(within(second).queryByRole("button", { name: "Save to file" })).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Close anyway" }));
    await screen.findByRole("button", { name: "New part" });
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
    fireEvent.click(screen.getByRole("button", { name: "Back to start menu" }));
    newProject();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Save this project first?" })).getByRole("button", { name: "Save to file" }));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    choosePlace();
    const second = await screen.findByRole("dialog", { name: "Close this project?" });
    expect(second.textContent).toContain("The project changed while the file was being written. What neither the file nor this browser holds is lost when the project closes.");
    fireEvent.click(within(second).getByRole("button", { name: "Save to file" }));
    choosePlace();
    await screen.findByRole("button", { name: "New part" });
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("setting up a study", () => {
  test("a pick in the viewer selects a face and adds nothing until the button is pressed", async () => {
    await openSample();
    goTo("Supports");
    const supports = () => screen.getAllByRole("button", { name: /^Remove FS \d+ / }).length;
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    expect(viewerProps().selectedFaceId).toBe("face-web-front");
    expect(supports()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /^Add fixed support/i }));
    expect(supports()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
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

  test("Ctrl+Z takes a change back from a list or a box too, but not from a field with text, which has its own", async () => {
    await openSample();
    const undoFrom = (target: Element) => fireEvent.keyDown(target, { key: "z", ctrlKey: true });
    const loads = () => outline().queryAllByRole("treeitem", { name: /^L\d/ }).length;
    goTo("Loads");
    for (const [target, left] of [
      [() => screen.getByRole("textbox", { name: /^Force/ }), 0],
      [() => screen.getByRole("combobox", { name: "Load type" }), 1],
      [() => screen.getAllByRole("checkbox", { hidden: true })[0]!, 1]
    ] as const) {
      if (loads() === 1) removeLoad();
      expect(loads()).toBe(0);
      undoFrom(target());
      expect(loads()).toBe(left);
    }
  });

  test("Ctrl+Z in a box of a dialog does not change the project behind it", async () => {
    await openSample();
    removeLoad();
    fireEvent.click(screen.getByRole("button", { name: "New study" }));
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /^Copy the setup/ }), { key: "z", ctrlKey: true });
    expect(outline().queryAllByRole("treeitem", { name: /^L\d/ })).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Close new study" }));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(outline().queryAllByRole("treeitem", { name: /^L\d/ })).toHaveLength(1);
  });

  test("the size of the part limits the mesh in inches as it does in millimetres", async () => {
    await openSample();
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    fireEvent.click(screen.getByRole("radio", { name: "Imperial (in)" }));
    goTo("Mesh");
    const size = screen.getByRole("textbox", { name: "Element size" });
    fireEvent.change(size, { target: { value: "20" } });
    expect(screen.getByRole("alert").textContent).toBe("The largest element size on this part is 0.602 in.");
    fireEvent.change(size, { target: { value: "0.2" } });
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
    const checkbox = screen.getAllByRole("checkbox", { hidden: true })[0]!;
    for (const clear of [() => escape(), () => escape(checkbox), () => act(() => viewerProps().onViewerMiss())]) {
      pick();
      expect(picked()).toBe("face-web-front");
      clear();
      expect(picked()).toBeNull();
      expect(statusBar()).toContain("Selection cleared.");
    }
  });

  test("leave the list of additional faces open when the last tick in it goes", async () => {
    await openSample();
    goTo("Loads");
    const box = () => screen.getAllByRole<HTMLInputElement>("checkbox", { hidden: true }).find((item) => item.closest('[aria-label="Additional faces"]'))!;
    const list = () => box().closest("details")!;
    pick();
    expect(list().open).toBe(false);
    for (const untick of [() => fireEvent.click(box()), () => escape(box())]) {
      fireEvent.click(box());
      expect([box().checked, list().open]).toEqual([true, true]);
      untick();
      expect([box().checked, list().open]).toEqual([false, true]);
    }
  });

  test("stay while Escape closes something else or is pressed in a field", async () => {
    await openSample();
    goTo("Loads");
    pick();
    escape(screen.getByRole("textbox", { name: /^Force/ }));
    const help = screen.getByRole("button", { name: "Load type help" });
    fireEvent.focus(help);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    escape(help);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.contextMenu(item("L1"));
    escape(screen.getByRole("menu"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Project storage/ }));
    escape(window);
    expect(document.getElementById("project-storage-notice")).toBeNull();
    expect(picked()).toBe("face-web-front");
    escape(help);
    expect(picked()).toBeNull();
  });
});

describe("running", () => {
  test("a question is answered in the strip, which goes on to the next with the keyboard still in it", async () => {
    await openSample();
    addStudy(/^Modal/, { copy: false });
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
    fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Z" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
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
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Force" })));
  });

  test("Ctrl+Enter runs from a field too, and the strip shows the progress and stops the run", async () => {
    await openSample();
    goTo("Loads");
    fireEvent.keyDown(screen.getByRole("textbox", { name: /^Force/ }), { key: "Enter", ctrlKey: true });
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
    expect(main()).toEqual(["Check with finer meshes"]);
    goTo("Mesh");
    fireEvent.change(screen.getByRole("textbox", { name: "Element size" }), { target: { value: "6" } });
    fireEvent.blur(screen.getByRole("textbox", { name: "Element size" }));
    expect(main()).toEqual(["Run again"]);
  });
});

describe("an edit that is still open in its form", () => {
  const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const number = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("spinbutton", { name });
  const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
  const undoTitle = () => screen.getByRole("button", { name: "Undo last change" }).title;
  const solvedStudy = () => solver.calls.at(-1)!.study;
  const solvedLoad = () => solvedStudy().loads[0]!.parameters.value;
  const next = () => fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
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

  test("is solved as the viewer shows it, as one undo step", async () => {
    // The arrow in the viewer said 2500 N while the solver was given 1000 N.
    await openSample();
    typeLoad("2500");
    expect(viewerProps().loadMarkers?.[0]?.value).toBe(2500);
    await startRun();
    expect(solvedLoad()).toBe(2500);
    expect(undoTitle()).toBe("Undo: Edit load");
    expect(screen.queryByRole("group", { name: /^L1 load editor/ })).toBeNull();
    await finishRun();
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled).toBe(true);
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
    await startRun();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled).toBe(true);
    await finishRun();
  });

  test("Next stores it, from the button and from the keyboard", async () => {
    await openSample();
    typeLoad("2500");
    next();
    expect(openItem()).toBe("Mesh");
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    typeLoad("1200");
    fireEvent.keyDown(document.body, { key: "n" });
    expect(openItem()).toBe("Mesh");
    expect(item("L1").textContent).toMatch(/1,200\sN/);
  });

  const editor = (name: RegExp) => screen.queryByRole("group", { name });
  const press = (key: string) => () => fireEvent.keyDown(document.body, { key });
  /** Every way out of an editor except its own buttons, and what is open after it. */
  const waysOut: Array<[string, () => void, string]> = [
    ["Next", next, "Mesh"],
    ["the key for the next section", press("n"), "Mesh"],
    ["another section in the outline", () => goTo("Mesh"), "Mesh"],
    ["its own section in the outline", () => goTo("Loads"), "Loads"],
    ["another entry in the outline", () => goTo("FS 1"), "FS 1"],
    ["a copy of the study", () => choose("Static Stress", "Duplicate"), "Loads"]
  ];

  test.each(waysOut)("is stored on leaving by %s, as one undo step", async (way, leave, opened) => {
    await openSample();
    typeLoad("2500");
    leave();
    expect(openItem()).toBe(opened);
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    if (way !== "a copy of the study") {
      fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled).toBe(true);
    }
  });

  test("is stored when another entry is opened in the panel, which keeps the focus", async () => {
    await openSample();
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.click(screen.getByRole("button", { name: "Add load" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit L1 force load" }));
    type(field("Force"), "2500");
    const second = screen.getByRole("button", { name: "Edit L2 force load" });
    second.focus();
    fireEvent.click(second);
    expect(editor(/^L1 load editor/)).toBeNull();
    expect(editor(/^L2 load editor/)).toBeTruthy();
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(second);

    type(field("Force"), "abc");
    fireEvent.click(screen.getByRole("button", { name: "Edit L1 force load" }));
    expect(editor(/^L2 load editor/)).toBeTruthy();
    expect(field("Force").value).toBe("abc");
    expect(statusBar()).toContain("Correct the open edit first.");
  });

  test("is stored when a command asks for a new entry, also from an editor opened in its row", async () => {
    await openSample();
    const save = () => screen.queryByRole("button", { name: "Save" });
    for (const [section, row, command] of [["Loads", "Edit L1 force load", "add a pressure"], ["Supports", "Edit FS 1 fixed support", "add a support"]] as const) {
      goTo(section);
      fireEvent.click(screen.getByRole("button", { name: row }));
      if (section === "Loads") type(field("Force"), "2500");
      expect(save()).toBeTruthy();
      runFromSearch(command);
      expect(save()).toBeNull();
    }
    expect(item("L1").textContent).toMatch(/2,500\sN/);
  });

  test("is saved by Enter, and by Save, and the row it belongs to takes the focus", async () => {
    await openSample();
    for (const [value, save] of [["2500", () => fireEvent.keyDown(field("Force"), { key: "Enter" })], ["1200", () => fireEvent.click(screen.getByRole("button", { name: "Save" }))]] as const) {
      typeLoad(value);
      field("Force").focus();
      save();
      expect(editor(/^L1 load editor/)).toBeNull();
      expect(item("L1").textContent).toMatch(new RegExp(`${value[0]},${value.slice(1)}\\sN`));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit L1 force load" })));
    }
    goTo("FS 1");
    fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "X" }));
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "Y" }), { key: "Enter" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(item("FS 1").textContent).toMatch(/y.*z/i);
  });

  test("is not saved by Enter while it cannot be used, nor by Cancel", async () => {
    await openSample();
    typeLoad("abc");
    fireEvent.keyDown(field("Force"), { key: "Enter" });
    expect(field("Force").value).toBe("abc");
    expect(statusBar()).toContain("Correct the open edit first.");
    type(field("Force"), "2500");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(item("L1").textContent).toMatch(/1,000\sN/);
    // Enter in a form that was only looked at closes it, and there is nothing to undo.
    goTo("L1");
    fireEvent.keyDown(field("Force"), { key: "Enter" });
    expect(editor(/^L1 load editor/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled).toBe(true);
  });

  test("starts and leaves nothing when it cannot be used, and says why at the field", async () => {
    await openSample();
    typeLoad("abc");
    for (const act of [() => fireEvent.click(runButton()), runFromSearch, ...waysOut.map(([, leave]) => leave)]) {
      (document.activeElement as HTMLElement).blur();
      act();
      await waitFor(() => expect(document.activeElement).toBe(field("Force")));
      expect(field("Force").value).toBe("abc");
      expect(statusBar()).toContain("Correct the open edit first.");
    }
    expect(solver.calls).toHaveLength(0);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo last change" }).disabled).toBe(true);
  });

  test("a support that holds no direction is not solved as one that holds all", async () => {
    await openSample();
    goTo("FS 1");
    fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
    const direction = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
    for (const name of ["X", "Y", "Z"]) fireEvent.click(direction(name));
    for (const act of [() => fireEvent.click(runButton()), next]) {
      (document.activeElement as HTMLElement).blur();
      act();
      await waitFor(() => expect(document.activeElement).toBe(direction("X")));
      expect(openItem()).toBe("FS 1");
      expect(statusBar()).toContain("Correct the open edit first. Support FS 1 must hold at least one of x, y and z.");
    }
    expect(solver.calls).toHaveLength(0);
    // The load pushes along X and would tip the part about Y. The sample's Z is the solver's y.
    for (const name of ["X", "Z"]) fireEvent.click(direction(name));
    await startRun();
    expect(solvedStudy().constraints[0]!.parameters.components).toEqual(["x", "y"]);
  });

  test("covers supports, materials, mesh sizes and solver settings", async () => {
    await openSample();
    goTo("FS 1");
    fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Y" }));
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

  const preview = (name: RegExp) => {
    goTo("Material");
    fireEvent.click(screen.getByRole("button", { name: /^Change base material/ }));
    const library = within(screen.getByRole("dialog", { name: "Material library" }));
    fireEvent.click(library.getByRole("button", { name }));
    fireEvent.click(library.getByRole("button", { name: "Select material" }));
  };

  test("a material nobody chose is not assigned by leaving Material", async () => {
    // Aluminum 6061 is what the panel shows first, and Next used to assign it.
    await openSample();
    addStudy(/^Modal/, { copy: false });
    for (const leave of [next, () => goTo("Mesh")]) {
      goTo("Material");
      leave();
      expect(item("Material").getAttribute("aria-label")).toContain("Choose a material");
    }
    // The same material counts once it is chosen, and the outline keeps the choice as Next does.
    preview(/^Aluminum 6061/);
    goTo("Mesh");
    expect(item("Material").textContent).toContain("Aluminum 6061");
  });

  test("a material that was only previewed is stored by Next and by Run", async () => {
    await openSample();
    preview(/^Steel/);
    expect(item("Material").textContent).toContain("Aluminum 6061");
    next();
    expect(item("Material").textContent).toContain("Steel");
    preview(/^Aluminum 6061/);
    await startRun();
    expect(solvedStudy().materialAssignments[0]!.materialId).toBe("mat-aluminum-6061");
  });

  test("undo while its form is open shows the stored value again", async () => {
    await openSample();
    typeLoad("2500");
    next();
    goTo("L1");
    expect(field("Force").value).toBe("2500");
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    expect(field("Force").value).toBe("1000");
    await startRun();
    expect(solvedLoad()).toBe(1000);
  });

  test("is what Undo takes back first, not the load it is made to", async () => {
    await openSample();
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.click(screen.getByRole("button", { name: "Add load" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit L2 force load" }));
    type(field("Force"), "900");
    const list = within(screen.getByRole("group", { name: "L2 load editor" })).getByRole("combobox", { name: "Load type" });
    fireEvent.keyDown(list, { key: "z", ctrlKey: true });
    expect(statusBar()).toContain("Undid: Edit load.");
    expect(item("L2").textContent).toMatch(/500\sN/);
    fireEvent.click(screen.getByRole("button", { name: "Redo last change" }));
    expect(item("L2").textContent).toMatch(/900\sN/);
  });

  describe("in a copy of a study, whose entries have the same ids,", () => {
    const [original, copy] = ["Static Stress(?! copy)", "Static Stress copy"];
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    /** What the outline says about the open study. */
    const setup = () => outline().getAllByRole("treeitem").filter((row) => row.getAttribute("aria-level") !== "1").map((row) => row.getAttribute("aria-label"));
    /** Opens the copy of a study that was changed since, and returns the setup of that study. */
    async function openCopy() {
      await openSample();
      choose("Static Stress", "Duplicate");
      goTo(original);
      goTo("Loads");
      act(() => viewerProps().onSelectFace(face("face-web-front")));
      click("Add load");
      const setupOfOriginal = setup();
      goTo(copy);
      return setupOfOriginal;
    }
    const forms: Array<[string, () => void]> = [
      ["a load opened in the outline", () => typeLoad("7777")],
      ["a load opened in its row", () => {
        goTo("Loads");
        click("Edit L1 force load");
        type(field("Force"), "7777");
      }],
      ["a support", () => {
        goTo("FS 1");
        fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "X" }));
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

    test.each(forms)("%s holds Redo back, which would lead to the other study, and is stored in its own", async (_form, edit) => {
      await openCopy();
      goTo(original);
      click("Undo last change");
      const setupOfOriginal = setup();
      goTo(copy);
      const before = setup();
      edit();
      click("Redo last change");
      expect(statusBar()).toContain("Cancel the open edit first. Saving it would leave nothing to redo.");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Redo last change" }).disabled).toBe(false);
      expect([setup(), screen.queryAllByRole("button", { name: "Save" }).length]).toEqual([before, 1]);
      goTo(original);
      expect(setup()).toEqual(setupOfOriginal);
      goTo(copy);
      expect(setup()).not.toEqual(before);
    });

    test.each(forms)("%s goes with its study when that is deleted, and comes back with it", async (_form, edit) => {
      const setupOfOriginal = await openCopy();
      const before = setup();
      edit();
      choose(copy, "Delete");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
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
      expect(field("Element size").value).not.toBe("-3");
      click("Undo last change");
      goTo("Solver settings");
      fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
      goTo(original);
      fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
      goTo(copy);
      type(number("Load steps"), "abc");
      choose(copy, "Delete");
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
    expect(statusBar()).toContain("Results are ready. Go to Results to see the finished run.");
    expect(notice.parentElement!.textContent).toContain("An edit is saved when you go to Results and makes them outdated");
    fireEvent.click(within(notice.parentElement!).getByRole("button", { name: "Go to Results" }));
    expect(openItem()).toBe("Results");
    expect(isOutdated()).toBe(true);
    expect(item("L1").textContent).toMatch(/2,500\sN/);
    goTo("Loads");
    expect(screen.queryByText("Results are ready")).toBeNull();
  });

  test("a finished run does not close a form for a new entry, or a dialog, that is in use", async () => {
    await openSample();
    await startRun();
    goTo("Supports");
    fireEvent.change(screen.getByRole("combobox", { name: "Support type" }), { target: { value: "prescribed_displacement" } });
    const runId = "run-local-1";
    await saveLocalRunResults(runId, staticResults(runId, 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    const notice = await screen.findByText("Results are ready");
    expect(notice.parentElement!.textContent).toContain("Something new stays out until you add it.");
    expect(openItem()).toBe("Supports");
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Support type" }).value).toBe("prescribed_displacement");

    goTo("Material");
    await startRun();
    fireEvent.click(screen.getByRole("button", { name: /^Change base material/ }));
    await saveLocalRunResults("run-local-2", staticResults("run-local-2", 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
    await screen.findByText("Results are ready");
    expect(screen.getByRole("dialog", { name: "Material library" })).toBeTruthy();
  });
});

describe("a new entry that is still being set up", () => {
  const complete = async () => {
    const runId = `run-local-${solver.calls.length}`;
    await saveLocalRunResults(runId, staticResults(runId, 3));
    await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
  };
  const newLoad = () => {
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.change(screen.getByRole("textbox", { name: "Force" }), { target: { value: "9000" } });
  };

  test("is not solved, and that is said while the run can still be stopped", async () => {
    await openSample();
    newLoad();
    await startRun();
    expect(solver.calls[0]!.study.loads.map((load) => load.parameters.value)).toEqual([1000]);
    const notice = (await screen.findByText("Not part of this run")).parentElement!;
    expect(notice.textContent).toContain("The new load was not added before the run started. To include it, press Add load and run again.");
    fireEvent.click(within(notice.parentElement!).getByRole("button", { name: /Dismiss/ }));
    expect(screen.queryByText("Not part of this run")).toBeNull();
    fireEvent.click(strip().getByRole("button", { name: "Stop" }));

    // Dismissing it was about that run, not about the next one.
    await startRun();
    expect(screen.getByText("Not part of this run")).toBeTruthy();
    await complete();
    expect(await screen.findByText("Results are ready")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add load" }));
    await startRun();
    expect(screen.queryByText("Not part of this run")).toBeNull();
    expect(solver.calls[2]!.study.loads.map((load) => load.parameters.value)).toEqual([1000, 9000]);
  });

  test("is named when Next leaves it behind", async () => {
    await openSample();
    newLoad();
    fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
    expect(openItem()).toBe("Mesh");
    expect(statusBar()).toContain("The new load was not added. To include it, go back and add it.");
    goTo("Supports");
    fireEvent.click(screen.getByRole("radio", { name: "Chosen components" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "X" }));
    fireEvent.keyDown(document.body, { key: "n" });
    expect(openItem()).toBe("Loads");
    expect(statusBar()).toContain("The new fixed support was not added. To include it, go back and add it.");
  });

  test("a picked face is named too, though no field was changed, and an added one is not", async () => {
    await openSample();
    for (const [step, noun] of [["Supports", "fixed support"], ["Loads", "load"]] as const) {
      goTo(step);
      act(() => viewerProps().onSelectFace(face("face-web-front")));
      fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
      expect(statusBar()).toContain(`The new ${noun} was not added. To include it, go back and add it.`);

      goTo(step);
      act(() => viewerProps().onSelectFace(face("face-web-front")));
      fireEvent.click(screen.getByRole("button", { name: `Add ${noun}` }));
      // The face stays picked after an Add.
      expect(viewerProps().selectedFaceId).toBe("face-web-front");
      fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
      expect(statusBar()).not.toContain("was not added");
    }
  });

  test("is there as it was when the user goes back for it, also after another one was added", async () => {
    await openSample();
    newLoad();
    fireEvent.click(screen.getByRole("button", { name: "Add load" }));
    act(() => viewerProps().onSelectFace(face("face-base-left")));
    goTo("Mesh");
    expect(statusBar()).toContain("The new load was not added. To include it, go back and add it.");
    goTo("Loads");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Force" }).value).toBe("9000");
  });

  test.each<[string, () => void]>([
    ["a copy of the study", () => choose("Static Stress(?! copy)", "Duplicate")],
    ["a new study", () => addStudy(/^Modal/)],
    ["another study", () => goTo("Static Stress copy")]
  ])("is named on leaving for %s, after which the message is not replaced", async (_name, leave) => {
    await openSample();
    choose("Static Stress", "Duplicate");
    goTo("Static Stress(?! copy)");
    newLoad();
    leave();
    expect(statusBar()).toContain("The new load was not added. To include it, go back and add it.");
  });

  test("does not hide what opened, and what of the study was not copied to it", async () => {
    await openSample();
    newLoad();
    addStudy(/^Modal/);
    expect(statusBar()).toContain("go back and add it. Modal Analysis study added from Static Stress. Loads were not copied because they do not apply to this analysis.");
  });

  test("is not asked for again after Undo, which has more to say", async () => {
    await openSample();
    addStudy(/^Linear Buckling/);
    newLoad();
    fireEvent.click(screen.getByRole("button", { name: "Add load" }));
    for (const undone of ["Undid: Add load.", "Undid: Add study."]) {
      fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
      expect(statusBar()).toContain(undone);
    }
    expect(statusBar()).not.toContain("was not added");
    goTo("Loads");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Force" }).value).toBe("500");
  });

  test("leaves no direction behind for a load of another type", async () => {
    await openSample();
    addStudy(/^Steady-State Thermal/, { copy: false });
    goTo("Static Stress");
    newLoad();
    fireEvent.change(screen.getByRole("combobox", { name: "Axis direction" }), { target: { value: "+X" } });
    // A thermal study takes no force, so its form starts with a heat load.
    goTo("Steady-State Thermal");
    goTo("Static Stress");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Force" }).value).toBe("500");
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Axis direction" }).value).toBe("-Z");
  });

  describe("with two load cases", () => {
    const loadedFace = () => sample.study.namedSelections.find(({ id }) => id === sample.study.loads[0]!.selectionRef)!.geometryRefs[0]!.entityId;
    const pick = (id: string) => act(() => viewerProps().onSelectFace(face(id)));
    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    const caseSelect = () => screen.getByRole("combobox", { name: "Load case" }) as unknown as HTMLSelectElement;
    // happy-dom does not keep selectedOptions up to date.
    const formAimsAt = () => caseSelect().options[caseSelect().selectedIndex]!.textContent;
    const caseId = (name: string) => [...caseSelect().options].find((option) => option.textContent === name)!.value;
    const giveCase = (load: string, name: string) => {
      const row = screen.getByRole("button", { name: `Edit ${load} force load` }).closest<HTMLElement>(".editable-item")!;
      fireEvent.change(within(row).getByRole("combobox", { name: "Case" }), { target: { value: caseId(name) } });
    };
    const saysNotAdded = () => {
      click(/^Next:/);
      return statusBar().includes("The new load was not added.");
    };
    // L1 is in the first case and the second one is empty, so the form aims at that.
    const openWithTwoCases = async () => {
      await openSample();
      goTo("Loads");
      click("Add load case");
      expect(formAimsAt()).toBe("Case 2");
    };

    test("a load in one does not stand in for a load still to be added to the other", async () => {
      await openWithTwoCases();
      pick(loadedFace());
      expect(saysNotAdded()).toBe(true);
    });

    test("an Add takes the picked face, though the form then aims at the other case", async () => {
      await openWithTwoCases();
      pick("face-web-front");
      click("Add load");
      expect(formAimsAt()).toBe("Default");
      expect(viewerProps().selectedFaceId).toBe("face-web-front");
      expect(saysNotAdded()).toBe(false);
    });

    test("the same face picked again after an Add is for the case the form aims at", async () => {
      await openWithTwoCases();
      pick("face-web-front");
      click("Add load");
      pick(loadedFace());
      pick("face-web-front");
      expect(saysNotAdded()).toBe(true);
    });

    test("choosing the other case after an Add asks for one more load", async () => {
      await openWithTwoCases();
      pick("face-web-front");
      click("Add load");
      fireEvent.change(caseSelect(), { target: { value: caseId("Case 2") } });
      fireEvent.change(caseSelect(), { target: { value: caseId("Default") } });
      // The count of loads changes, so the form no longer counts as changed, but the face is still picked.
      click("Remove L1 force load");
      expect(viewerProps().selectedFaceId).toBe("face-web-front");
      expect(saysNotAdded()).toBe(true);
    });

    test("an Add that is undone leaves the face to be added, though the other case has a load on it", async () => {
      await openWithTwoCases();
      pick(loadedFace());
      click("Add load");
      click("Undo last change");
      expect(viewerProps().selectedFaceId).toBe(loadedFace());
      expect(saysNotAdded()).toBe(true);
    });

    test("a load moved to the picked face takes it, and leaves nothing picked", async () => {
      await openWithTwoCases();
      click("Edit L1 force load");
      pick("face-web-front");
      click(/^Move it to/);
      click("Save");
      expect(statusBar()).toContain("Load moved to");
      expect(viewerProps().selectedFaceId).toBeNull();
      expect(saysNotAdded()).toBe(false);
    });

    test("after an Add, a load moved to the same face and put back asks for no other one", async () => {
      await openWithTwoCases();
      pick("face-web-front");
      click("Add load");
      click("Edit L1 force load");
      pick("face-web-front");
      click(/^Move it to/);
      click("Save");
      click("Undo last change");
      expect(statusBar()).toContain("Undid: Move load.");
      expect(viewerProps().selectedFaceId).toBeNull();
      expect(saysNotAdded()).toBe(false);
    });

    test("a load on the picked face takes it when it is given the case the form aims at", async () => {
      await openWithTwoCases();
      pick(loadedFace());
      giveCase("L1", "Case 2");
      expect(formAimsAt()).toBe("Default");
      expect(saysNotAdded()).toBe(false);
    });

    test("a load given another case than the form aims at does not take the pick", async () => {
      await openWithTwoCases();
      click("Add load case");
      expect(formAimsAt()).toBe("Case 2");
      pick(loadedFace());
      giveCase("L1", "Case 3");
      expect(saysNotAdded()).toBe(true);
    });

    test.each([
      ["undone", () => click("Undo last change")],
      ["taken back by hand", () => giveCase("L1", "Default")]
    ])("the pick waits again when the change of case is %s", async (_how, takeBack) => {
      await openWithTwoCases();
      pick(loadedFace());
      giveCase("L1", "Case 2");
      takeBack();
      expect(formAimsAt()).toBe("Case 2");
      expect(viewerProps().selectedFaceId).toBe(loadedFace());
      expect(saysNotAdded()).toBe(true);
    });

    test.each([
      ["the added load", "L2", "Default"],
      ["another load", "L1", "Case 2"]
    ])("an Add keeps its picked face when %s is given another case", async (_which, load, loadCase) => {
      await openWithTwoCases();
      pick("face-web-front");
      click("Add load");
      giveCase(load, loadCase);
      expect(viewerProps().selectedFaceId).toBe("face-web-front");
      expect(saysNotAdded()).toBe(false);
    });
  });

  test("a load that Undo brings back does not stand in for a picked face", async () => {
    await openSample();
    goTo("Loads");
    fireEvent.click(screen.getByRole("button", { name: "Remove L1 force load" }));
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    expect(statusBar()).toContain("1 load");
    expect(viewerProps().selectedFaceId).toBe("face-web-front");
    fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
    expect(statusBar()).toContain("The new load was not added.");
  });

  test("a face picked to move an entry that is being edited is not a new entry", async () => {
    await openSample();
    goTo("L1");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
    expect(statusBar()).not.toContain("was not added");
  });

  test("a run says that it goes on without a picked face", async () => {
    await openSample();
    goTo("Loads");
    act(() => viewerProps().onSelectFace(face("face-web-front")));
    await startRun();
    expect(solver.calls[0]!.study.loads).toHaveLength(1);
    expect((await screen.findByText("Not part of this run")).parentElement!.textContent).toContain("press Add load and run again");
  });

  test("a part being built is not lost to a finished run", async () => {
    await openSample();
    await startRun();
    goTo("Geometry");
    const lengths = () => within(screen.getByText("Build a simple part").closest("details")!).getAllByRole<HTMLInputElement>("textbox");
    fireEvent.change(lengths()[0]!, { target: { value: "77" } });
    await complete();
    expect(await screen.findByText("Results are ready")).toBeTruthy();
    expect(openItem()).toBe("Geometry");
    expect(lengths()[0]!.value).toBe("77");
  });
});

describe("the next step of the answer", () => {
  /** The highest stress is at a sharp corner whose elements are larger than the wall is thick. */
  const coarsely = (runId: string) => solvedStress(runId, { corner: 180, rest: 60 }, true);
  const mainButton = () => document.querySelector<HTMLButtonElement>(".answer-actions .primary")!;

  test("is one button: a finer mesh, solved again", async () => {
    await openSample();
    await startRun();
    await finishRun(3, coarsely);
    expect(strip().getByRole("status").textContent).toMatch(/^Undecided\. Safety factor 4\.6 away from the sharp corner, asked 2\.$/);
    expect(mainButton().textContent).toBe("Run with the fine mesh");
    fireEvent.click(mainButton());
    await waitFor(() => expect(solver.calls).toHaveLength(2));
    expect(solver.calls[1]!.study.meshSettings.preset).toBe("fine");
    await finishRun(3, coarsely);
    expect(mainButton().textContent).toBe("Run with the ultra mesh");
    // Results that no longer belong to the study offer nothing but a new run.
    goTo("L1");
    fireEvent.change(screen.getByRole("textbox", { name: "Force" }), { target: { value: "2500" } });
    goTo("Results");
    expect(strip().getAllByRole("button").map((button) => button.textContent)).toEqual(["Run again"]);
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
    fireEvent.click(strip().getByRole("button", { name: "Check with finer meshes" }));
    await waitFor(() => expect(checks).toHaveLength(1));
    expect(strip().getByRole("status").textContent).toBe("Checking with finer meshes. Mesh 1 of 3: meshing.");
    expect(isOutdated()).toBe(false);
    fireEvent.click(strip().getByRole("button", { name: "Stop" }));
    expect(checks[0]!.signal.aborted).toBe(true);
    await waitFor(() => expect(strip().getByRole("button", { name: "Check with finer meshes" })).toBeTruthy());
  });

  test("an open point is accepted with a reason, which counts until it is taken back", async () => {
    await openSample();
    await startRun();
    await finishRun(3, (runId) => solvedStress(runId, { corner: 180, rest: 60 }));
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
    addStudy(/^Steady-State Thermal/);
    expect(item("Steady-State Thermal").getAttribute("aria-expanded")).toBe("true");
    expect(item("Static Stress").getAttribute("aria-label")).toContain("Results current");
    expect(viewerProps().resultsEligible).toBe(false);
    goTo("Static Stress");
    goTo("Results");
    expect(viewerProps()).toMatchObject({ resultsEligible: true });
    expect(isOutdated()).toBe(false);
  });

  test("are renamed in place, duplicated and deleted from their menu", async () => {
    await openSample();
    choose("Static Stress", "Rename");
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
    addStudy(/^Modal/, { copy: false });
    expect(openItem()).toBe("Material");
    expect(item("Modal Analysis").getAttribute("aria-label")).toContain("2 missing");
    // Its place is open already, so the strip has no button that goes there.
    expect(strip().getByRole("status").textContent).toBe("What is it made of?");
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

  test("an entry opens for editing, and closing it goes back to its section", async () => {
    await openSample();
    const editor = () => screen.queryByRole("group", { name: /^L1 load editor/ });
    goTo("L1");
    expect(editor()).toBeTruthy();
    fireEvent.click(within(editor()!).getByRole("button", { name: "Cancel" }));
    expect(editor()).toBeNull();
    expect(openItem()).toBe("Loads");
    // The same entry opens again, also from its menu.
    choose("L1", "Edit L1");
    expect(editor()).toBeTruthy();
    goTo("FS 1");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(openItem()).toBe("FS 1");
    goTo("Loads");
    expect(editor()).toBeNull();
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

  test("can be hidden, which is remembered", async () => {
    await openSample();
    fireEvent.click(screen.getByRole("button", { name: "Project outline" }));
    expect(screen.queryByRole("tree")).toBeNull();
    cleanup();
    await openSample();
    expect(screen.queryByRole("tree")).toBeNull();
  });
});

describe("searching for a command", () => {
  test("Ctrl K finds and runs one from the keyboard", async () => {
    await openSample();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const field = await screen.findByRole("combobox", { name: "Search commands" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "pressure" } });
    expect(within(screen.getByRole("listbox", { name: "Commands" })).getByRole("option", { selected: true }).textContent).toContain("Add a pressure");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("combobox", { name: "Search commands" })).toBeNull();
    expect(openItem()).toBe("Loads");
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
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(dialogs()).toEqual(["Keyboard shortcuts"]);
    fireEvent.click(screen.getByRole("button", { name: /^Project storage/ }));
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    expect(document.getElementById("project-storage-notice")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.getElementById("project-storage-notice")).toBeNull();
  });

  test("the project is renamed through a named field", async () => {
    await openSample();
    fireEvent.click(screen.getByRole("button", { name: "Bracket Demo" }));
    const field = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(field, { target: { value: "Lift arm" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "Lift arm" })).toBeTruthy();
  });

  test("the storage card keeps the remembered choice and saves the project to a file", async () => {
    const saved: string[] = [];
    defaultWorkspaceServices.prepareBlobSaveToDisk = async (name) => ({ save: async () => { saved.push(name); return "saved"; } });
    localStorage.setItem("opencae.workspace.cloud-backup.preference.v1", "local");
    await openSample();
    fireEvent.click(screen.getByRole("button", { name: "Project storage: local only" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Bracket Demo" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "First" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Project name" }), { key: "Enter" });
    const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Project" }));
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: /^New project/ }));
    newProject();
    await screen.findByRole("button", { name: "New part" });
    openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /^First/ }));
    expect(await screen.findByRole("button", { name: "First" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New part" })).toBeNull();
  });
});
