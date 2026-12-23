import type { Study } from "@openfea/schema";
import { selectionRefsFor } from "@openfea/study-core";
import type { StepId } from "./steps";
import { trackUsage } from "../analytics";
import { selectionFaceIds, workingSelectionForNamedSelection } from "../namedSelections";
import { entryOf, STEP_OF } from "./entryCommands";
import type { EntryKind } from "./outline";
import { EMPTY_SELECTION, patchSlice, studyOf, type PlainView, type SelectionState, type WorkspaceState } from "./workspaceState";

/** Shows the part or its mesh in every section of a study; null shows the result again, or the part while there is none. Nothing plays behind them. */
export function withPlainView(state: WorkspaceState, view: PlainView | null, studyId = state.document.activeStudyId): WorkspaceState {
  if (!studyId) return state;
  if (!view && state.viewer.shownCaseId && studyId === state.document.activeStudyId) state = patchSlice(state, "viewer", { shownCaseId: null });
  if ((state.viewer.plainViews[studyId] ?? null) === view) return state;
  const { [studyId]: _left, ...others } = state.viewer.plainViews;
  const still = view && state.playback.playing ? patchSlice(state, "playback", { playing: false }) : state;
  return patchSlice(still, "viewer", { plainViews: view ? { ...others, [studyId]: view } : others });
}

/** Leaves the current step, or the entry open in it. A face picked for one step is not a target for the next; faces marked by their name are, for a support or load. */
export function navigateToStep(state: WorkspaceState, step: StepId): WorkspaceState {
  const { activeStep, openEntry } = state.navigation;
  if (step === activeStep && !openEntry) return state;
  const { namedSelectionId, primaryFaceId, extraRefs } = state.selection;
  const named = !openEntry && namedSelectionId && (step === "supports" || step === "loads");
  return {
    ...state,
    navigation: { ...state.navigation, activeStep: step, openEntry: null },
    selection: named ? { ...EMPTY_SELECTION, namedSelectionId, primaryFaceId, extraRefs, loadPoint: loadPointFor(state, step, primaryFaceId) } : EMPTY_SELECTION
  };
}

/** Where a load acts on a face that was not clicked at a point. */
export function loadPointFor({ document: { displayModel } }: WorkspaceState, step: StepId, faceId: string | null): SelectionState["loadPoint"] {
  return step === "loads" ? displayModel?.faces.find((face) => face.id === faceId)?.center ?? null : null;
}

/** Opens the editor of a support or load and marks its faces in the viewer. */
export function navigateToEntry(state: WorkspaceState, study: Study, kind: EntryKind, id: string): WorkspaceState {
  const entry = entryOf(study, { kind, id });
  if (!entry) return state;
  const opened = navigateToStep(state, STEP_OF[kind]);
  return { ...opened, navigation: { ...opened.navigation, openEntry: { kind, id } }, selection: selectionOfRefs(study, selectionRefsFor(entry)) };
}

/** Only the faces of the entry that is open stay marked, or those chosen for a connection. */
export function withoutPicks(state: WorkspaceState): WorkspaceState {
  const { openEntry } = state.navigation;
  const study = studyOf(state);
  if (openEntry && study) return navigateToEntry(state, study, openEntry.kind, openEntry.id);
  const chosen = state.drafts.connectionPair.filter((ref): ref is string => ref !== null);
  return { ...state, selection: study && chosen.length ? selectionOfRefs(study, chosen) : EMPTY_SELECTION };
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
