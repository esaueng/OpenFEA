import type { DisplayFace, Study } from "@openfea/schema";
import { connectionProblem, EMPTY_CONNECTION_PAIR, isConnected, newConnection, pickConnectionFace, type ConnectionPair } from "../connections";
import { applyFacePick, selectionCountLabel, workingSelectionFaceIds, type FacePick } from "../components/viewer/selection";
import { inPointerWords } from "../hooks/useMediaQuery";
import { createNamedFaceSelection, deleteNamedSelection, faceSelectionForFace, faceSelectionLookup, managedNamedSelections, namedSelectionFacesFor, renameNamedSelection, selectionFaceIds, workingSelectionForNamedSelection } from "../namedSelections";
import { stepFaceRecordForId } from "../stepFaces";
import type { PayloadObjectSelection } from "../workspaceViewTypes";
import type { DocumentActions } from "./documentActions";
import type { EntryActions } from "./entryActions";
import { loadPointFor, navigateToEntry, navigateToStep, selectionOfRefs, trackStep, withoutPicks } from "./navigation";
import type { EntryKind } from "./outline";
import { say, type WorkspaceRuntime } from "./runtime";
import { stepRegistryOf } from "./stepRegistry";
import type { StepId } from "./steps";
import { patchedStudy } from "./studyEdit";
import { EMPTY_SELECTION, patchSlice, studyOf, withForm, withMessage, withNews, type SelectionState, type WorkspaceState } from "./workspaceState";

type Point = [number, number, number];

export type SelectionActions = ReturnType<typeof createSelectionActions>;

