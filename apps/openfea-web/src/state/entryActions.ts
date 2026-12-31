import type { DisplayFace, Study, SupportComponent } from "@openfea/schema";
import { boundaryDefinition } from "@openfea/study-core";
import { fromDisplayUnit, toDisplayUnit } from "@openfea/units";
import { pulledSize, steppedSize } from "../arrowPull";
import { inPointerWords, matchesMedia, PHONE_QUERY } from "../hooks/useMediaQuery";
import type { LoadDirectionChoice } from "../loadPreview";
import type { DocumentActions } from "./documentActions";
import { addEntryToStudy, addFacesToEntry, changeEntryType, entryOf, entryName, kindOfType, moveEntryToFace, pullableQuantity, quantityAtArrow, quantityProblem, removeEntryFromStudy, setDisplacementComponent, setEntryParameters, setEntryQuantity, setHeldComponents, setLoadDirection, setOpposingFace, setPayloadMass, STEP_OF, storedQuantity, toggleEntryFace, weighsItsMaterial, type EntryRef, type EntryType } from "./entryCommands";
import { navigateToEntry, navigateToStep, trackStep, withoutPicks } from "./navigation";
import { say, type WorkspaceRuntime } from "./runtime";
import { patchSlice, studyOf, withForm, type DraftState, type WorkspaceState } from "./workspaceState";

export type EntryActions = ReturnType<typeof createEntryActions>;

