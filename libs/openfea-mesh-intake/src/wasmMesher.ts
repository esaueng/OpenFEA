// Drives @loumalouomega/gmsh-wasm (gmsh compiled to WebAssembly) to produce
// volume meshes entirely in-process (MEMFS only — no child processes,
// no real filesystem), so the same code runs in Node tests and browser workers.
//
// The WASM module is lazy-loaded via dynamic import so browser bundles only pay
// for it when meshing actually starts (the .wasm asset is ~44 MB).

import {
  estimateMeshSize,
  LOCAL_MESH_SIZE_GROWTH_RATE,
  localSizeDistanceSampling,
  localSizeThresholdDistance,
  matchLocalSizeSurfaces,
  type LocalSizeSurfaceDescriptor,
  type LocalSizeTarget,
  type LocalSizingReport
} from "./localSizing";
import type { PartShape } from "@openfea/solve-pipeline/limits";
import type { GmshElementBlock, GmshMesh, GmshPhysicalName } from "./gmshMeshParser";
import { MESH_QUALITY_REJECT_MIN_SICN } from "./meshQualityGate";
import { CURVATURE_MIN_SIZE_RATIO, meshNodeBudget, sizeWithinNodeBudget } from "./meshSizing";
import { matchStepBodies, StepBodyMatchError, type StepBodyBounds, type StepBodyShape } from "./stepBodyMatching";

type GmshWasmModule = typeof import("@loumalouomega/gmsh-wasm");
export type GmshApi = Awaited<ReturnType<GmshWasmModule["default"]>>;

export type MeshPhase = "load" | "init" | "import" | "mesh2d" | "mesh3d" | "order2" | "write";
/**
 * Which robustness-ladder attempt a phase event belongs to. The size/algorithm
 * ladder and the quality repair legitimately re-run whole gmsh sessions, so
 * without this context the repeated phase stream is indistinguishable from an
 * infinite loop for callers showing progress.
 */
export type MeshAttemptContext = { attempt: number; stage: "size" | "repair"; sizeMm?: number };
export type MeshPhaseEvent = { phase: MeshPhase; elapsedMs: number; attempt?: MeshAttemptContext };
export type MeshTimings = Partial<Record<MeshPhase, number>>;

export type MeshWasmOptions = {
  elementOrder?: 1 | 2;
  onPhase?: (event: MeshPhaseEvent) => void;
  /**
   * Local element size per B-rep face (plan 036 R2.2), in the model's length
   * units. Each matched face gets a gmsh Distance + Threshold size field that
   * grows from the local size to Mesh.CharacteristicLengthMax; the fields are
   * combined with Min as the background mesh field.
   */
  localSizing?: LocalSizeTarget[];
};

export type StepMeshWasmOptions = MeshWasmOptions & {
  /** Characteristic mesh size in the STEP file's model units (our fixtures are mm). */
  meshSizeMm?: number;
  /** Elements around a full circle on curved faces, down to CURVATURE_MIN_SIZE_RATIO of the size. Off when omitted. */
  curvatureSegments?: number;
  /** Preview bodies to retain as structural solids; other disconnected STEP volumes are payload/visual-only. */
  structuralBodies?: StepBodyShape[];
  /** STEP body groups requested by explicit pairwise Boolean-fuse connections. */
  fuseBodyGroups?: StepBodyShape[][];
  /** Preserve imported STEP volumes as separate mesh components for assembly connections. Defaults to false for legacy single-part studies. */
  preservePartIdentity?: boolean;
  /**
   * Per-body materials (plan 036 R1.3): name every meshed volume after the
   * preview body it came from, so each body's elements form their own
   * `name` physical volume. Without explicit assembly connections, touching
   * bodies are fragmented (conformal shared interface, separate volumes)
   * instead of fused into one volume that would lose body identity.
   */
  bodyIdentities?: StepBodyIdentity[];
};

export type StepBodyIdentity = {
  /** Physical volume name stamped on the body's elements. */
  name: string;
  shape: StepBodyShape;
};

export type QuadraticMeshQuality = {
  /** Min signed inverse condition number over all volume elements (gmsh minSICN). */
  qualityMinSICN?: number;
  /**
   * How Tet10 mid-side nodes were placed (order-2 meshes only). "curved"
   * snaps them onto the CAD surface (gmsh default). "partly_straight" puts
   * them back on straight edges only in the elements that curving inverted,
   * which happens on thin or bent geometry; "straight_edge" does so everywhere
   * when that is not enough.
   */
  elevation?: "curved" | "partly_straight" | "straight_edge";
  /** Edges straightened by "partly_straight". */
  straightenedEdgeCount?: number;
};

export type GeoMeshResult = QuadraticMeshQuality & {
  /** The mesh in msh 2.2 terms: what parseGmshMeshToCoreVolumeMesh reads. */
  msh: GmshMesh;
  timings: MeshTimings;
  totalMs: number;
  /** Which local size rules were applied to which gmsh surfaces (present when localSizing was requested). */
  localSizing?: LocalSizingReport;
};

export type StepMeshResult = GeoMeshResult & {
  /** Which 3D algorithm produced the mesh: gmsh default Delaunay, or the Frontal fallback. */
  algorithm3D: "delaunay" | "frontal";
  /**
   * Present when gmsh's Netgen optimizer repaired linear slivers or the
   * corner-node mesh needed for safe curved elevation (splitting/smoothing).
   */
  optimizer?: "netgen";
  /**
   * Present when the requested size missed the quality-gate floor and the
   * mesh was automatically retried at nearby characteristic lengths.
   */
  qualityRefinement?: {
    requestedMeshSizeMm: number;
    usedMeshSizeMm: number;
    triedMeshSizesMm: number[];
    direction: "finer" | "coarser";
  };
  /**
   * Present when a bounded CAD-healing + MeshAdapt pass recovered a mesh that
   * the ordinary size/algorithm ladder could not bring above the quality floor.
   */
  qualityRepair?: {
    method: "occ_heal_meshadapt";
    requestedMeshSizeMm: number;
    usedMeshSizeMm: number;
    triedMeshSizesMm: number[];
  };
  /** Present when the imported STEP boundary had to be healed before volume meshing. */
  geometryRepair?: StepGeometryRepairReport;
  /** Present when the requested sizes would exceed the solver's DOF budget and larger ones were used instead. */
  budgetCoarsening?: MeshBudgetCoarsening;
  /** Present when multiple imported solids were fused into fewer volumes before meshing. */
  multiBodyFusion?: StepMultiBodyFusionReport;
};

export type MeshBudgetCoarsening = {
  requestedMeshSizeMm: number;
  usedMeshSizeMm: number;
  /** Every size was multiplied by this, on curved faces and local sizes too. */
  sizeFactor: number;
  /** Nodes the requested sizes would have needed; an estimate unless that mesh was generated. */
  requestedNodeCount: number;
  maxNodeCount: number;
};

export type StepMultiBodyFusionReport = {
  inputVolumeCount: number;
  fusedVolumeCount: number;
};

export type StepGeometryInspection = {
  status: "solid" | "open_shell" | "invalid";
  volumeCount: number;
  surfaceCount: number;
  orphanSurfaceCount: number;
  openBoundaryCurveCount: number;
  surfaceMeshValid: boolean;
  repairable: boolean;
  issue?: "no_solid_volume" | "open_boundaries" | "orphan_surfaces" | "degenerate_volume" | "invalid_surface_loop" | "import_failed";
  message?: string;
};

/**
 * Renderable surface tessellation produced by the same Gmsh/OCC import used
 * for STEP topology inspection. Face ranges use inclusive triangle ordinals,
 * matching occt-import-js' `brep_faces` contract.
 */
export type StepSurfacePreviewMesh = {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  faceRanges: Array<{ first: number; last: number }>;
};

export type StepSurfacePreview = {
  meshes: StepSurfacePreviewMesh[];
};

export type StepGeometryInspectionWithPreview = {
  inspection: StepGeometryInspection;
  surfacePreview?: StepSurfacePreview;
};

export type StepGeometryRepairReport = {
  method: "heal" | "heal_and_cap";
  profile: "automatic" | "quality" | "explicit";
  toleranceMm: number;
  cappedSurfaceCount: number;
  originalVolumeCount: number;
  repairedVolumeCount: number;
  originalOpenBoundaryCurveCount: number;
  repairedOpenBoundaryCurveCount: number;
  originalOrphanSurfaceCount: number;
  repairedOrphanSurfaceCount: number;
  originalVolumeMm3?: number;
  repairedVolumeMm3?: number;
  relativeVolumeChange?: number;
  relativeBoundsChange: number;
};

export type StepGeometryRepairResult = {
  stepContent: Uint8Array;
  inspection: StepGeometryInspection;
  repair: StepGeometryRepairReport;
};

export class StepGeometryError extends Error {
  override name = "StepGeometryError";
}

/** Stable marker for the repair path that starts with a volume but loses it while sewing. */
export const STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME = "StepGeometryRepairLostVolume";

/** Per-body identity failures are not open-surface problems; their own action replaces that advice. */
const ONE_MATERIAL_ACTION = "use one material for the whole model.";
const FIX_OPEN_SURFACES_ACTION =
  "Use Fix open surfaces under Geometry, or re-export the part from CAD as a solid body.";

/**
 * Extra Emscripten Module options passed to the gmsh-wasm factory on every
 * instantiation (fresh module per mesh). The browser mesh worker uses this to
 * supply `wasmBinary` fetched from the gzip-precompressed deploy asset
 * (Cloudflare caps static assets at 25 MiB per file, so the raw ~44 MB
 * gmsh-core.wasm never ships uncompressed). Node keeps the default loader,
 * which reads the .wasm straight from node_modules.
 */
let gmshWasmModuleOptionsProvider: (() => Promise<Record<string, unknown>>) | null = null;

export function configureGmshWasmModuleOptions(provider: (() => Promise<Record<string, unknown>>) | null): void {
  gmshWasmModuleOptionsProvider = provider;
}

/**
 * Instantiate a FRESH gmsh WASM module. Deliberately not cached: gmsh-wasm
 * 0.1.2 aborts inside wasm on the second gmsh session per module instance
 * (initialize -> finalize -> initialize crashes, and so does clear()-based
 * model reuse — verified against the STEP/OCC path in Node 22). One module
 * instance per mesh is the reliable pattern; instantiation costs ~0.1-0.5 s
 * on top of the (engine-cached) dynamic import.
 */
export async function loadGmshWasm(): Promise<GmshApi> {
  const mod = await import("@loumalouomega/gmsh-wasm");
  const moduleOptions = gmshWasmModuleOptionsProvider ? await gmshWasmModuleOptionsProvider() : {};
  const gmsh = await mod.default(moduleOptions);
  // Gmsh finalization releases model state, but the threaded 0.3 runtime
  // retains its pthread pool. A fresh module per mesh must also release those
  // workers, including when finalization throws after a meshing failure.
  const runtime = (gmsh as GmshApi & {
    module?: { PThread?: { terminateAllThreads(): void } };
  }).module;
  const finalize = gmsh.finalize.bind(gmsh);
  gmsh.finalize = () => {
    try {
      finalize();
    } finally {
      runtime?.PThread?.terminateAllThreads();
    }
  };
  return gmsh;
}

/**
 * Mesh a gmsh .geo script (OpenCASCADE factory supported).
 * Runs a full gmsh session (initialize/finalize) per call so repeated meshes
 * never leak model state into each other.
 */
