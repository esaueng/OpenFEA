// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DisplayFace, Study } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./App";
import type { CadViewer } from "./components/CadViewer";
import { loadLocalRunResults, saveLocalRunResults } from "./lib/localResultsStore";
import { buildLocalProjectFile, type LocalResultBundle } from "./projectFile";
import { defaultWorkspaceServices } from "./state/services";
import { fakeSolver, sampleProject, staticResults, withGeneratedMesh } from "./state/testSupport";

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
  fireEvent.click(await screen.findByRole("button", { name: /Try a sample/ }));
  await screen.findByRole("region", { name: "3D view" });
  return view;
}

const steps = () => within(screen.getAllByRole("navigation", { name: "Simulation workflow" })[0]!);
const goTo = (step: string) => fireEvent.click(steps().getByRole("button", { name: new RegExp(`^${step}\\b`) }));
const currentStep = () => steps().getAllByRole("button").find((button) => button.getAttribute("aria-current") === "step")?.textContent;
const runButton = () => within(screen.getByRole("banner")).getByRole<HTMLButtonElement>("button", { name: "Run simulation" });
const face = (id: string): DisplayFace => sample.displayModel.faces.find((item) => item.id === id)!;
const statusBar = () => document.querySelector("footer")!.textContent;

async function generateMesh() {
  goTo("Mesh");
  fireEvent.click(screen.getByRole("button", { name: /generate mesh/i }));
  await waitFor(() => expect(runButton().disabled).toBe(false));
}

async function startRun() {
  fireEvent.click(runButton());
  await waitFor(() => expect(solver.isListening()).toBe(true));
}

async function finishRun(maxStress = 3) {
  const runId = `run-local-${solver.calls.length}`;
  await saveLocalRunResults(runId, staticResults(runId, maxStress));
  await act(async () => { await solver.emit({ type: "complete", message: "Simulation complete.", elapsedMs: 900 }); });
  await waitFor(() => expect(currentStep()).toBe("Results"));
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
  test("a sample opens on the model step with the stepper in the top bar", async () => {
    await openSample();
    expect(currentStep()).toBe("Model");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("OpenFEA: Bracket Demo");
    expect(within(screen.getByRole("banner")).getByRole("navigation", { name: "Simulation workflow" })).toBeTruthy();
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Back to start menu" }).textContent).toContain("Beta");
  });

  test("an action from the start screen is not lost when effects run twice", async () => {
    // StrictMode's simulated unmount used to abort the sample load that the
    // start screen had just asked for, so the click did nothing.
    render(<StrictMode><App /></StrictMode>);
    fireEvent.click(await screen.findByRole("button", { name: /Try a sample/ }));
    await screen.findByRole("region", { name: "3D view" });
    expect(screen.queryByRole("button", { name: /Try a sample/ })).toBeNull();
  });

  test("a reload brings back the project, the step and the results", async () => {
    await solveSample();
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    viewer.props = null;
    render(<App />);
    expect(screen.getByRole("status").textContent).toContain("Restoring your workspace");
    await waitFor(() => expect(viewerProps()?.resultsEligible).toBe(true));
    expect(currentStep()).toBe("Results");
    expect(viewerProps().resultsStale).toBe(false);
  });

  test("a project without a study asks for the analysis type and then starts its setup", async () => {
    const file = buildLocalProjectFile({ ...sample.project, name: "Empty", studies: [] }, sample.displayModel);
    const { container } = render(<App />);
    await screen.findByRole("button", { name: /Try a sample/ });
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File([JSON.stringify(file)], "empty.json")] } });
    const create = await screen.findByRole("button", { name: "Create simulation" });
    fireEvent.click(screen.getByRole("button", { name: /^Modal/ }));
    fireEvent.click(create);
    await screen.findByRole("region", { name: "3D view" });
    expect(screen.getByRole("button", { name: "Study: Modal Analysis" })).toBeTruthy();
    expect(currentStep()).toBe("Material");
  });

  test("a file that cannot be read says why on the start screen", async () => {
    const { container } = render(<App />);
    await screen.findByRole("button", { name: /Try a sample/ });
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["not a project"], "broken.json")] } });
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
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
});