/** Every change of a support or load, from its form, from the box at its arrow and from the view. Each returns why it was refused, or null. */
export function createEntryActions(runtime: WorkspaceRuntime, documents: Pick<DocumentActions, "editBoundary" | "undo">) {
  const { store, select, edits } = runtime;

  type Change = (study: Study, displayModel: NonNullable<WorkspaceState["document"]["displayModel"]>, state: WorkspaceState) => ReturnType<typeof setEntryQuantity>;

  function change(verb: "Edit" | "Move" | "Remove", { kind }: Pick<EntryRef, "kind">, edit: Change, after?: (state: WorkspaceState) => WorkspaceState): string | null {
    return documents.editBoundary(`${verb} ${kind}`, (study, state) => (state.document.displayModel ? edit(study, state.document.displayModel, state) : null), after);
  }

  /** Shows another size of a load, which the study does not have yet. Sizes are in the shown unit: the one it has, and the one on screen. */
  function showPulled(ref: EntryRef, sizeFrom: (stored: number, current: number) => number): void {
    store.update((state) => {
      const study = studyOf(state);
      const entry = study && entryOf(study, ref);
      const quantity = entry && pullableQuantity(entry);
      if (!quantity) return state;
      const { pulled } = state.viewer;
      const { key, kind } = quantity;
      const unitSystem = select.unitSystem(state);
      const stored = storedQuantity(entry, key)!;
      const current = pulled?.ref.id === ref.id ? pulled.stored : stored;
      const [size, shown] = [stored, current].map((value) => toDisplayUnit(value, kind, unitSystem)) as [number, number];
      const next = sizeFrom(size, shown);
      const value = next === size ? stored : fromDisplayUnit(next, kind, unitSystem);
      if ((pulled && value === current) || quantityProblem(entry, entryName(study, ref), key, value)) return state;
      return patchSlice(state, "viewer", { pulled: { ref, key, stored: value } });
    });
  }

  /** Whether the pointer has hold of the arrow. */
  let isHeld = false;

  /** Stores what is on screen, as one change however far it went, or takes it back. */
  function endPull(keep: boolean): void {
    isHeld = false;
    const { pulled } = store.getState().viewer;
    if (!pulled) return;
    if (keep) change("Edit", pulled.ref, (study, _displayModel, state) => setEntryQuantity(study, pulled.ref, pulled.key, pulled.stored, select.unitSystem(state)));
    store.update((state) => patchSlice(state, "viewer", { pulled: null }));
  }

  /** The faces of the open entry stay marked while they change. */
  const changeFaces = (ref: EntryRef, edit: Change, verb: "Edit" | "Move" = "Edit") => {
    edits.storeUsable();
    return change(verb, ref, edit, (state) => (state.navigation.openEntry?.id === ref.id ? withoutPicks(state) : state));
  };

  /** Without a card, the faces of the open entry or of a connection were not picked for something new. */
  function pickedFaces(state: WorkspaceState): DisplayFace[] {
    const { navigation: { activeStep, openEntry }, selection: { card }, document: { displayModel } } = state;
    if (!card && (openEntry || activeStep === "connections")) return [];
    return select.workingFaceIds(state).flatMap((id) => displayModel?.faces.find((face) => face.id === id) ?? []);
  }

  /** Whether nothing was stored since the entry was made. */
  function isJustMade(state: WorkspaceState, ref: EntryRef): boolean {
    const before = state.document.undo.at(-1)?.project.studies.find(({ id }) => id === state.document.activeStudyId);
    return state.drafts.madeEntryId === ref.id && before !== undefined && !entryOf(before, ref);
  }

  return {
    /**
     * Makes one on the picked faces and opens its form, with the cursor in the number it needs.
     * With none picked it is what the next picked face is offered first.
     */
    add(type: EntryType, cursor: "box" | "form" = "form"): void {
      const kind = kindOfType(type);
      const step = STEP_OF[kind];
      edits.leave(() => {
        const state = store.getState();
        const faces = pickedFaces(state);
        const { selection } = state;
        if (state.navigation.activeStep !== step) trackStep(step);
        const { controls, noun, selection: actsOn } = boundaryDefinition(type);
        const needsObject = controls.includes("payload_object");
        if (needsObject ? !selection.payloadObject : actsOn === "face" && !faces.length) {
          store.update((current) => patchSlice(navigateToStep(current, step), "drafts", { nextType: type }));
          return say(runtime, inPointerWords(`Click ${needsObject ? "the body the part carries" : `the face the ${noun} acts on`}.`));
        }
        let id = "";
        documents.editBoundary(`Add ${kind}`, (study, { document: { displayModel } }) => {
          if (!displayModel) return null;
          const added = addEntryToStudy(study, type, { faces, namedSelectionId: selection.namedSelectionId, point: selection.loadPoint, payloadObject: selection.payloadObject }, displayModel, select.newLoadCase(state)?.id);
          if (!("opens" in added)) {
            if ("id" in added) id = added.id;
            return added;
          }
          id = added.opens;
          return null;
        });
        if (!id) return false;
        store.update((current) => opened(current, { kind, id }, cursor, state));
      });
    },

    /** Opens one that lacks something, with the cursor in its number, also when it is open already: at its arrow, or else in its form. Without a cursor its form opens. */
    open(ref: EntryRef, cursor: DraftState["cursor"]): void {
      const { openEntry } = store.getState().navigation;
      const open = () => store.update((state) => {
        const next = opened(state, ref, cursor, state);
        return next.drafts.cursor === "box" ? next : withForm(next);
      });
      if (openEntry?.kind === ref.kind && openEntry.id === ref.id) open();
      else edits.leave(open);
    },

    setQuantity: (ref: EntryRef, key: string, stored: number) => change("Edit", ref, (study, _displayModel, state) => setEntryQuantity(study, ref, key, stored, select.unitSystem(state))),
    /** The arrow of a load is taken hold of. What was stepped to with a held key counts first, and then what is typed in a field, which came after it. */
    startPull(): void {
      endPull(true);
      const note = edits.untaken();
      isHeld = true;
      if (note) say(runtime, note);
    },
    /** Its arrow is `stretch` times as long as the study has it. */
    pull: (ref: EntryRef, stretch: number, fine: boolean): void => showPulled(ref, (size) => pulledSize(size, stretch, fine)),
    /** The slider under the answer is moved to this size, in the shown unit. */
    pullTo: (ref: EntryRef, size: number): void => showPulled(ref, () => size),
    endPull,
    /** The same with a key, from the size on screen. While the arrow is held, a key neither changes nor stores it. */
    step(ref: EntryRef, steps: number, fine: boolean): void {
      if (!isHeld) showPulled(ref, (size, current) => steppedSize(size, current, steps, fine));
    },
    endSteps(keep: boolean): void {
      if (!isHeld) endPull(keep);
    },
    setDirection: (ref: EntryRef, choice: LoadDirectionChoice) => change("Edit", ref, (study, displayModel) => setLoadDirection(study, ref, choice, displayModel)),
    setRemotePoint: (ref: EntryRef, remotePoint: [number, number, number]) => change("Edit", ref, (study) => setEntryParameters(study, ref, { remotePoint }, "remote point changed")),
    setHeld: (ref: EntryRef, components: readonly SupportComponent[], shown: string) => change("Edit", ref, (study) => setHeldComponents(study, ref, components, shown)),
    setComponent: (ref: EntryRef, component: SupportComponent) => change("Edit", ref, (study, displayModel) => setDisplacementComponent(study, ref, component, displayModel)),
    /** Without a source study the temperature is typed. */
    setTemperatureSource: (ref: EntryRef, sourceStudyId: string | undefined, name: string) => change("Edit", ref, (study) => setEntryParameters(study, ref, { sourceStudyId }, `takes its temperature from ${name}`)),
    /** The fields of the old type go, and with them a text that cannot be used. */
    changeType(ref: EntryRef, type: EntryType): string | null {
      let refused: string | null = null;
      edits.leave(() => {
        refused = changeFaces(ref, (study, displayModel) => changeEntryType(study, ref, type, displayModel));
        return refused === null;
      });
      return refused;
    },
    move: (ref: EntryRef, face: DisplayFace) => changeFaces(ref, (study, displayModel) => moveEntryToFace(study, ref, face, displayModel), "Move"),
    addFaces: (ref: EntryRef, faces: readonly DisplayFace[]) => changeFaces(ref, (study, displayModel) => addFacesToEntry(study, ref, faces, displayModel)),
    toggleFace: (ref: EntryRef, face: DisplayFace) => changeFaces(ref, (study, displayModel) => toggleEntryFace(study, ref, face, displayModel)),
    setOpposingFace: (ref: EntryRef, face: DisplayFace) => change("Edit", ref, (study) => setOpposingFace(study, ref, face)),

    setPayloadMass: (ref: EntryRef, materialId: string, mode: "material" | "manual") => change("Edit", ref, (study) => setPayloadMass(study, ref, materialId, mode)),

    remove: (ref: EntryRef) => change("Remove", ref, (study) => removeEntryFromStudy(study, ref)),

    /** Escape in the form or in the box. In the still empty number of an entry just made it takes the entry back. */
    escape(ref: EntryRef, inEmptyNumber = false): void {
      const state = store.getState();
      if (!inEmptyNumber || !isJustMade(state, ref)) edits.leave(() => store.update((current) => navigateToStep(current, current.navigation.activeStep)));
      else if (select.canUndo(state)) documents.undo();
      else change("Remove", ref, (study) => removeEntryFromStudy(study, ref));
    }
  };
}

