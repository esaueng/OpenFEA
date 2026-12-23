import type { PackedCasePicture, PackedSurface, RunCopy } from "../runCopy";
import { createProjectLibrary, isStorageFull, requestResult, settleTransaction, type LibraryEntry } from "./projectLibrary";

/**
 * Light copies of finished runs, for comparing them once their full results are gone.
 * The figures of a run are one small record, its picture is one record for the surface
 * and one for each load case. Pictures are the first to go when room is needed.
 *
 * They have a database of their own: a new version of the one with the full results
 * would lock out tabs that still run an earlier version of the app.
 */

const DB_NAME = "openfea-run-copies";
const DB_VERSION = 1;
const COPY_STORE = "copies";
const PICTURE_STORE = "pictures";
/** Both say what is stored without reading it. */
const AGE_INDEX = "age";
const ROOM_INDEX = "room";

/**
 * Room for the pictures of one project. A load case on a surface of 13,000 nodes takes 0.8 MB, so
 * this holds the 20 runs that are listed for a study, for each of four such studies. The largest
 * part the browser solves takes up to 10 MB, and 2.7 MB for each further case.
 */
export const PICTURE_BUDGET_BYTES = 64 * 1024 * 1024;
/** Freed when a save finds the storage full, and twice as much each time it still is: a save of large results takes seconds. */
const ROOM_STEP_BYTES = 32 * 1024 * 1024;
/** How long a copy waits for its project to list the run. Saving that takes seconds, unless the browser refuses. */
const UNLISTED_COPY_KEPT_MS = 24 * 60 * 60 * 1000;

export interface RunPicture {
  /** Absent for the surface, which comes first. */
  caseId?: string;
  content: PackedSurface | PackedCasePicture;
  bytes: number;
}

type StoredPicture = RunPicture & { key: string; runId: string; savedAt: number };

export interface KeptRun {
  copy: RunCopy;
  /** The cases whose picture is still there. */
  picturedCases: string[];
}

const pictureKey = (runId: string, caseId?: string) => (caseId === undefined ? runId : `${runId}\u0000${caseId}`);

/**
 * Stores the figures, then as much of the picture as there is room for. `projectRunIds` are the
 * runs that share the budget with it.
 */
export async function saveRunCopy(copy: RunCopy, pictures: Iterable<RunPicture>, projectRunIds: readonly string[]): Promise<void> {
  const { runId } = copy;
  await withPictureRoom(() => write((copies) => copies.put(copy)));
  let kept = 0;
  try {
    for (const picture of pictures) {
      kept += picture.bytes;
      if (kept > PICTURE_BUDGET_BYTES) break;
      await withPictureRoom(() => putPicture(copy, picture), runId);
    }
  } catch (error) {
    if (!isStorageFull(error)) throw error;
  }
  await remove(beyondBudget(await roomTaken(), new Set([...projectRunIds, runId])), "pictures");
  await removeOrphans();
}

/** Written only while the copy and its surface are there, because another tab can remove them at any time. */
function putPicture({ runId, savedAt }: RunCopy, picture: RunPicture): Promise<void> {
  return write((copies, pictures) => {
    const needed = picture.caseId === undefined ? copies.getKey(runId) : pictures.getKey(pictureKey(runId));
    needed.onsuccess = () => {
      if (needed.result !== undefined) pictures.put({ ...picture, key: pictureKey(runId, picture.caseId), runId, savedAt } satisfies StoredPicture);
    };
  });
}

/** Null where no copy of the run is left. */
export async function loadRunCopy(runId: string): Promise<KeptRun | null> {
  return withDatabase(async (db) => {
    const transaction = db.transaction([COPY_STORE, PICTURE_STORE], "readonly");
    const [copy, keys] = await Promise.all([
      requestResult(transaction.objectStore(COPY_STORE).get(runId) as IDBRequest<RunCopy | undefined>),
      requestResult(transaction.objectStore(PICTURE_STORE).index("runId").getAllKeys(runId))
    ]);
    return copy ? { copy, picturedCases: copy.cases.flatMap(({ id }) => (keys.includes(pictureKey(runId, id)) ? id : [])) } : null;
  });
}

/** Null where the picture is no longer kept. */
export async function loadRunPicture(runId: string, caseId: string): Promise<{ surface: PackedSurface; picture: PackedCasePicture } | null> {
  return withDatabase(async (db) => {
    const store = db.transaction(PICTURE_STORE, "readonly").objectStore(PICTURE_STORE);
    const [surface, picture] = await Promise.all([pictureKey(runId), pictureKey(runId, caseId)].map((key) => requestResult(store.get(key) as IDBRequest<StoredPicture | undefined>)));
    return surface && picture ? { surface: surface.content as PackedSurface, picture: picture.content as PackedCasePicture } : null;
  });
}

/** Whether a picture is left, for each run that has a copy. */
export async function keptRuns(): Promise<Map<string, { hasPicture: boolean }>> {
  const keys = await withDatabase((db) => requestResult(db.transaction(PICTURE_STORE, "readonly").objectStore(PICTURE_STORE).getAllKeys()));
  // A surface alone, of a page that closed while it saved, is no picture.
  const pictured = new Set(keys.flatMap((key) => (String(key).includes("\u0000") ? String(key).split("\u0000")[0]! : [])));
  return new Map((await agesOfCopies()).map(({ runId }) => [runId, { hasPicture: pictured.has(runId) }]));
}

