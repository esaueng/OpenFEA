// What the mesh worker does for each request, apart from the message plumbing
// and the loading of its program (meshWorker.ts).
import { computeTetMeshQuality, type MeshQualityMetricsSummary } from "@openfea/core";
import type { CadReader } from "@openfea/cad";
import { packCoreVolumeMeshArtifact, type MeshWorkerPayloads, type MeshWorkerPhase, type MeshWorkerRequest, type MeshWorkerResults } from "./meshProtocol";
import { meshWithOwnMesher } from "./ownMesher";
import { inspectStep, repairStep } from "./stepGeometryAnswer";

export type ReportMeshPhase = (phase: MeshWorkerPhase) => void;

/** Runs one request with the meshing library that the caller loaded. `loadCadReader` gives the reader and mesher. */
export async function runMeshOperation(
  intake: typeof import("@openfea/mesh-intake"),
  request: MeshWorkerRequest,
  reportPhase: ReportMeshPhase,
  loadCadReader: () => Promise<CadReader>
): Promise<MeshWorkerResults[MeshWorkerRequest["operation"]]> {
  if (request.operation === "inspectStepFile") {
    reportPhase("import");
    return inspectStep(intake, new Uint8Array(request.payload.stepContent), request.payload.includeSurfacePreview === true, loadCadReader);
  }

  if (request.operation === "repairStepFile") {
    reportPhase("import");
    return repairStep(intake, new Uint8Array(request.payload.stepContent), loadCadReader);
  }

  return meshStepFile(intake, request.payload, reportPhase, loadCadReader);
}

async function meshStepFile(
  intake: typeof import("@openfea/mesh-intake"),
  payload: MeshWorkerPayloads["meshStepFile"],
  reportPhase: ReportMeshPhase,
  loadCadReader: () => Promise<CadReader>
): Promise<MeshWorkerResults["meshStepFile"]> {
  const start = performance.now();
  reportPhase("load");
  const { artifact, mesh, attribution, localSizing, multiBodyFusion, bodyLines, separatePieces, joinedBodies } = meshWithOwnMesher(intake, await loadCadReader(), payload, reportPhase);
  const packed = packCoreVolumeMeshArtifact(artifact);
  const qualityMetrics = meshQualityMetricsForPacked(packed);
  const { coarsening, stretching, straightened } = mesh;
  const isLinear = packed.elementType === "Tet4";
  // It counts the middle nodes too, which linear elements do not have.
  const neededNodes = (needed: number | null) => isLinear ? null : needed;
  const { maxNodes } = payload.ownMesher;
  return {
    packed,
    totalMs: performance.now() - start,
    mesher: "openfea",
    attribution,
    ...(localSizing ? { localSizing } : {}),
    ...(multiBodyFusion ? { multiBodyFusion } : {}),
    ...(bodyLines ? { bodyLines } : {}),
    ...(separatePieces ? { separatePieces } : {}),
    ...(joinedBodies ? { joinedBodies } : {}),
    ...(qualityMetrics ? { qualityMetrics } : {}),
    ...(isLinear ? {} : { elevation: straightened.length ? "partly_straight" as const : "curved" as const }),
    ...(straightened.length && !isLinear ? { straightenedEdgeCount: straightened.length } : {}),
    ...(coarsening ? {
      budgetCoarsening: {
        requestedMeshSizeMm: coarsening.requestedSize,
        usedMeshSizeMm: coarsening.usedSize,
        sizeFactor: coarsening.factor,
        requestedNodeCount: neededNodes(coarsening.neededNodes) ?? undefined,
        maxNodeCount: maxNodes,
        // Bodies with the same nodes on their walls are one mesh.
        ...((mesh.bodies?.length ?? 1) > 1 && payload.ownMesher.bodies?.share !== true ? { perBody: true } : {})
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
export function meshQualityMetricsForPacked(packed: ReturnType<typeof packCoreVolumeMeshArtifact>): MeshQualityMetricsSummary | undefined {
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
