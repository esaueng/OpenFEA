/**
 * Files opened before this browser stored projects itself (lib/projectLibrary.ts).
 * Nothing is added to this list any more; opening an entry stores its project
 * and removes the entry.
 */

// Keep existing storage identifiers so the OpenFEA rename preserves saved data and preferences.
const DB_NAME = "opencae-recent-projects";
const DB_VERSION = 1;
const STORE_NAME = "projects";
const MAX_RECENT_PROJECTS = 8;
const MAX_RECENT_PROJECT_NAME_LENGTH = 128;
const MAX_RECENT_FILENAME_LENGTH = 255;

export interface RecentProjectFileHandle {
  kind?: "file";
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>;
  requestPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>;
}

export interface RecentProjectEntry {
  id: string;
  filename: string;
  projectName: string;
  lastOpenedAt: number;
  handle: RecentProjectFileHandle;
}

export interface RecentProjectFiles {
  /** Most recently opened first. */
  list: () => Promise<RecentProjectEntry[]>;
  remove: (id: string) => Promise<void>;
}

export function recentProjectFiles(): RecentProjectFiles {
  return {
    async list() {
      if (typeof indexedDB === "undefined") return [];
      const entries = await withStore("readonly", (store) => store.getAll() as IDBRequest<RecentProjectEntry[]>);
      return entries
        .map(normalizeRecentProjectEntry)
        .filter((entry): entry is RecentProjectEntry => entry !== null)
        .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt || left.filename.localeCompare(right.filename))
        .slice(0, MAX_RECENT_PROJECTS);
    },
    async remove(id) {
      await withStore("readwrite", (store) => store.delete(id));
    }
  };
}

export async function requestRecentProjectFile(entry: RecentProjectEntry): Promise<File> {
  const descriptor = { mode: "read" } as const;
  const permission = entry.handle.queryPermission ? await entry.handle.queryPermission(descriptor) : "prompt";
  const resolvedPermission = permission === "granted"
    ? permission
    : entry.handle.requestPermission
      ? await entry.handle.requestPermission(descriptor)
      : "denied";
  if (resolvedPermission !== "granted") throw new Error(`Read permission was denied for ${entry.filename}.`);
  try {
    return await entry.handle.getFile();
  } catch (error) {
    if (error instanceof Error && error.name === "NotFoundError") throw new Error(`${entry.filename} is missing or was moved.`);
    throw new Error(`Could not open ${entry.filename}.`);
  }
}

export function normalizeRecentProjectEntry(entry: RecentProjectEntry): RecentProjectEntry | null {
  if (!entry || typeof entry.id !== "string" || !entry.handle || typeof entry.handle.getFile !== "function") return null;
  return {
    ...entry,
    id: entry.id.slice(0, 128),
    filename: boundedRecentText(entry.filename, MAX_RECENT_FILENAME_LENGTH, "project.openfea"),
    projectName: boundedRecentText(entry.projectName, MAX_RECENT_PROJECT_NAME_LENGTH, "Untitled project"),
    lastOpenedAt: Number.isFinite(entry.lastOpenedAt) ? entry.lastOpenedAt : 0
  };
}

function boundedRecentText(value: unknown, maxLength: number, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : fallback;
}

async function withStore<Result>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<Result>): Promise<Result> {
  const db = await openRecentProjectsDb();
  try {
    return await new Promise<Result>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const request = work(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error("Recent files could not be read."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Recent files could not be read."));
    });
  } finally {
    db.close();
  }
}

function openRecentProjectsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Recent files could not be read."));
    request.onblocked = () => reject(new Error("Recent files are in use by another tab."));
  });
}
