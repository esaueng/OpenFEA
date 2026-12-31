import { writeWorkspacePointer } from "../autosaveStorage";
import { deleteLocalRunResults, UNLISTED_RESULTS_KEPT_MS } from "../lib/localResultsStore";
import { isStorageFull } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";
import { holdUpdates } from "../lib/updateHold";
import { resultBundleForSession, resultsCameWithFile } from "./resultSession";
import { libraryStudyOf } from "./libraryStudy";
import { studyById, withProjectName } from "./projectDocument";
import { projectRecordOf } from "./projectRecord";
import type { OpenedProject, ProjectSlot, ProjectStorage, SaveOutcome } from "./projectStorage";
import { errorMessage, log, say, type WorkspaceRuntime } from "./runtime";
import { shallowEqual, watch } from "./store";
import { isSolverRunning, patchSlice, type WorkspaceState } from "./workspaceState";

const SAVE_DELAY_MS = 800;
/** Continuous editing still saves this often. */
const LONGEST_SAVE_DELAY_MS = 4000;

export type PersistenceController = ReturnType<typeof createPersistence>;

interface OpenSlot {
  slot: ProjectSlot;
  /** The sample as it was opened, or null once it was edited. */
  untouchedProject: WorkspaceState["document"]["project"];
  /** What the library holds of it; null before the first save. */
  stored: ProjectContent | null;
  /** What a file on the user's disk holds in full; null when there is none. */
  inFile: ProjectContent | null;
  /** When results were stored, by their key; `LISTED` once the library lists them. */
  storedResults: Map<string, number>;
  /** Lets a new version reload the page. Before the first save it would lose a part that is too large for the journal. */
  allowUpdates: () => void;
}

const LISTED = Infinity;

type ProjectContent = ReturnType<typeof projectContent>;

/**
 * Keeps the open project in the library. Edits are saved shortly after they
 * are made; what the page closes on top of that goes to the journal.
 */
