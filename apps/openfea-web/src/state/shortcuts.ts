import { isEditableShortcutTarget } from "../appShellState";
import type { WorkspaceRuntime } from "./runtime";
import { visibleSteps, type StepId } from "./steps";
import { studyOf } from "./workspaceState";

export interface ShortcutActions {
  openCommands: () => void;
  run: () => void;
  saveToFile: () => void;
  undo: () => void;
  redo: () => void;
  fitView: () => void;
  goToStep: (step: StepId) => void;
  /** Uses the picked faces; false when the key does not. */
  usePickedFaces: (key: string) => boolean;
  /** Changes how the result on the part is shown; false when the key does not. */
  changeResultView: (key: string) => boolean;
  /** Clears the picked faces, or else closes the sheet. */
  escape: () => void;
}

/** Boxes and sliders, which have no use for Escape or Undo of their own, as a field with text has. */
const WITHOUT_TEXT = ':is([type="checkbox"], [type="radio"], [type="range"])';

/** What Escape closes first. */
const CLOSED_BY_ESCAPE = '[role="dialog"], [role="menu"], [role="tooltip"]';

/** Listens for the workspace's keys. Every key acts on the state at the moment it is pressed. */
export function listenForShortcuts({ store }: WorkspaceRuntime, actions: ShortcutActions, target: Window = window): () => void {
  function handle(event: KeyboardEvent): void {
    const state = store.getState();
    if (!state.document.project || !state.document.displayModel) return;
    const key = event.key.toLowerCase();
    const editing = isEditableShortcutTarget(event.target as HTMLElement | null);
    const inDialog = target.document.querySelector('[role="dialog"]') !== null;
    const hasOwnUndo = editing && !(event.target as HTMLElement).matches(`select, ${WITHOUT_TEXT}`);
    if (event.metaKey || event.ctrlKey) {
      // Saving works even while typing, so the request is never silently dropped.
      if (key === "s") {
        event.preventDefault();
        actions.saveToFile();
      } else if (key === "enter" && !state.navigation.homeRequested && !inDialog) {
        event.preventDefault();
        actions.run();
      } else if (key === "k" && !state.navigation.homeRequested && !inDialog) {
        event.preventDefault();
        actions.openCommands();
      } else if (!hasOwnUndo && !state.navigation.homeRequested && !inDialog && (key === "z" || (key === "y" && event.ctrlKey))) {
        event.preventDefault();
        if (key === "y" || event.shiftKey) actions.redo();
        else actions.undo();
      }
      return;
    }
    if (key === "escape") {
      const needsKey = editing && !(event.target as HTMLElement).matches(WITHOUT_TEXT);
      if (!needsKey && !state.navigation.homeRequested && !state.popover && !target.document.querySelector(CLOSED_BY_ESCAPE)) actions.escape();
      return;
    }
    // Single keys can be switched off (WCAG 2.1.4) and never reach behind a dialog.
    if (event.altKey || editing || state.navigation.homeRequested || !state.preferences.singleKeyShortcuts || inDialog) return;
    if (key === "h") {
      event.preventDefault();
      actions.fitView();
      return;
    }
    if (actions.usePickedFaces(key) || actions.changeResultView(key)) {
      event.preventDefault();
      return;
    }
    const study = studyOf(state);
    const step = study && stepForShortcut(key, state.navigation.activeStep, visibleSteps(study, state.viewer.modelBodies.length));
    if (!step) return;
    event.preventDefault();
    actions.goToStep(step);
  }
  target.addEventListener("keydown", handle);
  return () => target.removeEventListener("keydown", handle);
}

/** N opens the section after this one in the outline. */
export function stepForShortcut(key: string, activeStep: StepId, steps: readonly StepId[]): StepId | null {
  const index = steps.indexOf(activeStep);
  return key.toLowerCase() !== "n" || index < 0 ? null : steps[index + 1] ?? null;
}

const SINGLE_KEY_STORAGE_KEY = "opencae.shortcuts.singleKey";
const OUTLINE_STORAGE_KEY = "opencae.outline.docked";

export const readSingleKeyShortcuts = () => readSwitch(SINGLE_KEY_STORAGE_KEY);
export const rememberSingleKeyShortcuts = (enabled: boolean) => rememberSwitch(SINGLE_KEY_STORAGE_KEY, enabled);
export const readOutlineDocked = () => readSwitch(OUTLINE_STORAGE_KEY);
export const rememberOutlineDocked = (docked: boolean) => rememberSwitch(OUTLINE_STORAGE_KEY, docked);

/** A choice kept on this device. On until it is switched off. */
function readSwitch(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

function rememberSwitch(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? "on" : "off");
  } catch {
    // The choice still holds until the page closes.
  }
}
