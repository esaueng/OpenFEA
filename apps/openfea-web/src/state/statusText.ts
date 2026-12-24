/** The last message of a run that worked. The word of the status bar is the same, so it is not written twice. */
export const RESULTS_READY = "Results ready";

/**
 * Run health comes from the run's own state. The words of the message are only a
 * fallback for a status restored from an earlier session: they cannot tell every
 * refusal of the solver from good news.
 */
export function statusForDisplay(status: string, solverStatus: string) {
  if (solverStatus === "Error") return "Solve failed";
  const normalized = status.toLowerCase();
  if (normalized.includes("openfea core") && /(error|fail|failed|unavailable|not configured|not enabled|not ready)/.test(normalized)) return "Solve failed";
  if (/(could not|failed)/.test(normalized)) return "Needs attention";
  if (solverStatus === "Running") return "Simulating";
  if (solverStatus === "Meshing") return "Meshing";
  if (solverStatus === "Outdated") return "Results outdated";
  if (solverStatus === "Complete") return RESULTS_READY;
  return "Ready";
}

/**
 * What to announce when a solve settles. Only a transition out of "Running" says
 * anything; every other change is carried by the latest message alone.
 */
export function solveOutcomeAnnouncement(previousSolverStatus: string, solverStatus: string): string | null {
  if (previousSolverStatus !== "Running" || solverStatus === "Running") return null;
  if (solverStatus === "Complete") return `${RESULTS_READY}.`;
  if (solverStatus === "Error") return "Simulation failed.";
  return "Simulation stopped.";
}

/**
 * The live region: the latest message, held at one line while a solve or the
 * mesher runs (the answer strip reads their phases out). While the message that was
 * current when a solve ended is still the latest one, the outcome is read out before
 * it. On the screen the word of the status bar says it.
 */
export function liveStatus(status: string, solverStatus: string, solveOutcome: { text: string; status: string } | null): { outcome: string; message: string } {
  if (solverStatus === "Running") return { outcome: "", message: "Simulation running." };
  if (solverStatus === "Meshing") return { outcome: "", message: "Generating the mesh." };
  return { outcome: solveOutcome?.status === status ? solveOutcome.text : "", message: status === RESULTS_READY ? "" : status };
}