export async function meshGeoScriptToMshV2(geoScript: string, options: MeshWasmOptions = {}): Promise<GeoMeshResult> {
  if (geoScript.length <= 0 || geoScript.length > 1024 * 1024) throw new StepGeometryError("Gmsh GEO input must be between 1 byte and 1 MiB.");
  const totalStart = now();
  const timings: MeshTimings = {};
  const gmsh = await timePhase(timings, options, "load", totalStart, async () => loadGmshWasm());
  timePhaseSync(timings, options, "init", totalStart, () => {
    gmsh.initialize();
    quietLogger(gmsh);
  });
  try {
    let localSizing: LocalSizingReport | undefined;
    timePhaseSync(timings, options, "import", totalStart, () => {
      gmsh.FS.writeFile("/model.geo", geoScript);
      gmsh.open("/model.geo");
      if (options.localSizing?.length) localSizing = applyLocalSizeFields(gmsh, options.localSizing);
    });
    timePhaseSync(timings, options, "mesh2d", totalStart, () => gmsh.model.mesh.generate(2));
    timePhaseSync(timings, options, "mesh3d", totalStart, () => gmsh.model.mesh.generate(3));
    let quality: QuadraticMeshQuality = {};
    if (options.elementOrder === 2) {
      timePhaseSync(timings, options, "order2", totalStart, () => {
        gmsh.model.mesh.setOrder(2);
        quality = straightenWhereCurvingFails(gmsh, minSICNQuality(gmsh));
      });
    } else {
      quality.qualityMinSICN = minSICNQuality(gmsh);
    }
    const msh = timePhaseSync(timings, options, "write", totalStart, () => readMesh(gmsh));
    return {
      msh,
      timings,
      totalMs: now() - totalStart,
      ...quality,
      ...(localSizing ? { localSizing } : {})
    };
  } finally {
    safeFinalize(gmsh);
  }
}

/**
 * Nearby characteristic-length attempts when the requested size misses the
 * quality floor. Tet quality is non-monotonic in size, so try the adjacent
 * coarser size as well as the two existing finer sizes.
 */
// Keep one deep-refinement rung for valid, feature-dense solids whose coarse
// surface triangulation intersects itself during PLC recovery. The CAE load
// test bracket (160 x 60 x 10 mm, 210 faces) fails from 12 mm through 3 mm but
// produces a passing 18k-tet mesh at 2 mm. This rung is still guarded by the
// node budget, so genuinely large refinements cannot enter the
// browser solver unchecked.
const QUALITY_SIZE_MULTIPLIERS = [1, 3 / 2, 2 / 3, 4 / 9] as const;
/** Sizes tried when the requested one needs more nodes than the solver takes. */
const MAX_BUDGET_ATTEMPTS = 5;
const MAX_STEP_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_AUTOMATIC_FUSION_VOLUMES = 32;
const MAX_EXPLICIT_FUSION_VOLUMES = 32;
/**
 * Large imported solids with residual free-edge seams can exhaust a browser
 * worker when every size and 3D-algorithm candidate is tried before OCC
 * healing. At this complexity the seam topology, rather than characteristic
 * length, is the useful recovery signal.
 */
const COMPLEX_SEAM_REPAIR_SURFACE_THRESHOLD = 128;
/**
 * A conservative upper size for the healed MeshAdapt rescue. The supplied
 * sliver-heavy STEP and neighboring sizes show a stable passing window at
 * 5-6 mm; larger sizes can reintroduce the same sliver non-monotonically.
 */
const MAX_QUALITY_REPAIR_SIZE_MM = 6;

/**
 * Import a STEP file through the OpenCASCADE kernel and volume-mesh it.
 *
 * Two layers of robustness, both measured on real thin-walled parts:
 * - The single-threaded WASM build of gmsh has a documented weakness in the
 *   default Delaunay 3D algorithm's boundary recovery; when generate(3) fails
 *   the session retries with Mesh.Algorithm3D = 4 (Frontal).
 * - A completed Delaunay mesh can still miss the quality floor, especially
 *   when Netgen crashed and the safe no-optimizer retry completed. That is a
 *   quality failure, not a successful fallback: retry Frontal and keep the
 *   better result.
 * - Thin walls produce sliver tets whose quality is NON-monotonic in mesh
 *   size (a 2 mm-wall clip scores minSICN 0.02 at 12 mm, 0.009 at 6 mm, but
 *   0.25 at 8 mm), so a failed requested size is retried once coarser and up
 *   to two steps finer. The first passing size wins and the adjustment is
 *   recorded so callers can surface it honestly.
 */
export async function meshStepToMshV2(stepContent: Uint8Array | string, options: StepMeshWasmOptions = {}): Promise<StepMeshResult> {
  assertBoundedStepInput(stepContent);
  if (options.meshSizeMm !== undefined && !(Number.isFinite(options.meshSizeMm) && options.meshSizeMm > 0)) {
    throw new StepGeometryError("STEP mesh size must be a positive length.");
  }
  const totalStart = now();
  const requestedSizeMm = options.meshSizeMm;
  type Candidate = StepMeshCandidate & { sizeMm?: number; budgetCoarsening?: MeshBudgetCoarsening };
  let best: Candidate | undefined;
  const triedSizesMm: number[] = [];
  let preferQualityRepair = false;
  let lastError: unknown;
  // Stamp every phase event with its ladder attempt so progress consumers can
  // show "retrying at 8 mm (attempt 3)" instead of a silent repeating loop.
  let attemptNumber = 0;
  const optionsForAttempt = (stage: MeshAttemptContext["stage"], sizeMm?: number): StepMeshWasmOptions => {
    attemptNumber += 1;
    const attempt: MeshAttemptContext = { attempt: attemptNumber, stage, ...(sizeMm !== undefined ? { sizeMm } : {}) };
    const factor = budget?.sizeFactor ?? 1;
    return {
      ...options,
      meshSizeMm: sizeMm,
      ...(options.curvatureSegments ? { curvatureSegments: options.curvatureSegments / factor } : {}),
      ...(options.localSizing && factor !== 1 ? { localSizing: options.localSizing.map((target) => ({ ...target, size: target.size * factor })) } : {}),
      onPhase: options.onPhase ? (event) => options.onPhase!({ ...event, attempt }) : undefined
    };
  };
  // Keeps the quadratic elements and enlarges every size instead: past the
  // budget, a linear mesh of the same size would be stiffer and less accurate
  // than a coarser quadratic one.
  let budget: MeshBudgetCoarsening | undefined;
  const withinNodeBudget = async (sizeMm: number | undefined, run: (sizeMm: number | undefined) => Promise<StepMeshCandidate>): Promise<{ result: StepMeshCandidate; sizeMm?: number }> => {
    let size = sizeMm;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return { result: await run(size), sizeMm: size };
      } catch (error) {
        if (!(error instanceof MeshNodeBudgetError)) throw error;
        if (attempt === MAX_BUDGET_ATTEMPTS) {
          throw new StepGeometryError(`This part needs more than ${error.maxNodeCount.toLocaleString("en-US")} nodes at any usable element size, because of its small features or local sizes. Remove small features, or use larger local sizes.`);
        }
        size = error.fittingSizeMm;
        budget = {
          requestedMeshSizeMm: budget?.requestedMeshSizeMm ?? error.sizeMm,
          usedMeshSizeMm: size,
          sizeFactor: (budget?.sizeFactor ?? 1) * size / error.sizeMm,
          requestedNodeCount: budget?.requestedNodeCount ?? error.nodeCount,
          maxNodeCount: error.maxNodeCount
        };
      }
    }
  };

  const consider = (result: StepMeshCandidate, sizeMm?: number): boolean => {
    if (best === undefined || qualityOf(result) > qualityOf(best)) best = { ...result, sizeMm, ...(budget ? { budgetCoarsening: budget } : {}) };
    if (result.preferQualityRepair) preferQualityRepair = true;
    return meshResultPassesQuality(result);
  };

  const tryStandardSize = async (sizeMm: number | undefined, finerThanRequested: boolean): Promise<boolean> => {
    const run = (size: number | undefined) => {
      if (size !== undefined) triedSizesMm.push(size);
      return meshStepWithAlgorithmFallback(stepContent, optionsForAttempt("size", size), totalStart);
    };
    try {
      const fitted = finerThanRequested ? { result: await run(sizeMm), sizeMm } : await withinNodeBudget(sizeMm, run);
      return consider(fitted.result, fitted.sizeMm);
    } catch (error) {
      // Refining further is not an option; the coarser candidates stand.
      if (error instanceof MeshNodeBudgetError) return false;
      lastError = error;
      if (isQualityRepairRecommended(error)) preferQualityRepair = true;
      return false;
    }
  };

  // Exhaust the ordinary size/algorithm ladder before the broader sliver-heal
  // profile. Tet quality is non-monotonic, so requested, coarser, and finer
  // candidates can each be the one that clears the floor without that repair.
  for (const multiplier of QUALITY_SIZE_MULTIPLIERS) {
    if (multiplier < 1 && budget) continue;
    const sizeMm = requestedSizeMm !== undefined
      ? requestedSizeMm * (budget?.sizeFactor ?? 1) * multiplier
      : undefined;
    if (await tryStandardSize(sizeMm, multiplier < 1)) break;
    if (preferQualityRepair) break;
    if (sizeMm === undefined) break;
  }

  // Only after the complete ordinary ladder still produces a sub-floor mesh
  // (or no volume mesh), run a bounded, fresh-session quality repair. This
  // removes tiny OCC edges/faces under strict bounds/volume-change guards and
  // uses MeshAdapt's surface triangulation before Delaunay + Netgen. It does
  // not lower the gate.
  if (!best || !meshResultPassesQuality(best)) {
    const standardLadderError = lastError;
    const repairSizesMm = qualityRepairSizes(requestedSizeMm !== undefined ? requestedSizeMm * (budget?.sizeFactor ?? 1) : undefined);
    const repairTriedSizesMm: number[] = [];
    let repairLostImportedVolume = false;
    for (const repairSizeMm of repairSizesMm) {
      try {
        const { result, sizeMm } = await withinNodeBudget(repairSizeMm, async (size) => {
          repairTriedSizesMm.push(size!);
          if (!triedSizesMm.includes(size!)) triedSizesMm.push(size!);
          return meshStepSession(
            await loadGmshWasm(),
            stepContent,
            optionsForAttempt("repair", size),
            "delaunay",
            now(),
            true,
            "quality"
          );
        });
        const repairedResult: StepMeshCandidate = {
          ...result,
          qualityRepair: {
            method: "occ_heal_meshadapt",
            requestedMeshSizeMm: requestedSizeMm!,
            usedMeshSizeMm: sizeMm!,
            triedMeshSizesMm: [...repairTriedSizesMm]
          }
        };
        if (consider(repairedResult, sizeMm)) break;
      } catch (error) {
        if (isRepairLostVolumeError(error)) {
          repairLostImportedVolume = true;
          lastError = stepMeshFailureAfterRepairAttempt(standardLadderError, error);
        } else if (!repairLostImportedVolume) {
          lastError = error;
        }
      }
    }
  }

  if (best === undefined) {
    if (lastError instanceof Error) throw diagnoseStepMeshFailure(lastError);
    throw new StepGeometryError("Gmsh could not create a tetrahedral volume mesh from the STEP solid.");
  }
  const chosen = best;
  // Coarsening for the budget is its own disclosure, not a quality adjustment.
  const asRequestedMm = chosen.budgetCoarsening?.requestedMeshSizeMm === requestedSizeMm ? chosen.budgetCoarsening?.usedMeshSizeMm : requestedSizeMm;
  const refined = chosen.sizeMm !== undefined && requestedSizeMm !== undefined && chosen.sizeMm !== requestedSizeMm && chosen.sizeMm !== asRequestedMm;
  const { sizeMm: _chosenSizeMm, preferQualityRepair: _preferQualityRepair, ...bestResult } = chosen;
  return {
    ...bestResult,
    totalMs: now() - totalStart,
    ...(refined
      ? {
          qualityRefinement: {
            requestedMeshSizeMm: requestedSizeMm!,
            usedMeshSizeMm: chosen.sizeMm!,
            triedMeshSizesMm: triedSizesMm,
            direction: chosen.sizeMm! < requestedSizeMm! ? "finer" : "coarser"
          }
        }
      : {})
  };
}

