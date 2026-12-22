// Heals projects whose STEP upload happened while the B-rep face registry was
// unavailable (the June–July 2026 production CSP regression blocked
// occt-import-js, so uploads fell back to the legacy generic box faces).
// Those projects persist supports/loads that reference "face-upload-*"
// placeholders, which can never map onto the meshed STEP geometry — every
// mesh generation refuses them as faces the mesh does not carry. Once the registry works again we rebuild the real faces,
// remap selections whose placeholder normal dominantly matches one real
// B-rep face, and name anything ambiguous for manual re-selection instead of
// silently guessing at physics.
import type { DisplayFace, DisplayModel, Project } from "@openfea/schema";
import { resolvePickedStepFace, stepSupportFaceIdForPickedFace, type StepFaceRegistry } from "./stepFaces";
import { isManagedNamedSelection } from "./namedSelections";

export const LEGACY_UPLOAD_FACE_PREFIX = "face-upload-";
export const PICKED_UPLOAD_FACE_PREFIX = "face-upload-picked-";

/** Dominant-match gate: best |normal alignment| and its lead over the runner-up. */
const REMAP_MIN_ALIGNMENT = 0.8;
const REMAP_MIN_ALIGNMENT_MARGIN = 0.1;

export type LegacyStepFaceHeal = {
  project: Project;
  displayModel: DisplayModel;
  /** Selections remapped onto a dominant real face: "FS 1 → Bottom-most face (step-face-3)". */
  remapped: Array<{ selectionName: string; fromFaceId: string; toFaceId: string; toLabel: string }>;
  /** Selections whose placeholder face had no dominant real match; the user must re-pick them. */
  unresolved: Array<{ selectionName: string; fromFaceId: string }>;
  /** Placeholder selections left behind after their support/load was removed. */
  removed: Array<{ selectionName: string; fromFaceId: string }>;
};

export type StepHoleSupportHeal = {
  project: Project;
  displayModel: DisplayModel;
  remapped: Array<{ selectionName: string; fromFaceId: string; toFaceId: string; toLabel: string }>;
};

/**
 * True when the display model is a STEP import that still carries only the
 * legacy generic box faces — the marker that the upload ran without a face
 * registry and any persisted face selections point at placeholders.
 */
export function hasLegacyStepUploadFaces(displayModel: DisplayModel | null | undefined): displayModel is DisplayModel {
  if (!displayModel?.nativeCad?.contentBase64 || displayModel.nativeCad.format !== "step") return false;
  if (!displayModel.faces.length) return false;
  return displayModel.faces.every((face) => face.id.startsWith(LEGACY_UPLOAD_FACE_PREFIX));
}

/**
 * Pure heal: swap the placeholder faces for the registry's real display faces
 * and remap face selections. Placeholder centers/normals and registry display
 * faces share the normalized viewer frame, so normal alignment is meaningful.
 */
export function healLegacyStepFaces(project: Project, displayModel: DisplayModel, registry: StepFaceRegistry): LegacyStepFaceHeal {
  const legacyFacesById = new Map(displayModel.faces.map((face) => [face.id, face]));
  const remapped: LegacyStepFaceHeal["remapped"] = [];
  const unresolved: LegacyStepFaceHeal["unresolved"] = [];
  const removed: LegacyStepFaceHeal["removed"] = [];

  const studies = project.studies.map((study) => {
    const referencedSelections = boundarySelectionReferences(study);
    return {
      ...study,
      namedSelections: study.namedSelections.flatMap((selection) => {
        if (selection.entityType !== "face") return selection;
        const legacyRef = selection.geometryRefs.find((ref) => ref.entityType === "face" && ref.entityId.startsWith(LEGACY_UPLOAD_FACE_PREFIX));
        if (!legacyRef) return selection;
        if (!referencedSelections.has(selection.id)) {
          removed.push({ selectionName: selection.name, fromFaceId: legacyRef.entityId });
          return [];
        }
        const legacyFace = legacyFacesById.get(legacyRef.entityId);
        const match = legacyFace ? dominantFaceForNormal(registry.displayFaces, legacyFace.normal) : null;
        if (!match) {
          unresolved.push({ selectionName: selection.name, fromFaceId: legacyRef.entityId });
          return selection;
        }
        remapped.push({ selectionName: selection.name, fromFaceId: legacyRef.entityId, toFaceId: match.id, toLabel: match.label });
        return {
          ...selection,
          geometryRefs: selection.geometryRefs.map((ref) =>
            ref === legacyRef ? { ...ref, entityId: match.id, label: match.label } : ref
          ),
          fingerprint: `${match.id}-${match.center.map((value) => value.toFixed(3)).join("-")}`
        };
      })
    };
  });

  return {
    project: { ...project, studies },
    displayModel: { ...displayModel, faces: registry.displayFaces },
    remapped,
    unresolved,
    removed
  };
}

