// In-browser gmsh-wasm mesh generation for the app's mesh step (plan A-M2,
// production default since A-M4). generateWasmMeshForStudy returns null in
// VITE_WASM_MESHING=0 opt-out builds, when workers are unavailable, or when
// the study's geometry has no wasm-meshable source, and generateMesh() then
// falls back to the existing preset-estimate path.
//
// The heavyweight pieces (@openfea/mesh-intake and, transitively, the gmsh
// WASM module inside the worker) are loaded via dynamic import only after the
// flag check passes, so default builds and the initial bundle stay untouched.
import type { DisplayModel, MeshQuality, Study } from "@openfea/schema";
import type { CoreVolumeMeshArtifact, ElementOrderFallbackMetadata } from "@openfea/mesh-intake";
import { mapStudySelections, type DisplayFrameTransform, type PayloadContact } from "@openfea/core-adapter";
import { hasPerBodyMaterialAssignments } from "@openfea/materials";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import {
  MeshLocalSizingPreflightError,
  meshLocalSizingWarnings,
  planMeshLocalSizing,
  type MeshLocalSizingPlan
} from "../meshLocalSizing";
import { geometrySourceForStudy, type CoreCloudGeometrySource } from "../workers/openfeaCoreSolve";
import { unpackCoreVolumeMeshArtifact } from "../workers/meshProtocol";
import type { MeshProgressListener } from "../workers/meshWorkerClient";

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
  const error = new Error("Mesh generation cancelled.");
  error.name = "AbortError";
  throw error;
}

