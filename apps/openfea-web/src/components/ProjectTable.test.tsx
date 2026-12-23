// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";
import type { RecentProjectEntry } from "../recentProjects";
import { StartScreen } from "./StartScreen";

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

function startScreen(library: ProjectShelf, files: RecentProjectEntry[] = []) {
  const handlers = { onThemeModeChange: vi.fn(), onLoadSample: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenStored: vi.fn() };
  const remove = vi.fn(async () => undefined);
  render(<StartScreen themeMode="dark" {...handlers} library={library} files={{ list: async () => files, remove }} />);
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
      entry("a", "Lift arm", { savedAt: Date.UTC(2026, 0, 1), openStudy: { type: "static_stress", answer: { word: "No", sentence: "Safety factor 0.8, asked 2.", tone: "bad" } } }),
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

  test("says why when the stored projects cannot be read", async () => {
    startScreen({ ...shelfOf(), list: async () => { throw new Error("blocked"); } });
    expect((await screen.findByRole("alert")).textContent).toBe("The projects stored in this browser could not be read.");
  });

  test("is one line while there are none", async () => {
    startScreen(shelfOf());
    expect(await screen.findByText("Projects you start or open are kept in this browser and listed here.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "Open a project file" })).toBeTruthy();
  });
});
