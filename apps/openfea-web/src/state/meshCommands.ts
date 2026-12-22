import type { MeshQuality, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { studyHasGeneratedMesh } from "../runReadiness";
import { formatLength, type UnitSystem } from "../unitDisplay";
import { patchedStudy, type StudyEdit } from "./studyEdit";

export interface MeshSizing {
  preset: MeshQuality;
  /** An element size in mm that replaces the preset's. */
  targetSizeMm?: number;
}

/** Discards a mesh made at another size. A sample that was never meshed keeps its status: its run builds the mesh. */
export function setMeshSizingInStudy(study: Study, { preset, targetSizeMm }: MeshSizing, unitSystem: UnitSystem): StudyEdit | null {
  const { meshSettings } = study;
  if (meshSettings.preset === preset && meshSettings.targetSizeMm === targetSizeMm) return null;
  const remesh = studyHasGeneratedMesh(study);
  const next = meshSettingsWithoutMesh({ ...meshSettings, preset, targetSizeMm });
  const changed = targetSizeMm === undefined ? `Mesh quality set to ${preset}.` : `Element size set to ${formatLength(targetSizeMm, "mm", unitSystem)}.`;
  return {
    study: patchedStudy(study, { meshSettings: remesh ? next : { ...next, status: meshSettings.status } }),
    message: remesh ? `${changed} The next run builds a new mesh.` : changed
  };
}