function qualityRepairSizes(requestedSizeMm: number | undefined): number[] {
  if (requestedSizeMm === undefined || !Number.isFinite(requestedSizeMm) || requestedSizeMm <= 0) return [];
  const first = Math.min(requestedSizeMm, MAX_QUALITY_REPAIR_SIZE_MM);
  const second = first * (5 / 6);
  return second > 0 && Math.abs(second - first) > 1e-9 ? [first, second] : [first];
}

/** The mesh needs more nodes than the solver takes; `fittingSizeMm` should not. */
class MeshNodeBudgetError extends Error {
  override name = "MeshNodeBudgetError";
  constructor(readonly nodeCount: number, readonly maxNodeCount: number, readonly sizeMm: number, readonly fittingSizeMm: number) {
    super(`The mesh needs about ${nodeCount.toLocaleString("en-US")} nodes.`);
  }
}

const NETGEN_CRASH_ERROR_NAME = "NetgenOptimizerCrash";
const QUALITY_REPAIR_RECOMMENDED_ERROR_NAME = "StepQualityRepairRecommended";

type StepMeshCandidate = Omit<StepMeshResult, "totalMs"> & {
  /** Internal orchestration hint; deliberately removed from the public result. */
  preferQualityRepair?: boolean;
};

function isNetgenCrash(error: unknown): boolean {
  return error instanceof Error && error.name === NETGEN_CRASH_ERROR_NAME;
}

function qualityRepairRecommendedError(error: unknown): Error {
  const recommended = new Error(messageOf(error));
  recommended.name = QUALITY_REPAIR_RECOMMENDED_ERROR_NAME;
  return recommended;
}

function isQualityRepairRecommended(error: unknown): boolean {
  return error instanceof Error && error.name === QUALITY_REPAIR_RECOMMENDED_ERROR_NAME;
}

function isRepairLostVolumeError(error: unknown): error is Error {
  return error instanceof Error && error.name === STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME;
}

/**
 * Keep the ordinary meshing failure as the primary diagnosis when bounded
 * healing destroys a volume that imported successfully. Exported from this
 * module so the orchestration rule can be regression-tested without relying
 * on one vendor-specific STEP fixture.
 */
export function stepMeshFailureAfterRepairAttempt(standardError: unknown, repairError: unknown): unknown {
  if (!isRepairLostVolumeError(repairError)) return repairError;
  if (!(standardError instanceof Error)) return repairError;
  return new StepGeometryError(
    `${messageOf(standardError)} Automatic geometry repair was also tried, but it could not re-close the model's faces within the bounded 0.05 mm sew tolerance and was discarded. ${FIX_OPEN_SURFACES_ACTION}`
  );
}

export function stepGeometryNoRepairedVolumeError(originalVolumeCount: number, toleranceMm: number): StepGeometryError {
  if (originalVolumeCount <= 0) {
    return new StepGeometryError("Open STEP surfaces remain after sewing and boundary patching; no solid volume could be created.");
  }
  const error = new StepGeometryError(
    `Automatic geometry repair could not re-close this model's faces (sew tolerance ${formatToleranceMm(toleranceMm)} mm), so the repaired attempt was discarded.`
  );
  error.name = STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME;
  return error;
}

/**
 * Gmsh's 3D boundary recovery reports self-intersecting surface meshes with
 * TetGen's raw "PLC Error: A segment and a facet intersect at point" wording,
 * which gives the user nothing actionable. Translate that failure class into
 * an honest geometry diagnosis. The "Fix open surfaces" action is deliberately
 * not appended: the shell is closed — its faces cross each other — so sewing
 * advice would be wrong.
 */
const BOUNDARY_SELF_INTERSECTION_PATTERN = /PLC Error|segment and a facet intersect|facets intersect|self-?intersect/i;

export function diagnoseStepMeshFailure(error: Error): Error {
  if (!BOUNDARY_SELF_INTERSECTION_PATTERN.test(error.message)) return withStepGeometryAction(error);
  return new StepGeometryError(
    "Meshing failed because the model's surfaces pass through each other, so no valid volume boundary could be recovered. " +
      "This usually comes from overlapping solid bodies or a self-intersecting boolean result in the source CAD; re-export the part as a single fused solid. " +
      `(Mesher detail: ${error.message})`
  );
}

function withStepGeometryAction(error: Error): Error {
  if (error.name !== "StepGeometryError" && !isRepairLostVolumeError(error)) return error;
  if (error.message.includes("Fix open surfaces") || error.message.includes(ONE_MATERIAL_ACTION)) return error;
  return new StepGeometryError(`${error.message} ${FIX_OPEN_SURFACES_ACTION}`);
}

async function meshStepWithAlgorithmFallback(
  stepContent: Uint8Array | string,
  options: StepMeshWasmOptions,
  totalStart: number
): Promise<StepMeshCandidate> {
  const original = await meshStepAlgorithmCandidates(stepContent, options, totalStart, false);
  if (original.best !== undefined) {
    // A mesh below the floor is still valuable as the best candidate for the
    // outer size ladder, but only after both algorithms have had a chance.
    return original.best;
  }
  if (original.preferQualityRepair) {
    throw qualityRepairRecommendedFromAlgorithmFailures(original);
  }

  // A STEP file can look closed in the viewport while its OpenCASCADE shell
  // contains a tolerance gap, a degenerate wire, or a genuinely missing face.
  // Both 3D algorithms consume the same broken 1D/2D boundary, so changing
  // algorithms cannot repair this class of failure. Retry on fresh modules
  // after conservatively sewing/healing the B-rep. Automatic meshing never
  // invents a cap; boundary patching is reserved for the explicit Fix action.
  const repaired = await meshStepAlgorithmCandidates(stepContent, options, now(), true);
  if (repaired.best !== undefined) return repaired.best;
  throw new StepGeometryError(
    "STEP geometry has open or invalid surfaces, and automatic healing could not create a closed solid. " +
      `${FIX_OPEN_SURFACES_ACTION} ` +
      `(Original Delaunay: ${messageOf(original.delaunayError)}; original Frontal: ${messageOf(original.frontalError)}; ` +
      `healed Delaunay: ${messageOf(repaired.delaunayError)}; healed Frontal: ${messageOf(repaired.frontalError)})`
  );
}

type StepAlgorithmCandidates = {
  best?: StepMeshCandidate;
  delaunayError?: unknown;
  frontalError?: unknown;
  preferQualityRepair?: boolean;
};

function qualityRepairRecommendedFromAlgorithmFailures(candidates: StepAlgorithmCandidates): Error {
  const recommended = new Error(
    `Standard STEP meshing failed (Delaunay: ${messageOf(candidates.delaunayError)}; Frontal: ${messageOf(candidates.frontalError)}).`
  );
  recommended.name = QUALITY_REPAIR_RECOMMENDED_ERROR_NAME;
  return recommended;
}

async function meshStepAlgorithmCandidates(
  stepContent: Uint8Array | string,
  options: StepMeshWasmOptions,
  totalStart: number,
  repairGeometry: boolean
): Promise<StepAlgorithmCandidates> {
  let best: StepMeshCandidate | undefined;
  let delaunayError: unknown;
  let frontalError: unknown;
  let preferQualityRepair = false;

  for (const algorithm of ["delaunay", "frontal"] as const) {
    let result: StepMeshCandidate | undefined;
    try {
      result = meshStepSession(
        await loadGmshWasm(),
        stepContent,
        options,
        algorithm,
        algorithm === "delaunay" ? totalStart : now(),
        true,
        repairGeometry ? "automatic" : false
      );
    } catch (error) {
      // The other algorithm would need as many nodes.
      if (error instanceof MeshNodeBudgetError) throw error;
      if (algorithm === "delaunay") delaunayError = error;
      else frontalError = error;

      if (isQualityRepairRecommended(error)) {
        preferQualityRepair = true;
        // A thrown Delaunay boundary-recovery failure is exactly why Frontal
        // exists. Only a completed result carrying preferQualityRepair below
        // may skip the alternate algorithm; thrown candidates continue.
        continue;
      }

      // The Netgen optimizer can crash the wasm module outright ("memory
      // access out of bounds"). Retry the same algorithm on a fresh module,
      // but do not mistake a completed sub-floor mesh for a successful rescue.
      if (isNetgenCrash(error)) {
        try {
          result = meshStepSession(
            await loadGmshWasm(),
            stepContent,
            options,
            algorithm,
            now(),
            false,
            repairGeometry ? "automatic" : false
          );
        } catch (retryError) {
          if (retryError instanceof MeshNodeBudgetError) throw retryError;
          if (algorithm === "delaunay") delaunayError = retryError;
          else frontalError = retryError;
          if (isQualityRepairRecommended(retryError)) preferQualityRepair = true;
        }
      }
    }

    if (result !== undefined) {
      if (best === undefined || preferStepMeshCandidate(result, best)) best = result;
      // A valid straight-edge rescue is still a fallback: give the other 3D
      // algorithm a chance to preserve the CAD curvature before accepting it.
      if (meshResultPassesQuality(result) && result.elevation !== "straight_edge") return { best, delaunayError, frontalError };
      // A large solid with residual seam edges needs bounded OCC healing, not
      // another unhealed Frontal or characteristic-size attempt. Returning
      // this hint avoids retaining many fresh gmsh WASM heaps in one worker.
      if (result.preferQualityRepair) return { best, delaunayError, frontalError };
    }
  }

  return { best, delaunayError, frontalError, ...(preferQualityRepair ? { preferQualityRepair: true } : {}) };
}

function qualityOf(result: Pick<StepMeshResult, "qualityMinSICN">): number {
  return result.qualityMinSICN ?? -Infinity;
}

function preferStepMeshCandidate(candidate: StepMeshCandidate, current: StepMeshCandidate): boolean {
  const candidatePasses = meshResultPassesQuality(candidate);
  const currentPasses = meshResultPassesQuality(current);
  if (candidatePasses !== currentPasses) return candidatePasses;
  if (candidatePasses && (candidate.elevation === "straight_edge") !== (current.elevation === "straight_edge")) {
    return candidate.elevation !== "straight_edge";
  }
  return qualityOf(candidate) > qualityOf(current);
}

function meshResultPassesQuality(result: Pick<StepMeshResult, "qualityMinSICN">): boolean {
  const quality = result.qualityMinSICN;
  return quality !== undefined && quality >= MESH_QUALITY_REJECT_MIN_SICN;
}

