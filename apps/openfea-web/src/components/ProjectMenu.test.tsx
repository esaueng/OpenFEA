// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import { BUILDER_URL, COUNTING_URL, FEEDBACK_URL, GITHUB_URL, GUIDE_URL } from "../links";
import { KOFI_URL } from "./KofiLink";
import { ProjectButton, ProjectMenuPopover } from "./ProjectMenu";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const entry = (id: string): LibraryEntry => ({ id, name: `Project ${id}`, studyCount: 1, savedAt: 1, lastOpenedAt: 1, resultKeys: [], revision: 1, untouched: false });

function renderMenu({ open = true, stored = [] as LibraryEntry[], ...props }: Partial<ComponentProps<typeof ProjectMenuPopover>> & { open?: boolean; stored?: LibraryEntry[] } = {}) {
  const calls: string[] = [];
  const call = (name: string) => vi.fn((...args: unknown[]) => { calls.push([name, ...args.map((arg) => (arg instanceof File ? arg.name : arg)).filter((arg) => typeof arg === "string")].join(" ")); });
  render(
    <>
    <ProjectButton open={open} onToggle={call("toggle")} name={props.name ?? "Lift arm"} storageNeeded={props.storageNeeded ?? false} />
    {open ? <ProjectMenuPopover
      onClose={call("close")}
      name="Lift arm"
      onRename={call("rename")}
      redoLabel={undefined}
      onRedo={call("redo")}
      library={{ list: async () => stored, rename: vi.fn(), remove: vi.fn() }}
      openProjectId="open"
      onNewProject={call("new")}
      onOpenProjectFile={call("file")}
      onOpenStored={call("stored")}
      onSaveToFile={call("save")}
      storagePreference={null}
      storageNeeded={false}
      onOpenStorage={call("storage")}
      themeMode="dark"
      unitSystem="SI"
      onThemeModeChange={call("theme")}
      onUnitSystemChange={call("units")}
      onOpenValidationGallery={call("gallery")}
      onOpenShortcutGuide={call("shortcuts")}
      {...props}
    /> : null}
    </>
  );
  return calls;
}

