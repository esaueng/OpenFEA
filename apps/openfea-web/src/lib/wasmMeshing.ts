// In-browser mesh generation for the app's mesh step (plan A-M2, production
// default since A-M4). Our own mesher makes the mesh of the bracket sample and of
// a STEP part. Where it can not, the user is told why (refusals.ts).
// generateWasmMeshForStudy returns null in VITE_WASM_MESHING=0 opt-out builds,
// when workers are unavailable, or when the study's geometry has no
// wasm-meshable source, and generateMesh() then falls back to the existing
// preset-estimate path.
//
// The heavyweight pieces (@openfea/mesh-intake, and the mesher inside the
// worker) are loaded via dynamic import only after the flag check passes, so the
// initial bundle stays untouched.
import type { DisplayModel, Study } from "@openfea/schema";
import type { CoreVolumeMeshArtifact, LocalSizeTarget, LocalSizingReport } from "@openfea/mesh-intake";
import { mapStudySelections, type DisplayFrameTransform, type PayloadContact } from "@openfea/core-adapter";
import { hasPerBodyMaterialAssignments } from "@openfea/materials";
import {
  MeshLocalSizingPreflightError,
  meshLocalSizingWarnings
} from "../meshLocalSizing";
import { geometrySourceForStudy, type CoreCloudGeometrySource } from "@openfea/core-adapter";
import { countMeshMaker } from "../analytics";
import { bodyLinesNote, joinedBodiesNote, separatePiecesText } from "../bodyNames";
import { meshSourceOf, stretchingNotes } from "../meshMaker";
import { isTooLarge, meshFailure } from "../refusals";
import { unpackCoreVolumeMeshArtifact, type BodyPlace, type BudgetCoarsening, type MeshWorkerPayloads } from "../workers/meshProtocol";
import type { StepMeshPlan } from "../stepMeshPlan";
import type { MeshProgressListener } from "../workers/meshWorkerClient";
import { loadModule } from "./loadModule";

/**
 * Can this study's geometry be meshed on demand, in this build and browser?
 * Mirrors exactly what meshWorkerRun below can mesh: the bracket sample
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
// replaced VITE_WASM_MESHING check below. The client statically references
// meshWorker.ts (new Worker(new URL(...))), which makes vite emit the worker
// chunk, and flag-off builds must not carry it.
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

/** The mesher answers once, at the end, so what it is at is not known. */
const PHASE_MESSAGES = {
  load: "Loading the mesher.",
  import: "Reading the part.",
  mesh: "Meshing the part.",
  parse: "Preparing the mesh for the solver."
} as const;
const PHASES = Object.keys(PHASE_MESSAGES);

/**
 * Honest phase progress for the UI: which worker phase is running and where
 * it sits in the sequence. No synthetic percentages — phase durations vary
 * wildly with geometry.
 */
export type WasmMeshPhaseProgress = {
  phase: string;
  phaseIndex: number;
  phaseCount: number;
  message: string;
};

export type WasmMeshStudyResult = { study: Study; message: string } | null;

