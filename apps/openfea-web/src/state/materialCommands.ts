import { assertCompatibleManufacturingProcess, bodyIdFromElementBlockName, bodyLabelForId, manufacturingParametersForAssignment, materialAssignmentForBody, resolveMaterial } from "@openfea/materials";
import type { CustomMaterial, Material, Study } from "@openfea/schema";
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
    return next && { ...next, message: [done?.message, next.message].filter(Boolean).join(" ") };
  }, null);
}

/** The materials of another study of the same part. */
export function takeMaterialsFrom(study: Study, { name, materialAssignments }: Study): StudyEdit {
  const { selectionRef } = bodySelectionOf(study);
  return withMaterials(study, materialAssignments.map((assignment) => ({ ...assignment, selectionRef })), `Material taken over from ${name}.`);
}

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
  const { selectionRef, label: part } = bodySelectionOf(study);
  const [first, ...others] = study.materialAssignments;
  const assigned = bodyId ? study.materialAssignments.find((assignment) => assignment.bodyId === bodyId) : others.length ? undefined : first;
  if (assigned?.materialId === materialId && assigned.bodyId === bodyId && sameProcess(material, assigned.parameters, parameters)) return null;
  if (!bodyId) {
    return {
      study: { ...study, materialAssignments: [{ id: "assign-material-current", materialId, selectionRef, parameters, status: "complete" }] },
      message: `${name} assigned to ${part}.`
    };
  }
  const label = bodyLabelForId(bodyId);
  const materialAssignments: Study["materialAssignments"] = [
    // The other bodies' materials stay, including a whole-model default that
    // bodies without an assignment inherit.
    ...study.materialAssignments.filter((assignment) => assignment.bodyId !== bodyId),
    { id: `assign-material-${bodyId}`, materialId, selectionRef, bodyId, parameters, status: "complete" }
  ];
  return withMaterials(study, materialAssignments, `${name} assigned to ${label}.`);
}

function bodySelectionOf(study: Study): { selectionRef: string; label: string } {
  const selection = study.namedSelections.find(({ entityType }) => entityType === "body");
  return { selectionRef: selection?.id ?? study.geometryScope[0]?.entityId ?? "selection-body-local", label: selection?.name ?? "model" };
}

function withMaterials(study: Study, materialAssignments: Study["materialAssignments"], message: string): StudyEdit {
  // A mesh whose elements do not say which body they belong to cannot give each its own material.
  const remesh = materialAssignments.some(({ bodyId }) => bodyId) && study.meshSettings.status === "complete" && !meshCarriesBodyIdentity(study);
  return {
    study: { ...study, materialAssignments, ...(remesh ? { meshSettings: meshSettingsWithoutMesh(study.meshSettings) } : {}) },
    message: `${message}${remesh ? " Regenerate the mesh so each body keeps its own material." : ""}`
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
