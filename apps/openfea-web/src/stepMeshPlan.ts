// What the mesher is asked for on a STEP part. The mesh request and the Mesh
// panel both plan with this, so the panel shows the size that will be used.
import type { Study } from "@openfea/schema";
import { structuralDofBudget, type StudySolver } from "@openfea/solve-pipeline/limits";
import { studySolver } from "@openfea/study-core";
import { meshSizingForPart, type MeshSizing, type PartMeasure } from "@openfea/mesh-intake/meshSizing";
import { planMeshLocalSizing, stepCurvedFaces, stepPartMeasure, studyRequestedElementOrder, type MeshLocalSizingPlan } from "./meshLocalSizing";
import { whyNotOurMesher, type GmshReason } from "./meshMaker";
import type { StepFaceRegistry } from "./stepFaces";
import { planStepStructuralBodies, type StepStructuralBodyPlan } from "./stepStructuralBodies";
import type { MesherName } from "./workers/meshProtocol";

export type StepMeshPlan = {
  /** Set when some bodies are payloads and stay out of the mesh. */
  structuralBodies: StepStructuralBodyPlan | null;
  part: PartMeasure;
  /** Who makes the mesh. The size depends on it. */
  mesher: MesherName;
  /** Why ours is not asked for this study. */
  gmshReason: GmshReason | null;
  /** What will solve the mesh. It decides how many nodes there may be. */
  solver: StudySolver;
  /** Global size and curvature, in STEP model millimetres. */
  sizing: MeshSizing;
  /** Set when the study has local sizes. */
  localSizing: MeshLocalSizingPlan | null;
};

/** `madeBy` is who made the mesh, or who has to make it after the other one could not. Without it, the plan is for the one that is asked first. */
export function planStepMesh(study: Study, registry: StepFaceRegistry, units: "mm" | "m", madeBy?: MesherName): StepMeshPlan {
  const gmshReason = whyNotOurMesher(study, registry, units);
  const mesher = madeBy ?? (gmshReason ? "gmsh" : "openfea");
  const structuralBodies = planStepStructuralBodies(study, registry);
  const meshIndices = structuralBodies?.structuralMeshIndices;
  const { preset, targetSizeMm, localSizing } = study.meshSettings;
  const part = stepPartMeasure(registry, meshIndices);
  const solver = studySolver(study);
  const sizing = meshSizingForPart({
    part,
    solver,
    preset,
    ...(targetSizeMm !== undefined ? { requestedSize: targetSizeMm } : {}),
    curvedFaces: stepCurvedFaces(registry, meshIndices),
    mesher
  });
  return {
    structuralBodies,
    part,
    mesher,
    gmshReason,
    solver,
    sizing,
    localSizing: planMeshLocalSizing({
      rules: localSizing,
      registry,
      globalSizeMm: sizing.size,
      curvatureSegments: sizing.curvatureSegments,
      elementOrder: studyRequestedElementOrder(study.solverSettings as Record<string, unknown> | undefined),
      maxDofs: structuralDofBudget(part, solver),
      meshIndices
    })
  };
}