/**
 * Mesh the study's geometry in a worker and return an updated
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

  const onProgress: MeshProgressListener = ({ phase }) => {
    const message = PHASE_MESSAGES[phase];
    options.onProgress?.(message);
    options.onPhaseProgress?.({ phase, phaseIndex: PHASES.indexOf(phase), phaseCount: PHASES.length, message });
  };

  // Narrow subpaths, not the package barrel, most of which only the worker runs.
  const [client, { meshNodeBudget }, elementOrders, coreModelFromMesh] = await Promise.all([
    loadModule(() => import("../workers/meshWorkerClient")),
    loadModule(() => import("@openfea/mesh-intake/meshSizing")),
    loadModule(() => import("@openfea/mesh-intake/elevateArtifact")),
    loadModule(() => import("@openfea/mesh-intake/coreModelFromMesh"))
  ]);
  workerClient = client;
  // Cancellation can happen while the worker/client chunks are still loading.
  // Do not start the mesher after the user has already stopped this request.
  throwIfMeshingCancelled(cancellationGeneration);
  const elementOrder = elementOrders.requestedElementOrder(study.solverSettings as Record<string, unknown> | undefined);
  let stepResult: Awaited<ReturnType<MeshWorkerClientModule["meshStepFileInWorker"]>> | undefined;
  let multiBodyFusionNote: string | undefined;
  let budgetNote: string | undefined;
  let structuralBodyNote: string | undefined;
  let thinWallNote: string | undefined;
  let longElementNotes: string[] = [];
  // The study with viewport picks made before the STEP faces were ready
  // ("face-upload-picked-*") resolved to the faces they landed on.
  let meshedStudy = study;
  let displayFrame: DisplayFrameTransform | undefined;
  let payloadContacts: PayloadContact[] = [];
  let stepPlan: StepMeshPlan | undefined;
  let localSizingNotes: string[] = [];
  /** Set for a mesh that was made with a coarser plan than that of the study: the size in that one, and the nodes that can be solved. */
  let coarser: { askedSize: number; maxNodes: number } | undefined;

  /** Asks for a mesh, and again with each of `fewer` while none has few enough nodes. */
  const meshInWorker = async (ask: () => MeshWorkerPayloads["meshStepFile"], fewer: ReadonlyArray<() => MeshWorkerPayloads["meshStepFile"]> = []) => {
    let failure: unknown;
    for (const request of [ask, ...fewer]) {
      if (failure !== undefined) options.onProgress?.(TRYING_WITH_FEWER);
      try {
        return await client.meshStepFileInWorker(request(), onProgress);
      } catch (error) {
        // Somebody can have stopped it just as it refused.
        throwIfMeshingCancelled(cancellationGeneration);
        // What was wrong with the mesh that was asked for says more than what was wrong with a coarser one.
        failure ??= error;
        if (!isTooLarge(error)) break;
      }
    }
    throw meshFailure(failure);
  };

  if (geometry.kind === "sample_procedural" && geometry.sampleId === "bracket") {
    const [{ isSampleBracket }, { planBracketMesh }, { BRACKET_STEP, BRACKET_FACE_IDS }] = await Promise.all([
      loadModule(() => import("../bracketGeometryMigration")),
      loadModule(() => import("../bracketMeshPlan")),
      loadModule(() => import("../bracketSolid"))
    ]);
    // Its name keeps generateMesh from showing an estimate instead.
    if (!isSampleBracket(geometry, displayModel)) throw Object.assign(new Error(OTHER_BRACKET), { name: "StepGeometryError" });
    throwIfMeshingCancelled(cancellationGeneration);
    stepPlan = planBracketMesh(study);
    const { part, solver, sizing } = stepPlan;
    stepResult = await meshInWorker(() => ({
      stepContent: new TextEncoder().encode(BRACKET_STEP).buffer,
      elementOrder,
      units: "mm",
      curvatureSegments: sizing.curvatureSegments,
      ownMesher: { sizeMm: sizing.usedSize, minSizeMm: sizing.minSize, maxNodes: meshNodeBudget(part, solver), faceIds: BRACKET_FACE_IDS }
    }));
  } else if (geometry.kind === "uploaded_cad" && geometry.format === "step" && geometry.contentBase64) {
    // A-M3: send the STEP display tessellation + faceIds so the worker can
    // stamp every boundary facet's sourceFaceId.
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
    let plan = planStepMesh(meshedStudy, registry);
    const { part, solver, localSizing: localSizingPlan, structuralBodies: structuralPlan } = plan;
    if (structuralPlan) {
      payloadContacts = structuralBodies.stepPayloadContacts(meshedStudy, structuralPlan);
      structuralBodyNote = structuralBodies.stepStructuralBodyWarning(structuralPlan);
    }
    if (localSizingPlan?.preflight.status === "block") {
      throw new MeshLocalSizingPreflightError(localSizingPlan.preflight.message ?? "The local sizes need more nodes than can be solved here.");
    }
    if (localSizingPlan?.preflight.message) localSizingNotes.push(localSizingPlan.preflight.message);
    throwIfMeshingCancelled(cancellationGeneration);
    const askedSize = plan.sizing.size;
    const bodies = structuralBodies.stepOwnBodies(meshedStudy, registry, structuralPlan);
    const maxNodes = meshNodeBudget(part, solver);
    const { contentBase64 } = geometry;
    // The worker takes the buffers of a request with it, so each one gets its own.
    const request = (share = 1): MeshWorkerPayloads["meshStepFile"] => ({
      stepContent: base64ToArrayBuffer(contentBase64),
      elementOrder,
      // Every reader gives a STEP file in millimetres, whatever unit it is written in and the project shows.
      units: "mm",
      curvatureSegments: plan.sizing.curvatureSegments,
      ...(hasPerBodyMaterialAssignments(study.materialAssignments) ? { bodyIdentities: structuralBodies.stepMaterialBodyIdentities(meshedStudy, registry) } : {}),
      // It looks for the bodies to mesh among all of them.
      attribution: stepFaces.stepAttributionForRegistry(registry),
      ...(localSizingPlan?.targets.length ? { localSizing: localSizingPlan.targets } : {}),
      ownMesher: { sizeMm: plan.sizing.usedSize, minSizeMm: plan.sizing.minSize, maxNodes: Math.floor(share * maxNodes), ...(bodies ? { bodies } : {}) }
    });
    stepResult = await meshInWorker(request, COARSER_TRIES.map(({ presets, share }) => () => {
      plan = planStepMesh({ ...meshedStudy, meshSettings: { ...meshedStudy.meshSettings, preset: presets[preset] } }, registry);
      coarser = { askedSize, maxNodes };
      return request(share);
    }));
    stepPlan = plan;
  } else {
    // Structured blocks and the cantilever/beam samples keep their existing
    // paths; other sources are not wasm-meshable yet.
    return null;
  }

  const { part, sizing, localSizing: localSizingPlan } = stepPlan;
  const maker = { name: stepResult.mesher };
  countMeshMaker(maker);
  const localSizingReport = stepResult.localSizing;
  if (localSizingPlan) {
    localSizingNotes = [...localSizingNotes, ...meshLocalSizingWarnings(study.meshSettings.localSizing ?? [], localSizingPlan.unresolved, localSizingReport)];
  }
  const requestedMeshSizeMm = coarser?.askedSize ?? sizing.size;
  const actualMeshSizeMm = stepResult.budgetCoarsening?.usedMeshSizeMm ?? sizing.usedSize;
  const { thinnestSection } = part;
  // Elements at a thin wall are at most three times as long as it is thick.
  const wallSize = Math.max(Math.min(actualMeshSizeMm, LENGTH_OVER_WALL * thinnestSection), sizing.minSize);
  if (wallSize > THIN_WALL_NOTE_RATIO * thinnestSection) {
    thinWallNote = `The thinnest walls (about ${formatMeshSizeMm(thinnestSection)} mm) get one layer of ${formatMeshSizeMm(wallSize)} mm elements. Use a finer preset${geometry.kind === "uploaded_cad" ? " or local sizes" : ""} where a load or support acts on them or their bending stress matters.`;
  }
  const elevationNote = formatElevationNote(stepResult);
  if (stepResult.multiBodyFusion) {
    const { inputVolumeCount, fusedVolumeCount } = stepResult.multiBodyFusion;
    multiBodyFusionNote = fusedVolumeCount === 1
      ? `The STEP file contains ${inputVolumeCount} solid bodies that touch. They were meshed as one piece.`
      : `The STEP file contains ${inputVolumeCount} solid bodies. Those that touch were joined, which leaves ${fusedVolumeCount} pieces for the mesh.`;
  }
  const { bodyLines, separatePieces, joinedBodies } = stepResult;
  // No run can use such a mesh. What follows would refuse it too, but without the names of the bodies.
  if (separatePieces) throw new Error(separatePiecesText(separatePieces, bodyLines));
  const bodyNotes = [joinedBodies && joinedBodiesNote(joinedBodies), bodyLines && bodyLinesNote(bodyLines)];
  const made = { elementOrder, localFactors: localFactorsOf(localSizingPlan?.targets ?? [], localSizingReport) };
  if (coarser) {
    const asked = study.meshSettings.targetSizeMm === undefined ? `the ${preset} preset` : `${formatMeshSizeMm(coarser.askedSize)} mm`;
    budgetNote = coarserMeshNote({ asked, maxNodes: coarser.maxNodes, usedSizeMm: actualMeshSizeMm, perBody: stepResult.budgetCoarsening?.perBody }, made);
  } else if (stepResult.budgetCoarsening) {
    budgetNote = formatBudgetCoarseningNote(stepResult.budgetCoarsening, made);
  }
  if (stepResult.stretching) longElementNotes = stretchingNotes(stepResult.stretching, study, coarser ? undefined : sizing.usedSize);

  throwIfMeshingCancelled(cancellationGeneration);
  const artifact = unpackCoreVolumeMeshArtifact(stepResult.packed);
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
    warnings: [structuralBodyNote, multiBodyFusionNote, ...bodyNotes, elevationNote, budgetNote, ...longElementNotes, thinWallNote, ...localSizingNotes].filter((note): note is string => Boolean(note)),
    quality: preset,
    source: meshSourceOf(maker.name),
    mesher: maker,
    units: "m",
    density: {
      requestedMeshSizeMm,
      actualMeshSizeMm,
      // A smaller size gives the same mesh again. After a change for the shape of the elements it does not.
      ...(budgetNote || longElementNotes.length ? { isAtNodeBudget: true } : {}),
      elementOrder: actualElementOrder,
      // Plan 036 R2.2: which rules reached the mesh, and the pre-mesh estimate
      // they were admitted on (sizes in STEP model mm).
      sizeBasis: sizing.basis,
      curvatureSegments: sizing.curvatureSegments,
      part,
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
    ...(stepResult.qualityMetrics ? { qualityMetrics: stepResult.qualityMetrics } : {}),
    artifacts: {
      actualCoreModel,
      meshConnectivity: {
        connectedComponents: artifact.metadata.connectedComponentCount,
        ...(joinedBodies ? { joinedBodies: joinedGroups(joinedBodies) } : {})
      },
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
        // Results compare it with the one they were solved with, so it keeps the name from when Gmsh meshed.
        meshRef: `${study.projectId}/mesh/wasm-gmsh-mesh.json`,
        ...(study.meshSettings.targetSizeMm !== undefined ? { targetSizeMm: study.meshSettings.targetSizeMm } : {}),
        ...(study.meshSettings.localSizing?.length ? { localSizing: study.meshSettings.localSizing } : {}),
        summary
      }
    },
    message: `Meshed with ${nodes.toLocaleString()} nodes and ${elements.toLocaleString()} elements.`
  };
}

