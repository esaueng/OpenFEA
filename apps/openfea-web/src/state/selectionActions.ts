import type { DisplayFace, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, STUDY_TYPES } from "@openfea/study-core";
import { bearingAxis, isApartFromCylinder, otherFacesOfCylinder } from "../bearingFaces";
import type { NamedSelectionManagerActions } from "../components/panels/NamedSelectionsDialog";
import { EMPTY_CONNECTION_PAIR, pickConnectionFace, type ConnectionPair } from "../connections";
import { applyFacePick, selectionCountLabel, toggleAdditionalRef, workingSelectionFaceIds, type FacePick } from "../components/viewer/selection";
import { createNamedFaceSelection, deleteNamedSelection, faceSelectionForFace, faceSelectionLookup, managedNamedSelections, namedSelectionFacesFor, renameNamedSelection, selectionFaceIds, workingSelectionForNamedSelection } from "../namedSelections";
import { nextSelectedPayloadObject } from "../payloadSelection";
import { stepFaceRecordForId } from "../stepFaces";
import type { PayloadObjectSelection } from "../workspaceViewTypes";
import type { DocumentActions } from "./documentActions";
import { navigateToEntry, navigateToStep, selectionOfRefs, trackStep, withoutPicks } from "./navigation";
import type { EntryKind } from "./outline";
import type { WorkspaceRuntime } from "./runtime";
import { stepRegistryOf } from "./stepRegistry";
import type { StepId } from "./steps";
import { patchedStudy } from "./studyEdit";
import { patchSlice, studyOf, withMessage, type SelectionState, type WorkspaceState } from "./workspaceState";

type Point = [number, number, number];

export type SelectionActions = ReturnType<typeof createSelectionActions>;

