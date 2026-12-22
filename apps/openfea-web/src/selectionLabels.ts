import type { DisplayModel, Study } from "@openfea/schema";
import { isManagedNamedSelection, selectionFaceIds } from "./namedSelections";
import { stepFaceLabelForUnits } from "./stepFaceLabels";
import type { UnitSystem } from "./unitDisplay";

/** A selection as the panels name it: the user's name for a set of faces, or the face with its area. */
export function selectionDisplayName(study: Study, displayModel: DisplayModel, selectionRef: string, unitSystem: UnitSystem): string {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  if (!selection) return "selected face";
  if (isManagedNamedSelection(selection)) {
    const count = selectionFaceIds(study, selection.id).length;
    return `${selection.name} (${count} face${count === 1 ? "" : "s"})`;
  }
  const geometryRef = selection.geometryRefs[0];
  const label = geometryRef?.label ?? selection.name;
  const face = geometryRef?.entityType === "face" ? displayModel.faces.find((candidate) => candidate.id === geometryRef.entityId) : undefined;
  return stepFaceLabelForUnits(label, face?.area, unitSystem);
}