/** The bodies that are one after all joins. */
function joinedGroups(joined: readonly BodyPlace[]): number[][] {
  return joined.reduce<number[][]>((groups, { bodies }) => {
    const all = bodies.flat();
    return [...groups.filter((group) => !group.some((body) => all.includes(body))), all.sort((left, right) => left - right)];
  }, []);
}

function formatMeshSizeMm(value: number): string {
  return String(Number(value.toPrecision(3)));
}

export function actualElementOrderForArtifact(artifact: Pick<CoreVolumeMeshArtifact, "elements">): 1 | 2 {
  return artifact.elements[0]?.type === "Tet10" ? 2 : 1;
}

export function formatElevationNote(result: Pick<import("../workers/meshProtocol").MeshWorkerResults["meshStepFile"], "elevation" | "straightenedEdgeCount">): string | undefined {
  if (result.elevation === "partly_straight") {
    return `${(result.straightenedEdgeCount ?? 0).toLocaleString()} element edges on curved faces were kept straight, which is slightly less accurate there.`;
  }
  return undefined;
}

/** How many times larger than asked for each local size is that was used. */
function localFactorsOf(targets: readonly LocalSizeTarget[], report: LocalSizingReport | undefined): number[] {
  const asked = new Map(targets.map(({ id, size }) => [id, size]));
  return (report?.applied ?? []).map(({ targetId, size }) => size / asked.get(targetId)!);
}

