import { assertCompatibleManufacturingProcess, bodyIdFromElementBlockName, bodyLabelForId, manufacturingParametersForAssignment, resolveMaterial } from "@openfea/materials";
import type { CustomMaterial, Material, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { StudyEdit } from "./studyEdit";

/** Assigns a material to the whole model, or to one body of a multi-body model. Null when it has it already. */
export function assignMaterialInStudy(
  study: Study,
  { materialId, parameters = {}, bodyId, customMaterials = [] }: {
    materialId: string;
    parameters?: Record<string, unknown>;
    bodyId?: string;
    customMaterials?: readonly CustomMaterial[];
  }
): StudyEdit | null {
  const material = resolveMaterial(materialId, customMaterials);
  const { name } = material;
  if (parameters.manufacturingProcessId !== undefined) {
    assertCompatibleManufacturingProcess(materialId, parameters.manufacturingProcessId, customMaterials);
  }
  const bodySelection = study.namedSelections.find((selection) => selection.entityType === "body");
  const selectionRef = bodySelection?.id ?? study.geometryScope[0]?.entityId ?? "selection-body-local";
  const [first, ...others] = study.materialAssignments;
  const assigned = bodyId ? study.materialAssignments.find((assignment) => assignment.bodyId === bodyId) : others.length ? undefined : first;
  if (assigned?.materialId === materialId && assigned.bodyId === bodyId && sameProcess(material, assigned.parameters, parameters)) return null;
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

/** Whether two sets of parameters make the part the same way; one that is not stored has its default. */
function sameProcess(material: Material, left: Record<string, unknown> | undefined, right: Record<string, unknown>): boolean {
  return JSON.stringify(manufacturingParametersForAssignment(material, left)) === JSON.stringify(manufacturingParametersForAssignment(material, right));
}

function meshCarriesBodyIdentity(study: Study): boolean {
  const artifacts = study.meshSettings.summary?.artifacts as { actualCoreModel?: { model?: { elementBlocks?: Array<{ name?: unknown }> } } } | undefined;
  return artifacts?.actualCoreModel?.model?.elementBlocks?.some((block) => typeof block.name === "string" && bodyIdFromElementBlockName(block.name) !== undefined) ?? false;
}
