// In-browser gmsh-wasm mesh generation for the app's mesh step (plan A-M2,
// production default since A-M4). generateWasmMeshForStudy returns null in
// VITE_WASM_MESHING=0 opt-out builds, when workers are unavailable, or when
// the study's geometry has no wasm-meshable source, and generateMesh() then
// falls back to the existing preset-estimate path.
//
// The heavyweight pieces (@openfea/mesh-intake and, transitively, the gmsh
// WASM module inside the worker) are loaded via dynamic import only after the
// flag check passes, so default builds and the initial bundle stay untouched.
import type { DisplayModel, Study } from "@openfea/schema";
import type { CoreVolumeMeshArtifact, MeshBudgetCoarsening } from "@openfea/mesh-intake";
import { mapStudySelections, type DisplayFrameTransform, type PayloadContact } from "@openfea/core-adapter";
import { hasPerBodyMaterialAssignments } from "@openfea/materials";
import { studySolver } from "@openfea/study-core";
import {
  MeshLocalSizingPreflightError,
  meshLocalSizingWarnings
} from "../meshLocalSizing";
import { geometrySourceForStudy, type CoreCloudGeometrySource } from "@openfea/core-adapter";
import { unpackCoreVolumeMeshArtifact } from "../workers/meshProtocol";
import type { MeshProgressListener } from "../workers/meshWorkerClient";
import { loadModule } from "./loadModule";

/**
 * Can this study's geometry be meshed on demand, in this build and browser?
 * Mirrors exactly what meshWorkerRun below can mesh: the procedural bracket
 * and STEP uploads. Used by run routing (A-M4 local-first): complex geometry
 * without a stored mesh artifact is still runnable locally when this is true,
 * because the run flow meshes first and then solves.
 */
export function canMeshStudyOnDemand(study: Study, displayModel?: DisplayModel): boolean {
  if (import.meta.env.VITE_WASM_MESHING === "0") return false;
  if (typeof Worker === "undefined") return false;
  const geometry = geometrySourceForStudy(study, displayModel);
  if (!geometry) return false;
  if (geometry.kind === "sample_procedural" && geometry.sampleId === "bracket") return true;
  return geometry.kind === "uploaded_cad" && geometry.format === "step" && Boolean(geometry.contentBase64);
}

// The worker client is loaded via dynamic import behind the statically
// replaced VITE_WASM_MESHING check below. This matters for deploys: the
// client statically references meshWorker.ts (new Worker(new URL(...))),
// which makes vite emit the worker chunk plus the ~44 MB gmsh-core.wasm
// asset — flag-off builds must not carry those (Cloudflare static assets
// cap out at 25 MiB per file).
type MeshWorkerClientModule = typeof import("../workers/meshWorkerClient");
let workerClient: MeshWorkerClientModule | null = null;
let meshCancellationGeneration = 0;

/** Hard-cancel any in-flight in-browser meshing (terminates the worker). No-op when idle. */
export function cancelWasmMeshing(reason?: string): void {
  meshCancellationGeneration += 1;
  workerClient?.cancelMeshWork(reason);
}

function throwIfMeshingCancelled(generation: number): void {
  if (generation === meshCancellationGeneration) return;
  const error = new Error("Mesh generation stopped.");
  error.name = "AbortError";
  throw error;
}

const MESH_PHASE_MESSAGES: Record<string, string> = {
  load: "Loading the mesher (Gmsh).",
  init: "Starting the mesher.",
  import: "Reading the part.",
  mesh2d: "Meshing the surfaces.",
  mesh3d: "Meshing the volume.",
  order2: "Making the elements quadratic.",
  write: "Writing the mesh.",
  parse: "Preparing the mesh for the solver."
};

/** Worker phase order; drives the mesh step's phase-progress display. */
const MESH_PHASE_SEQUENCE = ["load", "init", "import", "mesh2d", "mesh3d", "order2", "write", "parse"] as const;