type MadeMesh = { elementOrder: 1 | 2; localFactors: readonly number[] };

export function formatBudgetCoarseningNote(coarsening: BudgetCoarsening, mesh: MadeMesh): string {
  const count = (nodes: number) => nodes.toLocaleString("en-US");
  return `A mesh at ${formatMeshSizeMm(coarsening.requestedMeshSizeMm)} mm would need ${coarsening.requestedNodeCount ? `about ${count(coarsening.requestedNodeCount)} nodes, more than the ${count(coarsening.maxNodeCount)}` : `more than the ${count(coarsening.maxNodeCount)} nodes`} that can be solved here, so the elements were made ${coarsening.perBody ? "up to " : ""}${formatMeshSizeMm(coarsening.usedMeshSizeMm)} mm large${coarsening.perBody ? ", in each body as far as it needs" : ""}.${largerMeshText(mesh, coarsening.perBody)}`;
}

/** What is said of a mesh that came only after the one for the preset or the size of the study failed. */
export function coarserMeshNote({ asked, maxNodes, usedSizeMm, perBody }: { asked: string; maxNodes: number; usedSizeMm: number; perBody?: boolean | undefined }, mesh: MadeMesh): string {
  return `No mesh was found for ${asked} with at most ${maxNodes.toLocaleString("en-US")} nodes, which is what can be solved here. This one is coarser, with elements up to ${formatMeshSizeMm(usedSizeMm)} mm large. It shows the stress in less detail.${largerMeshText(mesh, perBody)}`;
}