function meshStepSession(
  gmsh: GmshApi,
  stepContent: Uint8Array | string,
  options: StepMeshWasmOptions,
  algorithm3D: "delaunay" | "frontal",
  totalStart: number,
  allowNetgen: boolean,
  repairProfile: "automatic" | "quality" | false = false
): StepMeshCandidate {
  const timings: MeshTimings = {};
  let geometryRepair: StepGeometryRepairReport | undefined;
  let multiBodyFusion: StepMultiBodyFusionReport | undefined;
  let localSizing: LocalSizingReport | undefined;
  let preferQualityRepair = false;
  timePhaseSync(timings, options, "init", totalStart, () => {
    gmsh.initialize();
    quietLogger(gmsh);
  });
  try {
    timePhaseSync(timings, options, "import", totalStart, () => {
      gmsh.FS.writeFile("/in.step", stepContent);
      if (algorithm3D === "frontal") gmsh.option.setNumber("Mesh.Algorithm3D", 4);
      if (repairProfile === "quality") {
        // MeshAdapt is materially more robust than Frontal-Delaunay around
        // healed sliver faces. Keep 3D Delaunay explicit so this profile is
        // deterministic even if gmsh changes an automatic default.
        gmsh.option.setNumber("Mesh.Algorithm", 1);
        gmsh.option.setNumber("Mesh.Algorithm3D", 1);
      }
      if (options.meshSizeMm !== undefined && options.meshSizeMm > 0) {
        gmsh.option.setNumber("Mesh.CharacteristicLengthMin", options.meshSizeMm * (options.curvatureSegments ? CURVATURE_MIN_SIZE_RATIO : 0.45));
        gmsh.option.setNumber("Mesh.CharacteristicLengthMax", options.meshSizeMm);
      }
      if (options.curvatureSegments) {
        gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", options.curvatureSegments);
        // Otherwise a face takes the size of its edges all the way across, and
        // the small elements of a fillet cover every flat face next to it.
        gmsh.option.setNumber("Mesh.MeshSizeExtendFromBoundary", 0);
      }
      // Gmsh defaults `highestDimOnly` to true, which silently discards a
      // detached sheet whenever the same STEP also contains a solid. Import
      // every top-level shape so validation can reject those open surfaces.
      gmsh.model.occ.importShapes("/in.step", false);
      gmsh.model.occ.synchronize();
      // Matched on the imported volumes, before anything changes them, then
      // carried through every operation that does.
      const bodyNames = options.bodyIdentities?.length ? volumeBodyNames(gmsh, options.bodyIdentities) : undefined;
      // A boolean union would merge coplanar faces of neighbouring bodies, and
      // a merged face could belong to only one of the faces the viewer shows.
      gmsh.option.setNumber("Geometry.OCCUnionUnify", 0);
      if (options.structuralBodies?.length) {
        retainStructuralStepVolumes(gmsh, options.structuralBodies);
        // A body that is left out has no volume to carry a name.
        const kept = new Set(entityTags(gmsh, 3));
        for (const tag of [...(bodyNames?.keys() ?? [])]) if (!kept.has(tag)) bodyNames!.delete(tag);
      }
      // A STEP file exported as several touching or overlapping solids meshes
      // per-volume into disconnected (or double-counted) tetrahedra that the
      // solver rejects as multiple components. Fuse them into one part up
      // front; genuinely disjoint bodies are left alone (the payload-body plan
      // and the connected-component check own that case).
      if (options.fuseBodyGroups?.length) {
        multiBodyFusion = fuseRequestedStepVolumeGroups(gmsh, options.fuseBodyGroups, bodyNames);
      } else if (bodyNames && !options.preservePartIdentity) {
        fragmentStepVolumesConformally(gmsh, bodyNames);
      } else if (!options.preservePartIdentity) {
        multiBodyFusion = fuseImportedStepVolumes(gmsh);
      }
      const importedSurfaceCount = entityTags(gmsh, 2).length;
      const importedOpenBoundaryCurveCount = openBoundaryCurveTags(gmsh).length;
      preferQualityRepair = repairProfile === false &&
        importedSurfaceCount >= COMPLEX_SEAM_REPAIR_SURFACE_THRESHOLD &&
        importedOpenBoundaryCurveCount > 0;
      if (repairProfile) {
        const before = bodyNames && [...bodyNames].map(([tag, name]) => ({ name, shape: volumeShape(gmsh, tag) }));
        geometryRepair = repairImportedStepGeometry(gmsh, repairProfile, false);
        // Healing renumbers volumes.
        if (bodyNames && before) {
          bodyNames.clear();
          for (const [tag, name] of volumeBodyNames(gmsh, before)) bodyNames.set(tag, name);
        }
      }
      if (entityTags(gmsh, 3).length === 0) {
        throw new StepGeometryError("The STEP import contains surfaces but no closed solid volume.");
      }
      if (hasDegenerateVolumes(gmsh)) {
        throw new StepGeometryError("The STEP import contains a zero-volume or degenerate solid body.");
      }
      const orphanSurfaceCount = orphanSurfaceTags(gmsh).length;
      if (orphanSurfaceCount > 0) {
        throw new StepGeometryError(`The STEP import contains ${orphanSurfaceCount.toLocaleString()} surface ${orphanSurfaceCount === 1 ? "sheet" : "sheets"} that do not bound a solid volume.`);
      }
      // One physical group per geometric surface so the output keeps the
      // boundary triangles grouped per B-rep surface (`surface_<tag>` sets in
      // the parser) — the input the A-M3 facet->face attribution votes over.
      // Without physical groups every element gets physicalTag 0 and the
      // parser collapses the whole boundary into one set.
      if (bodyNames && entityTags(gmsh, 3).some((tag) => !bodyNames.has(tag))) throw unidentifiedBodyError("missing");
      addPerSurfacePhysicalGroups(gmsh, bodyNames);
      if (options.meshSizeMm !== undefined) assertEstimateWithinNodeBudget(gmsh, options.meshSizeMm, options.elementOrder ?? 1);
      // Local sizing runs on the final topology (after fuse/fragment/repair),
      // so the fields reference the surface tags gmsh actually meshes.
      if (options.localSizing?.length) localSizing = applyLocalSizeFields(gmsh, options.localSizing);
    });
    timePhaseSync(timings, options, "mesh2d", totalStart, () => gmsh.model.mesh.generate(2));
    timePhaseSync(timings, options, "mesh3d", totalStart, () => gmsh.model.mesh.generate(3));
    if (tetElementCount(gmsh) === 0) {
      throw new StepGeometryError("Gmsh did not create any tetrahedra from the STEP solid.");
    }
    const elementOrder = options.elementOrder ?? 1;
    assertWithinNodeBudget(gmsh, options.meshSizeMm, elementOrder);

    // Thin walls leave a tiny tail of sliver tets in the LINEAR mesh (often a
    // single element out of thousands) that no global size change reliably
    // removes — measured on a 1.5 mm sheet: minSICN 0.0115 raw vs 0.112 after
    // one Netgen pass (~50 ms), which locally splits/repairs exactly that
    // tail. Only run it when the mesh would otherwise fail the gate: Netgen
    // in gmsh-wasm can hard-crash the module on some meshes, which aborts the
    // session (caught upstream and retried without the optimizer).
    let optimizer: StepMeshResult["optimizer"];
    let linearQuality = minSICNQuality(gmsh);
    if (allowNetgen && !preferQualityRepair && linearQuality !== undefined && linearQuality < MESH_QUALITY_REJECT_MIN_SICN) {
      optimizeLinearMeshWithNetgen(gmsh);
      assertWithinNodeBudget(gmsh, options.meshSizeMm, elementOrder);
      optimizer = "netgen";
      linearQuality = minSICNQuality(gmsh);
    }

    let elevation: "curved" | undefined;
    if (
      options.elementOrder === 2 &&
      !(preferQualityRepair && linearQuality !== undefined && linearQuality < MESH_QUALITY_REJECT_MIN_SICN)
    ) {
      timePhaseSync(timings, options, "order2", totalStart, () => gmsh.model.mesh.setOrder(2));
      elevation = "curved";
    }
    let qualityMinSICN = options.elementOrder === 2 ? minSICNQuality(gmsh) : linearQuality;
    if (
      elevation === "curved" &&
      qualityMinSICN !== undefined &&
      qualityMinSICN < MESH_QUALITY_REJECT_MIN_SICN &&
      allowNetgen && !optimizer && !preferQualityRepair
    ) {
      // A healthy linear mesh can still invert when its boundary midpoints
      // snap to a fillet. Repair the corner-node mesh, then curve it again,
      // before sacrificing curved boundaries. Netgen only accepts linear
      // elements; a WASM crash must use the existing fresh-module retry.
      gmsh.model.mesh.setOrder(1);
      optimizeLinearMeshWithNetgen(gmsh);
      assertWithinNodeBudget(gmsh, options.meshSizeMm, elementOrder);
      optimizer = "netgen";
      gmsh.model.mesh.setOrder(2);
      qualityMinSICN = minSICNQuality(gmsh);
    }
    const straightened = elevation === "curved" ? straightenWhereCurvingFails(gmsh, qualityMinSICN) : { qualityMinSICN };
    const msh = timePhaseSync(timings, options, "write", totalStart, () => readMesh(gmsh));
    return {
      msh,
      timings,
      algorithm3D,
      ...(optimizer !== undefined ? { optimizer } : {}),
      ...straightened,
      ...(geometryRepair !== undefined ? { geometryRepair } : {}),
      ...(multiBodyFusion !== undefined ? { multiBodyFusion } : {}),
      ...(localSizing !== undefined ? { localSizing } : {}),
      ...(preferQualityRepair ? { preferQualityRepair: true } : {})
    };
  } catch (error) {
    if (preferQualityRepair) throw qualityRepairRecommendedError(error);
    throw error;
  } finally {
    safeFinalize(gmsh);
  }
}

/**
 * Fuse a multi-solid STEP import into as few volumes as OCC's boolean union
 * can produce. Touching bodies become one conformal solid; overlapping bodies
 * stop double-counting material. Disjoint bodies survive unchanged (the union
 * cannot merge them), and any boolean failure falls back to the un-fused
 * import so behavior degrades to the previous per-volume meshing.
 */
function fuseImportedStepVolumes(gmsh: GmshApi): StepMultiBodyFusionReport | undefined {
  const volumeTags = entityTags(gmsh, 3);
  if (volumeTags.length <= 1) return undefined;
  if (volumeTags.length > MAX_AUTOMATIC_FUSION_VOLUMES) return undefined;
  const candidates = volumeTags.map((tag) => ({ tag, bounds: entityBounds(gmsh, 3, tag) }));
  const groups = overlappingVolumeGroups(candidates);
  let attempted = false;
  for (const group of groups) {
    if (group.length <= 1) continue;
    attempted = true;
    const [firstTag, ...restTags] = group;
    try {
      gmsh.model.occ.fuse([3, firstTag!], restTags.flatMap((tag) => [3, tag]));
      gmsh.model.occ.synchronize();
    } catch {
      try {
        gmsh.model.occ.synchronize();
      } catch {
        /* leave the import as-is */
      }
      return undefined;
    }
  }
  if (!attempted) return undefined;
  const fusedVolumeCount = entityTags(gmsh, 3).length;
  if (fusedVolumeCount === 0 || fusedVolumeCount >= volumeTags.length) return undefined;
  return { inputVolumeCount: volumeTags.length, fusedVolumeCount };
}

/**
 * Apply only the Boolean unions explicitly selected in the assembly editor.
 * Bodies are matched against the original OCC volumes before any topology is
 * changed, preventing a source/target face pair from silently degenerating
 * into the former "fuse every imported body" behavior.
 */
