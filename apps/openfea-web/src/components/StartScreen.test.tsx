// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import { advanceOfflineReadiness, resetOfflineReadinessForTests } from "../lib/offlineStatus";
import { UPDATE_HOLD_LOCK } from "../lib/updateHold";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";
import { NEW_START, StartScreen } from "./StartScreen";

afterEach(() => {
  cleanup();
  resetOfflineReadinessForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type StartScreenProps = Parameters<typeof StartScreen>[0];

function Page(props: Omit<StartScreenProps, "input" | "onInputChange">) {
  const [input, setInput] = useState(NEW_START);
  return <StartScreen {...props} input={input} onInputChange={setInput} />;
}

function start(patch: Partial<StartScreenProps> = {}) {
  const actions = { onThemeModeChange: vi.fn(), onLoadSample: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenStored: vi.fn() };
  const page = (next: typeof patch) => (
    <Page
      themeMode="dark"
      {...actions}
      library={{ list: () => Promise.resolve([]), rename: () => Promise.resolve(), remove: () => Promise.resolve() }}
      files={{ list: () => Promise.resolve([]), remove: () => Promise.resolve() }}
      {...next}
    />
  );
  const { rerender } = render(page(patch));
  return { ...actions, update: (next: typeof patch) => rerender(page(next)) };
}

const part = new File(["ISO-10303-21;"], "Arm.STEP");
const projectFile = new File(["{}"], "arm.openfea.json");
const question = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const drop = (...files: File[]) => fireEvent.drop(screen.getByRole("contentinfo"), { dataTransfer: { types: ["Files"], files } });
const alertText = () => screen.getByRole("alert").textContent;
const reading = { kind: "part", name: "Arm.STEP" } as const;
const openProject = (onContinue = vi.fn()) => ({ name: "Bracket Demo", note: "This project is still open.", isUnsaved: false, onContinue });

describe("the part", () => {
  test("starts a project with a study for each ticked question, in the order of the list", () => {
    const { onCreateProject } = start();
    fireEvent.click(question(/How warm/));
    fireEvent.click(question(/At which frequencies/));
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [part] } });
    expect(onCreateProject).toHaveBeenCalledExactlyOnceWith(part, ["static_stress", "modal_analysis", "steady_state_thermal"]);
  });

  test("counts wherever it is dropped, and a project file opens its project", () => {
    const { onCreateProject, onOpenProject } = start();
    drop(part);
    expect(onCreateProject).toHaveBeenCalledExactlyOnceWith(part, ["static_stress"]);
    drop(projectFile);
    expect(onOpenProject).toHaveBeenCalledExactlyOnceWith(projectFile);
    fireEvent.change(screen.getByLabelText("Part file"), { target: { files: [projectFile] } });
    expect(onOpenProject).toHaveBeenCalledTimes(2);
  });

  test("a file it cannot read is refused with what it does read, and so are two at once", () => {
    const { onCreateProject, onOpenProject } = start();
    drop(new File(["x"], "arm.sldprt"));
    expect(alertText()).toBe("arm.sldprt is neither a part nor a project. A part is a STEP, STP, STL, or OBJ file, a project is an .openfea.json file. Only STEP (or STP) files can be simulated; STL and OBJ files can only be viewed.");
    drop(part, projectFile);
    expect(alertText()).toBe("These are 2 files. Open one part or one project at a time.");
    expect(onCreateProject).not.toHaveBeenCalled();
    expect(onOpenProject).not.toHaveBeenCalled();
    drop(part);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a drag of a file shows that the page takes it, a drag of text does not", () => {
    start();
    const page = screen.getByRole("contentinfo");
    const target = "Drop a STEP file or a project file";
    expect(fireEvent.dragOver(page, { dataTransfer: { types: ["text/plain"] } })).toBe(true);
    expect(screen.queryByText(target)).toBeNull();
    // Without this the browser would leave the app to show the file.
    expect(fireEvent.dragOver(page, { dataTransfer: { types: ["Files"] } })).toBe(false);
    expect(screen.getByText(target)).toBeTruthy();
    fireEvent.dragLeave(page.parentElement!);
    expect(screen.queryByText(target)).toBeNull();
  });

  test("can be built from sizes on the page and goes the same way", async () => {
    const { onCreateProject } = start();
    const build = screen.getByRole("button", { name: "Build a simple part from sizes" });
    expect(build.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(build);
    fireEvent.click(question(/At which frequencies/));
    const use = await screen.findByRole("button", { name: "Use this part" }, { timeout: 15_000 });
    // One filled button at a time.
    expect(screen.getByRole("button", { name: "Choose a STEP file" }).className).toBe("secondary");
    fireEvent.click(use);
    expect(onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: expect.stringMatching(/\.step$/) }), ["static_stress", "modal_analysis"]);
  }, 20_000);

  test("says what is being read, and a later failure takes the place of an earlier word", () => {
    const { update } = start();
    drop(new File(["x"], "notes.txt"));
    update({ opening: true });
    expect(screen.getByText("Opening the workspace…").getAttribute("role")).toBe("status");
    update({ reading, opening: true });
    expect(screen.getByText("Reading Arm.STEP…").getAttribute("role")).toBe("status");
    update({ reading: { kind: "project", name: "arm.openfea.json" } });
    // In the bar, which is in view wherever the page is scrolled to.
    expect(within(screen.getByRole("banner")).getByRole("status").textContent).toBe("Reading arm.openfea.json…");
    update({ error: "The STEP file contains invalid geometry." });
    expect(alertText()).toBe("The STEP file contains invalid geometry.");
  });

  test("what went wrong can be closed, and goes when something else is asked for", () => {
    start();
    const problem = () => screen.queryByRole("alert");
    drop(new File(["x"], "notes.txt"));
    fireEvent.click(screen.getByRole("button", { name: "Close this message" }));
    expect(problem()).toBeNull();
    drop(new File(["x"], "notes.txt"));
    fireEvent.click(screen.getByRole("button", { name: "Beam, Static stress" }));
    expect(problem()).toBeNull();
  });

  test("says with which studies it opens", () => {
    start();
    expect(screen.getByText("Opens with: Static stress")).toBeTruthy();
    fireEvent.click(question(/How warm/));
    expect(screen.getByText("Opens with: Static stress, Heat")).toBeTruthy();
  });

  // The browser would leave the app to show the file, and take the open project with it.
  test("a file dropped beside the page, on a question that is open, is refused", () => {
    const { onCreateProject } = start();
    const outside = (type: "dragOver" | "drop", types: string[]) => fireEvent[type](document.body, { dataTransfer: { types, files: [part] } });
    expect(outside("dragOver", ["Files"])).toBe(false);
    expect(outside("drop", ["Files"])).toBe(false);
    expect(outside("dragOver", ["text/plain"])).toBe(true);
    expect(onCreateProject).not.toHaveBeenCalled();
    cleanup();
    expect(outside("drop", ["Files"])).toBe(true);
  });
});

