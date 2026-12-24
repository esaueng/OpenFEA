import type { SupportedStudyType } from "@openfea/schema";

/**
 * The projects this browser keeps, in IndexedDB. A project is three kinds of
 * record: a small entry for lists, its setup, and the large immutable pieces
 * of that setup (CAD files, meshes), which are written once and then only
 * referenced. Results are stored by lib/localResultsStore.ts; an entry names
 * the ones it needs.
 */

const DB_NAME = "openfea-project-library";
const DB_VERSION = 1;
const ENTRY_STORE = "projects";
const SETUP_STORE = "setups";
const PART_STORE = "parts";

export interface LibraryEntry {
  id: string;
  name: string;
  /** Milliseconds since the epoch. */
  savedAt: number;
  lastOpenedAt: number;
  studyCount: number;
  /** The study that was open at the last save. Absent without one, and in projects an earlier version saved. */
  openStudy?: LibraryStudy;
  /** Keys of the stored results this project shows. */
  resultKeys: string[];
  /** The runs of its history that this browser made. Their light copies stay while an entry lists them. Absent in projects an earlier version saved. */
  runIds?: string[];
  /** Counts the saves that changed the project, so two tabs cannot silently overwrite each other. */
  revision: number;
  /** The page that made this revision, so that a tab can tell its own save from another's. */
  savedBy?: string;
  /** A sample nobody has changed; it is dropped when another project opens. */
  untouched: boolean;
}

/** What a list says about a project without reading it. */
export interface LibraryStudy {
  type: SupportedStudyType;
  /** What its results said. Absent when they could not be read. */
  answer?: { word: string; sentence?: string; tone: "plain" | "good" | "caution" | "bad" };
}

export interface LibraryRecord {
  setup: unknown;
  /** Large pieces of the setup by id. */
  parts: ReadonlyMap<string, unknown>;
}

export interface LibrarySave extends LibraryRecord {
  entry: Omit<LibraryEntry, "revision">;
  /** The revision this save is based on; 0 for a project the library does not have. */
  baseRevision: number;
  /** Only the look of the workspace differs: the revision stays, so other tabs can go on saving. */
  viewOnly?: boolean;
  /** Every part the setup refers to. `parts` only has to hold the ones not stored yet. */
  partIds: readonly string[];
  /** Parts the setup no longer refers to stay, because an older version of the project is still in use. */
  keepParts?: boolean;
}

export type LibrarySaveOutcome = { status: "saved"; revision: number } | { status: "conflict" };