/** What larger elements mean for the local sizes and the kind of element. */
function largerMeshText({ elementOrder, localFactors }: MadeMesh, perBody?: boolean): string {
  const quadratic = elementOrder === 2 ? " The elements stay quadratic." : "";
  const [least, most] = [Math.min(...localFactors).toFixed(2), Math.max(...localFactors).toFixed(2)];
  const local = !localFactors.length ? ""
    : most === "1.00" ? " Local sizes stayed as they are."
      : !perBody ? ` Local sizes were increased by the same factor (${most}).`
        : ` Local sizes were increased by the factor of their body (${least === most ? most : `${least} to ${most}`}).`;
  return `${local}${quadratic}`;
}

const TRYING_WITH_FEWER = "No mesh with few enough nodes was found. Trying a coarser one.";

type Preset = Study["meshSettings"]["preset"];

/**
 * What our mesher is asked for when no mesh has few enough nodes, one after the
 * other: the preset in place of each, and the share of the nodes that can be
 * solved. The search for a size ends after so much work, which a smaller limit
 * and fewer elements around curves leave more room in.
 */
const COARSER_TRIES: ReadonlyArray<{ presets: Record<Preset, Preset>; share: number }> = [
  { presets: { coarse: "coarse", medium: "medium", fine: "medium", ultra: "medium" }, share: 0.8 },
  { presets: { coarse: "coarse", medium: "coarse", fine: "coarse", ultra: "coarse" }, share: 0.5 }
];

const OTHER_BRACKET = "This bracket has other dimensions than the sample that comes with the app, so it cannot be meshed here. Upload the part as a STEP file.";

/** From about this size-to-wall ratio on there are hardly any nodes inside a wall, and a load on the wall moves it about a tenth too little (docs/architecture/mesher.md). */
const THIN_WALL_NOTE_RATIO = 0.95;
/** What the mesher asks for at a thin wall, down to the least size (docs/architecture/mesher.md). */
const LENGTH_OVER_WALL = 3;

function base64ToArrayBuffer(contentBase64: string): ArrayBuffer {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}