/** One-line log message describing what the heal did, or null when nothing was selected on placeholders. */
export function legacyStepFaceHealMessage(heal: LegacyStepFaceHeal): string | null {
  const parts: string[] = [];
  if (heal.remapped.length) {
    const moves = heal.remapped.map((item) => `${item.selectionName} → ${item.toLabel}`).join(", ");
    parts.push(`Remapped to real STEP faces: ${moves}. Review them before running.`);
  }
  if (heal.unresolved.length) {
    const names = selectionNameSummary(heal.unresolved);
    parts.push(`Re-select on the model (no confident match): ${names}. Remove the affected support or load first; its stale selection will be cleaned up automatically.`);
  }
  if (heal.removed.length) {
    parts.push(`Removed stale selections no longer used by a support or load: ${selectionNameSummary(heal.removed)}.`);
  }
  if (!parts.length) return null;
  return `This project was saved before STEP faces were available. ${parts.join(" ")}`;
}

/**
 * True when any face selection still references an upload placeholder id
 * ("face-upload-picked-*" from a viewport pick made before the STEP face
 * registry was ready, or the legacy generic box faces) on a STEP import.
 * These ids never exist on the meshed geometry, so meshing fails at the
 * selection-mapping step until they are healed.
 */
export function hasUnresolvedStepFaceSelections(project: Project | null | undefined, displayModel: DisplayModel | null | undefined): boolean {
  if (!project || !displayModel?.nativeCad?.contentBase64 || displayModel.nativeCad.format !== "step") return false;
  return project.studies.some((study) =>
    study.namedSelections.some((selection) =>
      selection.entityType === "face" &&
      selection.geometryRefs.some((ref) => ref.entityType === "face" && ref.entityId.startsWith(LEGACY_UPLOAD_FACE_PREFIX))
    )
  );
}

/**
 * Combined heal for every placeholder face selection on a STEP import:
 * viewport picks ("face-upload-picked-*", which carry the exact picked point)
 * resolve by point-to-face distance against the registry tessellation, and
 * legacy generic box faces fall back to the dominant-normal remap. Selections
 * with no confident match are reported for manual re-selection — never
 * guessed. The display model's placeholder faces are replaced by the
 * registry's real faces (unresolved placeholders are kept so their markers
 * stay visible until the user re-picks them).
 */
export function healStepFaceSelections(project: Project, displayModel: DisplayModel, registry: StepFaceRegistry): LegacyStepFaceHeal {
  const placeholderFacesById = new Map(displayModel.faces.filter((face) => face.id.startsWith(LEGACY_UPLOAD_FACE_PREFIX)).map((face) => [face.id, face]));
  const remapped: LegacyStepFaceHeal["remapped"] = [];
  const unresolved: LegacyStepFaceHeal["unresolved"] = [];
  const removed: LegacyStepFaceHeal["removed"] = [];

  const studies = project.studies.map((study) => {
    const referencedSelections = boundarySelectionReferences(study);
    return {
      ...study,
      namedSelections: study.namedSelections.flatMap((selection) => {
        if (selection.entityType !== "face") return selection;
        const placeholderRef = selection.geometryRefs.find((ref) => ref.entityType === "face" && ref.entityId.startsWith(LEGACY_UPLOAD_FACE_PREFIX));
        if (!placeholderRef) return selection;
        if (!referencedSelections.has(selection.id)) {
          removed.push({ selectionName: selection.name, fromFaceId: placeholderRef.entityId });
          return [];
        }
        const match = resolvePlaceholderFace(placeholderRef.entityId, placeholderFacesById, registry);
        if (!match) {
          unresolved.push({ selectionName: selection.name, fromFaceId: placeholderRef.entityId });
          return selection;
        }
        remapped.push({ selectionName: selection.name, fromFaceId: placeholderRef.entityId, toFaceId: match.id, toLabel: match.label });
        return {
          ...selection,
          geometryRefs: selection.geometryRefs.map((ref) =>
            ref === placeholderRef ? { ...ref, entityId: match.id, label: match.label } : ref
          ),
          fingerprint: `${match.id}-${match.center.map((value) => value.toFixed(3)).join("-")}`
        };
      })
    };
  });

  const unresolvedIds = new Set(unresolved.map((entry) => entry.fromFaceId));
  const keptPlaceholders = displayModel.faces.filter((face) => face.id.startsWith(LEGACY_UPLOAD_FACE_PREFIX) && unresolvedIds.has(face.id));
  return {
    project: { ...project, studies },
    displayModel: { ...displayModel, faces: [...registry.displayFaces, ...keptPlaceholders] },
    remapped,
    unresolved,
    removed
  };
}

