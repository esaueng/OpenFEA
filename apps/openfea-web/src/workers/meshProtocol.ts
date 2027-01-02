// Typed protocol for the in-browser meshing worker, with our own mesher and gmsh-wasm (plan A-M1 spike).
// Mirrors the request/response conventions of performanceProtocol.ts and adds
// phase-based progress messages plus a transferable packed mesh artifact
// (Float64Array coordinates + Uint32Array connectivity + JSON metadata).
import type {
  CoreVolumeMeshArtifact,
  FacetAttributionReport,
  LocalSizeTarget,
  LocalSizingReport,
  MeshAttemptContext,
  MeshBudgetCoarsening,
  MeshPhase,
  MeshTimings,
  StepBodyIdentity,
  StepBodyShape,
  StepAttributionTessellation,
  StepGeometryInspection,
  StepGeometryRepairReport,
  StepSurfacePreview
} from "@openfea/mesh-intake";
import type { MeshQualityMetricsSummary } from "@openfea/core";
import type { SolidMesh } from "@openfea/cad";
import type { MeshMaker } from "@openfea/schema";
import type { StudySolver } from "@openfea/solve-pipeline/limits";

/** Our own mesher does all of its work in one call, which is the phase "mesh". */
export type MeshWorkerPhase = MeshPhase | "mesh" | "parse";

export type MesherName = "openfea" | "gmsh";

/** What our mesher does with the bodies of a file. They are numbered as the project counts them, from zero. */
export type OwnBodies = {
  /** How many faces each has. */
  faceCounts: readonly number[];
  /** The ones to mesh, without those that are only carried. All without it. */
  only?: readonly number[];
  /** Which of them are one piece where they touch: all, those of each group, or none. The others have nodes of their own. */
  share: boolean | ReadonlyArray<readonly number[]>;
  /** A number for what each body is made of, the same for the same material. Missing where one is for all. */
  materials?: readonly number[];
};

/** Two bodies, or what was joined of them before, and a place where they meet. */
export type BodyPlace = { bodies: [number[], number[]]; at: [number, number, number] };

export type MeshWorkerPayloads = {
  meshStepFile: {
    /** UTF-8 encoded STEP file content (transferable). */
    stepContent: ArrayBuffer;
    /** Set to mesh with our own mesher, which refuses what it can not do. Without it Gmsh meshes. */
    ownMesher?: {
      /** The size asked for, but no larger than Gmsh would make the elements. */
      sizeMm: number;
      /** The least size around tight radii. */
      minSizeMm: number;
      /** How many nodes the solver of the study has room for. */
      maxNodes: number;
      /** The names of the faces in the order of the file, for a file of ours. Those of an upload come with `attribution`. */
      faceIds?: readonly string[];
      /** For a file with several bodies. `attribution` has the faces of all of them then. */
      bodies?: OwnBodies;
    };
    elementOrder?: 1 | 2;
    units?: "mm" | "m";
    meshSizeMm?: number;
    /** Elements around a full circle on curved faces. */
    curvatureSegments?: number;
    /** What will solve the mesh. It decides how many nodes there may be. */
    solver?: StudySolver;
    /** Bounds of STEP bodies that participate structurally; disconnected payload/visual bodies are removed before meshing. */
    structuralBodies?: StepBodyShape[];
    /** Exact connected groups selected by pairwise Boolean-fuse assembly connections. */
    fuseBodyGroups?: StepBodyShape[][];
    preservePartIdentity?: boolean;
    /** Per-body materials (plan 036 R1.3): name each meshed volume after its source body. */
    bodyIdentities?: StepBodyIdentity[];
    /**
     * STEP display tessellation + faceIds (plan A-M3): when present, the
     * worker stamps every boundary facet's sourceFaceId per surface set so
     * selection mapping resolves via byFace instead of the geometric
     * fallback. Typed-array buffers travel as transferables.
     */
    attribution?: StepAttributionTessellation;
    /** Local element sizes per B-rep face (plan 036 R2.2), in STEP model units (mm). */
    localSizing?: LocalSizeTarget[];
  };
  inspectStepFile: {
    /** UTF-8 encoded STEP file content (transferable). */
    stepContent: ArrayBuffer;
    /** Retain the generated 2D mesh when the caller needs a preview fallback. */
    includeSurfacePreview?: boolean;
  };
  repairStepFile: {
    /** UTF-8 encoded STEP file content (transferable). */
    stepContent: ArrayBuffer;
  };
};