function fuseRequestedStepVolumeGroups(gmsh: GmshApi, requestedGroups: StepBodyShape[][], bodyNames: Map<number, string> | undefined): StepMultiBodyFusionReport {
  const volumeTags = entityTags(gmsh, 3);
  if (requestedGroups.reduce((sum, group) => sum + group.length, 0) > MAX_EXPLICIT_FUSION_VOLUMES) {
    throw new StepGeometryError("Boolean fuse selection exceeds the 32-body browser limit.");
  }
  if (requestedGroups.some((group) => group.length < 2)) throw new StepGeometryError("Each Boolean fuse group must contain at least two STEP solid bodies.");
  const matchedTags = volumeTagsForBodies(gmsh, requestedGroups.flat(), {
    missing: "Could not identify a selected Boolean-fuse body in the imported STEP model.",
    ambiguous: "Two bodies of the STEP file have the same place, size and volume, so the ones to fuse cannot be told apart. Remove the duplicate body in CAD."
  });
  let offset = 0;
  const taggedGroups = requestedGroups.map((group) => matchedTags.slice(offset, offset += group.length));

  for (const tags of taggedGroups) {
    const [firstTag, ...restTags] = tags;
    let fused: number[];
    try {
      fused = gmsh.model.occ.fuse([3, firstTag!], restTags.flatMap((tag) => [3, tag])).outDimTags;
      gmsh.model.occ.synchronize();
    } catch (error) {
      try {
        gmsh.model.occ.synchronize();
      } catch {
        /* preserve the original OCC error below */
      }
      throw new StepGeometryError(`Boolean fuse failed for the selected STEP bodies: ${error instanceof Error ? error.message : "OpenCASCADE union failed."}`);
    }
    if (fused.length !== 2) {
      throw new StepGeometryError("Boolean fuse did not join every selected STEP body. Confirm that each selected body pair touches or overlaps.");
    }
    // Gmsh reports no input-to-output map for a union, but one group makes one
    // volume. Fused bodies share one material (checked before meshing), so the
    // first name stands for all of them.
    const name = bodyNames?.get(firstTag!);
    for (const tag of tags) bodyNames?.delete(tag);
    if (name !== undefined) bodyNames!.set(fused[1]!, name);
  }

  return { inputVolumeCount: volumeTags.length, fusedVolumeCount: entityTags(gmsh, 3).length };
}

/**
 * Boolean fragments (OCC general fuse) of every imported volume: touching
 * bodies share one conformal interface, so the mesh stays one connected
 * component, while each body remains its own volume. Overlapping bodies would
 * leave an intersection volume owned by two bodies, which has no single
 * material, so they are rejected.
 */
function fragmentStepVolumesConformally(gmsh: GmshApi, bodyNames: Map<number, string>): void {
  const volumeTags = entityTags(gmsh, 3);
  if (volumeTags.length < 2) return;
  const [firstTag, ...restTags] = volumeTags;
  let outDimTagsMap: number[][];
  try {
    ({ outDimTagsMap } = gmsh.model.occ.fragment([3, firstTag!], restTags.flatMap((tag) => [3, tag])));
    gmsh.model.occ.synchronize();
  } catch (error) {
    throw new StepGeometryError(`Could not join the STEP bodies at their shared faces: ${error instanceof Error ? error.message : "OpenCASCADE fragment failed."}`);
  }
  const sourceCountByVolume = new Map<number, number>();
  for (const tag of outDimTagsMap.flatMap(volumeTagsIn)) sourceCountByVolume.set(tag, (sourceCountByVolume.get(tag) ?? 0) + 1);
  if ([...sourceCountByVolume.values()].some((count) => count > 1)) {
    throw new StepGeometryError(
      `Two or more STEP bodies overlap. Per-body materials need bodies that touch without interpenetrating; remove the overlap in CAD or ${ONE_MATERIAL_ACTION}`
    );
  }
  const inputNames = volumeTags.map((tag) => bodyNames.get(tag));
  bodyNames.clear();
  inputNames.forEach((name, input) => {
    for (const tag of volumeTagsIn(outDimTagsMap[input] ?? [])) if (name !== undefined) bodyNames.set(tag, name);
  });
}

function volumeTagsIn(dimTags: readonly number[]): number[] {
  return dimTags.filter((_value, index) => index % 2 === 1 && dimTags[index - 1] === 3);
}

/** Every body's volume tag and name. */
function volumeBodyNames(gmsh: GmshApi, identities: readonly StepBodyIdentity[]): Map<number, string> {
  const tags = volumeTagsForBodies(gmsh, identities.map((identity) => identity.shape), {
    missing: unidentifiedBodyError("missing").message,
    ambiguous: unidentifiedBodyError("ambiguous").message
  });
  return new Map(tags.map((tag, index) => [tag, identities[index]!.name]));
}

function unidentifiedBodyError(reason: StepBodyMatchError["reason"]): StepGeometryError {
  return new StepGeometryError(reason === "missing"
    ? `Could not match a meshed STEP volume to its source body, so per-body materials cannot be applied; ${ONE_MATERIAL_ACTION}`
    : `Two bodies of the STEP file have the same place, size and volume, so their materials cannot be told apart. Remove the duplicate body in CAD or ${ONE_MATERIAL_ACTION}`);
}

/** The volume of each body, in order; bodies that cannot be told apart are an error, never a guess. */
function volumeTagsForBodies(gmsh: GmshApi, bodies: readonly StepBodyShape[], messages: Record<StepBodyMatchError["reason"], string>): number[] {
  const volumeTags = entityTags(gmsh, 3);
  try {
    return matchStepBodies(bodies, volumeTags.map((tag) => volumeShape(gmsh, tag))).map((index) => volumeTags[index]!);
  } catch (error) {
    if (error instanceof StepBodyMatchError) throw new StepGeometryError(messages[error.reason]);
    throw error;
  }
}

function entityBounds(gmsh: GmshApi, dimension: 2 | 3, tag: number): StepBodyBounds {
  const { xmin, ymin, zmin, xmax, ymax, zmax } = gmsh.model.getBoundingBox(dimension, tag);
  return { min: [xmin, ymin, zmin], max: [xmax, ymax, zmax] };
}

function volumeShape(gmsh: GmshApi, tag: number): StepBodyShape {
  const { x, y, z } = gmsh.model.occ.getCenterOfMass(3, tag);
  return { ...entityBounds(gmsh, 3, tag), volume: Math.abs(gmsh.model.occ.getMass(3, tag).mass), centroid: [x, y, z] };
}

function retainStructuralStepVolumes(gmsh: GmshApi, structuralBodies: StepBodyShape[]): void {
  const volumeTags = entityTags(gmsh, 3);
  if (volumeTags.length === 0) return;
  if (structuralBodies.length >= volumeTags.length) return;
  const retained = new Set(volumeTagsForBodies(gmsh, structuralBodies, {
    missing: "Could not identify the selected structural body in the imported STEP model.",
    ambiguous: "Two bodies of the STEP file have the same place, size and volume, so the supported one cannot be told apart. Remove the duplicate body in CAD."
  }));

  const removeDimTags = volumeTags.filter((tag) => !retained.has(tag)).flatMap((tag) => [3, tag]);
  if (removeDimTags.length === 0) return;
  gmsh.model.occ.remove(removeDimTags, true);
  gmsh.model.occ.synchronize();
  if (entityTags(gmsh, 3).length !== retained.size) {
    throw new StepGeometryError("Could not isolate the selected structural STEP body for meshing.");
  }
}

/**
 * Inspect STEP topology in the same OpenCASCADE/Gmsh stack used by production
 * meshing. Generating only the surface mesh catches malformed face wires (the
 * exact "1D mesh ... not forming a closed loop" failure) without paying for a
 * tetrahedral mesh.
 */
export async function inspectStepGeometry(stepContent: Uint8Array | string): Promise<StepGeometryInspection> {
  return (await inspectStepGeometrySession(stepContent, false)).inspection;
}

/**
 * Inspect STEP topology and retain the already-generated surface mesh. This is
 * the robust preview fallback for valid STEP solids that occt-import-js can
 * read topologically but returns without any vertex positions (notably large
 * faceted B-Reps exported from triangle meshes).
 */
export async function inspectStepGeometryWithPreview(stepContent: Uint8Array | string): Promise<StepGeometryInspectionWithPreview> {
  return inspectStepGeometrySession(stepContent, true);
}

async function inspectStepGeometrySession(
  stepContent: Uint8Array | string,
  includePreview: boolean
): Promise<StepGeometryInspectionWithPreview> {
  assertBoundedStepInput(stepContent);
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  quietLogger(gmsh);
  try {
    gmsh.FS.writeFile("/inspect.step", stepContent);
    try {
      gmsh.model.occ.importShapes("/inspect.step", false);
      gmsh.model.occ.synchronize();
    } catch (error) {
      return { inspection: {
        status: "invalid",
        volumeCount: 0,
        surfaceCount: 0,
        orphanSurfaceCount: 0,
        openBoundaryCurveCount: 0,
        surfaceMeshValid: false,
        repairable: false,
        issue: "import_failed",
        message: `This STEP file could not be read. It may be damaged; export it again. (${messageOf(error)})`
      } };
    }

    const volumeCount = entityTags(gmsh, 3).length;
    const surfaceCount = entityTags(gmsh, 2).length;
    if (volumeCount === 0 && surfaceCount === 0) {
      return { inspection: {
        status: "invalid",
        volumeCount: 0,
        surfaceCount: 0,
        orphanSurfaceCount: 0,
        openBoundaryCurveCount: 0,
        surfaceMeshValid: false,
        repairable: false,
        issue: "import_failed",
        message: "The STEP file contains no usable solid or surface geometry."
      } };
    }
    const orphanSurfaceCount = orphanSurfaceTags(gmsh).length;
    const openBoundaryCurveCount = openBoundaryCurveTags(gmsh).length;
    let surfaceMeshValid = true;
    let surfaceMeshError = "";
    try {
      gmsh.model.mesh.generate(2);
    } catch (error) {
      surfaceMeshValid = false;
      surfaceMeshError = messageOf(error);
    }

    if (!surfaceMeshValid) {
      return { inspection: {
        status: "open_shell",
        volumeCount,
        surfaceCount,
        orphanSurfaceCount,
        openBoundaryCurveCount,
        surfaceMeshValid,
        repairable: false,
        issue: "invalid_surface_loop",
        message: `Open or invalid STEP surface detected: ${surfaceMeshError}`
      } };
    }
    const surfacePreview = includePreview ? stepSurfacePreviewFromGmsh(gmsh) : undefined;
    if (volumeCount === 0) {
      return { inspection: {
        status: "open_shell",
        volumeCount,
        surfaceCount,
        orphanSurfaceCount,
        openBoundaryCurveCount,
        surfaceMeshValid,
        repairable: false,
        issue: "no_solid_volume",
        message: "The STEP file contains an open surface shell instead of a closed solid volume."
      }, ...(surfacePreview ? { surfacePreview } : {}) };
    }
    if (hasDegenerateVolumes(gmsh)) {
      return { inspection: {
        status: "invalid",
        volumeCount,
        surfaceCount,
        orphanSurfaceCount,
        openBoundaryCurveCount,
        surfaceMeshValid,
        repairable: false,
        issue: "degenerate_volume",
        message: "The STEP file contains a zero-volume or degenerate solid body."
      }, ...(surfacePreview ? { surfacePreview } : {}) };
    }
    if (orphanSurfaceCount > 0) {
      return { inspection: {
        status: "open_shell",
        volumeCount,
        surfaceCount,
        orphanSurfaceCount,
        openBoundaryCurveCount,
        surfaceMeshValid,
        repairable: false,
        issue: "orphan_surfaces",
        message: `The STEP file contains ${orphanSurfaceCount.toLocaleString()} open surface ${orphanSurfaceCount === 1 ? "sheet" : "sheets"} that do not belong to a solid volume.`
      }, ...(surfacePreview ? { surfacePreview } : {}) };
    }
    return { inspection: {
      status: "solid",
      volumeCount,
      surfaceCount,
      orphanSurfaceCount: 0,
      // Periodic/seam curves on otherwise valid OCC solids do not always
      // cancel in getBoundary(combined=true). A real volume plus a successful
      // 2D mesh is the authoritative health gate; retain the count only as a
      // diagnostic instead of false-flagging healthy fillets/cylinders.
      openBoundaryCurveCount,
      surfaceMeshValid: true,
      repairable: false
    }, ...(surfacePreview ? { surfacePreview } : {}) };
  } finally {
    safeFinalize(gmsh);
  }
}

