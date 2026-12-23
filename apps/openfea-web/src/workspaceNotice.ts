import type { NewEntry } from "./state/openEdits";
import type { StepId } from "./state/steps";

export type WorkspaceNoticeTone = "error" | "warning" | "success";

/** The one notice over the view. What is wrong with the study itself is in the answer strip. */
export interface WorkspaceNotice {
  /** Stable identity so a dismissal survives re-renders but not a new event. */
  key: string;
  tone: WorkspaceNoticeTone;
  title: string;
  message: string;
  /** Section that can resolve the notice; rendered as a "Go to …" link. */
  step?: StepId;
  stepLabel?: string;
}

export interface WorkspaceNoticeInputs {
  importError?: string | null;
  /** What was asked for and did not happen, apart from a run or a mesh: the answer strip has those. */
  failed?: { title: string; message: string } | null;
  solverRunning: boolean;
  /** What was still being set up when the active run started. */
  leftOut?: NewEntry | null;
  /** A consequence of opening a file the user must act on, e.g. a mesh that was not restored. */
  openNote?: string | null;
  /** What this browser could not keep, so the user can save a file before closing the page. */
  storageWarning?: string | null;
  /** The run whose results were not opened because a form was in use. */
  readyRunId?: string | null;
  dismissedKey: string | null;
}

export function workspaceNoticeFor(inputs: WorkspaceNoticeInputs): WorkspaceNotice | null {
  const notice = rawNoticeFor(inputs);
  if (!notice || notice.key === inputs.dismissedKey) return null;
  return notice;
}

function rawNoticeFor({ importError, failed, solverRunning, leftOut, openNote, storageWarning, readyRunId }: WorkspaceNoticeInputs): WorkspaceNotice | null {
  if (importError) {
    return { key: `import:${importError}`, tone: "error", title: "Model import failed", message: importError, step: "model", stepLabel: "Geometry" };
  }
  if (failed) {
    return { key: `failed:${failed.message}`, tone: "error", ...failed };
  }
  if (leftOut && solverRunning) {
    return {
      key: `left-out:${leftOut.noun}`,
      tone: "warning",
      title: "Not part of this run",
      message: `The new ${leftOut.noun} was not added before the run started. To include it, press ${leftOut.button} and run again.`
    };
  }
  if (storageWarning) {
    return { key: `storage:${storageWarning}`, tone: "warning", title: "Not saved in this browser", message: storageWarning };
  }
  if (openNote) {
    return { key: `open:${openNote}`, tone: "warning", title: "Opened from file", message: openNote, step: "mesh", stepLabel: "Mesh" };
  }
  if (readyRunId) {
    return {
      key: `ready:${readyRunId}`,
      tone: "success",
      title: "Results are ready",
      message: "They do not include what is still open in a form. An edit is saved when you go to Results and makes them outdated, so cancel it first if you want to keep them. Something new stays out until you add it.",
      step: "results",
      stepLabel: "Results"
    };
  }
  return null;
}