describe("ProjectMenu", () => {
  test("opens from the project's name in the top bar", () => {
    const calls = renderMenu({ open: false });
    const button = screen.getByRole("button", { name: "Project: Lift arm" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("workspace-project-menu");
    fireEvent.click(button);
    expect(calls).toEqual(["toggle"]);
  });

  test("creates, opens and saves, closing first so the next dialog keeps the focus", () => {
    const calls = renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save to file/ }));
    fireEvent.change(screen.getByLabelText("Open project file"), { target: { files: [new File(["{}"], "wing.json")] } });
    expect(calls).toEqual(["close", "new", "close", "save", "close", "file wing.json"]);
  });

  test("renames the project when its field is left or Enter is pressed, and gives an emptied field its name back", () => {
    const calls = renderMenu();
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Project name" });
    fireEvent.change(field, { target: { value: "Bracket" } });
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: " " } });
    fireEvent.blur(field);
    expect(field.value).toBe("Lift arm");
    fireEvent.change(field, { target: { value: "Hook" } });
    fireEvent.keyDown(field, { key: "s", ctrlKey: true });
    // Not prevented, the key would also press the button that gets the focus back.
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
    expect(calls).toEqual(["rename Bracket", "rename  ", "rename Hook", "rename Hook", "close"]);
  });

  test("Escape drops a typed name", () => {
    const calls = renderMenu();
    const field = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(field, { target: { value: "Hook" } });
    fireEvent.keyDown(field, { key: "Escape" });
    cleanup();
    expect(calls).toEqual(["close"]);
  });

  test("names what it makes again, and offers nothing when there is nothing", () => {
    renderMenu();
    expect(screen.queryByRole("button", { name: /^Redo/ })).toBeNull();
    cleanup();
    const calls = renderMenu({ redoLabel: "Add force" });
    fireEvent.click(screen.getByRole("button", { name: "Redo: Add force" }));
    expect(calls).toEqual(["close", "redo"]);
  });

  test("says what was chosen for storage, and in the bar that a choice is needed", () => {
    renderMenu({ storagePreference: "local" });
    expect(screen.getByRole("button", { name: "Storage Local only" })).toBeTruthy();
    cleanup();
    const calls = renderMenu({ storageNeeded: true });
    expect(screen.getByRole("button", { name: "Project: Lift arm Choose storage" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Storage Not chosen" }));
    expect(calls).toEqual(["storage"]);
  });

  test("offers the five latest other projects", async () => {
    const calls = renderMenu({ stored: ["open", "a", "b", "c", "d", "e", "f"].map(entry) });
    const recent = within(await screen.findByRole("group", { name: "Recent" }));
    expect(recent.getAllByRole("button").map((button) => button.textContent)).toEqual(["Project a", "Project b", "Project c", "Project d", "Project e"]);
    fireEvent.click(recent.getByRole("button", { name: "Project b" }));
    expect(calls).toEqual(["close", "stored b"]);
  });

  test("changes theme and units without closing", () => {
    const calls = renderMenu();
    expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    fireEvent.click(screen.getByRole("radio", { name: "Imperial (in)" }));
    expect(calls).toEqual(["theme light", "units US"]);
  });

  test("links to the guide, feedback, GitHub, Ko-fi and the maker in new tabs", () => {
    renderMenu();
    const links = screen.getAllByRole<HTMLAnchorElement>("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([GUIDE_URL, FEEDBACK_URL, GITHUB_URL, COUNTING_URL, KOFI_URL, BUILDER_URL]);
    expect(screen.getByRole("link", { name: "Built by Esau Engineering" })).toBeTruthy();
    // For browsers that reopen a project and never show the start page.
    expect(screen.getByRole("link", { name: "App opens are counted" })).toBeTruthy();
    expect(FEEDBACK_URL).toBe("https://form.esauengineering.com/opencae-feedback");
    expect([KOFI_URL, GITHUB_URL]).toEqual(["https://ko-fi.com/esau", "https://github.com/esaueng/OpenFEA"]);
    for (const link of links) expect([link.target, link.rel]).toEqual(["_blank", "noreferrer"]);
  });

  test("opens the validation gallery and the keyboard guide in its place", () => {
    const calls = renderMenu();
    const tools = within(screen.getByRole("group", { name: "Tools" }));
    fireEvent.click(tools.getByRole("button", { name: "Compare the solver with known answers" }));
    fireEvent.click(tools.getByRole("button", { name: "Keyboard shortcuts" }));
    // One panel is open at a time, so opening these replaces the menu.
    expect(calls).toEqual(["gallery", "shortcuts"]);
  });
});

describe("the STEP reader", () => {
  test("is OpenCASCADE until Remus is chosen, and changes with the next page", () => {
    window.localStorage.clear();
    renderMenu();
    const readers = within(screen.getByRole("radiogroup", { name: "Read STEP files with" }));
    expect(readers.getByRole("radio", { checked: true }).textContent).toBe("OpenCASCADE");
    fireEvent.click(readers.getByRole("radio", { name: "Remus (trial)" }));
    expect(readers.getByRole("radio", { checked: true }).textContent).toBe("Remus (trial)");
    expect(window.localStorage.getItem("opencae.step.reader")).toBe("remus");
    expect(screen.getByText("Reload the page to change it.")).toBeTruthy();
    fireEvent.click(readers.getByRole("radio", { name: "OpenCASCADE" }));
    expect(window.localStorage.getItem("opencae.step.reader")).toBeNull();
    expect(screen.queryByText("Reload the page to change it.")).toBeNull();
  });

  test("does not promise a STEP reader the browser will forget", () => {
    renderMenu();
    const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const readers = within(screen.getByRole("radiogroup", { name: "Read STEP files with" }));
    fireEvent.click(readers.getByRole("radio", { name: "Remus (trial)" }));
    blocked.mockRestore();
    expect(readers.getByRole("radio", { checked: true }).textContent).toBe("OpenCASCADE");
    expect(screen.getByText("This browser does not let the app store the choice.")).toBeTruthy();
  });
});