/**
 * Honest phase progress for the UI: which worker phase is running and where
 * it sits in the sequence. No synthetic percentages — phase durations vary
 * wildly with geometry, and retries (quality ladder, Frontal fallback) may
 * legitimately revisit earlier phases.
 */
export type WasmMeshPhaseProgress = {
  phase: string;
  phaseIndex: number;
  phaseCount: number;
  message: string;
  /** Robustness-ladder attempt (size/algorithm retries, quality repair), when past the first. */
  attempt?: { attempt: number; stage: "size" | "repair"; sizeMm?: number };
};

/** "Meshing the volume (attempt 3 at 8 mm)." instead of a silently repeating phase stream. */
function messageWithAttempt(message: string, attempt: WasmMeshPhaseProgress["attempt"]): string {
  if (!attempt || attempt.attempt <= 1) return message;
  const size = attempt.sizeMm !== undefined ? ` at ${Number(attempt.sizeMm.toFixed(1))} mm` : "";
  const stage = attempt.stage === "repair" ? ", closing gaps" : "";
  return `${message.slice(0, -1)} (attempt ${attempt.attempt}${size}${stage}).`;
}

export type WasmMeshStudyResult = { study: Study; message: string } | null;

/**
 * Mesh the study's geometry with gmsh-wasm in a worker and return an updated
 * study whose meshSettings.summary carries real counts plus the
 * actualCoreModel artifact @openfea/core-adapter applies the study to on every
 * run. Fails when the mesh lacks a face one of the study's loads, supports or
 * connections needs.
 */
export async function generateWasmMeshForStudy(options: WasmMeshOptions): Promise<WasmMeshStudyResult> {
  // The dynamic imports live inside this statically replaced branch so
  // flag-off builds tree-shake meshWorkerRun entirely — rollup only prunes
  // the worker chunk when the import() call sites themselves become
  // unreachable (an early-return guard is not enough). Default is ON (plan
  // A-M4); only an explicit VITE_WASM_MESHING=0 opt-out build disables it.
  if (import.meta.env.VITE_WASM_MESHING !== "0") {
    return meshWorkerRun(options);
  }
  return null;
}

type WasmMeshOptions = {
  study: Study;
  displayModel?: DisplayModel;
  /** Geometry source; a procedural sample carries its element size in the descriptor. */
  geometry: CoreCloudGeometrySource | null;
  onProgress?: (message: string) => void;
  /** Structured phase progress for UI indicators (onProgress keeps feeding the log). */
  onPhaseProgress?: (progress: WasmMeshPhaseProgress) => void;
};

let activeMeshRuns = 0;

async function meshWorkerRun(options: WasmMeshOptions): Promise<WasmMeshStudyResult> {
  if (typeof Worker === "undefined" || !options.geometry) return null;

  // Last intent wins: a new mesh request supersedes any in-flight one instead
  // of queueing behind it. Before this, repeat Generate clicks (or a run-flow
  // mesh racing a manual one) stacked serial jobs on the worker — the phase
  // log churned for minutes and read as an infinite loop.
  if (activeMeshRuns > 0) {
    cancelWasmMeshing("A newer mesh was asked for.");
  }
  const cancellationGeneration = meshCancellationGeneration;
  activeMeshRuns += 1;
  try {
    return await meshWorkerRunExclusive(options, cancellationGeneration);
  } finally {
    activeMeshRuns -= 1;
  }
}