describe("a new version of the app, which reloads the page", () => {
  /** Whether the page asks for the lock that the service worker waits for. */
  function heldLocks() {
    const held = new Set<Promise<void>>();
    vi.stubGlobal("navigator", { ...navigator, locks: {
      request: async (name: string, options: LockOptions, work: () => Promise<void>) => {
        expect([name, options]).toEqual([UPDATE_HOLD_LOCK, { mode: "shared" }]);
        const lock = work();
        held.add(lock);
        await lock;
        held.delete(lock);
      }
    } });
    return held;
  }

  test("does not wait for a page nobody has touched", () => {
    const held = heldLocks();
    start();
    expect(held.size).toBe(0);
  });

  test("waits while the page is in use, until it is left", async () => {
    const held = heldLocks();
    start();
    fireEvent.pointerDown(question(/How warm/));
    expect(held.size).toBe(1);
    cleanup();
    await vi.waitFor(() => expect(held.size).toBe(0));
  });

  test("waits while a part is read", () => {
    const held = heldLocks();
    start({ reading });
    expect(held.size).toBe(1);
  });
});

describe("the questions", () => {
  const rows = (role: "radio" | "checkbox") => within(screen.getByRole("group", { name: "1. Pick a question" })).getAllByRole<HTMLInputElement>(role);
  const picked = (role: "radio" | "checkbox") => rows(role).map((row) => row.checked);
  const ONLY = (index: number) => SAMPLE_ANALYSIS_OPTIONS.map((_, other) => other === index);

  test("are the six analyses by what they answer, the first picked and ticked", () => {
    start();
    expect(picked("radio")).toEqual(ONLY(0));
    expect(picked("checkbox")).toEqual(ONLY(0));
    for (const [index, { name, question: words }] of SAMPLE_ANALYSIS_OPTIONS.entries()) {
      expect(rows("radio")[index]!.closest("label")!.textContent).toBe(`${words} ${name}`);
      expect(rows("checkbox")[index]!.getAttribute("aria-label")).toBe(`Ask your part: ${words}`);
    }
  });

  test("a press on one shows it on the sample, and takes the tick along while there is only one", () => {
    const { onCreateProject } = start();
    fireEvent.click(rows("radio")[1]!);
    expect(screen.getByRole("slider", { name: "Load on the top" })).toBeTruthy();
    expect(picked("checkbox")).toEqual(ONLY(1));
    drop(part);
    expect(onCreateProject).toHaveBeenLastCalledWith(part, ["linear_buckling"]);
    fireEvent.click(question(/How warm/));
    // What is ticked is shown as well, and what several were ticked for is not lost by looking at another one.
    expect(picked("radio")).toEqual(ONLY(5));
    fireEvent.click(rows("radio")[2]!);
    expect(picked("radio")).toEqual(ONLY(2));
    drop(part);
    expect(onCreateProject).toHaveBeenLastCalledWith(part, ["linear_buckling", "steady_state_thermal"]);
  });

  test("the last one stays ticked, and that is said", () => {
    start();
    fireEvent.click(question(/Does it hold/));
    expect(question(/Does it hold/).checked).toBe(true);
    expect(screen.getByText("One question stays ticked. Tick another one first.")).toBeTruthy();
    fireEvent.click(question(/slender part/));
    fireEvent.click(question(/Does it hold/));
    expect(question(/Does it hold/).checked).toBe(false);
    expect(screen.queryByText(/stays ticked/)).toBeNull();
  });

  test("cannot be changed while a part is read, which opens with the ones ticked before", () => {
    const { update } = start();
    update({ reading });
    expect(question(/slender part/).disabled).toBe(true);
    update({ reading: { kind: "project", name: "arm.openfea.json" } });
    expect(question(/slender part/).disabled).toBe(false);
  });
});