export function createPersistence(runtime: WorkspaceRuntime, storage: ProjectStorage, shelf: ProjectShelf, hooks: { onSaveFailed: () => void } = { onSaveFailed: () => undefined }) {
  const { store, edits, select } = runtime;
  let open: OpenSlot | null = null;
  let unsaved = false;
  /** Saves of the open project that are not finished; the browser drops them when the page closes. */
  let pendingSaves = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsavedSince = 0;
  // Saves run one after another, each on the state it was asked for.
  let queue: Promise<void> = Promise.resolve();

  const isUntouched = (target: OpenSlot, state: WorkspaceState) => target.untouchedProject !== null
    && state.document.project === target.untouchedProject
    && !Object.keys(state.results).length;

  const isChanged = (target: OpenSlot, state: WorkspaceState) => !shallowEqual<ProjectContent | null>(projectContent(state), target.stored);

  /** Whether a journal holds more than the library has. What the app itself adds to a stored sample can be made again, and leaves it one that nobody touched. */
  const holdsEdits = (target: OpenSlot, state: WorkspaceState) => isChanged(target, state) && !(target.stored && isUntouched(target, state));

  function writePointer(): void {
    const projectId = open?.slot.id ?? null;
    storage.showOpen(projectId);
    writeWorkspacePointer({ projectId, themeMode: store.getState().preferences.themeMode });
  }

  function cancelTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function scheduleSave(): void {
    if (!open) return;
    if (!unsaved) unsavedSince = Date.now();
    unsaved = true;
    cancelTimer();
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(SAVE_DELAY_MS, unsavedSince + LONGEST_SAVE_DELAY_MS - Date.now())));
  }

  /** Saves now, and resolves once everything asked for so far is written. */
  function flush(): Promise<void> {
    cancelTimer();
    const target = open;
    const state = store.getState();
    if (target && unsaved) {
      unsaved = false;
      pendingSaves += 1;
      queue = queue.then(() => save(target, state)).finally(() => { pendingSaves -= 1; });
    }
    return queue;
  }

  async function save(target: OpenSlot, state: WorkspaceState): Promise<void> {
    const record = projectRecordOf(state);
    if (!record) return;
    const changed = isChanged(target, state);
    try {
      // The project goes first: results that do not fit must not keep the setup from being saved.
      const outcome = await saveProject(target, state, () => storage.save(target.slot, record, isUntouched(target, state), changed, libraryStudyOf(state, select.answer)));
      if (typeof outcome === "object") continueWithCopy(target, record.project.name, outcome.copy);
      target.stored = projectContent(state);
      target.allowUpdates();
      try {
        if (await storeFileResults(target, state)) await storage.removeMigratedAutosave(target.slot, record);
      } finally {
        if (outcome !== "outdated") for (const key of target.storedResults.keys()) target.storedResults.set(key, LISTED);
      }
      if (store.getState().storage.saveFailed) store.update((current) => patchSlice(current, "storage", { saveFailed: false }));
    } catch (error) {
      if (open === target) unsaved = true;
      storage.writeJournal(target.slot, record, holdsEdits(target, state));
      if (store.getState().storage.saveFailed) return;
      store.update((current) => patchSlice(current, "storage", { saveFailed: true }));
      log(runtime, `Autosave failed: ${errorMessage(error, "browser storage is full or unavailable.")}`);
      hooks.onSaveFailed();
    }
  }

  function continueWithCopy(target: OpenSlot, name: string, copy: string): void {
    if (open === target) {
      writePointer();
      store.update((state) => {
        const { document } = state;
        const { project } = document;
        return project?.name === name && copy !== name ? { ...state, document: withProjectName({ ...document, project }, copy) } : state;
      });
    }
    say(runtime, `This project was changed in another tab. ${open === target ? "This tab continues with its own copy" : "The version of this tab is kept as a copy"}, “${copy}”, listed under Your projects.`);
  }

  /**
   * While the project cannot be saved, results that came with a file wait in
   * the store for it, but never in room that the project itself needs.
   */
  async function saveProject(target: OpenSlot, state: WorkspaceState, attempt: () => Promise<SaveOutcome>): Promise<SaveOutcome> {
    let failure: unknown;
    try {
      return await attempt();
    } catch (error) {
      failure = error;
    }
    if (!isStorageFull(failure)) {
      await storeFileResults(target, state).catch(() => undefined);
      throw failure;
    }
    const listed = new Set([...target.storedResults].flatMap(([key, storedTime]) => (storedTime === LISTED ? key : [])));
    // One at a time: while a setup is replaced, the old and the new one both take room, so this can happen at every save.
    for (const key of await resultsThatCanGo(target, state)) {
      await deleteLocalRunResults([key]);
      target.storedResults.delete(key);
      try {
        return await attempt();
      } catch (error) {
        failure = error;
      }
      if (!isStorageFull(failure)) break;
    }
    // The library has the project as it was before, and lists these results with it.
    const results = Object.fromEntries(Object.entries(state.results).filter(([, { storedAs }]) => storedAs && listed.has(storedAs)));
    await storeFileResults(target, { ...state, results }).catch(() => undefined);
    for (const key of listed) if (target.storedResults.has(key)) target.storedResults.set(key, LISTED);
    throw failure;
  }

  /** Stored results of a file that are in memory too, the last study's first. They are stored again after the project, as far as they fit. */
  async function resultsThatCanGo({ slot, storedResults }: OpenSlot, { results }: WorkspaceState): Promise<string[]> {
    // A version of this project that another tab saved counts as another project.
    const shownElsewhere = new Set((await shelf.list()).filter(({ id, revision }) => id !== slot.id || revision !== slot.revision).flatMap(({ resultKeys }) => resultKeys));
    return Object.values(results).flatMap(({ storedAs, data }) => {
      const canGo = storedAs && data && storedResults.has(storedAs) && resultsCameWithFile({ storedAs }) && !shownElsewhere.has(storedAs);
      return canGo ? storedAs : [];
    }).reverse();
  }

  /** Results that came with a file have no run behind them that stored them. Returns whether any were left to store. */
  async function storeFileResults(target: OpenSlot, state: WorkspaceState): Promise<boolean> {
    let stored = false;
    for (const session of Object.values(state.results)) {
      const { storedAs, data } = session;
      if (!storedAs || !data) continue;
      // The browser does not keep them for good while the project cannot be saved.
      const storedTime = target.storedResults.get(storedAs);
      if (storedTime !== undefined && storedTime > Date.now() - UNLISTED_RESULTS_KEPT_MS / 2) continue;
      const bundle = resultBundleForSession(session);
      if (!bundle) continue;
      await storage.saveResults(storedAs, bundle);
      target.storedResults.set(storedAs, Date.now());
      stored = true;
    }
    return stored;
  }

  /** The studies whose current results are in this page only. Outdated ones do not count: no file would take them either. */
  function studiesWithUnstoredResults(target: OpenSlot, { document, results }: WorkspaceState): string[] {
    return Object.entries(results).flatMap(([studyId, { storedAs, unstored, data, outdatedBy }]) => {
      const lost = data && !outdatedBy && (storedAs ? !target.storedResults.has(storedAs) : unstored);
      return (lost && studyById(document.project, studyId)?.name) || [];
    });
  }

  async function removeUntouched({ id, revision }: ProjectSlot): Promise<void> {
    const entry = (await shelf.list()).find((item) => item.id === id);
    // Another tab may have changed it since.
    if (entry?.revision === revision) await shelf.remove(id);
  }

  return {
    flush,

    /** Continues saving a project that was just read from storage. */
    adopt(project: OpenedProject): void {
      open = { slot: project.slot, untouchedProject: project.untouched ? project.record.project : null, stored: project.unsaved ? null : projectContent(store.getState()), inFile: null, storedResults: new Map(), allowUpdates: () => undefined };
      // Results read back from storage need no second copy; those that arrived in memory do.
      for (const [studyId, ref] of Object.entries(project.record.results)) {
        if (ref.storedAs && !project.bundles[studyId]) open.storedResults.set(ref.storedAs, LISTED);
      }
      unsaved = false;
      if (project.unsaved || Object.keys(project.bundles).length) scheduleSave();
      writePointer();
      if (project.copies.length) say(runtime, `This project was changed in two tabs. Changes that were not saved when their tab closed are kept as a copy, ${project.copies.map((name) => `“${name}”`).join(", ")}, listed under Your projects.`);
      if (project.unreadable) say(runtime, "This project was changed in two tabs. The last changes made in the tab that was closed could not be recovered, because this browser no longer holds the part they belong to.");
    },

    /** Saves what is open, and names what only this page holds all the same: leaving the project now would lose it. */
    async unsavedWork(): Promise<string | null> {
      await flush();
      const state = store.getState();
      if (!open || isUntouched(open, state) || shallowEqual<ProjectContent | null>(projectContent(state), open.inFile)) return null;
      const studies = studiesWithUnstoredResults(open, state);
      return [
        ...(state.storage.saveFailed && isChanged(open, state) ? ["its latest changes"] : []),
        ...(studies.length ? [`the results of ${studies.join(", ")}`] : [])
      ].join(" and ") || null;
    },

    /** Changes the project without the user. A sample nobody touched is still one after it. */
    amend(change: () => void): void {
      const target = open;
      const wasUntouched = target && isUntouched(target, store.getState());
      change();
      if (wasUntouched) target.untouchedProject = store.getState().document.project;
    },

    /** A file the user has holds the project in full, as it is in this state. */
    noteFile(state: WorkspaceState): void {
      if (open) open.inFile = projectContent(state);
    },

    /**
     * Another project is about to replace the open one. The open one is saved
     * as it is now; a sample nobody touched is dropped instead.
     */
    leaveProject(): Promise<void> {
      // What was typed while the next project was still being read.
      edits.storeUsable();
      const target = open;
      if (!target) return Promise.resolve();
      if (isUntouched(target, store.getState())) {
        cancelTimer();
        unsaved = false;
        queue = queue.then(() => removeUntouched(target.slot)).catch(() => undefined);
      } else {
        void flush();
        queue = queue.then(async () => {
          // A project the library never got cannot be opened again, and results that wait for it only take room.
          if (target.slot.revision === 0) await deleteLocalRunResults([...target.storedResults].flatMap(([storedAs, storedTime]) => (storedTime !== LISTED && resultsCameWithFile({ storedAs }) ? storedAs : [])));
        }).catch(() => undefined);
      }
      queue = queue.then(target.allowUpdates);
      open = null;
      return queue;
    },

    /** Deletes the open project from the library, with nothing saved. */
    discardProject(): Promise<void> {
      const target = open;
      open = null;
      cancelTimer();
      unsaved = false;
      writePointer();
      if (!target) return queue;
      target.allowUpdates();
      const removal = queue.then(() => shelf.remove(target.slot.id));
      // A failed removal is the caller's to report. Later saves go on.
      queue = removal.catch(() => undefined);
      return removal;
    },

    /** The document now holds a project the library does not know. */
    enterNewProject({ untouched }: { untouched: boolean }): string {
      open = { slot: storage.newSlot(), untouchedProject: untouched ? store.getState().document.project : null, stored: null, inFile: null, storedResults: new Map(), allowUpdates: holdUpdates() };
      unsaved = false;
      scheduleSave();
      writePointer();
      return open.slot.id;
    },

    openProjectId: () => open?.slot.id ?? null,

    start(): () => void {
      let first = true;
      const stops = [
        watch(store, persistedParts, () => {
          if (!first) scheduleSave();
          first = false;
        }, shallowEqual),
        watch(store, (state) => state.preferences.themeMode, writePointer),
        // After the watch above, which notes that what a run leaves is unsaved.
        watch(store, reloadLosesWork, (losesWork) => {
          if (!losesWork) return;
          const allowUpdates = holdUpdates();
          return () => void flush().then(allowUpdates);
        })
      ];
      const journal = () => {
        edits.storeUsable();
        const state = store.getState();
        const record = open && (unsaved || pendingSaves) ? projectRecordOf(state) : null;
        if (record && open) storage.writeJournal(open.slot, record, holdsEdits(open, state));
      };
      const saveWhenHidden = () => {
        if (document.visibilityState === "hidden") void flush();
      };
      window.addEventListener("pagehide", journal);
      document.addEventListener("visibilitychange", saveWhenHidden);
      return () => {
        window.removeEventListener("pagehide", journal);
        document.removeEventListener("visibilitychange", saveWhenHidden);
        stops.forEach((stop) => stop());
        void flush();
      };
    }
  };
}