export function createSelectionActions(runtime: WorkspaceRuntime, documentActions: Pick<DocumentActions, "editStudy" | "setConnections">, entries: Pick<EntryActions, "toggleFace" | "escape">) {
  const { store, edits } = runtime;

  /** A click on empty space. What the open entry acts on stays marked. Returns whether something else was picked. */
  function clearPicks(): boolean {
    const state = store.getState();
    const { selection, drafts, navigation: { openEntry } } = state;
    const left = openEntry ? withoutPicks(state).selection : EMPTY_SELECTION;
    const picked = left.primaryFaceId !== selection.primaryFaceId || left.extraRefs.join() !== selection.extraRefs.join() || drafts.connectionPair !== EMPTY_CONNECTION_PAIR;
    if (!picked && !selection.card) return false;
    store.update((current) => {
      const cleared = { ...withConnectionPair(current, EMPTY_CONNECTION_PAIR), selection: left };
      return picked ? withMessage(cleared, "Selection cleared.") : cleared;
    });
    return true;
  }

  /** The second face of a pair completes it. A pair that cannot be connected stays, and its panel says why. */
  function connectPair(): void {
    const state = store.getState();
    const study = studyOf(state);
    const { connectionPair, connectionType } = state.drafts;
    const [first, second] = connectionPair;
    if (!study || !first || !second || isConnected(study, connectionPair) || connectionProblem(study, state.viewer.modelBodies, connectionPair)) return;
    documentActions.setConnections([...study.contacts, newConnection(connectionType, first, second)]);
  }

  return {
    goToStep(step: StepId): void {
      const { activeStep, openEntry } = store.getState().navigation;
      if (step === activeStep && !openEntry) return;
      edits.leave(() => {
        if (step !== activeStep) trackStep(step);
        store.update((state) => navigateToStep(state, step));
      });
    },

    /** Marks the faces of named selections on the part. None takes every mark away. */
    markSurfaces(refs: readonly string[]): void {
      store.update((state) => ({ ...state, selection: selectionOfRefs(studyOf(state)!, refs) }));
    },

    /** Opens the form of a support or load, and marks the faces it acts on. */
    openEntry(kind: EntryKind, id: string): void {
      const { openEntry } = store.getState().navigation;
      if (openEntry?.kind === kind && openEntry.id === id) return;
      edits.leave(() => store.update((state) => {
        const study = studyOf(state);
        return study ? navigateToEntry(state, study, kind, id) : state;
      }));
    },

    /**
     * Select, then act: a pick only chooses the face, and its card or a panel acts on it.
     * With Ctrl or Cmd it is added to the open entry, or taken off it, while something on screen says that it is open.
     * While joining bodies, a pick without a card chooses one side of the connection. Where the form that says so is out of sight, it only brings that back.
     * While faces are added to the picked ones, every pick adds one or takes it away.
     */
    pickFace(face: DisplayFace, point?: Point, payloadObject?: PayloadObjectSelection, { intent, card = null }: FacePick = { intent: "replace" }): void {
      const { selection: { card: openCard } } = store.getState();
      const openEntry = runtime.select.shownEntry(store.getState());
      const adding = openCard?.adding === true;
      if (intent === "toggle" && openEntry && !adding) {
        store.update((state) => withDisplayFace(state, face));
        entries.toggleFace(openEntry, face);
        return;
      }
      if (!adding && !card && store.getState().navigation.activeStep === "connections" && runtime.select.shownStep(store.getState()) === null) {
        return edits.change((state) => withMessage(withForm(state), inPointerWords("Click the two faces to connect.")));
      }
      store.update((state) => {
        if (!adding) {
          if (state.navigation.activeStep === "connections" && !card) return pickedConnectionFace(state, face);
          if (intent === "keep") return patchSelection(state, { card });
          if (intent === "replace" || !studyOf(state)) return patchSelection(pickedFace(state, face, point, payloadObject), { card });
        }
        const toggled = toggledFace(state, face, point);
        const place = adding ? { at: card?.at ?? face.center, behind: [], adding } : card;
        return patchSelection(toggled, { card: toggled.selection.primaryFaceId ? place : null });
      });
      connectPair();
    },

    setConnectionPair(pair: ConnectionPair): void {
      store.update((state) => withConnectionPair(state, pair));
      connectPair();
    },

    clearPicks,

    /** Escape outside a field: first what is picked, then what is asked for next, then the open form. False when there was none of these. */
    escape(): boolean {
      if (clearPicks()) return true;
      const { navigation: { openEntry }, drafts } = store.getState();
      if (openEntry) entries.escape(openEntry);
      else if (drafts.nextType) store.update((state) => patchSlice(state, "drafts", { nextType: null }));
      else return false;
      return true;
    },

    /** The picked faces have been used. */
    releasePicks(): void {
      store.update(withoutPicks);
    },

    /** The arrow keys walk on from the card. While faces are added it stays. */
    closeCard(): void {
      store.update((state) => (state.selection.card && !state.selection.card.adding ? patchSelection(state, {}) : state));
    },

    /** Lets the next picks add faces, until the card is asked for again. */
    collectFaces(adding: boolean): void {
      store.update((state) => {
        const { card } = state.selection;
        if (!card) return state;
        const next = patchSelection(state, { card: { at: card.at, behind: [], adding } });
        return adding ? withMessage(next, "Pick the other faces, then Done.") : next;
      });
    },

    createNamedSelection(name: string): string | null {
      const state = store.getState();
      const study = studyOf(state);
      if (!study) return null;
      const faces = namedSelectionFacesFor(study, runtime.select.workingFaceIds(state), state.document.displayModel?.faces ?? [], (faceId) => stepFingerprint(state, faceId));
      const created = createNamedFaceSelection(study, name, faces, crypto.randomUUID());
      if (!created.ok) return created.error;
      editNamedSelections("Name faces", created.namedSelections, `${faces.length} ${faces.length === 1 ? "face is" : "faces are"} named ${created.selection.name} now.`);
      // The working selection is now exactly the saved one, so the next Add reuses it.
      store.update((current) => patchSlice(current, "selection", { namedSelectionId: created.selection.id }));
      return null;
    },

    renameNamedSelection(selectionId: string, name: string): string | null {
      const study = studyOf(store.getState());
      if (!study) return null;
      const renamed = renameNamedSelection(study, selectionId, name);
      if (!renamed.ok) return renamed.error;
      editNamedSelections("Rename faces", renamed.namedSelections, `The faces are named ${renamed.selection.name} now.`);
      return null;
    },

    deleteNamedSelection(selectionId: string): void {
      const study = studyOf(store.getState());
      if (!study) return;
      const deleted = deleteNamedSelection(study, selectionId);
      if (!deleted.ok) return say(runtime, deleted.error);
      const name = managedNamedSelections(study).find((item) => item.id === selectionId)?.name ?? "Named faces";
      editNamedSelections("Delete a name of faces", deleted.namedSelections, `The name ${name} is deleted. The faces stay.`);
      store.update((state) => (state.selection.namedSelectionId === selectionId ? patchSlice(state, "selection", { namedSelectionId: null }) : state));
    },

    useNamedSelection(selectionId: string): void {
      store.update((state) => {
        const study = studyOf(state);
        const next = study && workingSelectionForNamedSelection(study, selectionId);
        if (!study || !next) return state;
        const name = managedNamedSelections(study).find((item) => item.id === selectionId)?.name ?? "Named faces";
        return withMessage(
          patchSelection(state, { ...next, loadPoint: loadPointFor(state, state.navigation.activeStep, next.primaryFaceId) }),
          `${name} selected. ${selectionCountLabel(selectionFaceIds(study, selectionId).length)}.`
        );
      });
    }
  };

  function editNamedSelections(label: string, namedSelections: Study["namedSelections"], message: string): void {
    documentActions.editStudy(label, (study) => ({ study: patchedStudy(study, { namedSelections }), message }));
  }
}

