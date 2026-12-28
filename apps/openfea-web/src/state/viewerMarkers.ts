import type { DisplayModel, RunVariantRef, Study } from "@openfea/schema";
import { columnOfResult, loadColumns, selectionRefsFor, solvedColumns, STUDY_TYPES, type LoadColumn } from "@openfea/study-core";
import { createViewerLoadMarkers } from "../loadPreview";
import { isManagedNamedSelection } from "../namedSelections";
import { supportDisplayLabels } from "../supportLabels";
import { loadValueForUnits, storedLoadValue, type UnitSystem } from "../unitDisplay";
import type { ViewerLoadMarker, ViewerSupportMarker } from "../workspaceViewTypes";
import type { ViewerState } from "./workspaceState";

export function loadMarkersFor(study: Study | null, displayModel: DisplayModel | null, unitSystem: UnitSystem, openId: string | undefined, pulled: ViewerState["pulled"] = null, holdsTo?: number): ViewerLoadMarker[] {
  // A study may keep loads its analysis ignores; drawing them would imply that they matter.
  const markerStudy: Study | null = study && !STUDY_TYPES[study.type].usesLoads ? { ...study, loads: [] } as Study : study;
  return createViewerLoadMarkers({ study: markerStudy, displayModel: displayModel ?? undefined, openId }).map((marker) => {
    if (marker.value === undefined) return marker;
    const converted = loadValueForUnits(marker.value, marker.units, unitSystem);
    const stored = storedLoadValue(marker.value, marker.units);
    const stretch = pulled?.ref.id === marker.id ? pulled.stored / stored : 1;
    return { ...marker, value: converted.value * stretch, units: converted.units, ...(stretch === 1 ? {} : { stretch }), ...(marker.id === openId && holdsTo !== undefined ? { holdsToStretch: holdsTo / stored } : {}) };
  });
}

/** All loads, those of the load case times their factor, the others set back. */
export function loadMarkersInCase(markers: ViewerLoadMarker[], { factors }: LoadColumn): ViewerLoadMarker[] {
  return markers.map((marker) => {
    const factor = factors.get(marker.id);
    if (factor === undefined) return { ...marker, isOutOfCase: true };
    return factor === 1 ? marker : { ...marker, factor };
  });
}

/**
 * The loads behind a shown result, each with the factor it has in that load case. An
 * envelope has no factors of its own: it shows every load of the cases it covers.
 */
export function resultLoadMarkersFor(markers: ViewerLoadMarker[], study: Study | null, shown: RunVariantRef | undefined): ViewerLoadMarker[] {
  if (!study) return [];
  const column = shown && shown.kind !== "envelope" ? columnOfResult(loadColumns(study), shown) : undefined;
  const solved = solvedColumns(study);
  return markers.flatMap((marker) => {
    const factor = shown && shown.kind !== "envelope" ? column?.factors.get(marker.id) : solved.some(({ factors }) => factors.has(marker.id)) ? 1 : 0;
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
