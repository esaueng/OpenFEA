import type { CustomMaterial, Project } from "@openfea/schema";

export function saveCustomMaterialInProject(project: Project, material: CustomMaterial, now = new Date().toISOString()): { project: Project; message: string } {
  const existing = project.customMaterials?.some((candidate) => candidate.id === material.id) ?? false;
  const customMaterials = existing
    ? (project.customMaterials ?? []).map((candidate) => candidate.id === material.id ? material : candidate)
    : [...(project.customMaterials ?? []), material];
  return {
    project: { ...project, customMaterials, updatedAt: now },
    message: existing ? `Custom material ${material.name} updated.` : `Custom material ${material.name} created.`
  };
}

export function deleteCustomMaterialFromProject(project: Project, materialId: string, now = new Date().toISOString()): { project: Project; message: string } | { rejected: string } | null {
  if (project.studies.some((study) => study.materialAssignments.some((assignment) => assignment.materialId === materialId))) {
    return { rejected: "Assigned custom materials cannot be deleted." };
  }
  const material = project.customMaterials?.find((candidate) => candidate.id === materialId);
  if (!material) return null;
  return {
    project: { ...project, customMaterials: project.customMaterials?.filter((candidate) => candidate.id !== materialId), updatedAt: now },
    message: `Custom material ${material.name} deleted.`
  };
}