/**
 * Upgrade supports saved on a blind hole's circular bottom to the matching
 * cylindrical wall and refresh STEP display faces with current surface
 * metadata. Loads and unrelated planar supports are intentionally untouched.
 */
export function healStepHoleSupportSelections(
  project: Project,
  displayModel: DisplayModel,
  registry: StepFaceRegistry
): StepHoleSupportHeal {
  const remapped: StepHoleSupportHeal["remapped"] = [];
  const studies = project.studies.map((study) => {
    const supportSelectionIds = new Set(study.constraints.map((constraint) => constraint.selectionRef));
    return {
      ...study,
      namedSelections: study.namedSelections.map((selection) => {
        // A managed named selection holds the faces the user saved; it is
        // never rewritten behind their back (plan 036 R1.2).
        if (!supportSelectionIds.has(selection.id) || selection.entityType !== "face" || isManagedNamedSelection(selection)) return selection;
        const faceRef = selection.geometryRefs.find((ref) => ref.entityType === "face");
        if (!faceRef) return selection;
        const targetFaceId = stepSupportFaceIdForPickedFace(registry, faceRef.entityId);
        if (targetFaceId === faceRef.entityId) return selection;
        const targetFace = registry.displayFaces.find((face) => face.id === targetFaceId);
        if (!targetFace) return selection;
        remapped.push({
          selectionName: selection.name,
          fromFaceId: faceRef.entityId,
          toFaceId: targetFace.id,
          toLabel: targetFace.label
        });
        return {
          ...selection,
          geometryRefs: selection.geometryRefs.map((ref) =>
            ref === faceRef ? { ...ref, entityId: targetFace.id, label: targetFace.label } : ref
          ),
          fingerprint: `${targetFace.id}-${targetFace.center.map((value) => value.toFixed(3)).join("-")}`
        };
      })
    };
  });

  return {
    project: remapped.length ? { ...project, studies } : project,
    displayModel: { ...displayModel, faces: registry.displayFaces },
    remapped
  };
}

/**
 * Same placeholder resolution applied to a single study. Mesh generation uses
 * it so it can start before the workspace heal effect has landed, and returns
 * the resolved study so the next run applies the faces the mesh was made for.
 */
export function remapStepFaceSelectionsInStudy<S extends Pick<Project["studies"][number], "namedSelections" | "constraints">>(
  study: S,
  displayModel: DisplayModel | undefined,
  registry: StepFaceRegistry
): S {
  const placeholderFacesById = new Map(
    (displayModel?.faces ?? []).filter((face) => face.id.startsWith(LEGACY_UPLOAD_FACE_PREFIX)).map((face) => [face.id, face])
  );
  const supportSelectionIds = new Set(study.constraints.map((constraint) => constraint.selectionRef));
  return {
    ...study,
    namedSelections: study.namedSelections.map((selection) => {
      if (selection.entityType !== "face") return selection;
      const placeholderRef = selection.geometryRefs.find((ref) => ref.entityType === "face" && ref.entityId.startsWith(LEGACY_UPLOAD_FACE_PREFIX));
      const match = placeholderRef ? resolvePlaceholderFace(placeholderRef.entityId, placeholderFacesById, registry) : null;
      const healedSelection = match && placeholderRef ? {
        ...selection,
        geometryRefs: selection.geometryRefs.map((ref) =>
          ref === placeholderRef ? { ...ref, entityId: match.id, label: match.label } : ref
        ),
        fingerprint: `${match.id}-${match.center.map((value) => value.toFixed(3)).join("-")}`
      } : selection;
      if (!supportSelectionIds.has(selection.id) || isManagedNamedSelection(selection)) return healedSelection;
      const faceRef = healedSelection.geometryRefs.find((ref) => ref.entityType === "face");
      if (!faceRef) return healedSelection;
      const targetFaceId = stepSupportFaceIdForPickedFace(registry, faceRef.entityId);
      if (targetFaceId === faceRef.entityId) return healedSelection;
      const targetFace = registry.displayFaces.find((face) => face.id === targetFaceId);
      if (!targetFace) return healedSelection;
      return {
        ...healedSelection,
        geometryRefs: healedSelection.geometryRefs.map((ref) =>
          ref === faceRef ? { ...ref, entityId: targetFace.id, label: targetFace.label } : ref
        ),
        fingerprint: `${targetFace.id}-${targetFace.center.map((value) => value.toFixed(3)).join("-")}`
      };
    })
  };
}

