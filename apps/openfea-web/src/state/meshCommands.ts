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

/** The next finer mesh, or null past the finest preset, where only a typed or local size goes further. A preset that a check with finer meshes solves shows nothing new after it. */
export function finerMeshSizing({ preset, targetSizeMm }: MeshSizing | Study["meshSettings"], beyondCheck = false): MeshSizing | null {
  if (targetSizeMm !== undefined) return { preset, targetSizeMm: Number((FINER_SIZE_RATIO * targetSizeMm).toPrecision(2)) };
  const last = Math.max(MESH_PRESETS.indexOf(preset), beyondCheck ? MESH_PRESETS.indexOf("fine") : 0);
  const finer = MESH_PRESETS[last + 1];
  return finer ? { preset: finer } : null;
}

export function finerMeshLabel(finer: MeshSizing | null, unitSystem: UnitSystem): string {
  if (!finer) return "Refine the mesh";
  return finer.targetSizeMm === undefined ? `Run with the ${finer.preset} mesh` : `Run with ${formatLength(finer.targetSizeMm, "mm", unitSystem)} elements`;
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
