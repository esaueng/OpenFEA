// Keep existing storage identifiers so the OpenFEA rename preserves saved data and preferences.
/**
 * Minimal IndexedDB persistence for completed local solve result bundles,
 * keyed by runId, so getResults can restore them after a page reload.
 *
 * Failure policy (honest results): callers must surface persistence failures —
 * save errors become a visible warning diagnostic on the result summary, and
 * load errors reject with a clear message instead of pretending the run never
 * existed.
 */

import { packNumericArrays, unpackNumericArrays } from "./numericPacking";
import { withoutVolume, type VolumeHolder } from "../resultVolume";
import { createProjectLibrary } from "./projectLibrary";
import { withPictureRoom } from "./runCopyStore";

const DB_NAME = "opencae-local-results";
const DB_VERSION = 2;
const STORE_NAME = "results";
const VARIANT_STORE_NAME = "variants";
/** Runs kept although no saved project shows them (consistent with RUN_BOOKKEEPING_LIMIT). */
const MAX_UNREFERENCED_RESULTS = 4;
/** How long results wait for the project they were stored for. Saving it takes seconds, unless the browser refuses. */
export const UNLISTED_RESULTS_KEPT_MS = 24 * 60 * 60 * 1000;

type StoredLocalRunResults = {
  runId: string;
  savedAt: number;
  /** Stored for a project that the library lists only later. */
  unlisted?: boolean;
  results: unknown;
};

type StoredLocalRunVariant = {
  key: string;
  runId: string;
  variantId: string;
  savedAt: number;
  result: unknown;
};

export function isLocalResultsStoreAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

/** Without room for everything, pictures of earlier runs go first, then the values inside the part: a new run brings them back. */
async function withoutVolumeOnFailure(content: object, save: (content: object) => Promise<void>): Promise<void> {
  try {
    await withPictureRoom(() => save(content));
  } catch (error) {
    if (!("volumeMesh" in content || "volumeStates" in content)) throw error;
    await withPictureRoom(() => save(withoutVolume(content as VolumeHolder)));
  }
}

export function saveLocalRunResults(runId: string, results: object): Promise<void> {
  return withoutVolumeOnFailure(results, (content) => putRunResults(runId, content));
}

/** For a project that may not be saved yet. No tab makes room by removing them meanwhile. */
export function saveUnlistedRunResults(runId: string, results: object): Promise<void> {
  return withoutVolumeOnFailure(results, (content) => putRunResults(runId, content, { unlisted: true }));
}

async function putRunResults(runId: string, results: object, mark: Pick<StoredLocalRunResults, "unlisted"> = {}): Promise<void> {
  const packed = packNumericArrays(results);
  const db = await openResultsDb();
  try {
    await runTransaction(db, "readwrite", (store) => {
      store.put({ runId, savedAt: Date.now(), ...mark, results: packed } satisfies StoredLocalRunResults);
    });
    await pruneOldEntries(db);
  } finally {
    db.close();
  }
}

export async function loadLocalRunResults<T>(runId: string): Promise<T | null> {
  const db = await openResultsDb();
  try {
    const entry = await storeResult(db, (store) => store.get(runId) as IDBRequest<StoredLocalRunResults | undefined>);
    return entry ? unpackNumericArrays(entry.results) as T : null;
  } finally {
    db.close();
  }
}

export function saveLocalRunVariantResult(runId: string, variantId: string, result: object): Promise<void> {
  return withoutVolumeOnFailure(result, (content) => putRunVariantResult(runId, variantId, content));
}

async function putRunVariantResult(runId: string, variantId: string, result: object): Promise<void> {
  const packed = packNumericArrays(result);
  const db = await openResultsDb();
  try {
    await runStoreTransaction(db, VARIANT_STORE_NAME, "readwrite", (store) => {
      store.put({ key: `${runId}\u0000${variantId}`, runId, variantId, savedAt: Date.now(), result: packed } satisfies StoredLocalRunVariant);
    });
  } finally {
    db.close();
  }
}

export async function loadLocalRunVariantResult<T>(runId: string, variantId: string): Promise<T | null> {
  const db = await openResultsDb();
  try {
    const entry = await new Promise<StoredLocalRunVariant | undefined>((resolve, reject) => {
      const transaction = db.transaction(VARIANT_STORE_NAME, "readonly");
      const request = transaction.objectStore(VARIANT_STORE_NAME).get(`${runId}\u0000${variantId}`);
      request.onsuccess = () => resolve(request.result as StoredLocalRunVariant | undefined);
      request.onerror = () => reject(requestError(request.error, "read"));
    });
    return entry ? unpackNumericArrays(entry.result) as T : null;
  } finally {
    db.close();
  }
}