function patchSelection(state: WorkspaceState, patch: Partial<SelectionState>): WorkspaceState {
  return patchSlice(state, "selection", { card: null, ...patch });
}

function pickedFace(state: WorkspaceState, face: DisplayFace, point: Point | undefined, payloadObject: PayloadObjectSelection | undefined): WorkspaceState {
  const { selection } = state;
  const samePick = selection.primaryFaceId === face.id && !selection.extraRefs.length;
  const picked = patchSelection(withDisplayFace(state, face), {
    primaryFaceId: face.id,
    extraRefs: [],
    namedSelectionId: samePick ? selection.namedSelectionId : null,
    payloadObject: payloadObject ?? null,
    loadPoint: point ?? face.center
  });
  return withMessage(picked, `${face.label} selected.`);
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
  if (!ref) return withNews(state, `${face.label} cannot be connected.`);
  const pair = pickConnectionFace(state.drafts.connectionPair, ref);
  return withMessage(withConnectionPair(state, pair), pair.includes(ref) ? `${face.label} selected.` : `${face.label} removed from the selection.`);
}

function toggledFace(state: WorkspaceState, face: DisplayFace, point: Point | undefined): WorkspaceState {
  const study = studyOf(state);
  if (!study) return state;
  const lookup = faceSelectionLookup(study);
  const { selection: next, outcome } = applyFacePick(state.selection, face.id, "toggle", lookup);
  const primaryChanged = next.primaryFaceId !== state.selection.primaryFaceId;
  const loadPoint = state.navigation.activeStep === "loads" && next.primaryFaceId === face.id ? point ?? face.center : loadPointFor(state, state.navigation.activeStep, next.primaryFaceId);
  const toggled = patchSelection(withDisplayFace(state, face), {
    primaryFaceId: next.primaryFaceId,
    extraRefs: next.extraRefs,
    namedSelectionId: next.namedSelectionId,
    ...(primaryChanged ? { loadPoint } : {})
  });
  const count = selectionCountLabel(workingSelectionFaceIds(next, lookup).length);
  switch (outcome) {
    case "unavailable": return withNews(toggled, `${face.label} cannot join a multi-face selection; pick it on its own.`);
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

/** A STEP face's B-rep fingerprint, the identity named selections persist. */
function stepFingerprint(state: WorkspaceState, faceId: string): string | null {
  const registry = stepRegistryOf(state);
  return registry ? stepFaceRecordForId(registry, faceId)?.fingerprint ?? null : null;
}