export interface ProjectLibrary {
  /** Most recently opened first. */
  list: () => Promise<LibraryEntry[]>;
  load: (id: string) => Promise<(LibraryRecord & { entry: LibraryEntry }) | null>;
  save: (save: LibrarySave) => Promise<LibrarySaveOutcome>;
  /** Renames a project that is not open. */
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

type StoredSetup = { id: string; setup: unknown };
type StoredPart = { key: string; projectId: string; partId: string; value: unknown };

export function isProjectLibraryAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

export function createProjectLibrary(): ProjectLibrary {
  return {
    async list() {
      return withDatabase(async (db) => {
        const transaction = db.transaction(ENTRY_STORE, "readonly");
        const entries = await requestResult(transaction.objectStore(ENTRY_STORE).getAll() as IDBRequest<LibraryEntry[]>);
        return entries.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
      });
    },

    async load(id) {
      return withDatabase(async (db) => {
        const transaction = db.transaction([ENTRY_STORE, SETUP_STORE, PART_STORE], "readonly");
        const [entry, stored, parts] = await Promise.all([
          requestResult(transaction.objectStore(ENTRY_STORE).get(id) as IDBRequest<LibraryEntry | undefined>),
          requestResult(transaction.objectStore(SETUP_STORE).get(id) as IDBRequest<StoredSetup | undefined>),
          requestResult(transaction.objectStore(PART_STORE).index("projectId").getAll(id) as IDBRequest<StoredPart[]>)
        ]);
        if (!entry || !stored) return null;
        return { entry, setup: stored.setup, parts: new Map(parts.map((part) => [part.partId, part.value])) };
      });
    },

    async save({ entry, setup, parts, partIds, baseRevision, viewOnly = false, keepParts = false }) {
      return withDatabase((db) => new Promise<LibrarySaveOutcome>((resolve, reject) => {
        const transaction = db.transaction([ENTRY_STORE, SETUP_STORE, PART_STORE], "readwrite");
        const entries = transaction.objectStore(ENTRY_STORE);
        const partStore = transaction.objectStore(PART_STORE);
        let outcome: LibrarySaveOutcome = { status: "conflict" };
        const current = entries.get(entry.id) as IDBRequest<LibraryEntry | undefined>;
        current.onsuccess = () => {
          if ((current.result?.revision ?? 0) !== baseRevision) return;
          const revision = viewOnly ? baseRevision : baseRevision + 1;
          entries.put({ ...entry, revision, ...(viewOnly ? { savedBy: current.result?.savedBy } : {}) } satisfies LibraryEntry);
          transaction.objectStore(SETUP_STORE).put({ id: entry.id, setup } satisfies StoredSetup);
          for (const [partId, value] of parts) partStore.put({ key: partKey(entry.id, partId), projectId: entry.id, partId, value } satisfies StoredPart);
          outcome = { status: "saved", revision };
          if (keepParts) return;
          const needed = new Set(partIds.map((partId) => partKey(entry.id, partId)));
          const stored = partStore.index("projectId").getAllKeys(entry.id);
          stored.onsuccess = () => {
            for (const key of stored.result) if (!needed.has(String(key))) partStore.delete(key);
          };
        };
        settleTransaction(transaction, () => resolve(outcome), reject);
      }));
    },

    async rename(id, name) {
      return withDatabase((db) => new Promise<void>((resolve, reject) => {
        const transaction = db.transaction([ENTRY_STORE, SETUP_STORE], "readwrite");
        const entries = transaction.objectStore(ENTRY_STORE);
        const setups = transaction.objectStore(SETUP_STORE);
        const entry = entries.get(id) as IDBRequest<LibraryEntry | undefined>;
        entry.onsuccess = () => {
          const stored = setups.get(id) as IDBRequest<StoredSetup | undefined>;
          stored.onsuccess = () => {
            if (!entry.result || !stored.result) return;
            entries.put({ ...entry.result, name, untouched: false, revision: entry.result.revision + 1, savedBy: undefined } satisfies LibraryEntry);
            const setup = stored.result.setup as { project?: object };
            setups.put({ id, setup: { ...setup, project: { ...setup.project, name } } } satisfies StoredSetup);
          };
        };
        settleTransaction(transaction, resolve, reject);
      }));
    },

    async remove(id) {
      return withDatabase((db) => new Promise<void>((resolve, reject) => {
        const transaction = db.transaction([ENTRY_STORE, SETUP_STORE, PART_STORE], "readwrite");
        transaction.objectStore(ENTRY_STORE).delete(id);
        transaction.objectStore(SETUP_STORE).delete(id);
        const partStore = transaction.objectStore(PART_STORE);
        const parts = partStore.index("projectId").getAllKeys(id);
        parts.onsuccess = () => {
          for (const key of parts.result) partStore.delete(key);
        };
        settleTransaction(transaction, resolve, reject);
      }));
    }
  };
}

/** Whether a save failed for lack of room. */
export function isStorageFull(error: unknown): boolean {
  return error instanceof Error && (error.cause as DOMException | undefined)?.name === "QuotaExceededError";
}

function partKey(projectId: string, partId: string): string {
  return `${projectId}\u0000${partId}`;
}

async function withDatabase<Result>(work: (db: IDBDatabase) => Promise<Result>): Promise<Result> {
  const db = await openLibraryDatabase();
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function openLibraryDatabase(): Promise<IDBDatabase> {
  if (!isProjectLibraryAvailable()) return Promise.reject(new Error("This browser does not offer storage for projects."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(ENTRY_STORE, { keyPath: "id" });
      db.createObjectStore(SETUP_STORE, { keyPath: "id" });
      db.createObjectStore(PART_STORE, { keyPath: "key" }).createIndex("projectId", "projectId", { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(storageError(request.error, "open"));
    request.onblocked = () => reject(new Error("Project storage is blocked by another tab."));
  });
}

export function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(storageError(request.error, "read"));
  });
}

export function settleTransaction(transaction: IDBTransaction, resolve: () => void, reject: (error: Error) => void): void {
  transaction.oncomplete = () => resolve();
  // A request that fails aborts its transaction, which names the reason only then.
  transaction.onabort = () => reject(storageError(transaction.error, "write"));
}

function storageError(error: DOMException | null, action: "open" | "read" | "write"): Error {
  if (error?.name === "QuotaExceededError") return new Error("Browser storage is full.", { cause: error });
  return new Error(`Project storage ${action} failed${error?.message ? `: ${error.message}` : "."}`);
}