/** Whether a key was pressed in a number that an entry still lacks, with nothing typed in it. */
export function isInEmptyNumber({ target }: { target: EventTarget }): boolean {
  return target instanceof HTMLInputElement && target.value === "" && target.closest(".stored-field") !== null;
}

/** The form of an entry, with the cursor where its number is typed. */
function opened(state: WorkspaceState, ref: EntryRef, wanted: DraftState["cursor"], before: WorkspaceState): WorkspaceState {
  const study = studyOf(state);
  const entry = study && entryOf(study, ref);
  if (!study || !entry) return state;
  const made = !entryOf(studyOf(before)!, ref);
  const typed = boundaryDefinition(entry.type).quantities.length > 0 && !weighsItsMaterial(entry);
  const hasBox = quantityAtArrow(entry) && !matchesMedia(PHONE_QUERY);
  const cursor: DraftState["cursor"] = typed ? wanted === "box" && !hasBox ? "form" : wanted : null;
  const next = navigateToEntry(state, study, ref.kind, ref.id);
  // What has a number at its arrow is set up there. A plain fixed support asks for nothing more.
  const needsForm = cursor === "form" || (made && !hasBox && boundaryDefinition(entry.type).controls.length > 0);
  return patchSlice(needsForm ? withForm(next) : next, "drafts", { nextType: null, cursor, madeEntryId: made || state.drafts.madeEntryId === ref.id ? ref.id : null });
}
