import type { MeshQuality, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { studyHasGeneratedMesh } from "../runReadiness";
import { formatLength, type UnitSystem } from "../unitDisplay";
import { patchedStudy, type StudyEdit } from "./studyEdit";

/** From the coarsest to the finest. */
export const MESH_PRESETS: readonly MeshQuality[] = ["coarse", "medium", "fine", "ultra"];

export interface MeshSizing {
  preset: MeshQuality;
  /** An element size in mm that replaces the preset's. */
  targetSizeMm?: number;
}

/** A typed size shrinks by this, which gives about three times as many nodes; a preset step does about the same. */
const FINER_SIZE_RATIO = 0.7;

/** The next finer mesh, or null past the finest preset, where only a typed or local size goes further. */
export function finerMeshSizing({ preset, targetSizeMm }: Study["meshSettings"]): MeshSizing | null {
  if (targetSizeMm !== undefined) return { preset, targetSizeMm: Number((FINER_SIZE_RATIO * targetSizeMm).toPrecision(2)) };
  const finer = MESH_PRESETS[MESH_PRESETS.indexOf(preset) + 1];
  return finer ? { preset: finer } : null;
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
