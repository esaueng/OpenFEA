import type { DisplayFace, DisplayModel, Load, LoadCase, Study } from "@openfea/schema";
import { directionVectorForLabel, unitsForLoadType, type LoadDirectionLabel, type LoadType, type PayloadLoadMetadata, type PayloadObjectSelection } from "../loadPreview";
import { namedSelectionAssignmentTarget } from "../namedSelections";
import { nextLoadLabel } from "../supportLabels";
import { additionalSelectionRefs, patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

export interface AddLoadInput {
  type: LoadType;
  value: number;
  /** The face selection the panel placed the load on. */
  selectionRef: string | undefined;
  direction: LoadDirectionLabel;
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
  const { selectionRefs: metadataRefs, ...metadata } = input.metadata ?? {};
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
  const load: Load = {
    id: `load-${crypto.randomUUID()}`,
    type,
    selectionRef: placement.selectionRef,
    ...(extraRefs.length ? { selectionRefs: extraRefs } : {}),
    parameters: {
      label: nextLoadLabel(study.loads),
      value: input.value,
      units: unitsForLoadType(type),
      direction: directionVectorForLabel(input.direction, directionFace, displayModel),
      directionMode: input.direction,
      ...(applicationPoint ? { applicationPoint } : {}),
      ...(payloadObject ? { payloadObject } : {}),
      ...(type === "gravity" || type === "remote_force" || type === "bolt_preload" ? metadata : {})
    },
    status: "complete"
  };
  return {
    study: patchedStudy(study, {
      namedSelections: placement.namedSelections,
      loads: [...study.loads, load],
      ...loadCasesPatch(study, (loadCases) => loadCases.map((loadCase, index) => index === 0 ? { ...loadCase, loadIds: [...loadCase.loadIds, load.id] } : loadCase))
    }),
    message: extraRefs.length ? `Load added on ${extraRefs.length + 1} faces.` : "Load added."
  };
}

/** Replaces a load; `targetFace` also moves it to that face. */
export function updateLoadInStudy(study: Study, load: Load, targetFace?: DisplayFace): StudyEdit {
  const retarget = targetFace ? selectionPatchForFace(study, targetFace) : null;
  const nextLoad = retarget ? { ...load, selectionRef: retarget.selection.id } : load;
  return {
    study: patchedStudy(study, {
      ...(retarget ? { namedSelections: retarget.namedSelections } : {}),
      loads: study.loads.map((item) => (item.id === load.id ? nextLoad : item))
    }),
    message: retarget && targetFace ? `Load moved to ${targetFace.label}.` : "Load updated."
  };
}

export function removeLoadFromStudy(study: Study, loadId: string): StudyEdit {
  return {
    study: patchedStudy(study, {
      loads: study.loads.filter((item) => item.id !== loadId),
      ...loadCasesPatch(study, (loadCases) => loadCases.map((loadCase) => ({ ...loadCase, loadIds: loadCase.loadIds.filter((id) => id !== loadId) })))
    }),
    message: "Load removed."
  };
}

/** Static and dynamic studies keep every load in exactly one load case; the other types have none. */
function loadCasesPatch(study: Study, update: (loadCases: LoadCase[]) => LoadCase[]): { loadCases?: LoadCase[] } {
  if (study.type !== "static_stress" && study.type !== "dynamic_structural") return {};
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