async function meshWorkerRunExclusive(options: WasmMeshOptions, cancellationGeneration: number): Promise<WasmMeshStudyResult> {
  const { study, displayModel, geometry } = options;
  const { preset } = study.meshSettings;
  if (!geometry) return null;
  throwIfMeshingCancelled(cancellationGeneration);

  const onWorkerProgress: MeshProgressListener = ({ phase, attempt }) => {
    const baseMessage = MESH_PHASE_MESSAGES[phase];
    if (!baseMessage) return;
    const message = messageWithAttempt(baseMessage, attempt);
    options.onProgress?.(message);
    const phaseIndex = MESH_PHASE_SEQUENCE.indexOf(phase as (typeof MESH_PHASE_SEQUENCE)[number]);
    if (phaseIndex >= 0) {
      options.onPhaseProgress?.({ phase, phaseIndex, phaseCount: MESH_PHASE_SEQUENCE.length, message, ...(attempt ? { attempt } : {}) });
    }
  };

  // Narrow subpaths, not the package barrel: the barrel also exports the gmsh
  // mesher, whose dynamic import of the Emscripten glue would otherwise emit a
  // main-thread copy of that glue (~72 kB gzip) that only the workers run.
  const [client, bracketGeo, { bracketSizeWithinNodeBudget }, elementOrders, coreModelFromMesh] = await Promise.all([
    loadModule(() => import("../workers/meshWorkerClient")),
    loadModule(() => import("@openfea/mesh-intake/bracketGeo")),
    loadModule(() => import("@openfea/mesh-intake/meshSizing")),
    loadModule(() => import("@openfea/mesh-intake/elevateArtifact")),
    loadModule(() => import("@openfea/mesh-intake/coreModelFromMesh"))
  ]);
  workerClient = client;
  // Cancellation can happen while the worker/client chunks are still loading.
  // Do not start gmsh after the user has already stopped this request.
  throwIfMeshingCancelled(cancellationGeneration);
  let meshedPacked: Awaited<ReturnType<MeshWorkerClientModule["meshGeoScriptInWorker"]>>;
  let elementOrder: 1 | 2;
  let algorithmNote: string | undefined;
  let elevationNote: string | undefined;
  let refinementNote: string | undefined;
  let geometryRepairNote: string | undefined;
  let multiBodyFusionNote: string | undefined;
  let budgetNote: string | undefined;
  let structuralBodyNote: string | undefined;
  let thinWallNote: string | undefined;
  let requestedMeshSizeMm: number | undefined;
  let actualMeshSizeMm: number | undefined;
  // The study with viewport picks made before the STEP faces were ready
  // ("face-upload-picked-*") resolved to the faces they landed on.
  let meshedStudy = study;
  let displayFrame: DisplayFrameTransform | undefined;
  let payloadContacts: PayloadContact[] = [];
  let stepPlan: import("../stepMeshPlan").StepMeshPlan | undefined;
  let localSizingReport: import("@openfea/mesh-intake").LocalSizingReport | undefined;
  let localSizingNotes: string[] = [];

  if (geometry.kind === "sample_procedural" && geometry.sampleId === "bracket") {
    // The mesher repairs or straightens the few curved elements that would
    // invert around the drilled holes.
    elementOrder = elementOrders.requestedElementOrder(study.solverSettings as Record<string, unknown> | undefined);
    requestedMeshSizeMm = finitePositive(geometry.descriptor?.meshSize);
    actualMeshSizeMm = requestedMeshSizeMm;
    if (requestedMeshSizeMm) {
      const { size, requestedNodes, maxNodes } = bracketSizeWithinNodeBudget(geometry.descriptor ?? {}, requestedMeshSizeMm, elementOrder, studySolver(study));
      if (size > requestedMeshSizeMm) {
        actualMeshSizeMm = size;
        budgetNote = formatBudgetCoarseningNote(
          { requestedMeshSizeMm, usedMeshSizeMm: size, sizeFactor: size / requestedMeshSizeMm, requestedNodeCount: requestedNodes, maxNodeCount: maxNodes },
          { elementOrder, localSizes: false }
        );
      }
    }
    const bracketResult = await client.meshGeoScriptInWorker(
      {
        geoScript: bracketGeo.bracketGeoScript({ ...geometry.descriptor, meshSize: actualMeshSizeMm }),
        elementOrder,
        units: geometry.units ?? "mm",
        sourceSelectionRefs: bracketGeo.bracketGeometrySourceMetadata()
      },
      onWorkerProgress
    );
    meshedPacked = bracketResult;
    elevationNote = formatElevationNote(bracketResult);
  } else if (geometry.kind === "uploaded_cad" && geometry.format === "step" && geometry.contentBase64) {
    elementOrder = elementOrders.requestedElementOrder(study.solverSettings as Record<string, unknown> | undefined);
    // A-M3: send the STEP display tessellation + faceIds so the worker can
    // stamp every boundary facet's sourceFaceId (facet -> B-rep face
    // attribution). A bare geometry check can mesh without it.
    const [stepFaces, { remapStepFaceSelectionsInStudy }, structuralBodies, { planStepMesh }] = await Promise.all([
      loadModule(() => import("../stepFaces")),
      loadModule(() => import("../stepFaceHealing")),
      loadModule(() => import("../stepStructuralBodies")),
      loadModule(() => import("../stepMeshPlan"))
    ]);
    let registry: import("../stepFaces").StepFaceRegistry;
    try {
      registry = await stepFaces.stepFaceRegistryFromBase64(geometry.contentBase64);
    } catch (error) {
      throw new Error(`The faces of this STEP file could not be read, so materials, supports and loads cannot be placed on a mesh: ${error instanceof Error ? error.message : String(error)}`);
    }
    meshedStudy = remapStepFaceSelectionsInStudy(study, displayModel, registry);
    displayFrame = registry.normalization;
    // The plan includes the DOF preflight of the local sizes, so an over-limit
    // refinement is refused in milliseconds instead of after a long mesh.
    stepPlan = planStepMesh(meshedStudy, registry);
    const { sizing, localSizing: localSizingPlan, structuralBodies: structuralPlan } = stepPlan;
    if (structuralPlan) {
      payloadContacts = structuralBodies.stepPayloadContacts(meshedStudy, structuralPlan);
      structuralBodyNote = structuralBodies.stepStructuralBodyWarning(structuralPlan);
    }
    const fuseBodyGroups = structuralBodies.stepFuseBodyGroups(meshedStudy, registry);
    if (localSizingPlan?.preflight.status === "block") {
      throw new MeshLocalSizingPreflightError(localSizingPlan.preflight.message ?? "The local sizes need more nodes than can be solved here.");
    }
    if (localSizingPlan?.preflight.message) localSizingNotes.push(localSizingPlan.preflight.message);
    if (sizing.size > THIN_WALL_NOTE_RATIO * stepPlan.part.thinnestSection) {
      thinWallNote = `The thinnest walls (about ${formatMeshSizeMm(stepPlan.part.thinnestSection)} mm) get one layer of ${formatMeshSizeMm(sizing.size)} mm elements. Use a finer preset or local sizes where their bending stress matters.`;
    }
    throwIfMeshingCancelled(cancellationGeneration);
    const stepResult = await client.meshStepFileInWorker(
      {
        stepContent: base64ToArrayBuffer(geometry.contentBase64),
        elementOrder,
        units: geometry.units ?? "mm",
        meshSizeMm: sizing.size,
        curvatureSegments: sizing.curvatureSegments,
        solver: stepPlan.solver,
        structuralBodies: structuralPlan?.structuralBodies,
        ...(fuseBodyGroups.length ? { fuseBodyGroups } : {}),
        ...(hasPerBodyMaterialAssignments(study.materialAssignments) ? { bodyIdentities: structuralBodies.stepMaterialBodyIdentities(meshedStudy, registry) } : {}),
        preservePartIdentity: study.contacts.some((connection) => connection.type === "tie" || connection.type === "contact"),
        attribution: stepFaces.stepAttributionForRegistry(registry, structuralPlan?.structuralMeshIndices),
        ...(localSizingPlan?.targets.length ? { localSizing: localSizingPlan.targets } : {})
      },
      onWorkerProgress
    );
    localSizingReport = stepResult.localSizing;
    if (localSizingPlan) {
      localSizingNotes = [...localSizingNotes, ...meshLocalSizingWarnings(study.meshSettings.localSizing ?? [], localSizingPlan.unresolved, localSizingReport)];
    }
    requestedMeshSizeMm = sizing.size;
    actualMeshSizeMm = stepResult.qualityRefinement?.usedMeshSizeMm ?? stepResult.budgetCoarsening?.usedMeshSizeMm ?? requestedMeshSizeMm;
    meshedPacked = stepResult;
    if (stepResult.algorithm3D === "frontal") {
      algorithmNote = "The usual way of meshing gave no good mesh, so another one made it (Frontal instead of Delaunay).";
    }
    elevationNote = formatElevationNote(stepResult);
    if (stepResult.qualityRefinement) {
      const { requestedMeshSizeMm, usedMeshSizeMm, direction } = stepResult.qualityRefinement;
      refinementNote = direction === "finer"
        ? `Elements of ${formatMeshSizeMm(requestedMeshSizeMm)} mm came out too flat on this part, so the mesh was made finer, with ${formatMeshSizeMm(usedMeshSizeMm)} mm.`
        : `Elements of ${formatMeshSizeMm(requestedMeshSizeMm)} mm came out too flat on this part, so the mesh was made coarser, with ${formatMeshSizeMm(usedMeshSizeMm)} mm. It shows the stress in less detail than the preset you chose.`;
    }
    if (stepResult.multiBodyFusion) {
      const { inputVolumeCount, fusedVolumeCount } = stepResult.multiBodyFusion;
      multiBodyFusionNote = fusedVolumeCount === 1
        ? `The STEP file contains ${inputVolumeCount} solid bodies that touch or overlap. They were fused into one for the mesh. Check the fused shape before you rely on the results.`
        : `The STEP file contains ${inputVolumeCount} solid bodies. Those that touch or overlap were fused, which leaves ${fusedVolumeCount} for the mesh. Check the fused shape before you rely on the results.`;
    }
    if (stepResult.geometryRepair) {
      const { profile, toleranceMm } = stepResult.geometryRepair;
      geometryRepairNote = profile === "quality"
        ? `Tiny edges and narrow faces were joined to their neighbours before meshing, within ${formatMeshSizeMm(toleranceMm)} mm. Check the shape before you rely on the results.`
        : `Small gaps between the faces were closed before meshing, within ${formatMeshSizeMm(toleranceMm)} mm. Check the shape before you rely on the results.`;
    }
    if (stepResult.budgetCoarsening) {
      budgetNote = formatBudgetCoarseningNote(stepResult.budgetCoarsening, { elementOrder, localSizes: Boolean(localSizingPlan?.targets.length) });
    }
  } else {
    // Structured blocks and the cantilever/beam samples keep their existing
    // paths; other sources are not wasm-meshable yet.
    return null;
  }

  throwIfMeshingCancelled(cancellationGeneration);
  const artifact = unpackCoreVolumeMeshArtifact(meshedPacked.packed);
  const actualElementOrder = actualElementOrderForArtifact(artifact);
  const model = coreModelFromMesh.coreMeshModelFromVolumeMesh(artifact);
  const actualCoreModel = {
    model,
    // Registry coordinates are millimetres; the mesh is in solver units.
    ...(displayFrame ? { displayFrame: { ...displayFrame, scale: displayFrame.scale * (artifact.metadata.units === "m" ? 1000 : 1) } } : {}),
    ...(payloadContacts.length ? { payloadContacts } : {})
  };
  const selectionMapping = mapStudySelections(meshedStudy, actualCoreModel);

  const nodes = artifact.metadata.nodeCount;
  const elements = artifact.metadata.elementCount;
  const summary: NonNullable<Study["meshSettings"]["summary"]> = {
    nodes,
    elements,
    warnings: [structuralBodyNote, multiBodyFusionNote, algorithmNote, elevationNote, refinementNote, geometryRepairNote, budgetNote, thinWallNote, ...localSizingNotes].filter((note): note is string => Boolean(note)),
    quality: preset,
    source: "wasm_gmsh",
    units: "m",
    density: {
      ...(requestedMeshSizeMm ? { requestedMeshSizeMm } : {}),
      ...(actualMeshSizeMm ? { actualMeshSizeMm } : {}),
      // A smaller size gives the same mesh again. After a change for the shape of the elements it does not.
      ...(budgetNote ? { isAtNodeBudget: true } : {}),
      elementOrder: actualElementOrder,
      // Plan 036 R2.2: which rules reached the mesh, and the pre-mesh estimate
      // they were admitted on (sizes in STEP model mm).
      ...(stepPlan ? { sizeBasis: stepPlan.sizing.basis, curvatureSegments: stepPlan.sizing.curvatureSegments, part: stepPlan.part } : {}),
      ...(stepPlan?.localSizing
        ? {
            localSizing: {
              requested: study.meshSettings.localSizing?.length ?? 0,
              applied: (localSizingReport?.applied ?? []).map((entry) => ({ id: entry.targetId, faceId: entry.faceId, sizeMm: entry.size })),
              estimatedDofs: stepPlan.localSizing.preflight.estimatedDofs,
              estimatedElements: stepPlan.localSizing.preflight.estimatedElements
            }
          }
        : {})
    },
    solverCoordinateSpace: "solver",
    ...(meshedPacked.qualityMetrics ? { qualityMetrics: meshedPacked.qualityMetrics } : {}),
    artifacts: {
      actualCoreModel,
      meshConnectivity: { connectedComponents: artifact.metadata.connectedComponentCount },
      ...(selectionMapping.length ? { selectionMapping } : {})
    }
  };
  throwIfMeshingCancelled(cancellationGeneration);

  return {
    study: {
      ...meshedStudy,
      meshSettings: {
        preset,
        status: "complete",
        meshRef: `${study.projectId}/mesh/wasm-gmsh-mesh.json`,
        ...(study.meshSettings.targetSizeMm !== undefined ? { targetSizeMm: study.meshSettings.targetSizeMm } : {}),
        ...(study.meshSettings.localSizing?.length ? { localSizing: study.meshSettings.localSizing } : {}),
        summary
      }
    },
    message: `Meshed with ${nodes.toLocaleString()} nodes and ${elements.toLocaleString()} elements.`
  };
}