describe("running", () => {
  test("a blocked run says what is missing, also to assistive technology", async () => {
    await openSample();
    removeLoad();
    expect(runButton().disabled).toBe(true);
    const reason = document.getElementById(runButton().getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toMatch(/^Run is blocked\. Complete before running: .*load/i);
  });

  test("the run button shows the progress and stops the run", async () => {
    await openSample();
    await generateMesh();
    await startRun();
    await act(async () => { await solver.emit({ type: "progress", progress: 42, message: "Solving." }); });
    // The progress floats over the viewer whichever step is open.
    goTo("Material");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    const stop = within(screen.getByRole("banner")).getByRole("button", { name: "Stop simulation: 42% complete" });
    expect(stop.textContent).toContain("Stop 42%");
    fireEvent.click(stop);
    await waitFor(() => expect(solver.cancelled).toHaveLength(1));
    expect(runButton().disabled).toBe(false);
  });

  test("a run that cannot start says so instead of leaving the button dead", async () => {
    defaultWorkspaceServices.runSimulation = async () => { throw new Error("The mesh is too large for this device."); };
    await openSample();
    await generateMesh();
    goTo("Run");
    fireEvent.click(runButton());
    await waitFor(() => expect(screen.getAllByText(/The mesh is too large for this device\./).length).toBeGreaterThan(0));
    expect(runButton().disabled).toBe(false);
  });

  test("a finished run opens Results with the fields it computed", async () => {
    await solveSample();
    expect(viewerProps()).toMatchObject({ viewMode: "results", resultsEligible: true, resultsStale: false });
    expect(viewerProps().surfaceMesh?.id).toBe("surface");
  });
});

describe("results after an edit", () => {
  test("stay, marked outdated, until the edit is undone or the study is solved again", async () => {
    await solveSample();
    removeLoad();
    goTo("Results");
    expect(viewerProps()).toMatchObject({ resultsEligible: true, resultsStale: true });
    expect(statusBar()).toContain("Results outdated");
    expect(within(document.querySelector<HTMLElement>(".viewer-column")!).getByText("Results outdated")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    expect(viewerProps().resultsStale).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Redo last change" }));
    expect(viewerProps()).toMatchObject({ resultsEligible: true, resultsStale: true });
  });
});

describe("studies", () => {
  const openStudies = () => fireEvent.click(screen.getByRole("button", { name: /^Study: / }));

  test("another analysis type is another study, and the first keeps its setup and results", async () => {
    await solveSample();
    openStudies();
    const menu = () => within(screen.getByRole("dialog", { name: "Studies" }));
    fireEvent.click(menu().getByRole("button", { name: "Add Thermal study" }));
    expect(screen.getByRole("button", { name: "Study: Steady-State Thermal" })).toBeTruthy();
    expect(viewerProps().resultsEligible).toBe(false);
    openStudies();
    fireEvent.click(menu().getByRole("button", { name: /^Static Stress/ }));
    goTo("Results");
    expect(viewerProps()).toMatchObject({ resultsEligible: true, resultsStale: false });
  });

  test("can be renamed, duplicated and deleted from the top bar", async () => {
    await openSample();
    openStudies();
    const menu = () => within(screen.getByRole("dialog", { name: "Studies" }));
    fireEvent.click(menu().getByRole("button", { name: "Rename" }));
    fireEvent.change(menu().getByRole("textbox", { name: "Study name" }), { target: { value: " " } });
    fireEvent.click(menu().getByRole("button", { name: "Save name" }));
    expect(menu().getByRole("alert").textContent).toBe("Enter a study name.");
    fireEvent.change(menu().getByRole("textbox", { name: "Study name" }), { target: { value: "Lift case" } });
    fireEvent.click(menu().getByRole("button", { name: "Save name" }));
    fireEvent.click(menu().getByRole("button", { name: "Duplicate" }));
    expect(screen.getByRole("button", { name: "Study: Lift case copy" })).toBeTruthy();
    fireEvent.click(menu().getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Study: Lift case" })).toBeTruthy();
  });

  test("a shared mesh is not offered as solved for the new study", async () => {
    await openSample();
    openStudies();
    fireEvent.click(screen.getByRole("button", { name: "Add Modal study" }));
    expect(screen.queryByRole("dialog", { name: "Studies" })).toBeNull();
    expect(currentStep()).toBe("Material");
    expect(runButton().disabled).toBe(true);
  });
});

describe("the top bar", () => {
  test("only one of its panels is open at a time, and Escape closes it", async () => {
    await openSample();
    const dialogs = () => screen.queryAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-label") ?? dialog.id);
    fireEvent.click(screen.getByRole("button", { name: "Show keyboard shortcuts" }));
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
    await screen.findByRole("button", { name: "Untitled Project" });
    openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /^First/ }));
    expect(await screen.findByRole("button", { name: "First" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Untitled Project" })).toBeNull();
  });
});
