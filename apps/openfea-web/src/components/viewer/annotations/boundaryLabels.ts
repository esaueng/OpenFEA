import type { DisplayModel } from "@openfea/schema";
import { layoutOutsideModelLabels } from "../../../calloutLabelLayout";
import type { ViewerLoadMarker, ViewerSupportMarker } from "../../../workspaceViewTypes";
import { boxToLabelBounds, dimensionBoundsForDisplayModel, modelKindForDisplayModel } from "../model/displayModelBounds";
import { loadMarkerAnchor } from "./loadGlyphs";
import { supportMarkerAnchor } from "./supportGlyphs";

export function boundaryLabelKey(kind: "load" | "support", id: string) {
  return `${kind}:${id}`;
}

/** Where each load and support label goes, by `boundaryLabelKey`. All of them are laid out
 *  together, or two on one face would print over each other. */
export function boundaryLabelLayout(
  displayModel: DisplayModel,
  loadMarkers: ViewerLoadMarker[],
  supportMarkers: ViewerSupportMarker[]
): Map<string, [number, number, number]> {
  const bounds = dimensionBoundsForDisplayModel(displayModel);
  if (!bounds) return new Map();
  const faces = new Map(displayModel.faces.map((face) => [face.id, face]));
  const kind = modelKindForDisplayModel(displayModel);
  const anchors = [
    ...loadMarkers.flatMap((marker) => {
      const face = faces.get(marker.faceId);
      return face ? [{ id: boundaryLabelKey("load", marker.id), anchor: loadMarkerAnchor(marker, face) }] : [];
    }),
    ...supportMarkers.flatMap((marker) => {
      const face = faces.get(marker.faceId);
      return face ? [{ id: boundaryLabelKey("support", marker.id), anchor: supportMarkerAnchor(kind, marker, face) }] : [];
    })
  ];
  return new Map(layoutOutsideModelLabels(anchors, boxToLabelBounds(bounds)).map((label) => [label.id, label.position]));
}
