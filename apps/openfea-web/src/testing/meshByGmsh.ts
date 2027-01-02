// The mesh of a STEP part by Gmsh, as the app made it until January 2027. It is the
// reference that the mesher of the app is held against, and nothing that ships
// may import it.
import * as intake from "@openfea/mesh-intake";
import { meshStepToMshV2 } from "@openfea/mesh-intake/gmsh";
import { hasPerBodyMaterialAssignments } from "@openfea/materials";
import type { Study } from "@openfea/schema";
import { stepAttributionForRegistry, stepBodyShapeForMesh, type StepFaceRegistry } from "../stepFaces";
import { planStepMesh } from "../stepMeshPlan";
import { stepFuseMeshIndexGroups, stepMaterialBodyIdentities } from "../stepStructuralBodies";
import { meshQualityMetricsForPacked } from "../workers/meshOperations";
import { packCoreVolumeMeshArtifact, type MeshWorkerPayloads, type MeshWorkerResults } from "../workers/meshProtocol";

type Asked = Pick<MeshWorkerPayloads["meshStepFile"], "stepContent" | "elementOrder">;

export async function meshByGmsh({ stepContent, elementOrder }: Asked, study: Study, registry: StepFaceRegistry): Promise<MeshWorkerResults["meshStepFile"]> {
  const { sizing, solver, structuralBodies: structural, localSizing } = planStepMesh(study, registry, "gmsh");
  const fuseBodyGroups = stepFuseMeshIndexGroups(study, registry).map((bodies) => bodies.map((body) => stepBodyShapeForMesh(registry, body)!));
  const meshed = await meshStepToMshV2(new Uint8Array(stepContent), {
    elementOrder,
    meshSizeMm: sizing.size,
    curvatureSegments: sizing.curvatureSegments,
    solver,
    structuralBodies: structural?.structuralBodies,
    ...(fuseBodyGroups.length ? { fuseBodyGroups } : {}),
    ...(hasPerBodyMaterialAssignments(study.materialAssignments) ? { bodyIdentities: stepMaterialBodyIdentities(study, registry) } : {}),
    preservePartIdentity: study.contacts.some(({ type }) => type === "tie" || type === "contact"),
    ...(localSizing?.targets.length ? { localSizing: localSizing.targets } : {})
  });
  const artifact = intake.parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", diagnostics: [`gmsh-wasm (algorithm3D=${meshed.algorithm3D})`] });
  intake.enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN);
  const attribution = intake.attributeFacetsToStepFaces(artifact, stepAttributionForRegistry(registry, structural?.structuralMeshIndices));
  const packed = packCoreVolumeMeshArtifact(artifact);
  const qualityMetrics = meshQualityMetricsForPacked(packed);
  return {
    packed,
    totalMs: meshed.totalMs,
    mesher: "gmsh",
    attribution,
    ...(qualityMetrics ? { qualityMetrics } : {}),
    ...(meshed.multiBodyFusion ? { multiBodyFusion: meshed.multiBodyFusion } : {}),
    ...(meshed.budgetCoarsening ? { budgetCoarsening: meshed.budgetCoarsening } : {}),
    ...(meshed.localSizing ? { localSizing: meshed.localSizing } : {})
  };
}
