import type { StepId } from "../components/StepNav";
import { trackUsage } from "../analytics";
import { EMPTY_SELECTION, patchSlice, type WorkspaceState } from "./workspaceState";

/** Opens a step and the view that belongs to it. */
export function openStep(state: WorkspaceState, step: StepId): WorkspaceState {
  const viewMode = step === "results" ? "results" : step !== "model" && state.viewer.viewMode === "results" ? "model" : state.viewer.viewMode;
  if (step === state.navigation.activeStep && viewMode === state.viewer.viewMode) return state;
  return patchSlice(patchSlice(state, "navigation", { activeStep: step }), "viewer", { viewMode });
}

/** Leaves the current step for another. A face picked for one step is not a target for the next. */
export function navigateToStep(state: WorkspaceState, step: StepId): WorkspaceState {
  return step === state.navigation.activeStep ? state : openStep({ ...state, selection: EMPTY_SELECTION }, step);
}

export function withDefaultView(state: WorkspaceState): WorkspaceState {
  return patchSlice(state, "viewer", { viewAxis: null, fitSignal: state.viewer.fitSignal + 1 });
}

export function trackStep(step: StepId): void {
  switch (step) {
    case "model": return trackUsage("workflow_model");
    case "mesh": return trackUsage("workflow_mesh");
    case "run": return trackUsage("workflow_run");
    case "results": return trackUsage("workflow_results");
    case "material":
    case "supports":
    case "loads":
      return trackUsage("workflow_setup");
  }
}
