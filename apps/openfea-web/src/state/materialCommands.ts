import { assertCompatibleManufacturingProcess, bodyIdFromElementBlockName, bodyLabelForId, manufacturingParametersForAssignment, materialAssignmentForBody, resolveMaterial } from "@openfea/materials";
import type { CustomMaterial, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { StudyEdit } from "./studyEdit";

/** What most parts are made of: three metals and a printed plastic. */
export const USUAL_MATERIALS = ["mat-steel", "mat-aluminum-6061", "mat-stainless-304", "mat-pla"] as const;

/** Assigns a material, made the usual way, to every body that has none. */
export function giveMaterialInStudy(study: Study, materialId: string, bodyIds: readonly string[] = []): StudyEdit | null {
  const parameters = { ...manufacturingParametersForAssignment(resolveMaterial(materialId, [])) };
  if (!study.materialAssignments.length) return assignMaterialInStudy(study, { materialId, parameters });
  const bare = bodyIds.filter((bodyId) => !materialAssignmentForBody(study.materialAssignments, bodyId));
  return bare.reduce<StudyEdit | null>((done, bodyId) => {
    const next = assignMaterialInStudy(done?.study ?? study, { materialId, parameters, bodyId });
    return { ...next, message: done ? `${done.message} ${next.message}` : next.message };
  }, null);
}

/** Assigns a material to the whole model, or to one body of a multi-body model. */
export function assignMaterialInStudy(
  study: Study,
  { materialId, parameters = {}, bodyId, customMaterials = [] }: {
    materialId: string;
    parameters?: Record<string, unknown>;
    bodyId?: string;
    customMaterials?: readonly CustomMaterial[];
  }
): StudyEdit {
  const { name } = resolveMaterial(materialId, customMaterials);
  if (parameters.manufacturingProcessId !== undefined) {
    assertCompatibleManufacturingProcess(materialId, parameters.manufacturingProcessId, customMaterials);
  }
  const bodySelection = study.namedSelections.find((selection) => selection.entityType === "body");
  const selectionRef = bodySelection?.id ?? study.geometryScope[0]?.entityId ?? "selection-body-local";
  if (!bodyId) {
    return {
      study: { ...study, materialAssignments: [{ id: "assign-material-current", materialId, selectionRef, parameters, status: "complete" }] },
      message: `${name} assigned to ${bodySelection?.name ?? "model"}.`
    };
  }
  const label = bodyLabelForId(bodyId);
  const materialAssignments: Study["materialAssignments"] = [
    // The other bodies' materials stay, including a whole-model default that
    // bodies without an assignment inherit.
    ...study.materialAssignments.filter((assignment) => assignment.bodyId !== bodyId),
    { id: `assign-material-${bodyId}`, materialId, selectionRef, bodyId, parameters, status: "complete" }
  ];
  // A mesh whose elements do not say which body they belong to cannot give each its own material.
  const remesh = study.meshSettings.status === "complete" && !meshCarriesBodyIdentity(study);
  return {
    study: { ...study, materialAssignments, ...(remesh ? { meshSettings: meshSettingsWithoutMesh(study.meshSettings) } : {}) },
    message: `${name} assigned to ${label}.${remesh ? " Regenerate the mesh so each body keeps its own material." : ""}`
  };
}

function meshCarriesBodyIdentity(study: Study): boolean {
  const artifacts = study.meshSettings.summary?.artifacts as { actualCoreModel?: { model?: { elementBlocks?: Array<{ name?: unknown }> } } } | undefined;
  return artifacts?.actualCoreModel?.model?.elementBlocks?.some((block) => typeof block.name === "string" && bodyIdFromElementBlockName(block.name) !== undefined) ?? false;
}
