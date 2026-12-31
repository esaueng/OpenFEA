// What the mesh worker does for each request, apart from the message plumbing
// and the browser's WASM loading (meshWorker.ts).
import { computeTetMeshQuality, type MeshQualityMetricsSummary } from "@openfea/core";
import { CadRefusal, type CadReader } from "@openfea/cad";
import type { MeshAttemptContext } from "@openfea/mesh-intake";
import { packCoreVolumeMeshArtifact, type MeshWorkerPayloads, type MeshWorkerPhase, type MeshWorkerRequest, type MeshWorkerResults } from "./meshProtocol";
import { meshWithOwnMesher } from "./ownMesher";

export type ReportMeshPhase = (phase: MeshWorkerPhase, elapsedMs?: number, attempt?: MeshAttemptContext) => void;

/**
 * Runs one mesh worker request with the meshing library the caller loaded and
 * configured. `loadCadReader` gives our own mesher, which is only loaded for a
 * request that asks for it.
 */
export async function runMeshOperation(
  intake: typeof import("@openfea/mesh-intake"),
  request: MeshWorkerRequest,
  reportPhase: ReportMeshPhase,
  loadCadReader?: () => Promise<CadReader>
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
    intake.enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN);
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

  if (request.payload.ownMesher) return meshStepFileOurselves(intake, request.payload, reportPhase, loadCadReader);

  const meshed = await intake.meshStepToMshV2(new Uint8Array(request.payload.stepContent), {
    elementOrder: request.payload.elementOrder,
    meshSizeMm: request.payload.meshSizeMm,
    curvatureSegments: request.payload.curvatureSegments,
    solver: request.payload.solver,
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
  intake.enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN);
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
    mesher: "gmsh",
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

async function meshStepFileOurselves(
  intake: typeof import("@openfea/mesh-intake"),
  payload: MeshWorkerPayloads["meshStepFile"],
  reportPhase: ReportMeshPhase,
  loadCadReader?: () => Promise<CadReader>
): Promise<MeshWorkerResults["meshStepFile"]> {
  if (!loadCadReader) throw new CadRefusal("stopped", "it is not there");
  const start = performance.now();
  reportPhase("load");
  const { artifact, mesh, attribution } = meshWithOwnMesher(intake, await loadCadReader(), payload, reportPhase);
  const packed = packCoreVolumeMeshArtifact(artifact);
  const qualityMetrics = meshQualityMetricsForPacked(packed);
  const { coarsening, stretching, straightened } = mesh;
  const isLinear = packed.elementType === "Tet4";
  // It counts the middle nodes too, which linear elements do not have.
  const neededNodes = (needed: number | null) => isLinear ? null : needed;
  const { maxNodes } = payload.ownMesher!;
  return {
    packed,
    timings: {},
    totalMs: performance.now() - start,
    mesher: "openfea",
    attribution,
    ...(qualityMetrics ? { qualityMetrics } : {}),
    ...(isLinear ? {} : { elevation: straightened.length ? "partly_straight" as const : "curved" as const }),
    ...(straightened.length && !isLinear ? { straightenedEdgeCount: straightened.length } : {}),
    ...(coarsening ? {
      budgetCoarsening: {
        requestedMeshSizeMm: coarsening.requestedSize,
        usedMeshSizeMm: coarsening.usedSize,
        sizeFactor: coarsening.factor,
        requestedNodeCount: neededNodes(coarsening.neededNodes) ?? undefined,
        maxNodeCount: maxNodes
      }
    } : {}),
    ...(stretching ? {
      stretching: {
        factor: stretching.factor,
        across: stretching.across,
        twist: stretching.twist,
        walls: stretching.walls,
        panel: stretching.panel,
        neededNodes: neededNodes(stretching.neededNodes),
        maxNodes
      }
    } : {})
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