/**
 * The mesh crosses the worker boundary as two transferable typed arrays plus a
 * JSON string for everything irregular (surface facets/sets, metadata). The
 * gmsh-wasm pipeline always produces a single element type per mesh.
 */
export type PackedCoreVolumeMeshArtifact = {
  coordinates: Float64Array;
  connectivity: Uint32Array;
  elementType: "Tet4" | "Tet10";
  nodesPerElement: 4 | 10;
  /** JSON of PackedArtifactMetadata. */
  metadataJson: string;
};

export type PackedArtifactMetadata = {
  elements: Array<Pick<CoreVolumeMeshArtifact["elements"][number], "material" | "physicalName">>;
  surfaceFacets: CoreVolumeMeshArtifact["surfaceFacets"];
  surfaceSets: CoreVolumeMeshArtifact["surfaceSets"];
  coordinateSystem: CoreVolumeMeshArtifact["coordinateSystem"];
  metadata: CoreVolumeMeshArtifact["metadata"];
};

/** With `perBody` the bodies were made coarser each on its own, and the sizes are those of the one with the largest factor. */
export type BudgetCoarsening = Omit<MeshBudgetCoarsening, "requestedNodeCount"> & { requestedNodeCount?: number; perBody?: boolean };

export type MeshWorkerResults = {
  meshStepFile: {
    packed: PackedCoreVolumeMeshArtifact;
    timings: MeshTimings;
    totalMs: number;
    mesher: MesherName;
    /** Which way of Gmsh gave the mesh. */
    algorithm3D?: "delaunay" | "frontal";
    /** Present when our mesher made the elements longer along straight pieces to fit the node limit. */
    stretching?: Omit<NonNullable<SolidMesh["stretching"]>, "runs">;
    /** Display-only element-quality summary of the packed (solved) mesh; absent when it could not be computed. */
    qualityMetrics?: MeshQualityMetricsSummary;
    /** Tet10 mid-side node placement: gmsh's curved default, or straight edges where curving inverts elements. */
    elevation?: "curved" | "partly_straight" | "straight_edge";
    /** Edges kept straight by "partly_straight". */
    straightenedEdgeCount?: number;
    /** Present when gmsh's Netgen optimizer repaired a sliver tail in the linear mesh. */
    optimizer?: "netgen";
    /** Present when the mesh was automatically re-meshed at a nearby size to clear the quality floor. */
    qualityRefinement?: {
      requestedMeshSizeMm: number;
      usedMeshSizeMm: number;
      triedMeshSizesMm: number[];
      direction: "finer" | "coarser";
    };
    /** Present when bounded OCC healing + MeshAdapt recovered a safe mesh. */
    qualityRepair?: {
      method: "occ_heal_meshadapt";
      requestedMeshSizeMm: number;
      usedMeshSizeMm: number;
      triedMeshSizesMm: number[];
    };
    /** Present when open/invalid STEP boundaries were healed before meshing. */
    geometryRepair?: StepGeometryRepairReport;
    /** Present when several touching/overlapping STEP solids were fused into fewer volumes before meshing. */
    multiBodyFusion?: { inputVolumeCount: number; fusedVolumeCount: number };
    /** Bodies, as the project counts them from zero, that touch only along a line or at a point and are not connected there. Each side can be several that were joined. In millimetres. Only from our mesher. */
    bodyLines?: BodyPlace[];
    /** The bodies of each piece, where the mesh is in several and the study has no connections. Only from our mesher. */
    separatePieces?: number[][];
    /** Bodies that overlapped and were joined, one after the other. Only from our mesher. */
    joinedBodies?: BodyPlace[];
    /** Present when larger elements than requested were used to stay within the solver's DOF budget. */
    budgetCoarsening?: BudgetCoarsening;
    /** Facet->B-rep-face attribution report (present when the request carried attribution inputs). */
    attribution?: FacetAttributionReport;
    /** Which local size rules reached which gmsh surfaces (present when the request carried localSizing). */
    localSizing?: LocalSizingReport;
  };
  inspectStepFile: {
    /** Who answered, and why it was Gmsh. It is not kept in the project. */
    answeredBy: MeshMaker;
    inspection: StepGeometryInspection;
    /** Surface tessellation retained from topology inspection for preview fallback. */
    surfacePreview?: StepSurfacePreview;
  };
  repairStepFile: {
    answeredBy: MeshMaker;
    stepContent: Uint8Array;
    inspection: StepGeometryInspection;
    repair: StepGeometryRepairReport;
  };
};