/** Build one render mesh per imported solid while preserving B-Rep surface ranges. */
export function stepSurfacePreviewFromGmsh(gmsh: GmshApi): StepSurfacePreview {
  const nodes = gmsh.model.mesh.getNodes();
  if (nodes.nodeTags.length > 1_000_000 || nodes.coord.length > 3_000_000) throw new StepGeometryError("STEP surface preview exceeds the browser node limit.");
  const coordinateOffsetByTag = new Map<number, number>();
  nodes.nodeTags.forEach((tag, index) => coordinateOffsetByTag.set(tag, index * 3));

  const allSurfaceTags = entityTags(gmsh, 2).sort((left, right) => left - right);
  if (allSurfaceTags.length > 20_000) throw new StepGeometryError("STEP surface preview exceeds the browser face limit.");
  const claimedSurfaceTags = new Set<number>();
  const surfaceGroups = entityTags(gmsh, 3)
    .sort((left, right) => left - right)
    .map((volumeTag) => {
      const boundary = gmsh.model.getBoundary([3, volumeTag], false, true, false).outDimTags;
      const surfaces: Array<{ tag: number; reversed: boolean }> = [];
      for (let index = 0; index + 1 < boundary.length; index += 2) {
        if (boundary[index] !== 2) continue;
        const signedTag = boundary[index + 1]!;
        const tag = Math.abs(signedTag);
        surfaces.push({ tag, reversed: signedTag < 0 });
        claimedSurfaceTags.add(tag);
      }
      return {
        name: `STEP body ${volumeTag}`,
        surfaces: [...new Map(surfaces.map((surface) => [surface.tag, surface])).values()].sort((left, right) => left.tag - right.tag)
      };
    })
    .filter((group) => group.surfaces.length > 0);

  const unclaimed = allSurfaceTags.filter((tag) => !claimedSurfaceTags.has(tag));
  if (unclaimed.length > 0 || surfaceGroups.length === 0) {
    surfaceGroups.push({
      name: surfaceGroups.length === 0 ? "STEP body" : "STEP surfaces",
      surfaces: (unclaimed.length ? unclaimed : allSurfaceTags).map((tag) => ({ tag, reversed: false }))
    });
  }

  const meshes: StepSurfacePreviewMesh[] = [];
  for (const group of surfaceGroups) {
    const positions: number[] = [];
    const indices: number[] = [];
    const localIndexByNodeTag = new Map<number, number>();
    const faceRanges: StepSurfacePreviewMesh["faceRanges"] = [];

    const localIndexForNode = (nodeTag: number): number => {
      const existing = localIndexByNodeTag.get(nodeTag);
      if (existing !== undefined) return existing;
      const coordinateOffset = coordinateOffsetByTag.get(nodeTag);
      if (coordinateOffset === undefined) throw new StepGeometryError(`Gmsh surface mesh references missing node ${nodeTag}.`);
      const localIndex = positions.length / 3;
      positions.push(
        nodes.coord[coordinateOffset] ?? 0,
        nodes.coord[coordinateOffset + 1] ?? 0,
        nodes.coord[coordinateOffset + 2] ?? 0
      );
      localIndexByNodeTag.set(nodeTag, localIndex);
      return localIndex;
    };

    for (const surface of group.surfaces) {
      const triangleNodes = gmsh.model.mesh.getElementsByType(2, surface.tag).nodeTags;
      if (indices.length + triangleNodes.length > 3_000_000) throw new StepGeometryError("STEP surface preview exceeds the browser triangle limit.");
      const first = indices.length / 3;
      for (let offset = 0; offset + 2 < triangleNodes.length; offset += 3) {
        const firstNode = localIndexForNode(triangleNodes[offset]!);
        const secondNode = localIndexForNode(triangleNodes[offset + 1]!);
        const thirdNode = localIndexForNode(triangleNodes[offset + 2]!);
        if (surface.reversed) indices.push(firstNode, thirdNode, secondNode);
        else indices.push(firstNode, secondNode, thirdNode);
      }
      const last = indices.length / 3 - 1;
      if (last >= first) faceRanges.push({ first, last });
    }

    if (indices.length > 0) {
      meshes.push({
        name: group.name,
        positions: Float32Array.from(positions),
        indices: Uint32Array.from(indices),
        faceRanges
      });
    }
  }

  if (meshes.length === 0) {
    throw new StepGeometryError("Gmsh surface inspection did not produce renderable triangles.");
  }
  return { meshes };
}

/** Heal/sew an uploaded STEP shell, cap closed free-edge loops, and export it. */
export async function repairStepGeometry(stepContent: Uint8Array | string): Promise<StepGeometryRepairResult> {
  assertBoundedStepInput(stepContent);
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  quietLogger(gmsh);
  try {
    gmsh.FS.writeFile("/repair-input.step", stepContent);
    gmsh.model.occ.importShapes("/repair-input.step", false);
    gmsh.model.occ.synchronize();
    const repair = repairImportedStepGeometry(gmsh, "explicit", true);
    if (repair.repairedVolumeCount === 0) {
      throw new StepGeometryError("The open STEP surfaces could not be joined into a closed solid volume.");
    }
    try {
      gmsh.model.mesh.generate(2);
    } catch (error) {
      throw new StepGeometryError(`The repaired STEP still has an invalid surface loop: ${messageOf(error)}`);
    }
    gmsh.write("/repaired.step");
    const content = gmsh.FS.readFile("/repaired.step");
    const stepBytes = typeof content === "string" ? new TextEncoder().encode(content) : Uint8Array.from(content);
    return {
      stepContent: stepBytes,
      repair,
      inspection: {
        status: "solid",
        volumeCount: repair.repairedVolumeCount,
        surfaceCount: entityTags(gmsh, 2).length,
        orphanSurfaceCount: repair.repairedOrphanSurfaceCount,
        openBoundaryCurveCount: repair.repairedOpenBoundaryCurveCount,
        surfaceMeshValid: true,
        repairable: false
      }
    };
  } finally {
    safeFinalize(gmsh);
  }
}

const MAX_EXPLICIT_CAPS = 16;

function repairImportedStepGeometry(
  gmsh: GmshApi,
  profile: StepGeometryRepairReport["profile"],
  allowSurfacePatches: boolean
): StepGeometryRepairReport {
  const originalVolumeCount = entityTags(gmsh, 3).length;
  const originalOpenBoundaryCurveCount = openBoundaryCurveTags(gmsh).length;
  const originalOrphanSurfaceCount = orphanSurfaceTags(gmsh).length;
  const originalVolumeMm3 = occVolume(gmsh);
  const originalBoundsDiagonal = modelBoundingBoxDiagonal(gmsh);
  // STEP coordinates in this app are millimetres. Ordinary automatic repair
  // only closes exporter-scale cracks. Quality repair may remove sliver edges
  // up to 0.05 mm, but retains the strict automatic bounds/volume-change
  // guards and never invents a cap. The explicit profile is user-requested.
  const toleranceMm = profile === "automatic"
    ? Math.min(0.01, Math.max(1e-8, originalBoundsDiagonal * 1e-5))
    : Math.min(0.05, Math.max(1e-7, originalBoundsDiagonal * 1e-3));
  gmsh.model.occ.healShapes([], toleranceMm, true, true, true, true, true);
  gmsh.model.occ.synchronize();

  let cappedSurfaceCount = 0;
  // Surface filling invents geometry, so it is never part of the automatic
  // meshing fallback. It is reserved for the explicit Fix model action, whose
  // UI warns that the repaired shape must be reviewed and resets setup tied to
  // the old face ids.
  if (allowSurfacePatches && entityTags(gmsh, 3).length === 0) {
    const loops = orderedOpenBoundaryLoops(gmsh).slice(0, MAX_EXPLICIT_CAPS);
    for (const loop of loops) {
      try {
        const wire = gmsh.model.occ.addWire(loop, -1, true);
        try {
          // Preserve planar openings exactly whenever possible. Generic
          // surface filling can bow beyond the source bounds, so it is only a
          // fallback for genuinely non-planar boundary loops.
          gmsh.model.occ.addPlaneSurface([wire]);
        } catch {
          gmsh.model.occ.addSurfaceFilling(wire);
        }
        cappedSurfaceCount += 1;
      } catch {
        // Some free-edge graphs are not valid closed wires. Leave those for
        // the final validation, which returns a clear user-facing error.
      }
    }
    if (cappedSurfaceCount > 0) {
      gmsh.model.occ.healShapes([], toleranceMm, true, true, true, true, true);
      gmsh.model.occ.synchronize();
    }
  }

  const repairedVolumeCount = entityTags(gmsh, 3).length;
  const repairedOpenBoundaryCurveCount = openBoundaryCurveTags(gmsh).length;
  const repairedOrphanSurfaceCount = orphanSurfaceTags(gmsh).length;
  if (repairedVolumeCount === 0) {
    throw stepGeometryNoRepairedVolumeError(originalVolumeCount, toleranceMm);
  }
  if (repairedOrphanSurfaceCount > 0) {
    throw new StepGeometryError(`CAD healing left ${repairedOrphanSurfaceCount.toLocaleString()} open surface ${repairedOrphanSurfaceCount === 1 ? "sheet" : "sheets"} outside the repaired solid.`);
  }
  if (hasDegenerateVolumes(gmsh)) {
    throw new StepGeometryError("CAD healing produced one or more zero-volume or degenerate solid bodies.");
  }
  const repairedVolumeMm3 = occVolume(gmsh);
  const repairedBoundsDiagonal = modelBoundingBoxDiagonal(gmsh);
  const minimumMeaningfulVolumeMm3 = Math.max(repairedBoundsDiagonal ** 3 * 1e-12, 1e-12);
  if (repairedVolumeMm3 === undefined || repairedVolumeMm3 <= minimumMeaningfulVolumeMm3) {
    throw new StepGeometryError("CAD healing produced a zero-volume or degenerate solid, so the model is not safe to simulate.");
  }
  const relativeBoundsChange = relativeChange(originalBoundsDiagonal, repairedBoundsDiagonal);
  const relativeVolumeChange = originalVolumeMm3 !== undefined
    ? relativeChange(originalVolumeMm3, repairedVolumeMm3)
    : undefined;
  const isAutomatic = profile !== "explicit";
  const maxBoundsChange = isAutomatic ? 0.005 : 0.02;
  const maxVolumeChange = isAutomatic ? 0.01 : 0.05;
  if (relativeBoundsChange > maxBoundsChange || (relativeVolumeChange !== undefined && relativeVolumeChange > maxVolumeChange)) {
    throw new StepGeometryError(
      `${isAutomatic ? "Automatic" : "Requested"} CAD healing changed the model too much (bounds ${(relativeBoundsChange * 100).toFixed(2)}%` +
        `${relativeVolumeChange !== undefined ? `, volume ${(relativeVolumeChange * 100).toFixed(2)}%` : ""}). ` +
        "Repair the source CAD and upload it again."
    );
  }
  return {
    method: cappedSurfaceCount > 0 ? "heal_and_cap" : "heal",
    profile,
    toleranceMm,
    cappedSurfaceCount,
    originalVolumeCount,
    repairedVolumeCount,
    originalOpenBoundaryCurveCount,
    repairedOpenBoundaryCurveCount,
    originalOrphanSurfaceCount,
    repairedOrphanSurfaceCount,
    ...(originalVolumeMm3 !== undefined ? { originalVolumeMm3 } : {}),
    repairedVolumeMm3,
    ...(relativeVolumeChange !== undefined ? { relativeVolumeChange } : {}),
    relativeBoundsChange
  };
}

function occVolume(gmsh: GmshApi): number | undefined {
  const volumes = entityTags(gmsh, 3);
  if (volumes.length === 0) return undefined;
  try {
    return volumes.reduce((total, tag) => total + Math.abs(gmsh.model.occ.getMass(3, tag).mass), 0);
  } catch {
    return undefined;
  }
}