export function deleteRunCopies(runIds: readonly string[]): Promise<void> {
  return remove(runIds, "copies and pictures");
}

/**
 * Saves what cannot be had again: without room for it, the oldest pictures of any project go
 * until it fits. `savedRunId` is the run being saved, which must not make room for itself.
 */
export async function withPictureRoom<Result>(save: () => Promise<Result>, savedRunId?: string): Promise<Result> {
  for (let bytes = ROOM_STEP_BYTES; ; bytes *= 2) {
    try {
      return await save();
    } catch (error) {
      if (!isStorageFull(error) || !(await dropOldestPictures(bytes, savedRunId).catch(() => false))) throw error;
    }
  }
}

/** Returns whether there was one to drop. */
async function dropOldestPictures(needed: number, savedRunId: string | undefined): Promise<boolean> {
  const dropped: string[] = [];
  let freed = 0;
  for (const { runId, bytes } of await roomTaken()) {
    if (freed >= needed) break;
    if (runId === savedRunId) continue;
    dropped.push(runId);
    freed += bytes;
  }
  await remove(dropped, "pictures");
  return dropped.length > 0;
}

/** The runs of a project whose pictures do not fit beside those of its newer ones. */
function beyondBudget(taken: ReadonlyArray<{ runId: string; bytes: number }>, projectRunIds: ReadonlySet<string>): string[] {
  let sum = 0;
  return taken.filter(({ runId }) => projectRunIds.has(runId)).reverse().flatMap(({ runId, bytes }) => {
    sum += bytes;
    return sum > PICTURE_BUDGET_BYTES ? runId : [];
  });
}

/** Copies go once no project in the library lists their run. Without the library nothing is removed. */
async function removeOrphans(): Promise<void> {
  let entries: LibraryEntry[];
  try {
    entries = await createProjectLibrary().list();
  } catch {
    return;
  }
  const listed = new Set(entries.flatMap(({ runIds = [] }) => runIds));
  // A project that an earlier version of the app saved does not say which runs it has. It can have any from before that.
  const unnamedUntil = Math.max(...entries.map((entry) => (entry.runIds ? -Infinity : entry.savedAt)));
  const orphans = (await agesOfCopies()).filter(({ runId, savedAt }) => !listed.has(runId) && savedAt > unnamedUntil
    // Either way, so a clock that was set back does not keep them for good.
    && Math.abs(Date.now() - savedAt) >= UNLISTED_COPY_KEPT_MS);
  await deleteRunCopies(orphans.map(({ runId }) => runId));
}

/** What the pictures of each run take, from the oldest run to the newest. */
async function roomTaken(): Promise<Array<{ runId: string; bytes: number }>> {
  const bytesOf = new Map<string, number>();
  for (const [, runId, bytes] of await indexKeys<[number, string, number]>(PICTURE_STORE, ROOM_INDEX)) bytesOf.set(runId, (bytesOf.get(runId) ?? 0) + bytes);
  return [...bytesOf].map(([runId, bytes]) => ({ runId, bytes }));
}

const agesOfCopies = async () => (await indexKeys<[number, string]>(COPY_STORE, AGE_INDEX)).map(([savedAt, runId]) => ({ runId, savedAt }));

function indexKeys<Key>(storeName: string, indexName: string): Promise<Key[]> {
  return withDatabase((db) => new Promise((resolve, reject) => {
    const keys: Key[] = [];
    const transaction = db.transaction(storeName, "readonly");
    const cursor = transaction.objectStore(storeName).index(indexName).openKeyCursor();
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      keys.push(cursor.result.key as Key);
      cursor.result.continue();
    };
    settleTransaction(transaction, () => resolve(keys), reject);
  }));
}

/** Only deletes, which a full storage allows. */
async function remove(runIds: readonly string[], what: "pictures" | "copies and pictures"): Promise<void> {
  if (!runIds.length) return;
  await write((copies, pictures) => {
    for (const runId of runIds) {
      if (what !== "pictures") copies.delete(runId);
      const keys = pictures.index("runId").getAllKeys(runId);
      keys.onsuccess = () => {
        for (const key of keys.result) pictures.delete(key);
      };
    }
  });
}

function write(work: (copies: IDBObjectStore, pictures: IDBObjectStore) => void): Promise<void> {
  return withDatabase((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction([COPY_STORE, PICTURE_STORE], "readwrite");
    settleTransaction(transaction, resolve, reject);
    work(transaction.objectStore(COPY_STORE), transaction.objectStore(PICTURE_STORE));
  }));
}

async function withDatabase<Result>(work: (db: IDBDatabase) => Promise<Result>): Promise<Result> {
  const db = await openDatabase();
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser does not offer storage for runs."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(COPY_STORE, { keyPath: "runId" }).createIndex(AGE_INDEX, ["savedAt", "runId"]);
      const pictures = request.result.createObjectStore(PICTURE_STORE, { keyPath: "key" });
      pictures.createIndex("runId", "runId");
      pictures.createIndex(ROOM_INDEX, ["savedAt", "runId", "bytes"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("The storage for runs could not be opened.", { cause: request.error }));
    request.onblocked = () => reject(new Error("The storage for runs is blocked by another tab."));
  });
}
