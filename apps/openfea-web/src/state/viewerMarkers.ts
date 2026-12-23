import type { DisplayFace, DisplayModel, Load, LoadCase, LoadCombination, RunVariantRef, Study } from "@openfea/schema";
import { selectionRefsFor, STUDY_TYPES } from "@openfea/study-core";
import { createViewerLoadMarkers, directionForLoadType, directionParametersFor, unitsForLoadType, type DraftLoadPreview } from "../loadPreview";
import { faceSelectionForFace, isManagedNamedSelection } from "../namedSelections";
import { supportDisplayLabels } from "../supportLabels";
import { loadValueForUnits, type UnitSystem } from "../unitDisplay";
import type { ViewerLoadMarker, ViewerSupportMarker } from "../workspaceViewTypes";
import { faceForPayloadObject } from "./loadCommands";
import { namedSelectionForFace } from "./studyEdit";
import type { DraftState, SelectionState } from "./workspaceState";

/** The load the Loads step would add now, drawn before it exists. */
export function draftLoadPreviewFor(study: Study, displayModel: DisplayModel | null, selectedFace: DisplayFace | null, selection: SelectionState, drafts: DraftState): DraftLoadPreview | undefined {
  const isPayloadMass = drafts.loadType === "gravity";
  const { payloadObject } = selection;
  const face = isPayloadMass && payloadObject ? faceForPayloadObject(payloadObject) : selectedFace;
  const point = isPayloadMass ? payloadObject?.center ?? null : selection.loadPoint;
  if (!face || !point) return undefined;
  const direction = directionForLoadType(drafts.loadType, drafts.loadDirection, face, displayModel ?? undefined);
  const placement = faceSelectionForFace(study, face.id) ?? namedSelectionForFace(study, face);
  return {
    selection: placement,
    load: {
      id: "draft-load-preview",
      type: drafts.loadType,
      selectionRef: placement.id,
      parameters: {
        value: isPayloadMass ? drafts.payloadPreview?.value ?? drafts.loadValue : drafts.loadValue,
        units: unitsForLoadType(drafts.loadType),
        ...directionParametersFor(direction, face, displayModel ?? undefined),
        applicationPoint: point,
        ...(isPayloadMass && payloadObject ? { payloadObject } : {}),
        ...(isPayloadMass ? drafts.payloadPreview?.metadata ?? {} : {})
      },
      status: "complete"
    }
  };
}

export function loadMarkersFor(study: Study | null, displayModel: DisplayModel | null, draftLoadPreview: DraftLoadPreview | undefined, loadEdit: Load | null, unitSystem: UnitSystem): ViewerLoadMarker[] {
  // A study may keep loads its analysis ignores; drawing them would imply that they matter.
  const markerStudy: Study | null = study && !STUDY_TYPES[study.type].usesLoads ? { ...study, loads: [] } as Study : study;
  return createViewerLoadMarkers({ study: markerStudy, loadPreviews: loadEdit ? [loadEdit] : [], draftLoadPreview, displayModel: displayModel ?? undefined }).map((marker) => {
    if (marker.value === undefined) return marker;
    const converted = loadValueForUnits(marker.value, marker.units, unitSystem);
    return { ...marker, value: converted.value, units: converted.units };
  });
}

/**
 * The loads behind a shown result, each with the factor of its load case or combination. An
 * envelope has no factors of its own: it shows every load of the cases it covers.
 */
export function resultLoadMarkersFor(markers: ViewerLoadMarker[], study: Study | null, shown: RunVariantRef | undefined): ViewerLoadMarker[] {
  const cases = study && "loadCases" in study && study.loadCases?.length ? study.loadCases : null;
  const combinations = study && "loadCombinations" in study ? study.loadCombinations ?? [] : [];
  const factorIn = ({ factors }: LoadCombination, caseId: string) => factors.reduce((sum, entry) => (entry.caseId === caseId ? sum + entry.factor : sum), 0);
  const factorOf = ({ id, enabled }: LoadCase) => {
    if (shown?.kind === "case") return id === shown.caseId ? 1 : 0;
    if (shown?.kind !== "combination") return enabled || combinations.some((entry) => entry.enabled && factorIn(entry, id) !== 0) ? 1 : 0;
    const combination = combinations.find((entry) => entry.id === shown.combinationId);
    return combination ? factorIn(combination, id) : 0;
  };
  return markers.flatMap((marker) => {
    const loadCase = cases?.find(({ loadIds }) => loadIds.includes(marker.id));
    const factor = cases ? loadCase && factorOf(loadCase) : 1;
    return factor ? [{ ...marker, factor }] : [];
  });
}

export function supportMarkersFor(study: Study | null): ViewerSupportMarker[] {
  if (!study) return [];
  const faceCounts = new Map<string, number>();
  const displayLabels = supportDisplayLabels(study.constraints);
  return study.constraints.flatMap((support) => {
    const selection = study.namedSelections.find((item) => item.id === support.selectionRef);
    const faceId = selection?.geometryRefs[0]?.entityId;
    if (!faceId) return [];
    const stackIndex = faceCounts.get(faceId) ?? 0;
    faceCounts.set(faceId, stackIndex + 1);
    const refs = selectionRefsFor(support);
    return [{
      id: support.id,
      faceId,
      faceIds: study.namedSelections.filter(({ id }) => refs.includes(id)).flatMap(({ geometryRefs }) => geometryRefs.filter(({ entityType }) => entityType === "face").map(({ entityId }) => entityId)),
      type: support.type,
      displayLabel: displayLabels.get(support.id) ?? support.id,
      label: (isManagedNamedSelection(selection) ? selection?.name : selection?.geometryRefs[0]?.label) ?? selection?.name ?? "selected face",
      stackIndex
    }];
  });
}
