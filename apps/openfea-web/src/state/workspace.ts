import { createContext, useContext } from "react";
import { readAutosavedThemeMode } from "../autosaveStorage";
import { readCloudBackupPreference, restoreEncryptedCloudBackup } from "../cloudBackup";
import { LYING_PHONE_QUERY, matchesMedia, ONE_COLUMN_QUERY, PHONE_QUERY } from "../hooks/useMediaQuery";
import { createProjectShelf, type ProjectShelf } from "../lib/projectShelf";
import type { ThemeMode } from "../workspaceViewTypes";
import { askForReason } from "./answerActions";
import { createAnswerCheck } from "./answerCheck";
import { loadAnswerRule } from "./answerRule";
import { resultViewCommands } from "./commands";
import { createWorkspaceSelectors } from "./derived";
import { comparisonCommands, createComparisonActions } from "./comparison";
import { createDocumentActions } from "./documentActions";
import { createEntryActions } from "./entryActions";
import type { EntryKind } from "./outline";
import { createExportController } from "./exportController";
import { runFaceKey } from "./faceActions";
import { createLiveController } from "./liveController";
import { createLiveSurface } from "./liveSurface";
import { createMeshController } from "./meshController";
import { navigateToStep, withDefaultView } from "./navigation";
import { createOpenEdits, IN_FORM, IN_SHEET } from "./openEdits";
import { watchOpeningView } from "./openingView";
import { createPersistence } from "./persistence";
import { browserClock, createPlaybackController, type AnimationClock } from "./playbackController";
import { createProjectActions } from "./projectActions";
import { restoredWorkspaceState } from "./projectRecord";
import { createProjectStorage, type OpenedProject, type ProjectStorage } from "./projectStorage";
import { createResultLoader } from "./resultLoader";
import { createRunController } from "./runController";
import type { WorkspaceRuntime } from "./runtime";
import { createSelectionActions } from "./selectionActions";
import { defaultWorkspaceServices, type WorkspaceServices } from "./services";
import { listenForShortcuts, readOutlineDocked, readSingleKeyShortcuts, rememberOutlineDocked, rememberSingleKeyShortcuts } from "./shortcuts";
import { watchSetup } from "./setupCheck";
import { watchStepModel } from "./stepModel";
import { createStorageRecovery, defaultRecoveryServices, type RecoveryServices } from "./storageRecovery";
import { shallowEqual, useStore } from "./store";
import { createViewerActions } from "./viewerActions";
import { createWorkspaceStore, initialWorkspaceState, patchSlice, settingsView, settleSettings, withForm, withOpenSheet, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

export interface WorkspaceOptions {
  /** The project to continue with, read from storage before the workspace is created. */
  opened?: OpenedProject | null;
  storage?: ProjectStorage;
  shelf?: ProjectShelf;
  services?: Partial<WorkspaceServices>;
  recovery?: Partial<RecoveryServices>;
  clock?: AnimationClock;
}

export type Workspace = ReturnType<typeof createWorkspace>;

/** The whole workspace without its components: one store, and the actions and background work on it. */
export function createWorkspace({ opened = null, storage = createProjectStorage(), shelf = createProjectShelf(), services: replacedServices, recovery: replacedRecovery, clock }: WorkspaceOptions = {}) {
  const services: WorkspaceServices = { ...defaultWorkspaceServices, ...replacedServices };
  const store = createWorkspaceStore(startingState(opened));
  const select = createWorkspaceSelectors();
  const edits = createOpenEdits({ store });
  const runtime: WorkspaceRuntime = { store, select, edits };

  const documents = createDocumentActions(runtime);
  const entries = createEntryActions(runtime, documents);
  const selection = createSelectionActions(runtime, documents, entries);
  const viewer = createViewerActions(runtime);
  const recovery = createStorageRecovery(runtime, { ...defaultRecoveryServices, ...replacedRecovery });
  const persistence = createPersistence(runtime, storage, shelf, { onSaveFailed: () => void recovery.offer() });
  const runs = createRunController(runtime, services, {
    onResultsNotStored: () => void recovery.offer(),
    // The figures of a run stay in the history of the project, whether or not its copy can be kept.
    onFinished: (run, before) => {
      const { document } = store.getState();
      const replaced = before.results[run.study.id];
      void loadModule(() => import("./keepRunCopy")).then(async ({ keepReplacedCopy, keepRunCopy }) => {
        // The older one first, so that it is also the first to go when room is needed.
        if (replaced) await keepReplacedCopy(replaced, before.document, run.study.id, document, services.getRunVariant).catch(() => undefined);
        await keepRunCopy(run, document, services.getRunVariant);
      }).catch(() => undefined).then(() => store.update((state) => ({ ...state, copiesWritten: state.copiesWritten + 1 })));
    }
  });
  const meshes = createMeshController(runtime, services, { amend: persistence.amend });
  const answerCheck = createAnswerCheck(runtime, { runs, meshes }, () => askForReason({ selection, showForm }));
  const live = createLiveController(runtime, services);
  const liveSurface = createLiveSurface(runtime, clock ?? browserClock);
  const playback = createPlaybackController(runtime, services, clock);
  const exports = createExportController(runtime, services, playback);
  const comparison = createComparisonActions(runtime);
  const results = createResultLoader(runtime, { getResults: services.getResults, loadStored: storage.loadResults, restoreBackup: restoreEncryptedCloudBackup }, runs.showVariant);
  const projects = createProjectActions(runtime, services, {
    runs: {
      abandon() {
        // Before its run ends, which it would take for a stop.
        answerCheck.abandon();
        runs.abandon();
      }
    },
    meshes, persistence, storage, results
  });
  if (opened) persistence.adopt(opened);

  /** The stored projects, where the open one is edited through the workspace instead of behind its back. */
  const library: ProjectShelf = {
    async list() {
      await persistence.flush();
      return shelf.list();
    },
    async rename(id, name) {
      if (id !== persistence.openProjectId()) return shelf.rename(id, name);
      documents.renameProject(name);
      await persistence.flush();
    },
    remove: (id) => (id === persistence.openProjectId() ? projects.deleteOpenProject() : shelf.remove(id))
  };

  function openSheet(tab: WorkspaceState["sheet"]["tab"]): void {
    const { sheet } = store.getState();
    if (sheet.tab === tab && (tab === null || (sheet.isChosen && !sheet.isFolded))) return;
    edits.leave(() => store.update((state) => {
      const shown = patchSlice(state, "sheet", { tab, isChosen: true, isFolded: tab === null && sheet.isFolded });
      // The setup made room for it, and has its place back.
      return tab === null && state.settings.showsList === false ? patchSlice(shown, "settings", { showsList: null }) : shown;
    }), IN_SHEET);
  }

  /** Shows the form of the open section. */
  function showForm(): void {
    edits.change(withForm);
  }

  /** On a phone the setup takes the place of the form, which keeps what is typed in it, and of an open table. */
  function showSetup(): void {
    openSheet(null);
    const show = (state: WorkspaceState) => withOpenSheet(patchSlice(state, "settings", { showsForm: false }));
    // The next pick would still choose a side, and nothing would say so. The form goes with its section.
    if (store.getState().navigation.activeStep === "connections") edits.leave(() => store.update((state) => navigateToStep(show(state), "model")), IN_FORM);
    else store.update(show);
  }

  /** Leaves what is typed in the form behind. Joining bodies ends with it, or the next pick would still choose a side. */
  function leaveForm(showsList: boolean | null): void {
    edits.leave(() => store.update((state) => {
      const left = patchSlice(state, "settings", { showsForm: false, showsList });
      const { activeStep, openEntry } = state.navigation;
      if (activeStep === "connections") return navigateToStep(left, "model");
      // Nothing on the part says that one without a box at its arrow is still open.
      return openEntry && !select.boxedEntry(state) ? navigateToStep(left, activeStep) : left;
    }), IN_FORM);
  }

  /** Back to where the form was opened from. */
  function closeForm(): void {
    const { settings } = store.getState();
    if (!settings.showsForm) return;
    if (matchesMedia(ONE_COLUMN_QUERY)) showSetup();
    else leaveForm(settings.showsList);
  }

  /**
   * What is on screen depends on the window too, and what is read of a state is kept for as long as that state is: so another frame makes another state.
   * A window that gets wide shows the panel only as the open form, so one in use stays open. So does joining bodies, or no pick would choose a side.
   * A resize is told before the change of a media query.
   */
  function watchFrame(): () => void {
    const frameNow = () => [ONE_COLUMN_QUERY, PHONE_QUERY, LYING_PHONE_QUERY].map((query) => matchesMedia(query));
    let frame = frameNow();
    const check = () => {
      const [before, now] = [frame, frameNow()];
      if (shallowEqual(before, now)) return;
      frame = now;
      const keepsForm = before[0] && !now[0] && (edits.any(IN_FORM) || store.getState().navigation.activeStep === "connections");
      store.update((state) => (keepsForm ? patchSlice(state, "settings", { showsForm: true }) : { ...state }));
    };
    globalThis.addEventListener?.("resize", check);
    return () => globalThis.removeEventListener?.("resize", check);
  }

  return {
    store,
    select,
    edits,
    documents,
    entries,
    selection,
    viewer,
    recovery,
    persistence,
    runs,
    meshes,
    answerCheck,
    playback,
    /** The pointer is at the slider of a load, or has left it. */
    setLiveInvited(isInvited: boolean): void {
      store.update((state) => (state.live.isInvited === isInvited ? state : patchSlice(state, "live", { isInvited })));
    },
    /** The part under the loads on screen, for the viewer. */
    liveFrames: liveSurface.frames,
    exports,
    comparison,
    results,
    projects,
    library,

    setTheme(themeMode: ThemeMode): void {
      store.update((state) => patchSlice(state, "preferences", { themeMode }));
    },

    toggleSingleKeyShortcuts(): void {
      const singleKeyShortcuts = !store.getState().preferences.singleKeyShortcuts;
      rememberSingleKeyShortcuts(singleKeyShortcuts);
      store.update((state) => patchSlice(state, "preferences", { singleKeyShortcuts }));
    },

    /** Opens the settings, or closes what is open in their place. The choice is remembered. */
    toggleOutline(): void {
      const outlineDocked = settingsView(store.getState()) === null;
      rememberOutlineDocked(outlineDocked);
      leaveForm(null);
      store.update((state) => patchSlice(state, "preferences", { outlineDocked }));
    },

    showForm,
    closeForm,
    /** From the form to the list, also where the settings were closed before. */
    showSettings: () => leaveForm(true),
    /** Makes room for a table or the answer. The next project opens with the settings as they were chosen. */
    hideSettings: () => leaveForm(false),

    toggleAllSettings(): void {
      store.update((state) => patchSlice(state, "settings", { listsAll: !state.settings.listsAll }));
    },

    /** From the part: its number is typed at its arrow, and what has none there in its form. */
    openEntryOnPart(kind: EntryKind, id: string): void {
      selection.openEntry(kind, id);
      if (matchesMedia(PHONE_QUERY) || !select.boxedEntry(store.getState())) showForm();
    },

    togglePopover(popover: NonNullable<WorkspaceState["popover"]>): void {
      store.update((state) => ({ ...state, popover: state.popover === popover ? null : popover }));
    },

    openPopover(popover: WorkspaceState["popover"]): void {
      store.update((state) => (state.popover === popover ? state : { ...state, popover }));
    },

    /** Opens a table under the part, or closes the sheet. */
    openSheet,

    showSetup,

    toggleSection(): void {
      store.update((state) => patchSlice(state, "viewer", { sectionPlane: { ...state.viewer.sectionPlane, enabled: !state.viewer.sectionPlane.enabled } }));
      // A phone has its controls in the panel.
      if (store.getState().viewer.sectionPlane.enabled && matchesMedia(PHONE_QUERY)) showForm();
    },

    resizeSheet(height: number): void {
      store.update((state) => patchSlice(state, "sheet", { height, isChosen: true, isFolded: false }));
    },

    /** On a phone: leaves the part all the room but that of the answer, or brings back what was open. */
    foldSheet(isFolded: boolean): void {
      store.update((state) => (state.sheet.isFolded === isFolded ? state : patchSlice(state, "sheet", { isFolded })));
    },

    dismissNotice(dismissedKey: string): void {
      store.update((state) => patchSlice(state, "notices", { dismissedKey }));
    },

    clearLog(): void {
      store.update((state) => patchSlice(state, "messages", { logs: [] }));
    },

    /** Starts everything that runs beside the components. Returns the stop. */
    start(): () => void {
      const stops = [
        persistence.start(),
        watchStepModel(runtime),
        watchSetup(runtime),
        loadAnswerRule(runtime),
        watchOpeningView(runtime, runs.showVariant),
        results.start(),
        comparison.start(),
        live.start(),
        liveSurface.start(),
        playback.start(),
        exports.start(),
        watchFrame(),
        listenForShortcuts(runtime, {
          openCommands: () => store.update((state) => ({ ...state, popover: "commands" })),
          run: () => void runs.start(),
          saveToFile: () => void projects.saveToFile(),
          undo: documents.undo,
          redo: documents.redo,
          fitView: viewer.fitDefaultView,
          // The picks wait behind a comparison.
          usePickedFaces: (key) => !store.getState().comparison && runFaceKey({ store, select, edits, entries, selection, viewer, showForm }, key),
          changeResultView(key) {
            const state = store.getState();
            const commands = state.comparison ? comparisonCommands({ comparison, viewer, exports }, state) : resultViewCommands({ runs, select, viewer, comparison }, state);
            const command = commands.find(({ shortcut }) => shortcut?.toLowerCase() === key);
            if (command && !command.unavailable) command.run();
            return Boolean(command);
          },
          escape() {
            if (store.getState().comparison) comparison.close();
            else if (comparison.cancel()) return;
            // On a phone a table covers what is open in the form.
            else if (matchesMedia(ONE_COLUMN_QUERY) && store.getState().sheet.tab) openSheet(null);
            else if (!selection.escape()) {
              if (store.getState().sheet.tab) openSheet(null);
              else closeForm();
            }
          }
        })
      ];
      return () => stops.reverse().forEach((stop) => stop());
    }
  };
}

function startingState(opened: OpenedProject | null): WorkspaceState {
  const preferences = { singleKeyShortcuts: readSingleKeyShortcuts(), outlineDocked: readOutlineDocked() };
  const state = opened ? settleSettings(withDefaultView(restoredWorkspaceState(opened.record, opened.bundles))) : initialWorkspaceState({ preferences: { themeMode: readAutosavedThemeMode() } });
  return {
    ...state,
    storage: { ...state.storage, preference: readCloudBackupPreference() },
    preferences: { ...state.preferences, ...preferences }
  };
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("This component must be rendered inside a workspace.");
  return workspace;
}

/** One value of the workspace. The component renders again only when it changes. */
export function useWorkspaceState<Selection>(selector: (state: WorkspaceState) => Selection, isEqual?: (left: Selection, right: Selection) => boolean): Selection {
  return useStore(useWorkspace().store, selector, isEqual);
}