function formatMeshSizeMm(value: number): string {
  return String(Number(value.toPrecision(3)));
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function actualElementOrderForArtifact(artifact: Pick<CoreVolumeMeshArtifact, "elements">): 1 | 2 {
  return artifact.elements[0]?.type === "Tet10" ? 2 : 1;
}

export function formatElevationNote(result: Pick<import("../workers/meshProtocol").MeshWorkerResults["meshGeoScript"], "elevation" | "straightenedEdgeCount">): string | undefined {
  if (result.elevation === "partly_straight") {
    return `${(result.straightenedEdgeCount ?? 0).toLocaleString()} element edges on curved faces were kept straight, which is slightly less accurate there.`;
  }
  if (result.elevation === "straight_edge") {
    return "All element edges were kept straight, which is slightly less accurate on curved faces.";
  }
  return undefined;
}

export function formatBudgetCoarseningNote(coarsening: MeshBudgetCoarsening, mesh: { elementOrder: 1 | 2; localSizes: boolean }): string {
  const count = (nodes: number) => nodes.toLocaleString("en-US");
  const quadratic = mesh.elementOrder === 2 ? " The elements stay quadratic." : "";
  const local = mesh.localSizes ? ` Local sizes were increased by the same factor (${coarsening.sizeFactor.toFixed(2)}).` : "";
  return `A mesh at ${formatMeshSizeMm(coarsening.requestedMeshSizeMm)} mm would need about ${count(coarsening.requestedNodeCount)} nodes, more than the ${count(coarsening.maxNodeCount)} that can be solved here, so the elements were made ${formatMeshSizeMm(coarsening.usedMeshSizeMm)} mm large.${local}${quadratic}`;
}

/** Above this size-to-wall ratio a wall gets a single, stretched layer of elements. */
const THIN_WALL_NOTE_RATIO = 2;

function base64ToArrayBuffer(contentBase64: string): ArrayBuffer {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}