export function createSelectionActions(runtime: WorkspaceRuntime, documentActions: Pick<DocumentActions, "editStudy">) {
  const { store, edits } = runtime;

  return {
    /** False when an open edit has to be corrected first. */
    goToStep(step: StepId): boolean {
      const { activeStep, openEntry } = store.getState().navigation;
      if (step === activeStep && !openEntry) return true;
      return edits.finishStep(() => {
        if (step !== activeStep) trackStep(step);
        store.update((state) => navigateToStep(state, step));
      });
    },

    /** Opens the editor of a support or load, and marks the faces it acts on. */
    openEntry(kind: EntryKind, id: string): void {
      const { openEntry } = store.getState().navigation;
      if (openEntry?.kind === kind && openEntry.id === id) return;
      edits.finishStep(() => store.update((state) => {
        const study = studyOf(state);
        return study ? navigateToEntry(state, study, kind, id) : state;
      }));
    },

    closeEntry(): void {
      store.update((state) => (state.navigation.openEntry ? navigateToStep(state, state.navigation.activeStep) : state));
    },

    /**
     * Select, then act: a pick only chooses the face, and its card or a panel acts on it.
     * While joining bodies, a pick without a card chooses one side of the connection.
     */
    pickFace(face: DisplayFace, point?: Point, payloadObject?: PayloadObjectSelection, { intent, card = null }: FacePick = { intent: "replace" }): void {
      store.update((state) => {
        const { activeStep, openEntry } = state.navigation;
        if (activeStep === "connections" && !card) return pickedConnectionFace(state, face);
        if (intent === "keep") return patchSelection(state, { card });
        const isPayloadPick = activeStep === "loads" && state.drafts.loadType === "gravity";
        const study = studyOf(state);
        if (intent === "replace" || isPayloadPick || !study) return patchSelection(pickedFace(state, face, point, payloadObject, isPayloadPick), { card });
        if (openEntry) {
          const entry = STUDY_TYPES[study.type].terms[openEntry.kind];
          return withMessage(state, `Faces cannot be added to the selection while a ${entry} is edited. Click one by itself to move the ${entry} there, or close the form to select several.`);
        }
        const toggled = toggledFace(state, face, point);
        return patchSelection(toggled, { card: toggled.selection.primaryFaceId ? card : null });
      });
    },

    setConnectionPair(pair: ConnectionPair): void {
      store.update((state) => withConnectionPair(state, pair));
    },

    toggleAdditionalRef(selectionRef: string): void {
      store.update((state) => patchSelection(state, toggleAdditionalRef(state.selection, selectionRef)));
    },

    /** Escape, or a click on empty space. What the open editor acts on stays marked. */
    clearPicks(): void {
      store.update((state) => {
        const { navigation: { openEntry }, selection, drafts } = state;
        if (openEntry) {
          const back = withoutPicks(state);
          const { primaryFaceId, extraRefs } = back.selection;
          return primaryFaceId !== selection.primaryFaceId || extraRefs.length !== selection.extraRefs.length ? withMessage(back, "Selection cleared.") : back;
        }
        const picked = selection.primaryFaceId || selection.extraRefs.length || selection.payloadObject || drafts.connectionPair !== EMPTY_CONNECTION_PAIR;
        return picked ? withMessage(withConnectionPair(state, EMPTY_CONNECTION_PAIR), "Selection cleared.") : state;
      });
    },

    /** The picked faces have been used. */
    releasePicks(): void {
      store.update(withoutPicks);
    },

    closeCard(): void {
      store.update((state) => (state.selection.card ? patchSelection(state, {}) : state));
    },

    createNamedSelection(name: string): string | null {
      const state = store.getState();
      const study = studyOf(state);
      if (!study) return null;
      const faces = namedSelectionFacesFor(study, runtime.select.workingFaceIds(state), state.document.displayModel?.faces ?? [], (faceId) => stepFingerprint(state, faceId));
      const created = createNamedFaceSelection(study, name, faces, crypto.randomUUID());
      if (!created.ok) return created.error;
      editNamedSelections("Save named selection", created.namedSelections, `Named selection ${created.selection.name} saved with ${faces.length} face${faces.length === 1 ? "" : "s"}.`);
      // The working selection is now exactly the saved one, so the next Add reuses it.
      store.update((current) => patchSlice(current, "selection", { namedSelectionId: created.selection.id }));
      return null;
    },

    renameNamedSelection(selectionId: string, name: string): string | null {
      const study = studyOf(store.getState());
      if (!study) return null;
      const renamed = renameNamedSelection(study, selectionId, name);
      if (!renamed.ok) return renamed.error;
      editNamedSelections("Rename named selection", renamed.namedSelections, `Named selection renamed to ${renamed.selection.name}.`);
      return null;
    },

    deleteNamedSelection(selectionId: string): string | null {
      const study = studyOf(store.getState());
      if (!study) return null;
      const deleted = deleteNamedSelection(study, selectionId);
      if (!deleted.ok) return deleted.error;
      const name = managedNamedSelections(study).find((item) => item.id === selectionId)?.name ?? "Named selection";
      editNamedSelections("Delete named selection", deleted.namedSelections, `Named selection ${name} deleted.`);
      store.update((state) => (state.selection.namedSelectionId === selectionId ? patchSlice(state, "selection", { namedSelectionId: null }) : state));
      return null;
    },

    useNamedSelection(selectionId: string): void {
      store.update((state) => {
        const study = studyOf(state);
        const next = study && workingSelectionForNamedSelection(study, selectionId);
        if (!study || !next) return state;
        const name = managedNamedSelections(study).find((item) => item.id === selectionId)?.name ?? "Named selection";
        return withMessage(
          patchSelection(state, { ...next, loadPoint: loadPointFor(state, next.primaryFaceId) }),
          `${name} selected. ${selectionCountLabel(selectionFaceIds(study, selectionId).length)}.`
        );
      });
    }
  };

  function editNamedSelections(label: string, namedSelections: Study["namedSelections"], message: string): void {
    const { card } = store.getState().selection;
    documentActions.editStudy(label, (study) => ({ study: patchedStudy(study, { namedSelections }), message }));
    // The faces are as they were, and their card shows the name.
    store.update((state) => patchSlice(state, "selection", { card }));
  }
}

/** The manager the Supports and Loads panels take, for the current selection. */
export function namedSelectionManager(boundSelectionId: string | null, faceLabels: ReadonlyMap<string, string>, workingFaceIds: readonly string[], actions: SelectionActions): NamedSelectionManagerActions {
  return {
    selectedFaceNames: workingFaceIds.map((faceId) => faceLabels.get(faceId) ?? faceId),
    boundSelectionId,
    onCreate: actions.createNamedSelection,
    onRename: actions.renameNamedSelection,
    onDelete: actions.deleteNamedSelection,
    onUse: actions.useNamedSelection
  };
}

function patchSelection(state: WorkspaceState, patch: Partial<SelectionState>): WorkspaceState {
  return patchSlice(state, "selection", { card: null, ...patch });
}

function pickedFace(state: WorkspaceState, face: DisplayFace, point: Point | undefined, payloadObject: PayloadObjectSelection | undefined, isPayloadPick: boolean): WorkspaceState {
  const study = studyOf(state);
  const { activeStep } = state.navigation;
  const { selection } = state;
  const extraRefs = study ? refsBeside(state, study, face) : [];
  const samePick = selection.primaryFaceId === face.id && extraRefs.length === selection.extraRefs.length;
  const picked = patchSelection(withDisplayFace(state, face), {
    primaryFaceId: face.id,
    extraRefs,
    namedSelectionId: samePick ? selection.namedSelectionId : null,
    payloadObject: nextSelectedPayloadObject({ activeStep, draftLoadType: state.drafts.loadType, current: state.selection.payloadObject, payloadObject }),
    loadPoint: (isPayloadPick ? payloadObject?.center ?? state.selection.payloadObject?.center : undefined) ?? point ?? face.center
  });
  return withMessage(picked, `${face.label} selected.`);
}

