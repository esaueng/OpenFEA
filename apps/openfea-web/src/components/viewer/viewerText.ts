import type { DisplayFace } from "@openfea/schema";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import type { UnitSystem } from "../../unitDisplay";

/**
 * A face name as the viewer shows it, in the project's units. STEP face labels
 * store their area suffix in mm²; a US project shows it in in², through the same
 * helper the side panels use.
 */
export function viewerFaceLabel(face: Pick<DisplayFace, "label" | "area">, unitSystem: UnitSystem): string {
  return stepFaceLabelForUnits(face.label, face.area, unitSystem);
}

/** The orbit hint names the gestures of the pointer in hand: OrbitControls maps one finger
 *  to orbit and two fingers to pan and pinch-zoom on touch screens. */
export function viewerOrbitHint(coarsePointer: boolean): string {
  return coarsePointer
    ? "Drag to orbit · two-finger drag to pan · pinch to zoom"
    : "Drag to orbit · right-drag to pan · scroll to zoom";
}

/** How the open entry gets one more face from the view. A finger has no Ctrl. */
export function addFaceHint(name: string, coarsePointer: boolean): string {
  return coarsePointer
    ? `Or tap a face on the part and choose Add to ${name}.`
    : "Or Ctrl/Cmd-click a face on the part.";
}

/** Contours are only ever drawn on the mesh that was solved. Runs saved before surface
 *  meshes were stored have none, so the viewer shows the plain model and says so. */
export const MISSING_RESULT_SURFACE_NOTE = "This run has no stored result surface. Run the simulation again to see contours.";
