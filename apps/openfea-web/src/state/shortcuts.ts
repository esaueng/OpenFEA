import { isEditableShortcutTarget, workflowStepForShortcut } from "../appShellState";
import type { WorkspaceRuntime } from "./runtime";
import { studyOf } from "./workspaceState";
import type { StepId } from "../components/StepNav";

export interface ShortcutActions {
  saveToFile: () => void;
  undo: () => void;
  redo: () => void;
  fitView: () => void;
  goToStep: (step: StepId) => void;
}

/** Listens for the workspace's keys. Every key acts on the state at the moment it is pressed. */
export function listenForShortcuts({ store }: WorkspaceRuntime, actions: ShortcutActions, target: Window = window): () => void {
  function handle(event: KeyboardEvent): void {
    const state = store.getState();
    if (!state.document.project || !state.document.displayModel) return;
    const key = event.key.toLowerCase();
    const editing = isEditableShortcutTarget(event.target as HTMLElement | null);
    if (event.metaKey || event.ctrlKey) {
      // Saving works even while typing, so the request is never silently dropped.
      if (key === "s") {
        event.preventDefault();
        actions.saveToFile();
      } else if (!editing && !state.navigation.homeRequested && (key === "z" || (key === "y" && event.ctrlKey))) {
        event.preventDefault();
        if (key === "y" || event.shiftKey) actions.redo();
        else actions.undo();
      }
      return;
    }
    // Single keys can be switched off (WCAG 2.1.4) and never reach behind a dialog.
    if (event.altKey || editing || state.navigation.homeRequested || !state.preferences.singleKeyShortcuts || target.document.querySelector('[role="dialog"]')) return;
    if (key === "h") {
      event.preventDefault();
      actions.fitView();
      return;
    }
    const study = studyOf(state);
    const step = study && workflowStepForShortcut(key, state.navigation.activeStep, { meshStatus: study.meshSettings.status, studyType: study.type });
    if (!step) return;
    event.preventDefault();
    actions.goToStep(step);
  }
  target.addEventListener("keydown", handle);
  return () => target.removeEventListener("keydown", handle);
}

const SINGLE_KEY_STORAGE_KEY = "opencae.shortcuts.singleKey";

export function readSingleKeyShortcuts(): boolean {
  try {
    return window.localStorage.getItem(SINGLE_KEY_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function rememberSingleKeyShortcuts(enabled: boolean): void {
  try {
    window.localStorage.setItem(SINGLE_KEY_STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // The choice still holds until the page closes.
  }
}