function hasDegenerateVolumes(gmsh: GmshApi): boolean {
  const volumes = entityTags(gmsh, 3);
  if (volumes.length === 0) return false;
  const minimumMeaningfulVolume = Math.max(modelBoundingBoxDiagonal(gmsh) ** 3 * 1e-12, 1e-12);
  try {
    return volumes.some((tag) => Math.abs(gmsh.model.occ.getMass(3, tag).mass) <= minimumMeaningfulVolume);
  } catch {
    return true;
  }
}

function relativeChange(before: number, after: number): number {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return Infinity;
  return Math.abs(after - before) / Math.max(Math.abs(before), 1e-12);
}

function modelBoundingBoxDiagonal(gmsh: GmshApi): number {
  try {
    const bounds = gmsh.model.getBoundingBox(-1, -1);
    return Math.max(Math.hypot(bounds.xmax - bounds.xmin, bounds.ymax - bounds.ymin, bounds.zmax - bounds.zmin), 1e-4);
  } catch {
    return 1;
  }
}

function openBoundaryCurveTags(gmsh: GmshApi): number[] {
  const surfaces = entityTags(gmsh, 2);
  if (surfaces.length === 0) return [];
  try {
    const boundary = gmsh.model.getBoundary(surfaces.flatMap((tag) => [2, tag]), true, true, false).outDimTags;
    const tags = new Set<number>();
    for (let index = 1; index < boundary.length; index += 2) tags.add(Math.abs(boundary[index]!));
    return [...tags];
  } catch {
    return [];
  }
}

function orphanSurfaceTags(gmsh: GmshApi): number[] {
  const allSurfaces = entityTags(gmsh, 2);
  if (allSurfaces.length === 0) return [];
  const volumeBoundarySurfaces = new Set<number>();
  for (const volumeTag of entityTags(gmsh, 3)) {
    try {
      for (const loop of gmsh.model.occ.getSurfaceLoops(volumeTag).surfaceTags) {
        for (const surfaceTag of loop) volumeBoundarySurfaces.add(Math.abs(surfaceTag));
      }
    } catch {
      // A volume whose OCC boundary cannot be queried is not safe to accept;
      // its surfaces remain absent from the set and are reported as orphaned.
    }
  }
  return allSurfaces.filter((tag) => !volumeBoundarySurfaces.has(tag));
}

function orderedOpenBoundaryLoops(gmsh: GmshApi): number[][] {
  const curveTags = openBoundaryCurveTags(gmsh);
  const endpoints = new Map<number, [number, number] | null>();
  const curvesAtPoint = new Map<number, number[]>();
  for (const curveTag of curveTags) {
    const boundary = gmsh.model.getBoundary([1, curveTag], false, false, false).outDimTags;
    const points: number[] = [];
    for (let index = 1; index < boundary.length; index += 2) {
      const point = Math.abs(boundary[index]!);
      if (!points.includes(point)) points.push(point);
    }
    if (points.length <= 1) {
      endpoints.set(curveTag, null); // A periodic curve is a complete loop by itself.
      continue;
    }
    const pair: [number, number] = [points[0]!, points[1]!];
    endpoints.set(curveTag, pair);
    for (const point of pair) curvesAtPoint.set(point, [...(curvesAtPoint.get(point) ?? []), curveTag]);
  }

  const unvisited = new Set(curveTags);
  const loops: number[][] = [];
  for (const startCurve of curveTags) {
    if (!unvisited.has(startCurve)) continue;
    const startEndpoints = endpoints.get(startCurve);
    if (startEndpoints === null) {
      unvisited.delete(startCurve);
      loops.push([startCurve]);
      continue;
    }
    if (!startEndpoints) continue;
    const [startPoint, nextPoint] = startEndpoints;
    const loop = [startCurve];
    unvisited.delete(startCurve);
    let currentPoint = nextPoint;
    let closed = currentPoint === startPoint;
    while (!closed && loop.length <= curveTags.length) {
      const nextCurve = (curvesAtPoint.get(currentPoint) ?? []).find((tag) => unvisited.has(tag));
      if (nextCurve === undefined) break;
      const nextEndpoints = endpoints.get(nextCurve);
      if (!nextEndpoints) break;
      loop.push(nextCurve);
      unvisited.delete(nextCurve);
      currentPoint = nextEndpoints[0] === currentPoint ? nextEndpoints[1] : nextEndpoints[0];
      closed = currentPoint === startPoint;
    }
    if (closed) loops.push(loop);
  }
  return loops;
}

function addPerSurfacePhysicalGroups(gmsh: GmshApi, bodyNameByVolume?: ReadonlyMap<number, string>): void {
  for (const tag of entityTags(gmsh, 2)) {
    // A fragmented interface bounds two volumes; it is interior to the solid
    // and must not become a boundary facet set.
    if (bodyNameByVolume && gmsh.model.getAdjacencies(2, tag).upward.length > 1) continue;
    const physical = gmsh.model.addPhysicalGroup(2, [tag], -1);
    gmsh.model.setPhysicalName(2, physical, `surface_${tag}`);
  }
  // Volume group so gmsh still writes the volume elements once physical
  // groups exist (only physical entities are saved by default).
  const volumeTags = entityTags(gmsh, 3);
  if (volumeTags.length === 0) return;
  if (!bodyNameByVolume) {
    const physical = gmsh.model.addPhysicalGroup(3, volumeTags, -1);
    gmsh.model.setPhysicalName(3, physical, "solid");
    return;
  }
  const tagsByName = new Map<string, number[]>();
  for (const tag of volumeTags) {
    const name = bodyNameByVolume.get(tag)!;
    tagsByName.set(name, [...(tagsByName.get(name) ?? []), tag]);
  }
  for (const [name, tags] of tagsByName) {
    const physical = gmsh.model.addPhysicalGroup(3, tags, -1);
    gmsh.model.setPhysicalName(3, physical, name);
  }
}

/** Same 0.45 lower clamp the STEP preset path applies to the global size. */
const LOCAL_SIZE_MIN_CLAMP_FACTOR = 0.45;

/**
 * Plan 036 R2.2: one Distance + Threshold field per matched face, combined
 * with Min and installed as the background mesh field. The threshold grows
 * linearly from the local size on the face to Mesh.CharacteristicLengthMax
 * (the global size) over localSizeThresholdDistance(). Rules no finer than
 * the global size, or whose face cannot be identified, are reported instead
 * of applied. Requires the OpenCASCADE kernel (areas and centroids).
 */
function applyLocalSizeFields(gmsh: GmshApi, targets: readonly LocalSizeTarget[]): LocalSizingReport {
  const globalSize = gmsh.option.getNumber("Mesh.CharacteristicLengthMax").value;
  const report: LocalSizingReport = { globalSize, growthRate: LOCAL_MESH_SIZE_GROWTH_RATE, applied: [], unmatched: [] };
  const finer: LocalSizeTarget[] = [];
  for (const target of targets) {
    if (Number.isFinite(target.size) && target.size > 0 && Number.isFinite(globalSize) && target.size >= globalSize) {
      report.unmatched.push({ targetId: target.id, faceId: target.faceId, reason: "not_finer_than_global" });
    } else {
      finer.push(target);
    }
  }
  if (!finer.length) return report;

  const surfaces: LocalSizeSurfaceDescriptor[] = [];
  const modelBounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const tag of entityTags(gmsh, 2)) {
    try {
      const center = gmsh.model.occ.getCenterOfMass(2, tag);
      const bounds = entityBounds(gmsh, 2, tag);
      surfaces.push({ tag, area: gmsh.model.occ.getMass(2, tag).mass, centroid: [center.x, center.y, center.z], bounds });
      for (let axis = 0; axis < 3; axis += 1) {
        modelBounds.min[axis] = Math.min(modelBounds.min[axis]!, bounds.min[axis]!);
        modelBounds.max[axis] = Math.max(modelBounds.max[axis]!, bounds.max[axis]!);
      }
    } catch {
      // Built-in .geo kernel surfaces have no OCC mass properties; they cannot be matched.
    }
  }
  const diagonal = Math.hypot(...modelBounds.max.map((value, axis) => value - modelBounds.min[axis]!));
  const { matches, unmatched } = matchLocalSizeSurfaces(surfaces, finer, diagonal);
  report.unmatched.push(...unmatched);
  if (!matches.length) return report;

  const field = gmsh.model.mesh.field;
  const thresholdTags: number[] = [];
  const surfaceByTag = new Map(surfaces.map((surface) => [surface.tag, surface]));
  for (const match of matches) {
    const faceDiagonal = Math.max(...match.surfaceTags.map((tag) => {
      const bounds = surfaceByTag.get(tag)!.bounds;
      return Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
    }));
    const distance = field.add("Distance");
    setFieldNumbers(field, distance, ["SurfacesList", "FacesList"], match.surfaceTags);
    field.setNumber(distance, "Sampling", localSizeDistanceSampling(faceDiagonal, match.size));
    const threshold = field.add("Threshold");
    setFieldNumber(field, threshold, ["InField", "IField"], distance);
    setFieldNumber(field, threshold, ["SizeMin", "LcMin"], match.size);
    setFieldNumber(field, threshold, ["SizeMax", "LcMax"], globalSize);
    field.setNumber(threshold, "DistMin", 0);
    field.setNumber(threshold, "DistMax", localSizeThresholdDistance(match.size, globalSize));
    thresholdTags.push(threshold);
    report.applied.push(match);
  }
  const minimum = field.add("Min");
  field.setNumbers(minimum, "FieldsList", thresholdTags);
  field.setAsBackgroundMesh(minimum);
  // Without this, gmsh also interpolates the fine hole-edge curve sizes
  // linearly across each whole surface and volume, so the refined region is
  // set by the face layout instead of the threshold distance (measured on the
  // plate benchmark: 2-5x the threshold band's elements, varying with the
  // global size). The background field then owns the size everywhere: the
  // threshold returns the global size beyond its distance, which equals the
  // preset path's CharacteristicLengthMax.
  gmsh.option.setNumber("Mesh.CharacteristicLengthExtendFromBoundary", 0);
  const smallest = Math.min(...matches.map((match) => match.size));
  const currentMin = gmsh.option.getNumber("Mesh.CharacteristicLengthMin").value;
  if (!(currentMin <= smallest * LOCAL_SIZE_MIN_CLAMP_FACTOR)) {
    gmsh.option.setNumber("Mesh.CharacteristicLengthMin", smallest * LOCAL_SIZE_MIN_CLAMP_FACTOR);
  }
  return report;
}