describe("the samples", () => {
  test("every part is offered for every analysis it teaches something about, whatever is ticked, and opens with one click", () => {
    const { onLoadSample } = start();
    const rows = within(screen.getByRole("region", { name: "Samples" })).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Bracket, Static stress", "Beam, Static stress", "Cantilever, Static stress",
      "Column, Buckling",
      "Bracket, Vibration", "Cantilever, Vibration",
      "Cantilever, Frequency response", "Bracket, Frequency response",
      "Column, Load over time", "Cantilever, Load over time",
      "Bracket, Heat", "Cantilever, Heat"
    ]);
    expect(rows[0]!.textContent).toMatch(/^Start hereBracketStatic stressPull the arrow to change the load, then press Run\. /);
    fireEvent.click(rows[1]!);
    fireEvent.click(rows[3]!);
    expect(onLoadSample.mock.calls).toEqual([["plate", "static_stress"], ["column", "linear_buckling"]]);
    // The label takes the place of the text in the button, so the description has the mark as well.
    const described = (row: HTMLElement) => row.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent).join(" ");
    expect(described(rows[0]!)).toMatch(/^Start here Pull the arrow/);
    expect(described(rows[3]!)).toBe("A slender post folds sideways long before its material is overstressed. Base held, 4,000 N down on the top.");
  });
});

