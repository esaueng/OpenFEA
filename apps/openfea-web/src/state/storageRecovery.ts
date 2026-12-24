import { hasAnalyticsConsent, setAnalyticsEnabled } from "../analytics";
import { buildAutosavedWorkspace } from "../appPersistence";
import { requestPersistentBrowserStorage, saveEncryptedCloudBackup, writeCloudBackupPreference, type CloudBackupPreference } from "../cloudBackup";
import { projectFileResults, type LocalResultBundle } from "../projectFile";
import { workspaceUiSnapshot } from "./projectRecord";
import { resultBundleForSession } from "./resultSession";
import { errorMessage, say, type WorkspaceRuntime } from "./runtime";
import { patchSlice, sessionOf, type WorkspaceState } from "./workspaceState";

export interface RecoveryServices {
  requestPersistentStorage: typeof requestPersistentBrowserStorage;
  saveBackup: typeof saveEncryptedCloudBackup;
  rememberPreference: (preference: CloudBackupPreference) => boolean;
}

export const defaultRecoveryServices: RecoveryServices = {
  requestPersistentStorage: requestPersistentBrowserStorage,
  saveBackup: saveEncryptedCloudBackup,
  rememberPreference: (preference) => writeCloudBackupPreference(preference)
};

/** What happens when a project no longer fits in this browser: nothing leaves it unless the user chose that. */
export function createStorageRecovery(runtime: WorkspaceRuntime, services: RecoveryServices = defaultRecoveryServices) {
  const { store } = runtime;
  let offered = false;

  async function saveBackup(): Promise<void> {
    const state = store.getState();
    const runId = sessionOf(state)?.runId;
    const snapshot = workspaceBackup(state);
    if (!snapshot || !runId) {
      say(runtime, "Cloud backup could not start because this study has no completed results.");
      return;
    }
    store.update((current) => patchSlice(current, "storage", { backupBusy: true }));
    try {
      const backup = await services.saveBackup(snapshot, runId);
      say(runtime, `Encrypted cloud recovery backup saved until ${new Date(backup.expiresAt).toLocaleDateString()}.`);
    } catch (error) {
      say(runtime, `${errorMessage(error, "Cloud backup failed.")} Save the project to a file to keep a complete copy.`);
    } finally {
      store.update((current) => patchSlice(current, "storage", { backupBusy: false }));
    }
  }

  return {
    async offer(): Promise<void> {
      if (offered) return;
      offered = true;
      store.update((state) => patchSlice(state, "storage", { recoveryNeeded: true }));
      try {
        if (await services.requestPersistentStorage()) say(runtime, "Persistent browser storage enabled to reduce automatic eviction.");
      } catch {
        // Persistent storage is a request; the choice below still applies.
      }
      switch (store.getState().storage.preference) {
        case "cloud": return saveBackup();
        case "local": return say(runtime, "Cloud backup is off. Save the project to a file to keep a complete copy.");
        case null: return say(runtime, "This project is larger than this browser can keep. Open Storage in the project menu to choose how to protect it, or save it to a file.");
      }
    },

    choose(preference: CloudBackupPreference): void {
      const { recoveryNeeded } = store.getState().storage;
      store.update((state) => ({ ...patchSlice(state, "storage", { preference }), popover: null }));
      const remembered = services.rememberPreference(preference);
      if (preference === "local") say(runtime, "Project recovery will stay local. Save the project to a file to keep a complete copy.");
      else if (recoveryNeeded) void saveBackup();
      else say(runtime, "Encrypted recovery preference saved. OpenFEA will use it if this project outgrows this browser's storage.");
      if (!remembered) say(runtime, "This storage choice could not be remembered after the browser closes.");
    },

    /** Returns whether analytics are on now. */
    setAnalytics(enabled: boolean): boolean {
      if (!setAnalyticsEnabled(enabled)) say(runtime, "Could not save the analytics choice. Analytics are off in this page; clear this site’s stored data if withdrawal cannot be saved.");
      return hasAnalyticsConsent();
    }
  };
}

export type StorageRecovery = ReturnType<typeof createStorageRecovery>;

function workspaceBackup(state: WorkspaceState) {
  const { project, displayModel, activeStudyId } = state.document;
  if (!project || !displayModel) return null;
  const bundles: Record<string, LocalResultBundle | undefined> = Object.fromEntries(Object.entries(state.results).map(([studyId, session]) => [studyId, resultBundleForSession(session)]));
  return buildAutosavedWorkspace({ project, displayModel, activeStudyId: activeStudyId ?? undefined, ...projectFileResults(project, bundles), ui: workspaceUiSnapshot(state) });
}
