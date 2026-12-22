import type { StepId } from "./components/StepNav";

export type WorkspaceNoticeTone = "error" | "warning";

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
  /** Step that can resolve the notice; rendered as a "Go to …" link and a rail badge. */
  step?: StepId;
  stepLabel?: string;
}

export interface WorkspaceNoticeInputs {
  importError?: string | null;
  meshError: string | null;
  meshing: boolean;
  runError: string | null;
  solverRunning: boolean;
  /** The edit message that cleared the last results, e.g. `Load updated.` */
  resultsOutdatedBy: string | null;
  /**
   * Monotonic event counter for staleness edits. Dismissals are keyed on
   * (message, sequence): repeating the same edit after a dismiss produces a
   * new key so the banner re-appears instead of staying suppressed.
   */
  resultsOutdatedSequence?: number;
  /**
   * Whether the study's mesh is complete. An edit that clears the mesh leaves
   * nothing to re-run until it is regenerated, so the outdated-results notice
   * then points at Mesh rather than Run. Omitted means "assume complete".
   */
  meshReady?: boolean;
  /** A consequence of opening a file the user must act on, e.g. a mesh that was not restored. */
  openNote?: string | null;
  /** What this browser could not keep, so the user can save a file before closing the page. */
  storageWarning?: string | null;
  dismissedKey: string | null;
}

export function workspaceNoticeFor(inputs: WorkspaceNoticeInputs): WorkspaceNotice | null {
  const notice = rawNoticeFor(inputs);
  if (!notice || notice.key === inputs.dismissedKey) return null;
  return notice;
}

function rawNoticeFor({ importError, meshError, meshing, runError, solverRunning, resultsOutdatedBy, resultsOutdatedSequence, meshReady = true, openNote, storageWarning }: WorkspaceNoticeInputs): WorkspaceNotice | null {
  if (importError) {
    return { key: `import:${importError}`, tone: "error", title: "Model import failed", message: importError, step: "model", stepLabel: "Model" };
  }
  if (meshError && !meshing) {
    return { key: `mesh:${meshError}`, tone: "error", title: "Mesh generation failed", message: meshError, step: "mesh", stepLabel: "Mesh" };
  }
  if (runError && !solverRunning) {
    return { key: `run:${runError}`, tone: "error", title: "Simulation did not complete", message: runError, step: "run", stepLabel: "Run" };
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
      message: `${resultsOutdatedBy.replace(/\.?$/, ".")} The results shown are from before this change and cannot be reported or exported. ${meshReady ? "Re-run to update them." : "Regenerate the mesh, then re-run to update them."}`,
      // "Go to Run" dead-ended when the same edit had also cleared the mesh.
      ...(meshReady ? { step: "run" as const, stepLabel: "Run" } : { step: "mesh" as const, stepLabel: "Mesh" })
    };
  }
  return null;
}
