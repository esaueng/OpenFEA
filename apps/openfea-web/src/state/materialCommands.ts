import { assertCompatibleManufacturingProcess, bodyIdFromElementBlockName, bodyLabelForId, resolveMaterial } from "@openfea/materials";
import type { CustomMaterial, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { StudyEdit } from "./studyEdit";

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
  resolveMaterial(materialId, customMaterials);
  if (parameters.manufacturingProcessId !== undefined) {
    assertCompatibleManufacturingProcess(materialId, parameters.manufacturingProcessId, customMaterials);
  }
  const bodySelection = study.namedSelections.find((selection) => selection.entityType === "body");
  const selectionRef = bodySelection?.id ?? study.geometryScope[0]?.entityId ?? "selection-body-local";
  if (!bodyId) {
    return {
      study: { ...study, materialAssignments: [{ id: "assign-material-current", materialId, selectionRef, parameters, status: "complete" }] },
      message: `Material assigned to ${bodySelection?.name ?? "model"}.`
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
    message: remesh ? `Material assigned to ${label}. Regenerate the mesh so each body keeps its own material.` : `Material assigned to ${label}.`
  };
}

function meshCarriesBodyIdentity(study: Study): boolean {
  const artifacts = study.meshSettings.summary?.artifacts as { actualCoreModel?: { model?: { elementBlocks?: Array<{ name?: unknown }> } } } | undefined;
  return artifacts?.actualCoreModel?.model?.elementBlocks?.some((block) => typeof block.name === "string" && bodyIdFromElementBlockName(block.name) !== undefined) ?? false;
}
