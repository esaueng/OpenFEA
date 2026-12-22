// What the mesh worker does for each request, apart from the message plumbing
// and the browser's WASM loading (meshWorker.ts).
import { computeTetMeshQuality, type MeshQualityMetricsSummary } from "@openfea/core";
import type { MeshAttemptContext } from "@openfea/mesh-intake";
import { packCoreVolumeMeshArtifact, type MeshWorkerPhase, type MeshWorkerRequest, type MeshWorkerResults } from "./meshProtocol";

export type ReportMeshPhase = (phase: MeshWorkerPhase, elapsedMs?: number, attempt?: MeshAttemptContext) => void;

/** Runs one mesh worker request with the meshing library the caller loaded and configured. */
export async function runMeshOperation(
  intake: typeof import("@openfea/mesh-intake"),
  request: MeshWorkerRequest,
  reportPhase: ReportMeshPhase
): Promise<MeshWorkerResults[MeshWorkerRequest["operation"]]> {
  const onPhase = (event: { phase: MeshWorkerPhase; elapsedMs: number; attempt?: MeshAttemptContext }) => reportPhase(event.phase, event.elapsedMs, event.attempt);

  if (request.operation === "meshGeoScript") {
    const meshed = await intake.meshGeoScriptToMshV2(request.payload.geoScript, {
      elementOrder: request.payload.elementOrder,
      onPhase
    });
    reportPhase("parse");
    const artifact = intake.parseGmshMeshToCoreVolumeMesh(meshed.msh, {
      units: request.payload.units ?? "mm",
      sourceSelectionRefs: request.payload.sourceSelectionRefs,
      diagnostics: ["gmsh-wasm worker meshGeoScript"]
    });
    // First-class wasm-session quality gate (A-M4): reject near-degenerate
    // meshes, record marginal quality onto artifact metadata.
    intake.enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN, "In-browser meshing");
    const packed = packCoreVolumeMeshArtifact(artifact);
    const qualityMetrics = meshQualityMetricsForPacked(packed);
    return {
      packed,
      timings: meshed.timings,
      totalMs: meshed.totalMs,
      ...(qualityMetrics ? { qualityMetrics } : {}),
      ...(meshed.elevation ? { elevation: meshed.elevation } : {}),
      ...(meshed.straightenedEdgeCount !== undefined ? { straightenedEdgeCount: meshed.straightenedEdgeCount } : {})
    };
  }

  if (request.operation === "inspectStepFile") {
    reportPhase("import");
    const stepContent = new Uint8Array(request.payload.stepContent);
    const inspected = request.payload.includeSurfacePreview
      ? await intake.inspectStepGeometryWithPreview(stepContent)
      : { inspection: await intake.inspectStepGeometry(stepContent) };
    return inspected;
  }

  if (request.operation === "repairStepFile") {
    reportPhase("import");
    return intake.repairStepGeometry(new Uint8Array(request.payload.stepContent));
  }

  const meshed = await intake.meshStepToMshV2(new Uint8Array(request.payload.stepContent), {
    elementOrder: request.payload.elementOrder,
    meshSizeMm: request.payload.meshSizeMm,
    curvatureSegments: request.payload.curvatureSegments,
    structuralBodies: request.payload.structuralBodies,
    fuseBodyGroups: request.payload.fuseBodyGroups,
    bodyIdentities: request.payload.bodyIdentities,
    preservePartIdentity: request.payload.preservePartIdentity,
    ...(request.payload.localSizing?.length ? { localSizing: request.payload.localSizing } : {}),
    onPhase
  });
  reportPhase("parse");
  const artifact = intake.parseGmshMeshToCoreVolumeMesh(meshed.msh, {
    units: request.payload.units ?? "mm",
    diagnostics: [`gmsh-wasm worker meshStepFile (algorithm3D=${meshed.algorithm3D})`]
  });
  intake.enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN, "In-browser STEP meshing");
  // Facet -> B-rep face attribution (plan A-M3): stamp sourceFaceIds from the
  // STEP display tessellation BEFORE packing, so the ids ride along inside the
  // packed artifact's surface facets.
  const attribution = request.payload.attribution
    ? intake.attributeFacetsToStepFaces(artifact, request.payload.attribution)
    : undefined;
  const packed = packCoreVolumeMeshArtifact(artifact);
  const qualityMetrics = meshQualityMetricsForPacked(packed);
  return {
    packed,
    timings: meshed.timings,
    totalMs: meshed.totalMs,
    algorithm3D: meshed.algorithm3D,
    ...(qualityMetrics ? { qualityMetrics } : {}),
    ...(meshed.elevation ? { elevation: meshed.elevation } : {}),
    ...(meshed.straightenedEdgeCount !== undefined ? { straightenedEdgeCount: meshed.straightenedEdgeCount } : {}),
    ...(meshed.optimizer ? { optimizer: meshed.optimizer } : {}),
    ...(meshed.qualityRefinement ? { qualityRefinement: meshed.qualityRefinement } : {}),
    ...(meshed.qualityRepair ? { qualityRepair: meshed.qualityRepair } : {}),
    ...(meshed.geometryRepair ? { geometryRepair: meshed.geometryRepair } : {}),
    ...(meshed.multiBodyFusion ? { multiBodyFusion: meshed.multiBodyFusion } : {}),
    ...(meshed.budgetCoarsening ? { budgetCoarsening: meshed.budgetCoarsening } : {}),
    ...(attribution ? { attribution } : {}),
    ...(meshed.localSizing ? { localSizing: meshed.localSizing } : {})
  };
}

/**
 * Element-quality summary of the final mesh, i.e. exactly the connectivity the
 * solver receives (plan 036 R2.1). Display only: a failure here must never
 * fail meshing, so it degrades to "no metrics".
 */
function meshQualityMetricsForPacked(packed: ReturnType<typeof packCoreVolumeMeshArtifact>): MeshQualityMetricsSummary | undefined {
  try {
    return computeTetMeshQuality({
      coordinates: packed.coordinates,
      connectivity: packed.connectivity,
      elementType: packed.elementType
    }) ?? undefined;
  } catch {
    return undefined;
  }
}