/** Gmsh renamed field options in 4.11 (FacesList → SurfacesList, IField → InField, LcMin → SizeMin); accept either. */
function setFieldNumber(field: GmshApi["model"]["mesh"]["field"], tag: number, names: readonly string[], value: number): void {
  let lastError: unknown;
  for (const name of names) {
    try {
      field.setNumber(tag, name, value);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function setFieldNumbers(field: GmshApi["model"]["mesh"]["field"], tag: number, names: readonly string[], values: number[]): void {
  let lastError: unknown;
  for (const name of names) {
    try {
      field.setNumbers(tag, name, values);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function entityTags(gmsh: GmshApi, dimension: number): number[] {
  const flat = gmsh.model.getEntities(dimension).dimTags;
  const tags: number[] = [];
  for (let index = 1; index < flat.length; index += 2) {
    tags.push(flat[index]!);
  }
  return tags;
}

/**
 * Min signed inverse condition number across all volume elements, measured on
 * the final (possibly order-elevated) mesh. Best effort: quality queries are
 * diagnostics only, so any binding hiccup degrades to undefined.
 */
function minSICNQuality(gmsh: GmshApi): number | undefined {
  try {
    let min: number | undefined;
    for (const typeCode of [4, 11]) {
      const elements = gmsh.model.mesh.getElementsByType(typeCode);
      const tags = Array.from(elements.elementTags ?? []);
      if (tags.length === 0) continue;
      const qualities = gmsh.model.mesh.getElementQualities(tags, "minSICN").elementsQuality;
      for (const quality of qualities) {
        if (min === undefined || quality < min) min = quality;
      }
    }
    return min;
  } catch {
    return undefined;
  }
}

function tetElementCount(gmsh: GmshApi): number {
  let count = 0;
  for (const typeCode of [4, 11]) {
    count += gmsh.model.mesh.getElementsByType(typeCode).elementTags.length;
  }
  return count;
}

function optimizeLinearMeshWithNetgen(gmsh: GmshApi): void {
  try {
    gmsh.model.mesh.optimize("Netgen");
  } catch (error) {
    const crash = new Error(`gmsh Netgen optimizer crashed: ${messageOf(error)}`);
    crash.name = NETGEN_CRASH_ERROR_NAME;
    throw crash;
  }
}

/** Refuses before meshing only what the estimate puts well past the budget; the generated mesh decides the rest. */
function assertEstimateWithinNodeBudget(gmsh: GmshApi, sizeMm: number, elementOrder: 1 | 2): void {
  const part = partShape(gmsh);
  const estimate = estimateMeshSize({ ...part, globalSize: sizeMm });
  const nodeCount = elementOrder === 2 ? estimate.tet10Nodes : estimate.tet4Nodes;
  if (nodeCount > BUDGET_ESTIMATE_TOLERANCE * meshNodeBudget(part)) throw nodeBudgetError(part, nodeCount, sizeMm, elementOrder);
}

function assertWithinNodeBudget(gmsh: GmshApi, sizeMm: number | undefined, elementOrder: 1 | 2): void {
  const cornerNodes = gmsh.model.mesh.getNodes().nodeTags.length;
  // A quadratic mesh adds one node per edge, and a tetrahedral mesh has
  // nodes + tetrahedra + half its boundary triangles edges (Euler).
  const nodeCount = elementOrder === 1
    ? cornerNodes
    : 2 * cornerNodes + tetElementCount(gmsh) + Math.round(gmsh.model.mesh.getElementsByType(2).elementTags.length / 2);
  const part = partShape(gmsh);
  if (nodeCount > meshNodeBudget(part)) throw nodeBudgetError(part, nodeCount, sizeMm ?? part.diagonal / 10, elementOrder);
}

const BUDGET_ESTIMATE_TOLERANCE = 1.3;

function nodeBudgetError(part: PartShape, nodeCount: number, sizeMm: number, elementOrder: 1 | 2): MeshNodeBudgetError {
  return new MeshNodeBudgetError(nodeCount, meshNodeBudget(part), sizeMm, sizeWithinNodeBudget(part, sizeMm, elementOrder, nodeCount));
}

function partShape(gmsh: GmshApi): PartShape {
  const total = (dimension: 2 | 3) => entityTags(gmsh, dimension).reduce((sum, tag) => sum + Math.abs(gmsh.model.occ.getMass(dimension, tag).mass), 0);
  return { volume: total(3), surfaceArea: total(2), diagonal: modelBoundingBoxDiagonal(gmsh) };
}

/** Gmsh's Tet10 numbering: which two corners each mid-side node lies between. */
const TET10_MIDSIDE_CORNERS = [[0, 1], [1, 2], [0, 2], [0, 3], [2, 3], [1, 3]] as const;
/** Straightening an edge changes the elements around it, so a few passes may follow. */
const MAX_STRAIGHTENING_PASSES = 4;

/**
 * Curved elevation snaps Tet10 mid-side nodes onto the CAD surface, which
 * inverts elements on thin or bent regions (measured minSICN -0.29 on a 3 mm
 * bent shell whose linear mesh scores +0.31). Straight edges keep quadratic
 * elements with the linear mesh's quality at the cost of linearized curved
 * boundaries, so only the elements that need them lose the curve, and the
 * whole mesh does only when that is not enough.
 */
function straightenWhereCurvingFails(gmsh: GmshApi, qualityMinSICN: number | undefined): QuadraticMeshQuality {
  if (qualityMinSICN === undefined || qualityMinSICN >= MESH_QUALITY_REJECT_MIN_SICN) return { elevation: "curved", ...(qualityMinSICN !== undefined ? { qualityMinSICN } : {}) };
  const straightenedEdgeCount = straightenFailingElements(gmsh);
  const partly = minSICNQuality(gmsh);
  if (partly !== undefined && partly >= MESH_QUALITY_REJECT_MIN_SICN) return { elevation: "partly_straight", straightenedEdgeCount, qualityMinSICN: partly };
  gmsh.model.mesh.setOrder(1);
  gmsh.option.setNumber("Mesh.SecondOrderLinear", 1);
  gmsh.model.mesh.setOrder(2);
  const straight = minSICNQuality(gmsh);
  return { elevation: "straight_edge", ...(straight !== undefined ? { qualityMinSICN: straight } : {}) };
}

/** Move the mid-side nodes of every element under the quality floor back onto straight edges; returns how many moved. */
function straightenFailingElements(gmsh: GmshApi): number {
  const { elementTags, nodeTags } = gmsh.model.mesh.getElementsByType(11);
  const straightened = new Set<number>();
  for (let pass = 0; pass < MAX_STRAIGHTENING_PASSES; pass += 1) {
    const qualities = gmsh.model.mesh.getElementQualities(elementTags, "minSICN").elementsQuality;
    const before = straightened.size;
    qualities.forEach((quality, element) => {
      if (quality >= MESH_QUALITY_REJECT_MIN_SICN) return;
      TET10_MIDSIDE_CORNERS.forEach((corners, midside) => {
        const node = nodeTags[element * 10 + 4 + midside]!;
        if (straightened.has(node)) return;
        const [start, end] = corners.map((corner) => gmsh.model.mesh.getNode(nodeTags[element * 10 + corner]!).coord);
        gmsh.model.mesh.setNode(node, [0, 1, 2].map((axis) => (start![axis]! + end![axis]!) / 2), []);
        straightened.add(node);
      });
    });
    if (straightened.size === before) break;
  }
  return straightened.size;
}

/**
 * Create a small STEP fixture (box with a cylindrical bore) using the OCC kernel.
 * Used once to generate the checked-in test fixture; kept exported so the spike
 * can regenerate it deterministically.
 */
export async function generateBoxWithBoreStep(dimensions: { x: number; y: number; z: number; boreDiameter: number }): Promise<string> {
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  quietLogger(gmsh);
  try {
    const { x, y, z, boreDiameter } = dimensions;
    const box = gmsh.model.occ.addBox(0, 0, 0, x, y, z);
    // Bore through the part along Z, overshooting both faces so the boolean
    // cut never has to resolve coincident surfaces at the cylinder ends.
    const bore = gmsh.model.occ.addCylinder(x / 2, y / 2, -1, 0, 0, z + 2, boreDiameter / 2);
    gmsh.model.occ.cut([3, box], [3, bore]);
    gmsh.model.occ.synchronize();
    gmsh.write("/fixture.step");
    return gmsh.FS.readFile("/fixture.step", { encoding: "utf8" }) as string;
  } finally {
    safeFinalize(gmsh);
  }
}

/**
 * The tetrahedra and boundary triangles gmsh would save as msh 2.2: those in a
 * physical group, once per group, or all of them when there are no groups.
 */
export function readMesh(gmsh: GmshApi): GmshMesh {
  const groupTags = pairedTags(gmsh.model.getPhysicalGroups().dimTags);
  const blocks: GmshElementBlock[] = [];
  for (const dimension of [2, 3] as const) {
    for (const geometricTag of entityTags(gmsh, dimension)) {
      const physicalTags = groupTags.length ? Array.from(gmsh.model.getPhysicalGroupsForEntity(dimension, geometricTag).physicalTags) : [0];
      if (!physicalTags.length) continue;
      const { elementTypes, nodeTags } = gmsh.model.mesh.getElements(dimension, geometricTag);
      for (const physicalTag of physicalTags) {
        elementTypes.forEach((typeCode, index) => blocks.push({ typeCode, physicalTag, geometricTag, nodes: nodeTags[index]! }));
      }
    }
  }
  const physicalNames = groupTags.flatMap(([dimension, tag]): GmshPhysicalName[] => {
    const name = dimension === 2 || dimension === 3 ? gmsh.model.getPhysicalName(dimension, tag).name : "";
    return name ? [{ dimension: dimension as 2 | 3, tag, name }] : [];
  });
  const { nodeTags, coord } = gmsh.model.mesh.getNodes();
  return { nodeTags, coordinates: Float64Array.from(coord), physicalNames, blocks };
}

function pairedTags(dimTags: readonly number[]): Array<[number, number]> {
  return Array.from({ length: dimTags.length / 2 }, (_, index) => [dimTags[index * 2]!, dimTags[index * 2 + 1]!]);
}

function assertBoundedStepInput(stepContent: Uint8Array | string): void {
  const byteLength = typeof stepContent === "string" ? stepContent.length : stepContent.byteLength;
  if (byteLength <= 0 || byteLength > MAX_STEP_INPUT_BYTES) throw new StepGeometryError("STEP input must be between 1 byte and 32 MiB.");
}

function overlappingVolumeGroups(candidates: Array<{ tag: number; bounds: StepBodyBounds }>): number[][] {
  const remaining = new Set(candidates.map((candidate) => candidate.tag));
  const byTag = new Map(candidates.map((candidate) => [candidate.tag, candidate.bounds]));
  const groups: number[][] = [];
  while (remaining.size) {
    const first = remaining.values().next().value as number;
    remaining.delete(first);
    const group = [first];
    for (let index = 0; index < group.length; index += 1) {
      const source = byTag.get(group[index]!)!;
      for (const tag of [...remaining]) {
        if (!stepBoundsOverlap(source, byTag.get(tag)!)) continue;
        remaining.delete(tag);
        group.push(tag);
      }
    }
    groups.push(group);
  }
  return groups;
}

function stepBoundsOverlap(left: StepBodyBounds, right: StepBodyBounds): boolean {
  const extents = [left, right].flatMap(({ min, max }) => max.map((value, axis) => value - min[axis]!));
  const scale = Math.max(...extents, 1);
  const tolerance = scale * 1e-8;
  return left.min.every((minimum, axis) => minimum <= right.max[axis]! + tolerance && left.max[axis]! + tolerance >= right.min[axis]!);
}

function quietLogger(gmsh: GmshApi): void {
  // 2 = warnings and errors only; keeps worker/test output readable.
  gmsh.option.setNumber("General.Terminal", 0);
  gmsh.option.setNumber("General.Verbosity", 2);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatToleranceMm(toleranceMm: number): string {
  return Number(toleranceMm.toPrecision(6)).toString();
}

function safeFinalize(gmsh: GmshApi): void {
  try {
    gmsh.finalize();
  } catch {
    // finalize after a hard meshing failure can itself throw; the next
    // initialize() starts a fresh session either way.
  }
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function timePhaseSync<T>(timings: MeshTimings, options: MeshWasmOptions, phase: MeshPhase, totalStart: number, run: () => T): T {
  const start = now();
  const result = run();
  timings[phase] = now() - start;
  options.onPhase?.({ phase, elapsedMs: now() - totalStart });
  return result;
}

async function timePhase<T>(timings: MeshTimings, options: MeshWasmOptions, phase: MeshPhase, totalStart: number, run: () => Promise<T>): Promise<T> {
  const start = now();
  const result = await run();
  timings[phase] = now() - start;
  options.onPhase?.({ phase, elapsedMs: now() - totalStart });
  return result;
}