function resolvePlaceholderFace(
  placeholderId: string,
  placeholderFacesById: Map<string, DisplayFace>,
  registry: StepFaceRegistry
): { id: string; label: string; center: [number, number, number] } | null {
  const placeholderFace = placeholderFacesById.get(placeholderId);
  if (placeholderId.startsWith(PICKED_UPLOAD_FACE_PREFIX)) {
    // Picks carry the exact surface point (full precision on the stored face,
    // 0.01-quantized inside the id itself) — resolve by distance, not normal.
    const parsed = parsePickedFaceId(placeholderId);
    const center = placeholderFace?.center ?? parsed?.center;
    const normal = placeholderFace?.normal ?? parsed?.normal;
    if (!center) return null;
    const resolved = resolvePickedStepFace(registry, center, normal);
    if (!resolved) return null;
    const display = registry.displayFaces.find((face) => face.id === resolved.faceId);
    return display ? { id: display.id, label: display.label, center: display.center } : null;
  }
  // Legacy generic box faces have synthetic centers, so only their normal is
  // meaningful — keep the dominant-normal remap with its ambiguity gate.
  if (!placeholderFace) return null;
  const match = dominantFaceForNormal(registry.displayFaces, placeholderFace.normal);
  return match ? { id: match.id, label: match.label, center: match.center } : null;
}

/** Parse the center/normal a "face-upload-picked-*" id encodes (2-decimal viewer units). */
export function parsePickedFaceId(faceId: string): { center: [number, number, number]; normal: [number, number, number] } | null {
  if (!faceId.startsWith(PICKED_UPLOAD_FACE_PREFIX)) return null;
  const tokens = faceId.slice(PICKED_UPLOAD_FACE_PREFIX.length).split("-");
  if (tokens.length !== 6) return null;
  const values = tokens.map((token) => Number(token.replace("m", "-").replace("p", ".")));
  if (values.some((value) => !Number.isFinite(value))) return null;
  return {
    center: [values[0]!, values[1]!, values[2]!],
    normal: [values[3]!, values[4]!, values[5]!]
  };
}

function dominantFaceForNormal(faces: DisplayFace[], normal: [number, number, number]): DisplayFace | null {
  let best: DisplayFace | null = null;
  let bestScore = -Infinity;
  let runnerUpScore = -Infinity;
  for (const face of faces) {
    const score = dot(face.normal, normal);
    if (score > bestScore) {
      runnerUpScore = bestScore;
      bestScore = score;
      best = face;
    } else if (score > runnerUpScore) {
      runnerUpScore = score;
    }
  }
  if (!best || bestScore < REMAP_MIN_ALIGNMENT) return null;
  if (bestScore - runnerUpScore < REMAP_MIN_ALIGNMENT_MARGIN) return null;
  return best;
}

function boundarySelectionReferences(study: Project["studies"][number]): Set<string> {
  return new Set([
    ...study.materialAssignments.map((assignment) => assignment.selectionRef),
    ...study.constraints.map((constraint) => constraint.selectionRef),
    ...study.loads.map((load) => load.selectionRef)
  ]);
}

function selectionNameSummary(entries: Array<{ selectionName: string }>): string {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.selectionName, (counts.get(entry.selectionName) ?? 0) + 1);
  return [...counts].map(([name, count]) => count > 1 ? `${name} (${count} selections)` : name).join(", ");
}

function dot(left: [number, number, number], right: [number, number, number]): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
