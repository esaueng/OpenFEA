// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";
import type { RecentProjectEntry } from "../recentProjects";
import { NEW_START, StartScreen } from "./StartScreen";

afterEach(cleanup);

const entry = (id: string, name: string, patch: Partial<LibraryEntry> = {}): LibraryEntry => ({ id, name, studyCount: 1, savedAt: Date.UTC(2026, 0, 2), lastOpenedAt: 1, resultKeys: [], revision: 1, untouched: false, ...patch });

function shelfOf(...entries: LibraryEntry[]): ProjectShelf {
  const stored = [...entries];
  return {
    list: async () => [...stored],
    rename: async (id, name) => { stored.splice(stored.findIndex((item) => item.id === id), 1, entry(id, name)); },
    remove: async (id) => { stored.splice(stored.findIndex((item) => item.id === id), 1); }
  };
}

function startScreen(library: ProjectShelf, files: RecentProjectEntry[] = [], continueProject?: Parameters<typeof StartScreen>[0]["continueProject"]) {
  const handlers = { onThemeModeChange: vi.fn(), onLoadSample: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenStored: vi.fn() };
  const remove = vi.fn(async () => undefined);
  render(<StartScreen themeMode="dark" input={NEW_START} onInputChange={vi.fn()} {...handlers} library={library} files={{ list: async () => files, remove }} continueProject={continueProject} />);
  return { ...handlers, remove };
}

