import type { DisplayFace, DisplayModel, Load, Study } from "@openfea/schema";
import { createViewerLoadMarkers, directionVectorForLabel, unitsForLoadType, type DraftLoadPreview } from "../loadPreview";
import { faceSelectionForFace, isManagedNamedSelection } from "../namedSelections";
import { supportDisplayLabel } from "../supportLabels";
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
        direction: directionVectorForLabel(drafts.loadDirection, face, displayModel ?? undefined),
        directionMode: drafts.loadDirection,
        applicationPoint: point,
        ...(isPayloadMass && payloadObject ? { payloadObject } : {}),
        ...(isPayloadMass ? drafts.payloadPreview?.metadata ?? {} : {})
      },
      status: "complete"
    }
  };
}

export function loadMarkersFor(study: Study | null, displayModel: DisplayModel | null, draftLoadPreview: DraftLoadPreview | undefined, loadEdit: Load | null, unitSystem: UnitSystem): ViewerLoadMarker[] {
  // A modal solve ignores loads, so drawing them would imply that they matter.
  const markerStudy: Study | null = study?.type === "modal_analysis" ? { ...study, loads: [] } : study;
  return createViewerLoadMarkers({ study: markerStudy, loadPreviews: loadEdit ? [loadEdit] : [], draftLoadPreview, displayModel: displayModel ?? undefined }).map((marker) => {
    const converted = loadValueForUnits(marker.value, marker.units, unitSystem);
    return { ...marker, value: converted.value, units: converted.units };
  });
}

export function supportMarkersFor(study: Study | null): ViewerSupportMarker[] {
  if (!study) return [];
  const faceCounts = new Map<string, number>();
  let fixedSupportCount = 0;
  let prescribedSupportCount = 0;
  return study.constraints.flatMap((support) => {
    const selection = study.namedSelections.find((item) => item.id === support.selectionRef);
    const faceId = selection?.geometryRefs[0]?.entityId;
    if (!faceId) return [];
    const stackIndex = faceCounts.get(faceId) ?? 0;
    faceCounts.set(faceId, stackIndex + 1);
    const supportOrdinal = support.type === "fixed" ? ++fixedSupportCount : ++prescribedSupportCount;
    return [{
      id: support.id,
      faceId,
      type: support.type,
      displayLabel: supportDisplayLabel(support, supportOrdinal),
      label: (isManagedNamedSelection(selection) ? selection?.name : selection?.geometryRefs[0]?.label) ?? selection?.name ?? "selected face",
      stackIndex
    }];
  });
}
