import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { createUpdateReload } from "./updateReload";

function openPage() {
  const reload = vi.fn();
  const page = Object.assign(new EventTarget(), { location: { reload } });
  return { page, reload, reloadForUpdate: createUpdateReload(page as unknown as Window) };
}

test("moves an open page to the new version", () => {
  const { reload, reloadForUpdate } = openPage();
  reloadForUpdate();
  expect(reload).toHaveBeenCalledOnce();
});

test("does not replace a navigation that is under way", () => {
  const { page, reload, reloadForUpdate } = openPage();
  page.dispatchEvent(new Event("beforeunload"));
  reloadForUpdate();
  expect(reload).not.toHaveBeenCalled();
});

test("reloads a page that the browser brought back", () => {
  const { page, reload, reloadForUpdate } = openPage();
  page.dispatchEvent(new Event("beforeunload"));
  page.dispatchEvent(new Event("pageshow"));
  reloadForUpdate();
  expect(reload).toHaveBeenCalledOnce();
});

test("replaces the reload of the registration helper", () => {
  const source = readFileSync(new URL("./registerOfflineCaching.ts", import.meta.url), "utf8");
  expect(source).toContain("onNeedReload: reloadForUpdate");
});
