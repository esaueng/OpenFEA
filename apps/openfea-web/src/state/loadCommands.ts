import type { DisplayFace, DisplayModel, Load, LoadCase, Study, SupportedLoadType } from "@openfea/schema";
import { createLoad, LOAD_DEFINITIONS, STUDY_TYPES } from "@openfea/study-core";
import { directionForLoadType, directionParametersFor, type LoadDirectionChoice, type PayloadLoadMetadata, type PayloadObjectSelection } from "../loadPreview";
import { namedSelectionAssignmentTarget } from "../namedSelections";
import { loadDisplayLabels, nextLoadLabel } from "../supportLabels";
import { additionalSelectionRefs, movedMessage, patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

export interface AddLoadInput {
  type: SupportedLoadType;
  value: number;
  /** The face selection the panel placed the load on. */
  selectionRef: string | undefined;
  direction: LoadDirectionChoice;
  metadata?: PayloadLoadMetadata;
  boundNamedSelectionId?: string | null;
  /** The viewer's working pick. */
  selectedFace: DisplayFace | null;
  selectedLoadPoint: [number, number, number] | null;
  selectedPayloadObject: PayloadObjectSelection | null;
  displayModel: DisplayModel;
}

/** Null when there is no face to put the load on. */
export function addLoadToStudy(study: Study, input: AddLoadInput): StudyEdit | null {
  const { type, displayModel, selectedFace } = input;
  // Body and payload loads and a bolt preload's face pair keep their own
  // placement; every other type can reuse a named selection.
  const target = type === "bolt_preload" || type === "gravity"
    ? null
    : namedSelectionAssignmentTarget(study, input.boundNamedSelectionId, input.selectionRef, input.metadata?.selectionRefs);
  const pickedRef = target?.selectionRef ?? input.selectionRef;
  const { controls } = LOAD_DEFINITIONS[type];
  const { selectionRefs: metadataRefs, loadCaseId, ...metadata } = input.metadata ?? {};
  const pickedExtraRefs = target ? target.selectionRefs : metadataRefs;

  const pickedSelection = study.namedSelections.find((item) => item.id === pickedRef);
  const faceId = pickedSelection?.geometryRefs[0]?.entityId;
  const payloadObject = type === "gravity" ? input.selectedPayloadObject : null;
  const face = selectedFace && (selectedFace.id === faceId || !pickedSelection)
    ? selectedFace
    : displayModel.faces.find((item) => item.id === faceId) ?? (payloadObject ? faceForPayloadObject(payloadObject) : null);
  const directionFace = face ?? displayModel.faces[0];
  if (!directionFace || (!pickedSelection && !face)) return null;

  const placement = pickedSelection || !face
    ? { selectionRef: pickedSelection?.id ?? "", namedSelections: study.namedSelections }
    : (({ selection, namedSelections }) => ({ selectionRef: selection.id, namedSelections }))(selectionPatchForFace(study, face));
  const applicationPoint = payloadObject?.center ?? input.selectedLoadPoint ?? (pickedSelection ? null : face?.center ?? null);
  const extraRefs = additionalSelectionRefs(placement.selectionRef, pickedExtraRefs);
  const direction = directionForLoadType(type, input.direction, directionFace, displayModel);
  const load = createLoad(type, {
    id: `load-${crypto.randomUUID()}`,
    selectionRef: placement.selectionRef,
    selectionRefs: extraRefs,
    label: nextLoadLabel(study.loads),
    parameters: {
      value: input.value,
      ...(controls.includes("direction") ? directionParametersFor(direction, directionFace, displayModel) : {}),
      ...(applicationPoint ? { applicationPoint } : {}),
      ...(payloadObject ? { payloadObject } : {}),
      // Only these types have entries of their own beside the value and the direction.
      ...(controls.some((control) => control !== "direction") ? metadata : {})
    }
  });
  return {
    study: patchedStudy(study, {
      namedSelections: placement.namedSelections,
      loads: [...study.loads, load],
      ...loadCasesPatch(study, (loadCases) => {
        const target = loadCases.find(({ id }) => id === loadCaseId) ?? loadCases[0];
        return loadCases.map((loadCase) => loadCase === target ? { ...loadCase, loadIds: [...loadCase.loadIds, load.id] } : loadCase);
      })
    }),
    message: extraRefs.length ? `Load added on ${extraRefs.length + 1} faces.` : "Load added."
  };
}

/** Replaces a load; `targetFace` also moves it to that face. */
export function updateLoadInStudy(study: Study, load: Load, targetFace?: DisplayFace): StudyEdit {
  const moved = targetFace ? loadMovedToFace(study, load, targetFace) : null;
  return {
    study: patchedStudy(study, {
      ...(moved ? { namedSelections: moved.namedSelections } : {}),
      loads: study.loads.map((item) => (item.id === load.id ? moved?.load ?? load : item))
    }),
    message: targetFace ? movedMessage("Load", load, targetFace) : `${loadDisplayLabels(study.loads).get(load.id)} changed.`
  };
}

/** The load on another face. Its arrow goes with it; the point of a remote force stays where it was put. */
export function loadMovedToFace(study: Study, load: Load, face: DisplayFace): { load: Load; namedSelections: Study["namedSelections"] } {
  const { selection, namedSelections } = selectionPatchForFace(study, face);
  const parameters = load.parameters.applicationPoint === undefined ? load.parameters : { ...load.parameters, applicationPoint: face.center };
  return { load: { ...load, selectionRef: selection.id, parameters }, namedSelections };
}

/**
 * A load on a hole or pin, with `addedRefs` for more faces of it. When it moves
 * to another one, the faces it had stay behind: a bearing load cannot act on both.
 */
export function loadOnHoleFaces(load: Load, moves: boolean, addedRefs: readonly string[]): Load {
  const { selectionRefs, ...onFirstFace } = load;
  const refs = [...(moves ? [] : selectionRefs ?? []), ...addedRefs];
  return refs.length ? { ...load, selectionRefs: refs } : onFirstFace;
}

export function removeLoadFromStudy(study: Study, loadId: string): StudyEdit {
  return {
    study: patchedStudy(study, {
      loads: study.loads.filter((item) => item.id !== loadId),
      ...loadCasesPatch(study, (loadCases) => loadCases.map((loadCase) => ({ ...loadCase, loadIds: loadCase.loadIds.filter((id) => id !== loadId) })))
    }),
    message: `${loadDisplayLabels(study.loads).get(loadId)} removed.`
  };
}

/** A study with load cases keeps every load in exactly one of them. */
function loadCasesPatch(study: Study, update: (loadCases: LoadCase[]) => LoadCase[]): { loadCases?: LoadCase[] } {
  if (!STUDY_TYPES[study.type].usesLoadCases) return {};
  const loadCases = study.loadCases?.length
    ? study.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
  return { loadCases: update(loadCases) };
}

export function faceForPayloadObject(payloadObject: PayloadObjectSelection): DisplayFace {
  return {
    id: `payload-face-${payloadObject.id}`,
    label: payloadObject.label,
    color: "#4da3ff",
    center: payloadObject.center,
    normal: [0, 0, 1],
    stressValue: 0
  };
}
