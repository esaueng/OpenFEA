import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { normalizeRecentProjectEntry, recentProjectFiles, requestRecentProjectFile, type RecentProjectEntry, type RecentProjectFileHandle } from "./recentProjects";

function handle(name: string): RecentProjectFileHandle {
  return {
    name,
    getFile: vi.fn(async () => new File(["{}"], name)),
    queryPermission: vi.fn(async (): Promise<PermissionState> => "granted"),
    requestPermission: vi.fn(async (): Promise<PermissionState> => "granted")
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("files opened before projects were stored in the browser", () => {
  test("bounds names loaded from persistent recent-project storage", () => {
    const entry = normalizeRecentProjectEntry({ id: "id", filename: "f".repeat(400), projectName: "p".repeat(10_000), lastOpenedAt: 1, handle: handle("x") });
    expect(entry?.filename).toHaveLength(255);
    expect(entry?.projectName).toHaveLength(128);
  });

  test("an entry whose file cannot be read any more is not listed", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const files = recentProjectFiles();
    expect(await files.list()).toEqual([]);
    const db = await new Promise<IDBDatabase>((resolve) => { const request = indexedDB.open("opencae-recent-projects", 1); request.onsuccess = () => resolve(request.result); });
    const transaction = db.transaction("projects", "readwrite");
    transaction.objectStore("projects").put({ id: "broken", filename: "a.json", projectName: "A", lastOpenedAt: 1, handle: { name: "a.json" } });
    await new Promise((resolve) => { transaction.oncomplete = resolve; });
    expect(await files.list()).toEqual([]);
    await files.remove("broken");
    const left = await new Promise((resolve) => { const request = db.transaction("projects").objectStore("projects").count(); request.onsuccess = () => resolve(request.result); });
    expect(left).toBe(0);
    db.close();
  });

  test("a browser without storage has none", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await recentProjectFiles().list()).toEqual([]);
  });

  test("requests read permission only when opening and reports denial or stale handles", async () => {
    const deniedHandle = handle("denied.json");
    deniedHandle.queryPermission = vi.fn(async (): Promise<PermissionState> => "prompt");
    deniedHandle.requestPermission = vi.fn(async (): Promise<PermissionState> => "denied");
    const denied: RecentProjectEntry = { id: "denied", filename: deniedHandle.name, projectName: "Denied", lastOpenedAt: 1, handle: deniedHandle };
    await expect(requestRecentProjectFile(denied)).rejects.toThrow("permission was denied");
    expect(deniedHandle.getFile).not.toHaveBeenCalled();

    const staleHandle = handle("missing.json");
    staleHandle.getFile = vi.fn().mockRejectedValue(Object.assign(new Error("gone"), { name: "NotFoundError" }));
    const stale: RecentProjectEntry = { id: "stale", filename: staleHandle.name, projectName: "Missing", lastOpenedAt: 1, handle: staleHandle };
    await expect(requestRecentProjectFile(stale)).rejects.toThrow("missing or was moved");
  });
});
