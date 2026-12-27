// Keep existing storage identifiers so the OpenFEA rename preserves saved data and preferences.
export const AUTOSAVE_STORAGE_KEY = "opencae.workspace.autosave.v1";
export const AUTOSAVE_UI_STORAGE_KEY = "opencae.workspace.ui.autosave.v1";
const POINTER_STORAGE_KEY = "openfea.workspace.open-project.v1";

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface EditableStorage extends StorageLike {
  removeItem: (key: string) => void;
}

/**
 * Which project of the library is open. Projects live in IndexedDB, which can
 * only be read asynchronously; this small record lets the first paint choose
 * between the start screen and restoring, in the right theme.
 */
export interface WorkspacePointer {
  projectId: string | null;
  themeMode: "dark" | "light";
}

export function getBrowserStorage(): StorageLike | null {
  return getEditableStorage();
}

export function getEditableStorage(): EditableStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** A tab's own storage, so reloading one of two tabs reopens that tab's project. */
function getTabStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function readWorkspacePointer(storage = getBrowserStorage(), tabStorage = getTabStorage()): WorkspacePointer | null {
  return parsePointer(readStorageItem(tabStorage, POINTER_STORAGE_KEY)) ?? parsePointer(readStorageItem(storage, POINTER_STORAGE_KEY));
}

export function writeWorkspacePointer(pointer: WorkspacePointer, storage = getBrowserStorage(), tabStorage = getTabStorage()): void {
  for (const target of [tabStorage, storage]) {
    try {
      target?.setItem(POINTER_STORAGE_KEY, JSON.stringify({ version: 1, ...pointer }));
    } catch {
      // The project itself is saved elsewhere; it is still listed on the start page.
    }
  }
}

/** The theme chosen on the start page, for the workspace that opens from it. */
export function rememberThemeMode(themeMode: WorkspacePointer["themeMode"]): void {
  writeWorkspacePointer({ projectId: readWorkspacePointer()?.projectId ?? null, themeMode });
}

/** What the library calls the project that an earlier version autosaved at this time. */
export function autosavedProjectId(savedAt: string): string {
  return `autosave-${savedAt}`;
}

/** Removes the autosave of an earlier version when it is this project. */
export function removeAutosaveOf(projectId: string, storage: EditableStorage): void {
  const autosave = JSON.parse(readStorageItem(storage, AUTOSAVE_STORAGE_KEY) ?? "null") as { savedAt?: unknown } | null;
  if (autosavedProjectId(String(autosave?.savedAt)) !== projectId) return;
  storage.removeItem(AUTOSAVE_STORAGE_KEY);
  storage.removeItem(AUTOSAVE_UI_STORAGE_KEY);
}

function parsePointer(payload: string | null): WorkspacePointer | null {
  if (!payload) return null;
  try {
    const value = JSON.parse(payload) as { version?: unknown; projectId?: unknown; themeMode?: unknown } | null;
    if (value?.version !== 1) return null;
    return { projectId: typeof value.projectId === "string" ? value.projectId : null, themeMode: value.themeMode === "dark" ? "dark" : "light" };
  } catch {
    return null;
  }
}

export function readStorageItem(storage: StorageLike | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** Whether there is a project to reopen: one in the library, or one an earlier version autosaved. */
export function hasAutosavedWorkspace(storage = getBrowserStorage()): boolean {
  return Boolean(readStorageItem(storage, AUTOSAVE_STORAGE_KEY)) || Boolean(readWorkspacePointer(storage)?.projectId);
}

/**
 * Read only the pointer, or the lightweight UI autosave of an earlier version,
 * on the boot path.
 *
 * The restore shell renders before the lazy workspace chunk, so waiting for
 * WorkspaceApp to parse the full project would paint the default light theme
 * first. public/startup-theme.js reads the same for the page before the app. Keep this synchronous and narrowly scoped so the first paint matches
 * the saved workspace without parsing a potentially multi-megabyte autosave.
 */
export function readAutosavedThemeMode(storage = getBrowserStorage()): "dark" | "light" {
  const pointer = readWorkspacePointer(storage);
  if (pointer && !readStorageItem(storage, AUTOSAVE_STORAGE_KEY)) return pointer.themeMode;
  const payload = readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY);
  if (!payload) return "light";
  try {
    const snapshot = JSON.parse(payload) as unknown;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return "light";
    const record = snapshot as Record<string, unknown>;
    if (record.version !== 1 || typeof record.savedAt !== "string") return "light";
    const ui = record.ui;
    if (!ui || typeof ui !== "object" || Array.isArray(ui)) return "light";
    return (ui as Record<string, unknown>).themeMode === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