export async function deleteLocalRunVariantResults(runId: string): Promise<void> {
  const db = await openResultsDb();
  try {
    await runStoreTransaction(db, VARIANT_STORE_NAME, "readwrite", (store) => {
      const request = store.index("runId").getAll(IDBKeyRange.only(runId));
      request.onsuccess = () => {
        for (const entry of (request.result ?? []) as StoredLocalRunVariant[]) store.delete(entry.key);
      };
    });
  } finally {
    db.close();
  }
}

/** Removes stored runs and their load cases, once no saved project shows them. */
export async function deleteLocalRunResults(runIds: readonly string[]): Promise<void> {
  if (!runIds.length) return;
  const db = await openResultsDb();
  try {
    await deleteRuns(db, runIds.map((runId) => ({ runId })));
  } finally {
    db.close();
  }
}

/**
 * Old runs go once no project in the library shows them. When the library
 * cannot be read nothing is removed: a full disk is a visible error, a deleted
 * result is not.
 */
async function pruneOldEntries(db: IDBDatabase): Promise<void> {
  const runIds = await storeResult(db, (store) => store.getAllKeys());
  if (runIds.length <= MAX_UNREFERENCED_RESULTS) return;
  let referenced: Set<string>;
  try {
    referenced = new Set((await createProjectLibrary().list()).flatMap((entry) => entry.resultKeys));
  } catch {
    return;
  }
  const unreferenced = runIds.map(String).filter((runId) => !referenced.has(runId));
  if (unreferenced.length <= MAX_UNREFERENCED_RESULTS) return;
  const ages: Array<{ runId: string; savedAt: number }> = [];
  // One at a time: each stored run can hold hundreds of megabytes of fields.
  for (const runId of unreferenced) {
    const entry = await storeResult(db, (store) => store.get(runId) as IDBRequest<StoredLocalRunResults | undefined>);
    if (entry && !isAwaitingProject(entry)) ages.push({ runId, savedAt: entry.savedAt });
  }
  const stale = ages.sort((left, right) => right.savedAt - left.savedAt).slice(MAX_UNREFERENCED_RESULTS);
  for (const run of stale) await deleteRuns(db, [run]);
}

function isAwaitingProject({ unlisted, savedAt }: StoredLocalRunResults): boolean {
  // Either way, so a clock that was set back does not keep them for good.
  return Boolean(unlisted) && Math.abs(Date.now() - savedAt) < UNLISTED_RESULTS_KEPT_MS;
}

function storeResult<Result>(db: IDBDatabase, read: (store: IDBObjectStore) => IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    const request = read(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(requestError(request.error, "read"));
  });
}

/** With `savedAt`, a run is left alone when another tab has stored it again since. */
function deleteRuns(db: IDBDatabase, runs: ReadonlyArray<{ runId: string; savedAt?: number }>): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME, VARIANT_STORE_NAME], "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(requestError(transaction.error, "write"));
    transaction.onabort = () => reject(requestError(transaction.error, "write"));
    const results = transaction.objectStore(STORE_NAME);
    const variants = transaction.objectStore(VARIANT_STORE_NAME);
    const remove = (runId: string) => {
      results.delete(runId);
      const keys = variants.index("runId").getAllKeys(IDBKeyRange.only(runId));
      keys.onsuccess = () => {
        for (const key of keys.result) variants.delete(key);
      };
    };
    for (const { runId, savedAt } of runs) {
      if (savedAt === undefined) {
        remove(runId);
        continue;
      }
      const current = results.get(runId) as IDBRequest<StoredLocalRunResults | undefined>;
      current.onsuccess = () => {
        if (current.result?.savedAt === savedAt) remove(runId);
      };
    }
  });
}

function openResultsDb(): Promise<IDBDatabase> {
  if (!isLocalResultsStoreAvailable()) {
    return Promise.reject(new Error("Browser storage (IndexedDB) is not available; local results cannot be persisted across reloads."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "runId" });
      }
      if (!db.objectStoreNames.contains(VARIANT_STORE_NAME)) {
        const store = db.createObjectStore(VARIANT_STORE_NAME, { keyPath: "key" });
        store.createIndex("runId", "runId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(requestError(request.error, "open"));
    request.onblocked = () => reject(new Error("Browser storage for local results is blocked by another tab."));
  });
}

function runTransaction(db: IDBDatabase, mode: IDBTransactionMode, apply: (store: IDBObjectStore) => void): Promise<void> {
  return runStoreTransaction(db, STORE_NAME, mode, apply);
}

function runStoreTransaction(db: IDBDatabase, storeName: string, mode: IDBTransactionMode, apply: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(requestError(transaction.error, "write"));
    transaction.onabort = () => reject(requestError(transaction.error, "write"));
    apply(transaction.objectStore(storeName));
  });
}

function requestError(error: DOMException | null, action: "open" | "read" | "write"): Error {
  if (error?.name === "QuotaExceededError") {
    return new Error("Browser storage quota exceeded; local results were not persisted for reload.", { cause: error });
  }
  return new Error(`Browser storage ${action} failed${error?.message ? `: ${error.message}` : "."}`);
}
