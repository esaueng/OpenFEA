// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";
import type { RecentProjectEntry } from "../recentProjects";
import { RecentProjects } from "./RecentProjects";
import { StartScreen } from "./StartScreen";

afterEach(cleanup);

const entry = (id: string, name: string, studyCount = 1): LibraryEntry => ({ id, name, studyCount, savedAt: Date.UTC(2026, 0, 2), lastOpenedAt: 1, resultKeys: [], revision: 1, untouched: false });

function shelfOf(...entries: LibraryEntry[]): ProjectShelf {
  const stored = [...entries];
  return {
    list: async () => [...stored],
    rename: async (id, name) => { stored.splice(stored.findIndex((item) => item.id === id), 1, entry(id, name)); },
    remove: async (id) => { stored.splice(stored.findIndex((item) => item.id === id), 1); }
  };
}

function startScreen(library: ProjectShelf, files: RecentProjectEntry[] = []) {
  const handlers = { onLoadSample: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenStored: vi.fn() };
  const remove = vi.fn(async () => undefined);
  render(<StartScreen {...handlers} library={library} files={{ list: async () => files, remove }} />);
  return { ...handlers, remove };
}

describe("Recent on the start screen", () => {
  test("lists the stored projects with their studies and opens one", async () => {
    const { onOpenStored } = startScreen(shelfOf(entry("a", "Lift arm", 3), entry("b", "Bracket")));
    expect((await screen.findByText(/^3 studies · saved /)).textContent).toContain("2026");
    fireEvent.click(screen.getByRole("button", { name: "Open Lift arm" }));
    expect(onOpenStored).toHaveBeenCalledWith("a");
  });

  test("renames in place", async () => {
    startScreen(shelfOf(entry("a", "Lift arm")));
    fireEvent.click(await screen.findByRole("button", { name: "Rename Lift arm" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "Crane arm" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByRole("button", { name: "Open Crane arm" })).toBeTruthy();
  });

  test("deletes only after the question, which starts on the safe answer", async () => {
    startScreen(shelfOf(entry("a", "Lift arm"), entry("b", "Bracket")));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Lift arm" }));
    const question = within(screen.getByRole("group", { name: "Delete Lift arm" }));
    expect(question.getByText(/cannot be undone/)).toBeTruthy();
    expect(document.activeElement).toBe(question.getByRole("button", { name: "Keep" }));
    fireEvent.click(question.getByRole("button", { name: "Keep" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete Lift arm" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Lift arm" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Lift arm")).toBeNull());
    expect(screen.getByText("Bracket")).toBeTruthy();
  });

  test("an older file is listed until it is opened, which stores its project", async () => {
    const file = new File(["{}"], "wing.openfea.json");
    const { onOpenProject, remove } = startScreen(shelfOf(), [{ id: "f", filename: file.name, projectName: "Wing", lastOpenedAt: 1, handle: { name: file.name, getFile: async () => file, queryPermission: async () => "granted" } }]);
    fireEvent.click(await screen.findByRole("button", { name: "Open wing.openfea.json" }));
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(file));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("f"));
  });

  test("says why when the stored projects cannot be read", async () => {
    startScreen({ ...shelfOf(), list: async () => { throw new Error("blocked"); } });
    expect((await screen.findByRole("alert")).textContent).toBe("The projects stored in this browser could not be read.");
  });
});

test("an empty list says what will appear in it", () => {
  render(<RecentProjects projects={[]} onOpen={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} />);
  expect(screen.getByText("Projects you create or open are kept in this browser and appear here.").className).toBe("recent-projects-empty");
});