/** A calculation that is going on, or what the browser could not keep. */
function reloadLosesWork(state: WorkspaceState): boolean {
  const { mesh, results, storage } = state;
  return isSolverRunning(state) || mesh.active !== null || mesh.convergence !== null || storage.saveFailed
    || Object.values(results).some(({ data, unstored, outdatedBy }) => Boolean(data && unstored && !outdatedBy));
}

/**
 * What makes another version of the project. Which step is open, what is
 * selected and how it is shown belong to the tab, and what the viewer measures
 * follows from the model.
 */
function projectContent({ document, results }: WorkspaceState) {
  return {
    project: document.project,
    orientation: document.displayModel?.orientation,
    runs: Object.entries(results).map(([studyId, { runId }]) => `${studyId}:${runId}`).join()
  };
}

/** Everything a project record is made of, so a save is scheduled when any of it changes. */
function persistedParts(state: WorkspaceState) {
  const { document, results, navigation, drafts, selection, viewer, playback, messages } = state;
  return {
    document,
    results,
    // Without the rule the list of projects gets no word for a result.
    answerRule: state.answerRule.judge,
    navigation,
    selection,
    logs: messages.logs,
    sampleModel: drafts.sampleModel,
    sampleAnalysisType: drafts.sampleAnalysisType,
    projectionMode: viewer.projectionMode,
    resultMode: viewer.resultMode,
    modeIndex: viewer.modeIndex,
    stressComponent: viewer.stressComponent,
    colorScaleSettings: viewer.colorScaleSettings,
    scaleToLimit: viewer.scaleToLimit,
    showDeformed: viewer.showDeformed,
    showDimensions: viewer.showDimensions,
    sectionPlane: viewer.sectionPlane,
    stressExaggeration: viewer.stressExaggeration,
    deformationScaleMode: viewer.deformationScaleMode,
    showElementEdges: viewer.showElementEdges,
    // While playing, the position moves several times a second.
    frameIndex: playback.playing ? null : playback.frameIndex,
    fps: playback.fps,
    reverseLoop: playback.reverseLoop
  };
}
