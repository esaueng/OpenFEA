// What the mesher is asked for on a STEP part. The mesh request and the Mesh
// panel both plan with this, so the panel shows the size that will be used.
import type { Study } from "@openfea/schema";
import { structuralDofBudget } from "@openfea/solve-pipeline/limits";
import { meshSizingForPart, type MeshSizing, type PartMeasure } from "@openfea/mesh-intake/meshSizing";
import { planMeshLocalSizing, stepCurvedFaces, stepPartMeasure, studyRequestedElementOrder, type MeshLocalSizingPlan } from "./meshLocalSizing";
import type { StepFaceRegistry } from "./stepFaces";
import { planStepStructuralBodies, type StepStructuralBodyPlan } from "./stepStructuralBodies";

export type StepMeshPlan = {
  /** Set when some bodies are payloads and stay out of the mesh. */
  structuralBodies: StepStructuralBodyPlan | null;
  part: PartMeasure;
  /** Global size and curvature, in STEP model millimetres. */
  sizing: MeshSizing;
  /** Set when the study has local sizes. */
  localSizing: MeshLocalSizingPlan | null;
};

export function planStepMesh(study: Study, registry: StepFaceRegistry): StepMeshPlan {
  const structuralBodies = planStepStructuralBodies(study, registry);
  const meshIndices = structuralBodies?.structuralMeshIndices;
  const { preset, targetSizeMm, localSizing } = study.meshSettings;
  const part = stepPartMeasure(registry, meshIndices);
  const sizing = meshSizingForPart({
    part,
    preset,
    ...(targetSizeMm !== undefined ? { requestedSize: targetSizeMm } : {}),
    curvedFaces: stepCurvedFaces(registry, meshIndices)
  });
  return {
    structuralBodies,
    part,
    sizing,
    localSizing: planMeshLocalSizing({
      rules: localSizing,
      registry,
      globalSizeMm: sizing.size,
      curvatureSegments: sizing.curvatureSegments,
      elementOrder: studyRequestedElementOrder(study.solverSettings as Record<string, unknown> | undefined),
      maxDofs: structuralDofBudget(part),
      meshIndices
    })
  };
}
