import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, readAutosavedThemeMode, writeWorkspacePointer, type StorageLike } from "../autosaveStorage";

const source = readFileSync(new URL("../../public/startup-theme.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../theme/tokens.css", import.meta.url), "utf8");

function storageOf(entries: Record<string, string> = {}): StorageLike {
  const kept = new Map(Object.entries(entries));
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); } };
}

function pointer(themeMode: "dark" | "light"): Record<string, string> {
  const entries: Record<string, string> = {};
  writeWorkspacePointer({ projectId: null, themeMode }, { getItem: () => null, setItem: (key, value) => { entries[key] = value; } }, null);
  return entries;
}

const snapshot = (themeMode: string) => ({ [AUTOSAVE_UI_STORAGE_KEY]: JSON.stringify({ version: 1, savedAt: "2026-07-27T22:00:00.000Z", ui: { themeMode } }) });

function themeAtStart(window: object): string | undefined {
  const dataset: { theme?: string } = {};
  runInNewContext(source, { window, document: { documentElement: { dataset } } });
  return dataset.theme;
}

describe("the theme before the app starts", () => {
  test("is set ahead of the entry script", () => {
    const script = html.indexOf('<script src="/startup-theme.js"></script>');
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(html.indexOf('<script type="module"'));
  });

  test.each([
    ["nothing stored", {}, "light"],
    ["a dark choice", pointer("dark"), "dark"],
    ["a light choice", pointer("light"), "light"],
    ["an unreadable choice", { ...pointer("dark"), "openfea.workspace.open-project.v1": "{" }, "light"],
    ["the dark project of an earlier version", snapshot("dark"), "dark"],
    ["that project beside a newer choice", { ...pointer("light"), ...snapshot("dark"), [AUTOSAVE_STORAGE_KEY]: "{}" }, "dark"],
    ["a snapshot without its time, which the app does not take", { [AUTOSAVE_UI_STORAGE_KEY]: JSON.stringify({ version: 1, ui: { themeMode: "dark" } }) }, "light"],
    ["an unknown theme", snapshot("solarized"), "light"]
  ])("with %s it is the one the app reads", (_label, entries: Record<string, string>, expected) => {
    expect(themeAtStart({ localStorage: storageOf(entries), sessionStorage: storageOf() })).toBe(expected);
    expect(readAutosavedThemeMode(storageOf(entries))).toBe(expected);
  });

  test("is light where the browser refuses its storage", () => {
    expect(themeAtStart({ get localStorage() { throw new Error("denied"); }, get sessionStorage() { throw new Error("denied"); } })).toBe("light");
  });

  test("has the ground of that theme", () => {
    const ground = tokens.match(/^\.theme-light \{[^}]*--color-bg:\s*(#[0-9a-f]{6});/m)?.[1];
    expect(ground).toBeDefined();
    expect(tokens.match(/:root\[data-theme="light"\] body \{[^}]*background:\s*(#[0-9a-f]{6});/)?.[1]).toBe(ground);
  });
});