const rows = () => screen.getAllByRole("row").slice(1);
const cells = (row: HTMLElement) => [...row.querySelectorAll("th, td")].slice(0, 3).map((cell) => cell.textContent);
async function choose(project: string, item: string) {
  fireEvent.click(await screen.findByRole("button", { name: `More for ${project}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

describe("Your projects", () => {
  test("shows what each was asked and what was answered, the last saved first", async () => {
    startScreen(shelfOf(
      // Not the first of the year, which is still the last of the one before west of Greenwich.
      entry("a", "Lift arm", { savedAt: Date.UTC(2026, 0, 2), openStudy: { type: "static_stress", answer: { word: "No", sentence: "Safety factor 0.8, asked 2.", tone: "bad" } } }),
      entry("b", "Shaft", { savedAt: Date.UTC(2026, 2, 1), openStudy: { type: "modal_analysis", answer: { word: "Solved", tone: "plain" } } }),
      entry("c", "Lid", { savedAt: Date.UTC(2026, 1, 1), openStudy: { type: "steady_state_thermal" } }),
      entry("d", "Saved by an earlier version", { savedAt: 0 })
    ));
    await screen.findByRole("table");
    expect(rows().map(cells)).toEqual([
      ["Shaft", "At which frequencies does it ring?", "Solved"],
      // Its results could not be read, so nothing is guessed.
      ["Lid", "How warm does it get, and where?", "–Not known"],
      ["Lift arm", "Does it hold, and how far does it bend?", "NoSafety factor 0.8, asked 2."],
      ["Saved by an earlier version", "–Not known", "–Not known"]
    ]);
    expect(rows()[2]!.textContent).toContain("2026");
    expect(screen.getByText("No").className).toBe("bad");
  });

  // The whole page was replaced by an error, every time it was opened.
  test("a project whose analysis this version does not know is listed like one without an answer", async () => {
    const { onOpenStored } = startScreen(shelfOf(
      entry("a", "From a newer version", { savedAt: 2, openStudy: { type: "fatigue", answer: { word: "Lasts", tone: "plain" } } as never }),
      entry("b", "Shaft", { savedAt: 1 })
    ));
    await screen.findByRole("table");
    expect(rows().map(cells)).toEqual([["From a newer version", "–Not known", "–Not known"], ["Shaft", "–Not known", "–Not known"]]);
    fireEvent.click(screen.getByRole("button", { name: "Shaft" }));
    expect(onOpenStored).toHaveBeenCalledExactlyOnceWith("b");
  });

  test("opens by its name or anywhere in its row, but not by its menu", async () => {
    const { onOpenStored } = startScreen(shelfOf(entry("a", "Lift arm")));
    fireEvent.click(await screen.findByRole("button", { name: "Lift arm" }));
    expect(onOpenStored).toHaveBeenCalledExactlyOnceWith("a");
    fireEvent.click(rows()[0]!.querySelectorAll("td")[1]!);
    expect(onOpenStored).toHaveBeenCalledTimes(2);
    await choose("Lift arm", "Rename");
    fireEvent.click(screen.getByRole("textbox", { name: "Project name" }));
    expect(onOpenStored).toHaveBeenCalledTimes(2);
  });

  // The menu is drawn outside the row, but React hands its clicks on to the row.
  test("does not open by the edge of its menu, nor when text in the row is selected", async () => {
    const { onOpenStored } = startScreen(shelfOf(entry("a", "Lift arm")));
    fireEvent.click(await screen.findByRole("button", { name: "More for Lift arm" }));
    fireEvent.click(screen.getByRole("menu"));
    const cell = rows()[0]!.querySelectorAll("td")[1]!;
    window.getSelection()!.selectAllChildren(cell);
    fireEvent.click(cell);
    expect(onOpenStored).not.toHaveBeenCalled();
    window.getSelection()!.removeAllRanges();
    fireEvent.click(cell);
    expect(onOpenStored).toHaveBeenCalledOnce();
  });

  test("shows six at first and the rest on request", async () => {
    startScreen(shelfOf(...Array.from({ length: 14 }, (_, index) => entry(`${index}`, `Part ${index}`))));
    fireEvent.click(await screen.findByRole("button", { name: "Show all 14" }));
    expect(rows()).toHaveLength(14);
    fireEvent.click(screen.getByRole("button", { name: "Show the first 6" }));
    expect(rows()).toHaveLength(6);
  });

  test("renames in place", async () => {
    startScreen(shelfOf(entry("a", "Lift arm")));
    await choose("Lift arm", "Rename");
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "Crane arm" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByRole("button", { name: "Crane arm" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for Crane arm" }));
  });

  test("asks for a name when it is left blank, and Escape leaves either form", async () => {
    startScreen(shelfOf(entry("a", "Lift arm")));
    await choose("Lift arm", "Rename");
    const field = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(screen.getByRole("alert").textContent).toBe("Type a name.");
    expect(field.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    fireEvent.keyDown(field, { key: "Escape" });
    await choose("Lift arm", "Delete");
    fireEvent.keyDown(screen.getByRole("button", { name: "Keep" }), { key: "Escape" });
    expect(screen.queryByText(/cannot be undone/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for Lift arm" }));
  });

  test("deletes only after the question, which starts on the safe answer", async () => {
    startScreen(shelfOf(entry("a", "Lift arm"), entry("b", "Bracket")));
    await choose("Lift arm", "Delete");
    const question = within(screen.getByRole("group", { name: "Delete Lift arm" }));
    expect(question.getByText(/cannot be undone/)).toBeTruthy();
    expect(document.activeElement).toBe(question.getByRole("button", { name: "Keep" }));
    fireEvent.click(question.getByRole("button", { name: "Keep" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for Lift arm" }));
    await choose("Lift arm", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Lift arm")).toBeNull());
    expect(screen.getByRole("button", { name: "Bracket" })).toBeTruthy();
  });

  test("an older file is listed until it is opened, which stores its project", async () => {
    const file = new File(["{}"], "wing.openfea.json");
    const { onOpenProject, remove } = startScreen(shelfOf(entry("a", "Lift arm")), [{ id: "f", filename: file.name, projectName: "Wing", lastOpenedAt: 1, handle: { name: file.name, getFile: async () => file, queryPermission: async () => "granted" } }]);
    fireEvent.click(await screen.findByRole("button", { name: "Wing" }));
    expect(rows().map((row) => cells(row)[0])).toEqual(["Lift arm", "WingFile: wing.openfea.json"]);
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(file));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("f"));
  });

  test("an older file that is gone says so, whatever was wrong before", async () => {
    startScreen(shelfOf(), [{ id: "f", filename: "old.openfea", projectName: "Old", lastOpenedAt: 1, handle: { name: "old.openfea", getFile: async () => { throw new DOMException("gone", "NotFoundError"); }, queryPermission: async () => "granted" } }]);
    const old = await screen.findByRole("button", { name: "Old" });
    fireEvent.drop(screen.getByRole("contentinfo"), { dataTransfer: { types: ["Files"], files: [new File(["x"], "a.txt")] } });
    expect(screen.getByRole("alert").textContent).toContain("a.txt");
    fireEvent.click(old);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("old.openfea"));
  });

  test("says why when the stored projects cannot be read", async () => {
    startScreen({ ...shelfOf(), list: async () => { throw new Error("blocked"); } });
    expect((await screen.findByRole("alert")).textContent).toBe("The projects stored in this browser could not be read.");
    expect(screen.getByText("This browser does not keep projects. Save them to a file.")).toBeTruthy();
  });

  test("promises nothing while this browser cannot save the open project", async () => {
    startScreen(shelfOf(), [], { name: "Lift arm", note: "This project is still open.", isUnsaved: true, onContinue: vi.fn() });
    expect(await screen.findByText("This browser does not keep projects. Save them to a file.")).toBeTruthy();
  });

  test("is one line while there are none", async () => {
    startScreen(shelfOf());
    expect(await screen.findByText("Projects you start or open are kept in this browser and listed here.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "Open a project file" })).toBeTruthy();
  });
});

describe("the order of the page", () => {
  const sections = () => within(screen.getByRole("main")).getAllByRole("region").slice(3).map((region) => region.querySelector("h2")!.textContent);

  test("shows the samples first while there is no project", async () => {
    startScreen(shelfOf());
    await waitFor(() => expect(sections()).toEqual(["Samples", "Your projects"]));
  });

  test("shows the projects first once there is one, stored or open", async () => {
    startScreen(shelfOf(entry("a", "Lift arm")));
    await screen.findByRole("button", { name: "Lift arm" });
    expect(sections()).toEqual(["Your projects", "Samples"]);
    cleanup();
    startScreen(shelfOf(), [], { name: "Lift arm", note: "This project is still open.", isUnsaved: false, onContinue: vi.fn() });
    await screen.findByText(/^Projects you start or open/);
    expect(sections()).toEqual(["Your projects", "Samples"]);
  });

  test("is settled once both lists are read, or could not be", async () => {
    const reads = { library: Promise.withResolvers<LibraryEntry[]>(), files: Promise.withResolvers<RecentProjectEntry[]>() };
    const waiting = () => document.querySelectorAll('section[aria-busy="true"]').length;
    render(<StartScreen themeMode="dark" input={NEW_START} onInputChange={vi.fn()} onThemeModeChange={vi.fn()} onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} library={{ ...shelfOf(), list: () => reads.library.promise }} files={{ list: () => reads.files.promise, remove: vi.fn() }} />);
    expect(waiting()).toBe(2);
    await act(async () => reads.library.resolve([]));
    expect(waiting()).toBe(2);
    // It is not known yet that there is nothing to show, so the samples do not go first and then back.
    expect(sections()).toEqual(["Your projects", "Samples"]);
    await act(async () => reads.files.reject(new Error("unreadable")));
    expect(waiting()).toBe(0);
    expect(sections()).toEqual(["Samples", "Your projects"]);
  });
});