export type MeshWorkerOperation = keyof MeshWorkerPayloads;

export type MeshWorkerRequest<Operation extends MeshWorkerOperation = MeshWorkerOperation> = {
  [Key in MeshWorkerOperation]: {
    id: string;
    operation: Key;
    payload: MeshWorkerPayloads[Key];
  };
}[Operation];

export interface MeshWorkerError {
  name: string;
  message: string;
  stack?: string;
  /** Why our mesher refused a part, as a fixed word. */
  code?: string;
}

export type MeshWorkerProgress = {
  id: string;
  operation: MeshWorkerOperation;
  kind: "progress";
  phase: MeshWorkerPhase;
  elapsedMs: number;
  /** Robustness-ladder attempt this phase belongs to (size/algorithm retries, quality repair). */
  attempt?: MeshAttemptContext;
};

export type MeshWorkerSuccess<Operation extends MeshWorkerOperation = MeshWorkerOperation> = {
  [Key in MeshWorkerOperation]: {
    id: string;
    operation: Key;
    ok: true;
    result: MeshWorkerResults[Key];
  };
}[Operation];

export type MeshWorkerFailure<Operation extends MeshWorkerOperation = MeshWorkerOperation> = {
  id: string;
  operation: Operation;
  ok: false;
  error: MeshWorkerError;
};

export type MeshWorkerResponse<Operation extends MeshWorkerOperation = MeshWorkerOperation> =
  | MeshWorkerSuccess<Operation>
  | MeshWorkerFailure<Operation>
  | MeshWorkerProgress;

let requestCounter = 0;

