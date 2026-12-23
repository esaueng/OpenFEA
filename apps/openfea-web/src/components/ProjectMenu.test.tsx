// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import { BUILDER_URL, FEEDBACK_URL, GITHUB_URL, GUIDE_URL } from "../links";
import { KOFI_URL } from "./KofiLink";
import { ProjectMenu } from "./ProjectMenu";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const entry = (id: string): LibraryEntry => ({ id, name: `Project ${id}`, studyCount: 1, savedAt: 1, lastOpenedAt: 1, resultKeys: [], revision: 1, untouched: false });

function renderMenu({ open = true, stored = [] as LibraryEntry[] } = {}) {
  const calls: string[] = [];
  const call = (name: string) => vi.fn((...args: unknown[]) => { calls.push([name, ...args.map((arg) => (arg instanceof File ? arg.name : arg)).filter((arg) => typeof arg === "string")].join(" ")); });
  render(
    <ProjectMenu
      open={open}
      onToggle={call("toggle")}
      onClose={call("close")}
      library={{ list: async () => stored, rename: vi.fn(), remove: vi.fn() }}
      openProjectId="open"
      onNewProject={call("new")}
      onOpenProjectFile={call("file")}
      onOpenStored={call("stored")}
      onSaveToFile={call("save")}
      themeMode="dark"
      unitSystem="SI"
      onThemeModeChange={call("theme")}
      onUnitSystemChange={call("units")}
      onOpenValidationGallery={call("gallery")}
      onOpenShortcutGuide={call("shortcuts")}
    />
  );
  return calls;
}

describe("ProjectMenu", () => {
  test("is one click away in the top bar", () => {
    const calls = renderMenu({ open: false });
    const button = screen.getByRole("button", { name: "Project" });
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
    expect(links.map((link) => link.getAttribute("href"))).toEqual([GUIDE_URL, FEEDBACK_URL, GITHUB_URL, KOFI_URL, BUILDER_URL]);
    expect(screen.getByRole("link", { name: "Built by Esau Engineering" })).toBeTruthy();
    expect(FEEDBACK_URL).toBe("https://form.esauengineering.com/opencae-feedback");
    expect([KOFI_URL, GITHUB_URL]).toEqual(["https://ko-fi.com/esau", "https://github.com/esaueng/OpenFEA"]);
    for (const link of links) expect([link.target, link.rel]).toEqual(["_blank", "noreferrer"]);
  });

  test("opens the validation gallery and the keyboard guide in its place", () => {
    const calls = renderMenu();
    const tools = within(screen.getByRole("group", { name: "Tools" }));
    fireEvent.click(tools.getByRole("button", { name: "Validation gallery" }));
    fireEvent.click(tools.getByRole("button", { name: "Keyboard shortcuts" }));
    // One panel is open at a time, so opening these replaces the menu.
    expect(calls).toEqual(["gallery", "shortcuts"]);
  });

  test("pins to the viewport on a phone, where its button no longer reaches the bar's edge", () => {
    const css = readFileSync(resolve(__dirname, "../styles/app.css"), "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    expect(phone).toMatch(/\.project-menu-popover \{\s*position: fixed;/);
  });
});
