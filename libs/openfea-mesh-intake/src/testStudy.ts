// Test support: runs a study on a mesh through the production translator.
import type { OpenFEAModelJson } from "@openfea/core";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { StudySchema, type CustomMaterial, type DisplayModel, type Study } from "@openfea/schema";
import { coreMeshModelFromVolumeMesh } from "./coreModelFromMesh";
import type { CoreVolumeMeshArtifact } from "./types";

/** Uploaded geometry solves in its own frame, so directions in these tests are solver directions. */
export const UPLOADED_PART: DisplayModel = {
  id: "display-uploaded",
  name: "part.step",
  bodyCount: 1,
  dimensions: { x: 100, y: 100, z: 100, units: "mm" },
  faces: []
};

export function studyFixture(overrides: Record<string, unknown> = {}): Study {
  return StudySchema.parse({
    id: "study-1",
    projectId: "project-1",
    name: "Static",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: [],
    contacts: [],
    constraints: [],
    loads: [],
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: {},
    ...overrides
  });
}

export function faceSelection(id: string, faceId: string): Study["namedSelections"][number] {
  return { id, name: id, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: faceId, label: faceId }], fingerprint: faceId };
}

export function coreModelOnMesh(artifact: CoreVolumeMeshArtifact, study: Study, customMaterials: readonly CustomMaterial[] = []): OpenFEAModelJson {
  return buildOpenFeaCoreModelForStudy({
    ...study,
    meshSettings: {
      ...study.meshSettings,
      summary: {
        nodes: artifact.metadata.nodeCount,
        elements: artifact.metadata.elementCount,
        warnings: [],
        artifacts: { actualCoreModel: { model: coreMeshModelFromVolumeMesh(artifact) } }
      }
    }
  }, UPLOADED_PART, customMaterials).model;
}
