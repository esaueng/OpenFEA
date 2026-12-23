import type { Study } from "@openfea/schema";
import { selectionRefsFor } from "@openfea/study-core";
import type { StepId } from "./steps";
import { trackUsage } from "../analytics";
import { selectionFaceIds, workingSelectionForNamedSelection } from "../namedSelections";
import type { EntryKind } from "./outline";
import { EMPTY_SELECTION, patchSlice, type SelectionState, type WorkspaceState } from "./workspaceState";

/** Opens a step and the view that belongs to it. */
export function openStep(state: WorkspaceState, step: StepId): WorkspaceState {
  const viewMode = step === "results" ? "results" : step !== "model" && state.viewer.viewMode === "results" ? "model" : state.viewer.viewMode;
  if (step === state.navigation.activeStep && viewMode === state.viewer.viewMode) return state;
  return patchSlice(patchSlice(state, "navigation", { activeStep: step }), "viewer", { viewMode });
}

/** Leaves the current step, or the entry open in it. A face picked for one step is not a target for the next. */
export function navigateToStep(state: WorkspaceState, step: StepId): WorkspaceState {
  const { activeStep, openEntry } = state.navigation;
  if (step === activeStep && !openEntry) return state;
  return openStep({ ...state, navigation: { ...state.navigation, openEntry: null }, selection: EMPTY_SELECTION }, step);
}

/** Opens the editor of a support or load and marks its faces in the viewer. */
export function navigateToEntry(state: WorkspaceState, study: Study, kind: EntryKind, id: string): WorkspaceState {
  const entry = (kind === "support" ? study.constraints : study.loads).find((item) => item.id === id);
  if (!entry) return state;
  const opened = navigateToStep(state, kind === "support" ? "supports" : "loads");
  return { ...opened, navigation: { ...opened.navigation, openEntry: { kind, id } }, selection: selectionOfRefs(study, selectionRefsFor(entry)) };
}

/** Marks every face the refs stand for. */
export function selectionOfRefs(study: Study, refs: readonly string[]): SelectionState {
  const [firstRef, ...otherRefs] = refs;
  const faces = firstRef === undefined ? {} : workingSelectionForNamedSelection(study, firstRef) ?? { primaryFaceId: selectionFaceIds(study, firstRef)[0] ?? null };
  return { ...EMPTY_SELECTION, ...faces, ...(otherRefs.length ? { extraRefs: [...("extraRefs" in faces ? faces.extraRefs : []), ...otherRefs] } : {}) };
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
    case "connections":
    case "goal":
      return trackUsage("workflow_setup");
  }
}