const MESH_PHASE_MESSAGES: Record<string, string> = {
  load: "Loading gmsh WebAssembly module...",
  init: "Starting in-browser mesher...",
  import: "Importing geometry into gmsh...",
  mesh2d: "Meshing surfaces...",
  mesh3d: "Meshing volume...",
  order2: "Elevating mesh to quadratic (Tet10) elements...",
  write: "Writing mesh...",
  parse: "Building Core volume mesh artifact..."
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

/** "Meshing volume... — retry 3 at 8 mm" instead of a silently repeating phase stream. */
function messageWithAttempt(message: string, attempt: WasmMeshPhaseProgress["attempt"]): string {
  if (!attempt || attempt.attempt <= 1) return message;
  const size = attempt.sizeMm !== undefined ? ` at ${Number(attempt.sizeMm.toFixed(1))} mm` : "";
  const stage = attempt.stage === "repair" ? ", geometry repair" : "";
  return `${message} — retry ${attempt.attempt}${size}${stage}`;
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
  preset: MeshQuality;
  study: Study;
  displayModel?: DisplayModel;
  /** Preset-sized geometry source (api.ts applies the cloud meshSize override). */
  geometry: CoreCloudGeometrySource | null;
  /** Characteristic length for STEP uploads (mm), mirroring the cloud preset map. */
  meshSizeMm?: number;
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
    cancelWasmMeshing("Superseded by a newer mesh request.");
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
  const { preset, study, displayModel, geometry } = options;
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
  const [client, bracketGeo, elementOrders, coreModelFromMesh] = await Promise.all([
    import("../workers/meshWorkerClient"),
    import("@openfea/mesh-intake/bracketGeo"),
    import("@openfea/mesh-intake/elevateArtifact"),
    import("@openfea/mesh-intake/coreModelFromMesh")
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
  let elementOrderFallbackNote: string | undefined;
  let attributionNote: string | undefined;
  let structuralBodyNote: string | undefined;
  let requestedMeshSizeMm: number | undefined;
  let actualMeshSizeMm: number | undefined;
  let stepFaceRegistry: import("../stepFaces").StepFaceRegistry | undefined;
  // The study with viewport picks made before the STEP faces were ready
  // ("face-upload-picked-*") resolved to the faces they landed on.
  let meshedStudy = study;
  let displayFrame: DisplayFrameTransform | undefined;
  let payloadContacts: PayloadContact[] = [];
  let stepStructuralBodyPlan: import("../stepStructuralBodies").StepStructuralBodyPlan | undefined;
  let stepFuseBodyGroups: import("@openfea/mesh-intake").StepBodyBounds[][] | undefined;
  let stepBodyIdentities: import("@openfea/mesh-intake").StepBodyIdentity[] | undefined;
  let localSizingPlan: MeshLocalSizingPlan | null = null;
  let localSizingReport: import("@openfea/mesh-intake").LocalSizingReport | undefined;
  let localSizingNotes: string[] = [];

  if (geometry.kind === "sample_procedural" && geometry.sampleId === "bracket") {
    // Native curved Gmsh Tet10 elements can invert around the bracket's
    // drilled holes, so the bracket meshes with linear elements (the same
    // policy the retired cloud dispatch used).
    elementOrder = 1;
    requestedMeshSizeMm = finitePositive(geometry.descriptor?.meshSize);
    actualMeshSizeMm = requestedMeshSizeMm;
    meshedPacked = await client.meshGeoScriptInWorker(
      {
        geoScript: bracketGeo.bracketGeoScript(geometry.descriptor ?? {}),
        elementOrder,
        units: geometry.units ?? "mm",
        sourceSelectionRefs: bracketGeo.bracketGeometrySourceMetadata()
      },
      onWorkerProgress
    );
  } else if (geometry.kind === "uploaded_cad" && geometry.format === "step" && geometry.contentBase64) {
    elementOrder = elementOrders.requestedElementOrder(study.solverSettings as Record<string, unknown> | undefined);
    // A-M3: send the STEP display tessellation + faceIds so the worker can
    // stamp every boundary facet's sourceFaceId (facet -> B-rep face
    // attribution). A bare geometry check can mesh without it.
    const perBodyMaterials = hasPerBodyMaterialAssignments(study.materialAssignments);
    const facesRequired = perBodyMaterials || study.constraints.length > 0 || study.loads.length > 0 || study.contacts.length > 0;
    const stepFaces = await import("../stepFaces");
    let attribution: import("@openfea/mesh-intake").StepAttributionTessellation | undefined;
    try {
      stepFaceRegistry = await stepFaces.stepFaceRegistryFromBase64(geometry.contentBase64);
    } catch (error) {
      if (facesRequired) {
        throw new Error(`The faces of this STEP file could not be read, so the study's materials, supports, loads and connections cannot be placed on a mesh: ${error instanceof Error ? error.message : String(error)}`);
      }
      attributionNote = "The faces of this STEP file could not be read, so supports and loads cannot be placed on this mesh.";
    }
    if (stepFaceRegistry) {
      const [{ remapStepFaceSelectionsInStudy }, structuralBodies] = await Promise.all([
        import("../stepFaceHealing"),
        import("../stepStructuralBodies")
      ]);
      meshedStudy = remapStepFaceSelectionsInStudy(study, displayModel, stepFaceRegistry);
      displayFrame = stepFaceRegistry.normalization;
      stepStructuralBodyPlan = structuralBodies.planStepStructuralBodies(meshedStudy, stepFaceRegistry) ?? undefined;
      if (stepStructuralBodyPlan) {
        payloadContacts = structuralBodies.stepPayloadContacts(meshedStudy, stepStructuralBodyPlan);
        structuralBodyNote = structuralBodies.stepStructuralBodyWarning(stepStructuralBodyPlan);
      }
      const fuseBodyGroups = structuralBodies.stepFuseBodyGroups(meshedStudy, stepFaceRegistry);
      if (fuseBodyGroups.length) stepFuseBodyGroups = fuseBodyGroups;
      if (perBodyMaterials) stepBodyIdentities = structuralBodies.stepMaterialBodyIdentities(meshedStudy, stepFaceRegistry);
      attribution = stepFaces.stepAttributionForRegistry(stepFaceRegistry, stepStructuralBodyPlan?.structuralMeshIndices);
    }
    // Plan 036 R2.2: resolve local sizes by B-rep face id + fingerprint and
    // run the DOF preflight BEFORE any gmsh work, so an over-limit refinement
    // is refused in milliseconds instead of after a long mesh.
    const localSizingRules = study.meshSettings.localSizing ?? [];
    if (localSizingRules.length && stepFaceRegistry && options.meshSizeMm) {
      localSizingPlan = planMeshLocalSizing({
        rules: localSizingRules,
        registry: stepFaceRegistry,
        globalSizeMm: options.meshSizeMm,
        elementOrder,
        maxDofs: BROWSER_SOLVE_LIMITS.maxDofs,
        meshIndices: stepStructuralBodyPlan?.structuralMeshIndices
      });
      if (localSizingPlan?.preflight.status === "block") {
        throw new MeshLocalSizingPreflightError(localSizingPlan.preflight.message ?? "Local sizing exceeds the browser solver DOF limit.");
      }
      if (localSizingPlan?.preflight.message) localSizingNotes.push(localSizingPlan.preflight.message);
    } else if (localSizingRules.length) {
      localSizingNotes.push("Local mesh sizes were not applied: they need the STEP face registry, which is unavailable for this model.");
    }
    throwIfMeshingCancelled(cancellationGeneration);
    const stepResult = await client.meshStepFileInWorker(
      {
        stepContent: base64ToArrayBuffer(geometry.contentBase64),
        elementOrder,
        units: geometry.units ?? "mm",
        meshSizeMm: options.meshSizeMm,
        structuralBodyBounds: stepStructuralBodyPlan?.structuralBodyBounds,
        fuseBodyGroups: stepFuseBodyGroups,
        bodyIdentities: stepBodyIdentities,
        preservePartIdentity: study.contacts.some((connection) => connection.type === "tie" || connection.type === "contact"),
        attribution,
        ...(localSizingPlan?.targets.length ? { localSizing: localSizingPlan.targets } : {})
      },
      onWorkerProgress
    );
    localSizingReport = stepResult.localSizing;
    if (localSizingPlan) {
      localSizingNotes = [...localSizingNotes, ...meshLocalSizingWarnings(localSizingRules, localSizingPlan.unresolved, localSizingReport)];
    }
    requestedMeshSizeMm = finitePositive(options.meshSizeMm);
    actualMeshSizeMm = stepResult.qualityRefinement?.usedMeshSizeMm ?? requestedMeshSizeMm;
    meshedPacked = stepResult;
    if (stepResult.algorithm3D === "frontal") {
      algorithmNote = "The Delaunay attempt could not produce an acceptable mesh; the Frontal 3D algorithm produced this mesh.";
    }
    if (stepResult.elevation === "straight_edge") {
      elevationNote = "Curved Tet10 elevation produced near-degenerate elements on this geometry; mid-side nodes were placed on straight edges instead (slightly less accurate on curved boundaries).";
    }
    if (stepResult.qualityRefinement) {
      const { requestedMeshSizeMm, usedMeshSizeMm, direction } = stepResult.qualityRefinement;
      refinementNote = direction === "finer"
        ? `Mesh quality at the ${formatMeshSizeMm(requestedMeshSizeMm)} mm preset size missed the quality floor on this geometry; the mesh was automatically refined to ${formatMeshSizeMm(usedMeshSizeMm)} mm.`
        : `Mesh quality at the ${formatMeshSizeMm(requestedMeshSizeMm)} mm preset size missed the quality floor on this geometry; the mesh was automatically adjusted to ${formatMeshSizeMm(usedMeshSizeMm)} mm (coarser) to remove near-degenerate elements. Local stress resolution may be lower than the selected preset.`;
    }
    if (stepResult.multiBodyFusion) {
      const { inputVolumeCount, fusedVolumeCount } = stepResult.multiBodyFusion;
      multiBodyFusionNote = fusedVolumeCount === 1
        ? `The STEP file contains ${inputVolumeCount} solid bodies that touch or overlap; they were fused into one part for meshing. Review the fused geometry before relying on results.`
        : `The STEP file contains ${inputVolumeCount} solid bodies; touching or overlapping bodies were fused into ${fusedVolumeCount} parts for meshing. Review the fused geometry before relying on results.`;
    }
    if (stepResult.geometryRepair) {
      const { profile, toleranceMm } = stepResult.geometryRepair;
      geometryRepairNote = profile === "quality"
        ? `Tiny or sliver STEP features were automatically healed before meshing (repair tolerance ${formatMeshSizeMm(toleranceMm)} mm); the original quality floor remained enforced. Review the repaired geometry before relying on results.`
        : `Open or invalid STEP boundaries were automatically sewn before meshing (repair tolerance ${formatMeshSizeMm(toleranceMm)} mm). Review the repaired geometry before relying on results.`;
    }
    if (stepResult.elementOrderFallback) {
      elementOrderFallbackNote = formatElementOrderFallbackWarning(stepResult.elementOrderFallback);
    }
  } else {
    // Structured blocks and the cantilever/beam samples keep their existing
    // paths; other sources are not wasm-meshable yet.
    return null;
  }

  throwIfMeshingCancelled(cancellationGeneration);
  const artifact = unpackCoreVolumeMeshArtifact(meshedPacked.packed);
  // The mesher may intentionally retain a linear mesh when Tet10 would exceed
  // the browser solver's DOF budget. The artifact is authoritative: carrying
  // the requested order into the model would misconfigure a Tet4 solve.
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
  const elementType = artifact.elements[0]?.type ?? "Tet4";
  const summary: NonNullable<Study["meshSettings"]["summary"]> = {
    nodes,
    elements,
    warnings: [structuralBodyNote, multiBodyFusionNote, algorithmNote, elevationNote, refinementNote, geometryRepairNote, elementOrderFallbackNote, attributionNote, ...localSizingNotes].filter((note): note is string => Boolean(note)),
    quality: preset,
    source: "wasm_gmsh",
    units: "m",
    density: {
      ...(requestedMeshSizeMm ? { requestedMeshSizeMm } : {}),
      ...(actualMeshSizeMm ? { actualMeshSizeMm } : {}),
      elementOrder: actualElementOrder,
      // Plan 036 R2.2: which rules reached the mesh, and the pre-mesh estimate
      // they were admitted on (sizes in STEP model mm).
      ...(localSizingPlan
        ? {
            localSizing: {
              requested: study.meshSettings.localSizing?.length ?? 0,
              applied: (localSizingReport?.applied ?? []).map((entry) => ({ id: entry.targetId, faceId: entry.faceId, sizeMm: entry.size })),
              estimatedDofs: localSizingPlan.preflight.estimatedDofs,
              estimatedElements: localSizingPlan.preflight.estimatedElements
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
        ...(study.meshSettings.localSizing?.length ? { localSizing: study.meshSettings.localSizing } : {}),
        summary
      }
    },
    message: `Mesh generated in browser (gmsh-wasm): ${nodes.toLocaleString()} nodes, ${elements.toLocaleString()} ${elementType} elements.`
  };
}

function formatMeshSizeMm(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function actualElementOrderForArtifact(artifact: Pick<CoreVolumeMeshArtifact, "elements">): 1 | 2 {
  return artifact.elements[0]?.type === "Tet10" ? 2 : 1;
}

export function formatElementOrderFallbackWarning(fallback: ElementOrderFallbackMetadata): string {
  const quadraticDofCount = fallback.quadraticNodeCount * 3;
  return `The requested Tet10 mesh would require ${fallback.quadraticNodeCount.toLocaleString()} quadratic nodes (${quadraticDofCount.toLocaleString()} displacement DOFs), exceeding the browser solver limit. A safe linear Tet4 mesh is used instead; the mesh quality floor remains enforced.`;
}

function base64ToArrayBuffer(contentBase64: string): ArrayBuffer {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}