describe("the sample that answers the question", () => {
  const slider = () => screen.getByRole<HTMLInputElement>("slider");
  const move = (value: number) => fireEvent.change(slider(), { target: { value } });
  const stage = () => within(screen.getByRole("region", { name: "Try it on a sample" }));

  test("follows its slider, which says the answer as well", () => {
    start();
    expect(stage().getByText(/^It holds/)).toBeTruthy();
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^1,000\s?N\. Safety factor, asked 2: 3\.5\. It holds/);
    move(4_000);
    expect(stage().getByText(/^The material gives way/)).toBeTruthy();
    expect(document.querySelector(".demo-strip .answer-gauge")!.getAttribute("data-tone")).toBe("past");
  });

  test("keeps where each slider was left", () => {
    start();
    move(2_000);
    fireEvent.click(screen.getByRole("radio", { name: /slender part/ }));
    expect(slider().value).toBe("3000");
    fireEvent.click(screen.getByRole("radio", { name: /Does it hold/ }));
    expect(slider().value).toBe("2000");
  });

  test("opens with the load it was given, where the sample has that load", () => {
    const { onLoadSample } = start();
    const open = () => fireEvent.click(screen.getByRole("button", { name: /^Open this sample/ }));
    move(2_000);
    open();
    fireEvent.click(screen.getByRole("radio", { name: /How warm/ }));
    move(20);
    open();
    fireEvent.click(screen.getByRole("radio", { name: /At which frequencies/ }));
    open();
    expect(onLoadSample.mock.calls).toEqual([["cantilever", "static_stress", 2_000], ["cantilever", "steady_state_thermal", 20_000], ["cantilever", "modal_analysis", undefined]]);
  });

  test("stands still while something loads, which would have to wait for it", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal("cancelAnimationFrame", () => { frames.length = 0; });
    const { update } = start();
    fireEvent.click(screen.getByRole("radio", { name: /At which frequencies/ }));
    expect(frames).toHaveLength(1);
    update({ opening: true });
    expect(frames).toHaveLength(0);
    update({});
    expect(frames).toHaveLength(1);
  });

  test("says that it is an estimate, and where the sample is set in another way", () => {
    start();
    const note = () => document.querySelector(".demo-words > small")!;
    /** What a phone leaves out is in elements of its own. */
    const short = () => [...note().childNodes].filter(({ nodeType }) => nodeType === Node.TEXT_NODE).map(({ textContent }) => textContent).join("");
    expect(note().textContent).toBe("Aluminum bar, 24 × 24 × 180 mm. Estimated with a formula, and a run solves the part itself.");
    expect(short()).toBe("Estimated.");
    fireEvent.click(screen.getByRole("radio", { name: /sudden or changing load/ }));
    move(60);
    expect(note().textContent).toMatch(/Estimated with a formula\. The sample itself is pushed at once\.$/);
    expect(short()).toBe("Estimated. The sample itself is pushed at once.");
  });

  test("a hand on the arrow while the load still comes on takes all of the load", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal("cancelAnimationFrame", () => { frames.length = 0; });
    start();
    for (const now of [0, 40, 80]) act(() => frames.shift()!(now));
    const arrow = document.querySelector<SVGGElement>(".demo-picture .part-arrow")!;
    arrow.setPointerCapture = vi.fn();
    fireEvent.pointerDown(arrow, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(arrow, { clientX: 100, clientY: 99, pointerId: 1 });
    expect(Number(slider().value)).toBeGreaterThanOrEqual(1_000);
    expect(Number(slider().value)).toBeLessThan(1_150);
  });

  test("a card moves while it has the focus, but not out of sight or while something loads", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal("cancelAnimationFrame", (frame: number) => { delete frames[frame - 1]; });
    const seen = new Map<Element, (isIntersecting: boolean) => void>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(element: Element) { seen.set(element, (isIntersecting) => this.tell([{ isIntersecting }])); }
      disconnect() {}
    });
    const { update } = start();
    act(() => seen.get(document.querySelector(".demo-picture")!)!(false));
    const waiting = () => frames.filter(Boolean).length;
    expect(waiting()).toBe(0);
    const card = screen.getByRole("button", { name: "Bracket, Vibration" });
    fireEvent.focus(card);
    expect(waiting()).toBe(1);
    act(() => seen.get(card)!(false));
    expect(waiting()).toBe(0);
    act(() => seen.get(card)!(true));
    expect(waiting()).toBe(1);
    update({ opening: true });
    expect(waiting()).toBe(0);
  });

  test("what moves by itself can be stopped", () => {
    start();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /At which frequencies/ }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });
});

describe("the project that is still open", () => {
  test("comes first and takes the one filled button", () => {
    const onContinue = vi.fn();
    start({ continueProject: openProject(onContinue) });
    const [first] = within(screen.getByRole("main")).getAllByRole("button");
    expect(first!.textContent).toBe("Continue Bracket Demo");
    expect(document.querySelectorAll(".primary")).toHaveLength(1);
    fireEvent.click(first!);
    expect(onContinue).toHaveBeenCalledOnce();
  });

  test("says what it does, and that this browser could not save it", () => {
    const { update } = start({ continueProject: { ...openProject(), note: "Its simulation is running." } });
    expect(screen.getByText("Its simulation is running.").getAttribute("role")).toBe("status");
    update({ continueProject: { ...openProject(), isUnsaved: true } });
    expect(screen.getByText(/^This project is still open\. This browser could not save it\./)).toBeTruthy();
  });
});