export function createMeshWorkerRequest<Operation extends MeshWorkerOperation>(
  operation: Operation,
  payload: MeshWorkerPayloads[Operation]
): MeshWorkerRequest<Operation> {
  requestCounter += 1;
  const uniquePart = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${requestCounter.toString(36)}`;
  return {
    id: `mesh-${uniquePart}`,
    operation,
    payload
  } as MeshWorkerRequest<Operation>;
}

export function isMeshWorkerProgress(value: unknown): value is MeshWorkerProgress {
  return isRecord(value) && value.kind === "progress" && typeof value.id === "string" && typeof value.phase === "string";
}

export function isMeshWorkerSuccess(value: unknown): value is MeshWorkerSuccess {
  return isRecord(value) && value.ok === true && typeof value.id === "string" && typeof value.operation === "string" && "result" in value;
}

export function isMeshWorkerFailure(value: unknown): value is MeshWorkerFailure {
  return isRecord(value) && value.ok === false && typeof value.id === "string" && typeof value.operation === "string" && isRecord(value.error) && typeof value.error.message === "string";
}

export function normalizeMeshWorkerError(error: unknown): MeshWorkerError {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: error.message || "The mesher stopped. Try again.",
      ...(error.stack ? { stack: error.stack } : {}),
      ...("code" in error && typeof error.code === "string" ? { code: error.code } : {})
    };
  }
  return {
    name: "Error",
    message: typeof error === "string" ? error : "The mesher stopped. Try again."
  };
}

export function packCoreVolumeMeshArtifact(artifact: CoreVolumeMeshArtifact): PackedCoreVolumeMeshArtifact {
  const first = artifact.elements[0];
  if (!first) throw new Error("Cannot pack an empty volume mesh artifact.");
  const elementType = first.type;
  if (elementType !== "Tet4" && elementType !== "Tet10") {
    throw new Error(`Cannot pack volume mesh with element type ${elementType}.`);
  }
  const nodesPerElement = elementType === "Tet10" ? 10 : 4;
  const connectivity = new Uint32Array(artifact.elements.length * nodesPerElement);
  artifact.elements.forEach((element, index) => {
    if (element.type !== elementType) {
      throw new Error(`Cannot pack mixed element types (${elementType} and ${element.type}).`);
    }
    connectivity.set(element.connectivity, index * nodesPerElement);
  });
  const metadata: PackedArtifactMetadata = {
    elements: artifact.elements.map((element) => ({ material: element.material, physicalName: element.physicalName })),
    surfaceFacets: artifact.surfaceFacets,
    surfaceSets: artifact.surfaceSets,
    coordinateSystem: artifact.coordinateSystem,
    metadata: artifact.metadata
  };
  return {
    coordinates: Float64Array.from(artifact.nodes.coordinates),
    connectivity,
    elementType,
    nodesPerElement,
    metadataJson: JSON.stringify(metadata)
  };
}

export function unpackCoreVolumeMeshArtifact(packed: PackedCoreVolumeMeshArtifact): CoreVolumeMeshArtifact {
  const metadata = JSON.parse(packed.metadataJson) as PackedArtifactMetadata;
  const elementCount = packed.connectivity.length / packed.nodesPerElement;
  const elements: CoreVolumeMeshArtifact["elements"] = [];
  for (let index = 0; index < elementCount; index += 1) {
    const start = index * packed.nodesPerElement;
    const extra = metadata.elements[index] ?? {};
    elements.push({
      type: packed.elementType,
      connectivity: Array.from(packed.connectivity.subarray(start, start + packed.nodesPerElement)),
      ...(extra.material !== undefined ? { material: extra.material } : {}),
      ...(extra.physicalName !== undefined ? { physicalName: extra.physicalName } : {})
    });
  }
  return {
    nodes: { coordinates: Array.from(packed.coordinates) },
    elements,
    surfaceFacets: metadata.surfaceFacets,
    surfaceSets: metadata.surfaceSets,
    coordinateSystem: metadata.coordinateSystem,
    metadata: metadata.metadata
  };
}

export function transferablesForMeshWorkerRequest(request: MeshWorkerRequest): Transferable[] {
  if (request.operation === "inspectStepFile" || request.operation === "repairStepFile") {
    return [request.payload.stepContent];
  }
  if (request.operation !== "meshStepFile") return [];
  const transfers: Transferable[] = [request.payload.stepContent];
  const attribution = request.payload.attribution;
  if (attribution) {
    transfers.push(attribution.positions.buffer, attribution.indices.buffer, attribution.triangleFaceIndex.buffer);
  }
  return transfers;
}

export function transferablesForMeshWorkerResult(result: unknown): Transferable[] {
  if (!isRecord(result)) return [];
  const transfers: Transferable[] = [];
  if (result.stepContent instanceof Uint8Array) transfers.push(result.stepContent.buffer);
  if (isRecord(result.surfacePreview) && Array.isArray(result.surfacePreview.meshes)) {
    for (const mesh of result.surfacePreview.meshes) {
      if (!isRecord(mesh)) continue;
      if (mesh.positions instanceof Float32Array) transfers.push(mesh.positions.buffer);
      if (mesh.indices instanceof Uint32Array) transfers.push(mesh.indices.buffer);
    }
  }
  if (!isRecord(result.packed)) return transfers;
  const packed = result.packed as Partial<PackedCoreVolumeMeshArtifact>;
  if (packed.coordinates instanceof Float64Array) transfers.push(packed.coordinates.buffer);
  if (packed.connectivity instanceof Uint32Array) transfers.push(packed.connectivity.buffer);
  return transfers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
