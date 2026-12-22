import { describe, expect, test, vi } from "vitest";
import type { CloudBackupPreference } from "../cloudBackup";
import { resultSessionReducer } from "./resultSession";
import { createStorageRecovery } from "./storageRecovery";
import { activeStudyOf, logOf, runtimeFor, sampleWorkspace, settled, staticResults } from "./testSupport";
import { patchSlice } from "./workspaceState";

async function workspace(preference: CloudBackupPreference | null = null) {
  const runtime = runtimeFor(await sampleWorkspace());
  const studyId = activeStudyOf(runtime).id;
  runtime.store.update((state) => ({
    ...patchSlice(state, "storage", { preference }),
    results: resultSessionReducer({}, { type: "completed", studyId, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: "a", currentSignature: "a", elapsedMs: null })
  }));
  const services = {
    requestPersistentStorage: vi.fn(async () => false),
    saveBackup: vi.fn(async (_snapshot: unknown, _runId: string) => ({ expiresAt: "2026-02-01T00:00:00.000Z" })),
    rememberPreference: vi.fn(() => true)
  };
  return { ...runtime, services, recovery: createStorageRecovery(runtime, services as never) };
}

describe("a project that outgrows this browser", () => {
  test("never leaves it before the user chose that", async () => {
    const { store, recovery, services } = await workspace();
    await recovery.offer();
    expect(services.saveBackup).not.toHaveBeenCalled();
    expect(store.getState().storage.recoveryNeeded).toBe(true);
    recovery.choose("local");
    await settled();
    expect(services.saveBackup).not.toHaveBeenCalled();
  });

  test("is backed up once the user chose the encrypted copy", async () => {
    const { store, recovery, services } = await workspace();
    await recovery.offer();
    recovery.choose("cloud");
    await settled();
    expect(services.saveBackup).toHaveBeenCalledOnce();
    expect(services.saveBackup.mock.calls[0]?.[1]).toBe("run-1");
    expect(services.saveBackup.mock.calls[0]?.[0]).toMatchObject({ projectFile: { results: { completedRunId: "run-1" } } });
    expect(store.getState().storage).toMatchObject({ preference: "cloud", backupBusy: false });
  });

  test("is backed up at once when that was chosen before, and only offered once", async () => {
    const { recovery, services } = await workspace("cloud");
    await recovery.offer();
    await recovery.offer();
    expect(services.requestPersistentStorage).toHaveBeenCalledOnce();
    expect(services.saveBackup).toHaveBeenCalledOnce();
  });

  test("a choice made ahead of time uploads nothing yet", async () => {
    const { store, recovery, services } = await workspace();
    store.update((state) => ({ ...state, popover: "storage" }));
    recovery.choose("cloud");
    await settled();
    expect(services.saveBackup).not.toHaveBeenCalled();
    expect(store.getState().popover).toBeNull();
  });

  test("a failed backup says what to do instead", async () => {
    const { store, recovery, services } = await workspace("cloud");
    services.saveBackup.mockRejectedValue(new Error("The daily limit is reached."));
    await recovery.offer();
    expect(logOf({ store })[0]).toBe("The daily limit is reached. Save the project to a file to keep a complete copy.");
  });
});
