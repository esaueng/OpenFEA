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
  if (solverStatus === "Complete") return "Results ready";
  return "Ready";
}

/**
 * What to announce when a solve settles. Only a transition out of "Running" says
 * anything; every other change is carried by the latest message alone.
 */
export function solveOutcomeAnnouncement(previousSolverStatus: string, solverStatus: string): string | null {
  if (previousSolverStatus !== "Running" || solverStatus === "Running") return null;
  if (solverStatus === "Complete") return "Simulation complete. Results are ready.";
  if (solverStatus === "Error") return "Simulation failed.";
  return "Simulation stopped.";
}

/**
 * The text of the live region: the latest message, held at one line
 * while a solve or the mesher runs (the answer strip reads their phases out), and
 * prefixed with the solve outcome while the message that was current when the
 * solve ended is still the latest one.
 */
export function liveStatusMessage(status: string, solverStatus: string, solveOutcome: { text: string; status: string } | null): string {
  if (solverStatus === "Running") return "Simulation running.";
  if (solverStatus === "Meshing") return "Generating the mesh.";
  if (solveOutcome && solveOutcome.status === status) return status ? `${solveOutcome.text} ${status}` : solveOutcome.text;
  return status;
}