/** What stays picked beside a face that is picked by itself. A bearing load acts on its hole or pin as a whole, so another click on it keeps the rest of it. */
function refsBeside(state: WorkspaceState, study: Study, face: DisplayFace): readonly string[] {
  const { selection, drafts: { loadEdit, loadType } } = state;
  const lookup = faceSelectionLookup(study);
  const { extraRefs } = applyFacePick(selection, face.id, "replace", lookup).selection;
  if (state.navigation.activeStep !== "loads" || !LOAD_DEFINITIONS[loadEdit?.type ?? loadType].acrossCylinder) return extraRefs;
  const chosenIds = workingSelectionFaceIds(selection, lookup);
  const chosen = (state.document.displayModel?.faces ?? []).filter(({ id }) => chosenIds.includes(id));
  if (selection.primaryFaceId) return otherFacesOfCylinder([face], chosen).flatMap(({ id }) => lookup.refForFace(id) ?? []);
  // One pin may run through several holes on one axis: those ticked before the first pick stay.
  return bearingAxis([...chosen, face]) || !isApartFromCylinder(chosen, face) ? extraRefs : [];
}

function withConnectionPair(state: WorkspaceState, pair: ConnectionPair): WorkspaceState {
  const study = studyOf(state);
  if (!study) return state;
  const chosen = pair.filter((ref): ref is string => ref !== null);
  return patchSlice({ ...state, selection: selectionOfRefs(study, chosen) }, "drafts", { connectionPair: chosen.length ? pair : EMPTY_CONNECTION_PAIR });
}

function pickedConnectionFace(state: WorkspaceState, face: DisplayFace): WorkspaceState {
  const study = studyOf(state);
  const ref = study && faceSelectionForFace(study, face.id)?.id;
  if (!ref) return withMessage(state, `${face.label} cannot be connected.`);
  const pair = pickConnectionFace(state.drafts.connectionPair, ref);
  return withMessage(withConnectionPair(state, pair), pair.includes(ref) ? `${face.label} selected.` : `${face.label} removed from the selection.`);
}

function toggledFace(state: WorkspaceState, face: DisplayFace, point: Point | undefined): WorkspaceState {
  const study = studyOf(state);
  if (!study) return state;
  const lookup = faceSelectionLookup(study);
  const { selection: next, outcome } = applyFacePick(state.selection, face.id, "toggle", lookup);
  const primaryChanged = next.primaryFaceId !== state.selection.primaryFaceId;
  const loadPoint = state.navigation.activeStep === "loads" && next.primaryFaceId === face.id ? point ?? face.center : loadPointFor(state, next.primaryFaceId);
  const toggled = patchSelection(withDisplayFace(state, face), {
    primaryFaceId: next.primaryFaceId,
    extraRefs: next.extraRefs,
    namedSelectionId: next.namedSelectionId,
    ...(primaryChanged ? { loadPoint } : {})
  });
  const count = selectionCountLabel(workingSelectionFaceIds(next, lookup).length);
  switch (outcome) {
    case "unavailable": return withMessage(toggled, `${face.label} cannot join a multi-face selection; pick it on its own.`);
    case "removed": return withMessage(toggled, `${face.label} removed from the selection. ${count}.`);
    case "added": return withMessage(toggled, `${face.label} added to the selection. ${count}.`);
    case "primary":
    case "unchanged":
      return withMessage(toggled, `${face.label} selected.`);
  }
}

/** Remembers a face the viewer found on the model that the display list did not have yet. */
function withDisplayFace(state: WorkspaceState, face: DisplayFace): WorkspaceState {
  const { displayModel } = state.document;
  if (!displayModel || displayModel.faces.some((item) => item.id === face.id)) return state;
  return patchSlice(state, "document", { displayModel: { ...displayModel, faces: [...displayModel.faces, face] } });
}

function loadPointFor(state: WorkspaceState, faceId: string | null): Point | null {
  if (state.navigation.activeStep !== "loads") return null;
  return state.document.displayModel?.faces.find((face) => face.id === faceId)?.center ?? null;
}

/** A STEP face's B-rep fingerprint, the identity named selections persist. */
function stepFingerprint(state: WorkspaceState, faceId: string): string | null {
  const registry = stepRegistryOf(state);
  return registry ? stepFaceRecordForId(registry, faceId)?.fingerprint ?? null : null;
}
