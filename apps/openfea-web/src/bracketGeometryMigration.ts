import type { DisplayModel, Project } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "./meshLocalSizing";

/**
 * The current procedural solver geometry for the Bracket Demo sample. Lives
 * here (not in localProjectFactory) so both project-open and autosave-restore
 * paths can migrate persisted saves without an import cycle through
 * appPersistence.
 */
export const BRACKET_CORE_CLOUD_GEOMETRY = {
  kind: "sample_procedural" as const,
  sampleId: "bracket" as const,
  units: "mm" as const,
  descriptor: {
    base: { length: 120, width: 34, height: 10 },
    upright: { height: 88, width: 18, thickness: 34 },
    // Thickness < base width makes the gusset a thin centered rib (matching the
    // displayed bracket, whose rib is 0.38/1.1 of the 34 mm body depth). A full
    // 34 mm gusset fills the bracket's inside corner into a solid wedge, so the
    // solved/rendered result stops resembling the displayed model. The rib is
    // also kept short and the flange bores placed beyond it: a bore under the
    // rib intersects it (the bore cut overshoots 1 mm past the base top), and
    // the resulting sliver elements fail the mesher's minSICN quality floor.
    gusset: { length: 40, height: 40, thickness: 12 },
    rib: { length: 40, height: 40, thickness: 12 },
    holes: [
      { id: "hole-base-1", center: [68, 17, 5], diameter: 12 },
      { id: "hole-base-2", center: [100, 17, 5], diameter: 12 },
      { id: "hole-upright-1", center: [9, 17, 56], diameter: 10 }
    ],
    surfaces: {
      fixedSupport: { selectionRef: "selection-fixed-face", sourceSelectionRef: "FS1", sourceFaceId: "face-base-left", name: "fixed_support" },
      loadSurface: { selectionRef: "selection-load-face", sourceSelectionRef: "L1", sourceFaceId: "face-load-top", name: "load_surface" }
    },
    supportFaceId: "face-base-left",
    loadFaceId: "face-load-top",
    meshSize: 18
  }
};

/**
 * Whether a project means the solid that comes with the app (bracketSolid.ts).
 * A file can hold a bracket of other dimensions, and the mesh of the sample
 * would answer for another part. The first projects have no descriptor; the
 * size of their part is in the display model.
 */
export function isSampleBracket({ descriptor, units }: { descriptor?: unknown; units?: string }, displayModel?: Pick<DisplayModel, "dimensions">): boolean {
  const { base, upright } = BRACKET_CORE_CLOUD_GEOMETRY.descriptor;
  if (!descriptor) return !displayModel?.dimensions || deepEquals(displayModel.dimensions, { x: base.length, y: upright.height, z: base.width, units: "mm" });
  return (units ?? "mm") === "mm" && deepEquals(shapeOf(descriptor), shapeOf(BRACKET_CORE_CLOUD_GEOMETRY.descriptor));
}

/** All of a descriptor but the element size and the names of faces and holes. What is not known counts as shape. */
function shapeOf(descriptor: unknown): object {
  const { meshSize: _size, surfaces: _surfaces, supportFaceId: _support, loadFaceId: _load, holes, ...solid } = descriptor as Record<string, unknown>;
  return { ...solid, holes: Array.isArray(holes) ? holes.map((hole) => ({ ...Object(hole), id: null })) : holes };
}

export const BRACKET_GEOMETRY_MIGRATION_NOTE =
  "Note: this project had an old shape of the sample bracket. It has the corrected shape now, and its mesh was taken off. The next run builds a new one.";

/** Why results stored with the old bracket geometry are outdated. */
export const BRACKET_RESULTS_OUTDATED = "The shape of the sample bracket was corrected.";

export interface BracketGeometryMigration {
  project: Project;
  displayModel: DisplayModel | null;
  migrated: boolean;
}

/**
 * Persisted Bracket Demo projects embed the procedural solver geometry at
 * creation time, so descriptor fixes never reach existing saves on their own:
 * a project saved with the old full-width-gusset descriptor keeps solving and
 * rendering the wedge even on fixed builds (geometrySourceForStudy prefers the
 * persisted displayModel.coreCloudGeometry, and the stored mesh artifact under
 * meshSettings.summary.artifacts was meshed from the old shape). Refresh both
 * embedded copies to the current descriptor and drop the now-mismatched mesh
 * so the next run re-meshes the corrected geometry. Callers must surface
 * BRACKET_GEOMETRY_MIGRATION_NOTE when `migrated` is true - no silent
 * migrations.
 */
export function refreshBracketSampleGeometry(project: Project, displayModel: DisplayModel | null = null): BracketGeometryMigration {
  if (!project.geometryFiles.some(isBracketSampleGeometry)) return { project, displayModel, migrated: false };

  let metadataStale = false;
  const geometryFiles = project.geometryFiles.map((geometry) => {
    if (!isBracketSampleGeometry(geometry) || deepEquals(geometry.metadata.coreCloudGeometry, BRACKET_CORE_CLOUD_GEOMETRY)) return geometry;
    metadataStale = true;
    return { ...geometry, metadata: { ...geometry.metadata, coreCloudGeometry: BRACKET_CORE_CLOUD_GEOMETRY } };
  });

  const displayGeometry = displayModel?.coreCloudGeometry;
  const displayStale = Boolean(
    displayGeometry &&
    displayGeometry.kind === "sample_procedural" &&
    displayGeometry.sampleId === "bracket" &&
    !deepEquals(displayGeometry, BRACKET_CORE_CLOUD_GEOMETRY)
  );
  if (!metadataStale && !displayStale) return { project, displayModel, migrated: false };

  return {
    project: { ...project, geometryFiles, studies: project.studies.map(invalidateStoredMesh) },
    displayModel: displayStale && displayModel ? { ...displayModel, coreCloudGeometry: BRACKET_CORE_CLOUD_GEOMETRY } : displayModel,
    migrated: true
  };
}

function isBracketSampleGeometry(geometry: Project["geometryFiles"][number]): boolean {
  return geometry.metadata.sampleModel === "bracket";
}

/** The stored mesh (summary counts, artifacts.actualCoreModel) was meshed from the old shape; the run flow re-meshes when it is absent. */
function invalidateStoredMesh(study: Project["studies"][number]): Project["studies"][number] {
  const meshSettings = study.meshSettings;
  if (meshSettings.status === "not_started" && !meshSettings.meshRef && !meshSettings.summary) return study;
  return { ...study, meshSettings: meshSettingsWithoutMesh(meshSettings) };
}

export function deepEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEquals(item, b[index]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left);
    return leftKeys.length === Object.keys(right).length && leftKeys.every((key) => deepEquals(left[key], right[key]));
  }
  return false;
}
