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
  /** A consequence of opening a file the user must act on, e.g. a mesh that was not restored. */
  openNote?: string | null;
  /** What this browser could not keep, so the user can save a file before closing the page. */
  storageWarning?: string | null;
  /** The run whose results were not opened because the user was typing. */
  readyRunId?: string | null;
  dismissedKey: string | null;
}

export function workspaceNoticeFor(inputs: WorkspaceNoticeInputs): WorkspaceNotice | null {
  const notice = rawNoticeFor(inputs);
  if (!notice || notice.key === inputs.dismissedKey) return null;
  return notice;
}

function rawNoticeFor({ importError, failed, openNote, storageWarning, readyRunId }: WorkspaceNoticeInputs): WorkspaceNotice | null {
  if (importError) {
    return { key: `import:${importError}`, tone: "error", title: "Model import failed", message: importError, step: "model", stepLabel: "Geometry" };
  }
  if (failed) {
    return { key: `failed:${failed.message}`, tone: "error", ...failed };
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
      message: "You were typing, so they were not opened over your work. They do not include what you change now.",
      step: "results",
      stepLabel: "Results"
    };
  }
  return null;
}