test("the light theme is a switch in the bar", () => {
  const { onThemeModeChange, update } = start();
  const light = within(screen.getByRole("banner")).getByRole("button", { name: "Light theme" });
  expect(light.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(light);
  expect(onThemeModeChange).toHaveBeenLastCalledWith("light");
  update({ themeMode: "light" });
  expect(light.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(light);
  expect(onThemeModeChange).toHaveBeenLastCalledWith("dark");
});

describe("the keys", () => {
  const press = (key: string, options: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...options });
  let chooser: MockInstance<HTMLInputElement["click"]>;
  const chosen = () => chooser.mock.contexts.map((input) => (input as HTMLInputElement).getAttribute("aria-label"));
  beforeEach(() => { chooser = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined); });

  test("work before anything is clicked, and Enter alone does nothing", () => {
    const { onLoadSample } = start();
    press("n");
    press("O");
    expect(chosen()).toEqual(["Part file", "Project file"]);
    press("Enter");
    press("n", { ctrlKey: true });
    expect(chooser).toHaveBeenCalledTimes(2);
    expect(onLoadSample).not.toHaveBeenCalled();
  });

  test("Enter goes on with a project that is still open, and a key held down from the page before does nothing", () => {
    const onContinue = vi.fn();
    start({ continueProject: openProject(onContinue) });
    press("Enter", { repeat: true });
    expect(onContinue).not.toHaveBeenCalled();
    press("Enter");
    expect(onContinue).toHaveBeenCalledOnce();
  });

  // WCAG 2.1.4: a single key must not act on someone who is using a control.
  test("do nothing while a control has the focus", () => {
    const onContinue = vi.fn();
    start({ continueProject: openProject(onContinue) });
    screen.getByRole("button", { name: "Choose a STEP file" }).focus();
    for (const key of ["n", "o", "Enter"]) press(key);
    expect(chooser).not.toHaveBeenCalled();
    expect(onContinue).not.toHaveBeenCalled();
  });
});

describe("the footer", () => {
  const footer = () => screen.getByRole("contentinfo").textContent;

  test("links the credits and the source", () => {
    start();
    const links = within(screen.getByRole("contentinfo")).getAllByRole<HTMLAnchorElement>("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://github.com/esaueng/OpenFEA/blob/main/docs/glimpse.md", "https://esauengineering.com/", "https://ko-fi.com/esau", "https://github.com/esaueng/OpenFEA"]);
    expect(links[1]!.textContent).toBe("Built by Esau Engineering");
    // Same casing as the workspace status bar's GitHub link.
    expect(links[3]!.textContent).toBe("GitHub");
  });

  test("claims nothing about offline readiness before the service worker reports it", () => {
    start();
    expect(footer()).toContain("Runs locally in your browser");
    // The count starts here, before the Storage dialog can be opened.
    expect(footer()).toContain("App opens are counted, not people.");
    expect(screen.getByRole("link", { name: "What is counted" }).getAttribute("href")).toMatch(/docs\/glimpse\.md$/);
    expect(footer()).not.toMatch(/offline/i);
  });

  test("shows the caching progress, then Works offline, as text", () => {
    start();
    act(() => advanceOfflineReadiness("preparing"));
    expect(footer()).toContain("Getting ready to work offline…");
    expect(footer()).not.toContain("Works offline");
    act(() => advanceOfflineReadiness("ready"));
    // A11y: the state is conveyed as text (role=status), never color-only.
    expect(screen.getByText(/Works offline/).getAttribute("role")).toBe("status");
    expect(footer()).not.toContain("Getting ready to work offline");
  });

  test("says nothing misleading when the service worker is unsupported or failed", () => {
    act(() => advanceOfflineReadiness("unsupported"));
    start();
    expect(footer()).toContain("Runs locally");
    expect(footer()).not.toMatch(/offline/i);
  });
});
