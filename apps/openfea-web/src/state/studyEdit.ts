import type { Constraint, DisplayFace, Load, NamedSelection, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { faceSelectionForFace } from "../namedSelections";

/** A changed study and the sentence that tells the user what changed. */
export interface StudyEdit {
  study: Study;
  message: string;
  /** More came of it than was asked for, so the message is shown and not only logged. */
  tells?: boolean;
}

/** A changed study, why it cannot be changed, or null when nothing changes. */
export type Edit = StudyEdit | { rejected: string } | null;

export function patchedStudy(study: Study, patch: Partial<Study>): Study {
  return { ...study, ...patch } as Study;
}

function namedSelectionForFace(study: Study, face: DisplayFace): NamedSelection {
  const bodyId = study.geometryScope[0]?.bodyId ?? "body-uploaded";
  return {
    id: `selection-${face.id}`,
    name: face.label,
    entityType: "face",
    geometryRefs: [{ bodyId, entityType: "face", entityId: face.id, label: face.label }],
    fingerprint: `${face.id}-${face.center.map((value) => value.toFixed(3)).join("-")}`
  };
}

/** The named selection for a picked face, created when the study has none yet. */
export function selectionPatchForFace(study: Study, face: DisplayFace): { selection: NamedSelection; namedSelections: NamedSelection[] } {
  const existing = faceSelectionForFace(study, face.id);
  if (existing) return { selection: existing, namedSelections: study.namedSelections };
  const selection = namedSelectionForFace(study, face);
  return { selection, namedSelections: [...study.namedSelections, selection] };
}

/** What to say of the faces an entry keeps when its first one is replaced. Null when it goes as a whole, as from one hole to another. */
export function facesThatStay({ type, selectionRefs }: Load | Constraint): string | null {
  const count = type in LOAD_DEFINITIONS && LOAD_DEFINITIONS[type as Load["type"]].acrossCylinder ? 0 : selectionRefs?.length ?? 0;
  if (!count) return null;
  return count === 1 ? "the other face stays" : `the other ${count} faces stay`;
}

/** Additional face refs, without blanks, repeats or the primary ref itself. */
export function additionalSelectionRefs(primaryRef: string | undefined, refs: readonly string[] | undefined): string[] {
  return [...new Set((refs ?? []).filter((ref) => ref && ref !== primaryRef))];
}
