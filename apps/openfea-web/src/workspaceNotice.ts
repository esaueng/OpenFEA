import type { NewEntry } from "./state/openEdits";
import type { StepId } from "./state/steps";

export type WorkspaceNoticeTone = "error" | "warning" | "success";

/**
 * The one workspace-wide notice (2026-09 review D7). Before it, a failed mesh
 * rendered only on the Mesh panel, a failed run only on the Run panel, and a
 * study edit that cleared results left one line in the collapsed log drawer.
 */
export interface WorkspaceNotice {
  /** Stable identity so a dismissal survives re-renders but not a new event. */
  key: string;
  tone: WorkspaceNoticeTone;
  title: string;
  message: string;
  /** Section that can resolve the notice; rendered as a "Go to …" link. */
  step?: StepId;
  stepLabel?: string;
  /** Running again resolves it; rendered as a "Run again" button. */
  rerun?: boolean;
}

export interface WorkspaceNoticeInputs {
  importError?: string | null;
  meshError: string | null;
  meshing: boolean;
  runError: string | null;
  /** The section where the failed run can be put right; the solver settings when it is not known. */
  runErrorStep?: { step: StepId; stepLabel: string } | null;
  solverRunning: boolean;
  /** What was still being set up when the active run started. */
  leftOut?: NewEntry | null;
  /** The edit message that cleared the last results, e.g. `Load updated.` */
  resultsOutdatedBy: string | null;
  /**
   * Monotonic event counter for staleness edits. Dismissals are keyed on
   * (message, sequence): repeating the same edit after a dismiss produces a
   * new key so the banner re-appears instead of staying suppressed.
   */
  resultsOutdatedSequence?: number;
  /** Whether the study is complete enough to run. The run builds a missing mesh itself. */
  canRun: boolean;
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

function rawNoticeFor({ importError, meshError, meshing, runError, runErrorStep, solverRunning, leftOut, resultsOutdatedBy, resultsOutdatedSequence, canRun, openNote, storageWarning, readyRunId }: WorkspaceNoticeInputs): WorkspaceNotice | null {
  if (importError) {
    return { key: `import:${importError}`, tone: "error", title: "Model import failed", message: importError, step: "model", stepLabel: "Geometry" };
  }
  if (meshError && !meshing) {
    return { key: `mesh:${meshError}`, tone: "error", title: "Mesh generation failed", message: meshError, step: "mesh", stepLabel: "Mesh" };
  }
  if (runError && !solverRunning) {
    return { key: `run:${runError}`, tone: "error", title: "Simulation did not complete", message: runError, ...(runErrorStep ?? { step: "run", stepLabel: "Solver settings" }) };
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
  if (resultsOutdatedBy) {
    return {
      key: `outdated:${resultsOutdatedSequence ?? 0}:${resultsOutdatedBy}`,
      tone: "warning",
      title: "Results outdated",
      message: `${resultsOutdatedBy.replace(/\.?$/, ".")} The results shown are from before this change and cannot be reported or exported.`,
      rerun: canRun
    };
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
