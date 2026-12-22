// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryEntry } from "../lib/projectLibrary";
import { GITHUB_URL, KOFI_URL } from "./KofiLink";
import { PHONE_TOPBAR_QUERY, ProjectMenu } from "./ProjectMenu";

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

  test("links to Ko-fi and GitHub in new tabs", () => {
    renderMenu();
    const links = screen.getAllByRole<HTMLAnchorElement>("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([KOFI_URL, GITHUB_URL]);
    expect([KOFI_URL, GITHUB_URL]).toEqual(["https://ko-fi.com/esau", "https://github.com/esaueng/OpenFEA"]);
    for (const link of links) expect([link.target, link.rel]).toEqual(["_blank", "noreferrer"]);
  });
});

describe("ProjectMenu at phone width", () => {
  const css = readFileSync(resolve(__dirname, "../styles/app.css"), "utf8");
  const atWidth = (matches: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query === PHONE_TOPBAR_QUERY, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));

  test("lists the tools the top bar drops there, and only there", () => {
    atWidth(false);
    renderMenu();
    expect(screen.queryByRole("group", { name: "Tools" })).toBeNull();
    cleanup();
    atWidth(true);
    const calls = renderMenu();
    const tools = within(screen.getByRole("group", { name: "Tools" }));
    fireEvent.click(tools.getByRole("button", { name: "Validation gallery" }));
    fireEvent.click(tools.getByRole("button", { name: "Keyboard shortcuts" }));
    // One panel is open at a time, so opening these replaces the menu.
    expect(calls).toEqual(["gallery", "shortcuts"]);
  });

  test("uses the width at which the top bar drops those buttons", () => {
    expect(PHONE_TOPBAR_QUERY).toBe("(max-width: 640px)");
    // The phone rule hides the buttons but not the guide's popover, which the menu opens.
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    expect(phone).toContain(".topbar-tools > :not(.history-tools, .shortcut-popover, .shortcut-popover-backdrop) {\n    display: none;");
    // The popovers pin to the viewport: their anchors no longer reach the bar's right edge.
    expect(phone).toMatch(/\.topbar-tools > \.shortcut-popover,\s*\.project-menu-popover,\s*\.study-menu \{\s*position: fixed;/);
    // The sticky top bar sits above the sticky step strip, so the strip cannot cover them.
    expect(css).toMatch(/@media \(max-width: 980px\) \{[\s\S]*?\n  \.topbar \{\s*top: 0;\s*z-index: var\(--z-sticky-topbar\);/);
  });
});
