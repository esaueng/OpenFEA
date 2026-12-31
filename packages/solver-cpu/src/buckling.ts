import type { NormalizedOpenFEAModel } from "@openfea/core";
import { countNegativePivots, LinearSystem, nodesOfFreeDofs, sharedKernel, stageHooks, type LinearSolverDiagnostics } from "./linear-system";
import { interruptionError } from "./memory";
import { getNormalizedModel, prepareStaticLinearTetSystem, pushesFreePart, solvePreparedStaticLoadCase, type PreparedStaticLinearTetSystem } from "./solver";
import { reduceCsrSystem, type CsrMatrix } from "./sparse";
import { addCsrMatrices, solidMeshForKernel } from "./stiffness-assembly";
import { expandFreeVector } from "./structural-system";
import type { CpuSolverError, CpuSolverInput, CpuSolverOptions, StaticLinearTet4CpuResult } from "./types";

/**
 * Linear (eigenvalue) buckling: the factor λ on the reference load at which
 * the straight, stressed part has a second equilibrium, (K + λ K_G) φ = 0.
 * K_G comes from the stresses of the linear static solution. Real parts carry
 * less, because they are never perfectly straight and may yield first.
 */
export type BucklingMode = {
  modeIndex: number;
  /** Multiplier on every applied load, prescribed displacement and temperature change. */
  loadFactor: number;
  /** Relative error of K⁻¹(−K_G)φ = φ/λ in the strain-energy norm. */
  scaledResidual: number;
  /** Full displacement vector, scaled to a largest nodal displacement of 1. */
  shape: Float64Array;
};

export type BucklingDiagnostics = {
  dofs: number;
  freeDofs: number;
  requestedModeCount: number;
  convergedModeCount: number;
  tolerance: number;
  linearSolver: LinearSolverDiagnostics;
  /** Independent count of the load factors between 0 and `belowFactor`. */
  modeCountCheck?: { belowFactor: number; counted: number; reported: number };
  warning?: string;
};

export type BucklingSolveResult =
  | { ok: true; modes: BucklingMode[]; reference: StaticLinearTet4CpuResult; diagnostics: BucklingDiagnostics }
  | { ok: false; error: CpuSolverError };

export type BucklingRequest = { boundaryConditions: string[]; loads: string[]; modeCount: number };

const TOLERANCE = 1e-8;
/** Extra modes solved for, so that the last reported one has a neighbour to count up to. */
const GUARD_MODES = 2;
const MODE_GAP = 1e-3;
/** Above this strain neither linear stress nor linear buckling means anything. */
const LARGEST_STRAIN = 0.1;

export function solveLinearBuckling(input: CpuSolverInput, request: BucklingRequest, options: CpuSolverOptions = {}): BucklingSolveResult {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const { model } = normalized;
  // Without a factorization there is no eigensolver.
  const solving: CpuSolverOptions = { ...options, linearSolver: "direct" };
  const prepared = prepareStaticLinearTetSystem(model, request.boundaryConditions, solving, "hold");
  if (!prepared.ok) return prepared;
  const { system } = prepared;
  const hooks = stageHooks(options.hooks, 0, 0.5);
  try {
    // Factored here, because the static solve does not know that modes follow and need memory too.
    if (!pushesFreePart(system, request.loads)) {
      const created = LinearSystem.create(system.reducedStiffness, nodesOfFreeDofs(system.free), {
        linearSolver: "direct",
        kernel: options.kernel,
        hooks,
        modeCount: soughtModes(request.modeCount, system)
      });
      if (!created.ok) return created;
      system.linearSystem = created.system;
    }
    const reference = solvePreparedStaticLoadCase(system, request.loads, { ...solving, hooks });
    if (!reference.ok) return reference;
    return solveModes(model, system, reference.result, request.modeCount, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted) throw error;
    return { ok: false, error: interrupted };
  } finally {
    system.linearSystem?.dispose();
    system.linearSystem = undefined;
  }
}

function soughtModes(requested: number, system: PreparedStaticLinearTetSystem): number {
  return Math.min(requested + GUARD_MODES, system.free.length);
}

function solveModes(
  model: NormalizedOpenFEAModel,
  system: PreparedStaticLinearTetSystem,
  reference: StaticLinearTet4CpuResult,
  requestedModeCount: number,
  options: CpuSolverOptions
): BucklingSolveResult {
  const linearSystem = system.linearSystem;
  const factor = linearSystem?.sparseFactor;
  if (!linearSystem || !factor) throw new Error("Buckling analysis needs a factorization.");
  if (linearSystem.singular || system.freeMotions.length) {
    return failure("insufficient-buckling-constraints", "The part can still move as a whole. A buckling study needs supports that hold it in every direction.");
  }
  const destabilizing = reducedDestabilizingStiffness(model, system, reference, options);
  const free = system.free.length;
  const count = soughtModes(requestedModeCount, system);
  const solved = destabilizing.values.some((value) => value !== 0)
    ? factor.eigen({
        operator: destabilizing,
        innerProduct: system.reducedStiffness,
        count,
        tolerance: TOLERANCE,
        onProgress: (fraction) => {
          options.hooks?.onProgress?.({ phase: "solve", completed: 0.5 + 0.4 * fraction, total: 1 });
          return options.hooks?.shouldCancel?.() ?? false;
        }
      })
    : undefined;
  const linearSolver = linearSystem.diagnostics();
  linearSystem.dispose();

  // Eigenvalues are 1/λ, largest first. Negative ones buckle only when the
  // load is reversed.
  const found: BucklingMode[] = [];
  for (let index = 0; index < (solved?.convergedCount ?? 0); index += 1) {
    const inverse = solved!.values[index];
    if (!(inverse > 0)) break;
    found.push({
      modeIndex: index + 1,
      loadFactor: 1 / inverse,
      scaledResidual: solved!.residuals[index],
      shape: normalizedShape(expandFreeVector(system.dofs, system.free, solved!.vectors[index]))
    });
  }
  const modes = found.slice(0, requestedModeCount);
  const modeCountCheck = checkCount(system, destabilizing, found, modes.length, options);
  const warning = modeCountCheck && modeCountCheck.counted > modeCountCheck.reported
    ? `The part has ${modeCountCheck.counted} buckling shapes below ${modeCountCheck.belowFactor.toPrecision(4)} times the load, but only ${modeCountCheck.reported} were found. Ask for more shapes.`
    : modes.length === 0
      ? describeNoModes(model, system, destabilizing, reference, options)
      : modes.length < requestedModeCount
        ? `Only ${modes.length} of ${requestedModeCount} buckling shapes were found.`
        : undefined;
  options.hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
  return {
    ok: true,
    modes,
    reference,
    diagnostics: {
      dofs: system.dofs,
      freeDofs: free,
      requestedModeCount,
      convergedModeCount: modes.length,
      tolerance: TOLERANCE,
      linearSolver,
      ...(modeCountCheck ? { modeCountCheck } : {}),
      ...(warning ? { warning } : {})
    }
  };
}

/** −K_G on the free unknowns. Compression makes it positive. */
function reducedDestabilizingStiffness(
  model: NormalizedOpenFEAModel,
  system: PreparedStaticLinearTetSystem,
  { displacement, temperatureChange }: StaticLinearTet4CpuResult,
  options: CpuSolverOptions
): CsrMatrix {
  const mesh = solidMeshForKernel(model);
  if (!mesh.ok) throw new Error(mesh.error.message);
  const kernel = options.kernel?.usable ? options.kernel : sharedKernel();
  const solid = kernel.createSolid(mesh.mesh);
  try {
    const { rowCount, rowPtr, colInd, values } = solid.geometricStiffness(displacement, temperatureChange);
    for (let entry = 0; entry < values.length; entry += 1) values[entry] = -values[entry];
    return reduceCsrSystem({ rowCount, colCount: rowCount, rowPtr, colInd, values }, new Float64Array(rowCount), system.free, new Map()).matrix;
  } finally {
    solid.dispose();
  }
}

/**
 * K − λ(−K_G) loses one positive pivot for every load factor below λ, so its
 * negative pivots count the factors in (0, λ).
 */
function countBelow(system: PreparedStaticLinearTetSystem, destabilizing: CsrMatrix, factor: number, options: CpuSolverOptions): number | undefined {
  const scaled = { ...destabilizing, values: destabilizing.values.map((value) => -factor * value) };
  return countNegativePivots(addCsrMatrices(system.reducedStiffness, scaled), system.free, options);
}

function checkCount(
  system: PreparedStaticLinearTetSystem,
  destabilizing: CsrMatrix,
  found: BucklingMode[],
  reportedModes: number,
  options: CpuSolverOptions
): BucklingDiagnostics["modeCountCheck"] {
  for (let reported = Math.max(reportedModes, 1); reported < found.length; reported += 1) {
    const below = found[reported - 1].loadFactor;
    const above = found[reported].loadFactor;
    if (!(above > below * (1 + MODE_GAP))) continue;
    const belowFactor = Math.sqrt(below * above);
    const counted = countBelow(system, destabilizing, belowFactor, options);
    return counted === undefined ? undefined : { belowFactor, counted, reported };
  }
  return undefined;
}

/** Tells a part that cannot buckle from a search that failed. */
function describeNoModes(
  model: NormalizedOpenFEAModel,
  system: PreparedStaticLinearTetSystem,
  destabilizing: CsrMatrix,
  reference: StaticLinearTet4CpuResult,
  options: CpuSolverOptions
): string {
  const peakStress = reference.vonMises.reduce((peak, value) => Math.max(peak, value), 0);
  const modulus = model.materials.reduce((least, material) => Math.min(least, material.youngModulus), Infinity);
  if (peakStress === 0) return "The load causes no stress, so it cannot buckle the part.";
  const factor = (LARGEST_STRAIN * modulus) / peakStress;
  return countBelow(system, destabilizing, factor, options) === 0
    ? "This load does not buckle the part. Buckling needs compression."
    : "No buckling shape could be found. Use a finer mesh, or check the load.";
}

/** Scales the largest nodal displacement to 1, with the largest component positive. */
export function normalizedShape(full: Float64Array): Float64Array {
  let largest = 0;
  let signed = 0;
  for (let node = 0; node < full.length; node += 3) {
    largest = Math.max(largest, Math.hypot(full[node], full[node + 1], full[node + 2]));
  }
  for (const value of full) if (Math.abs(value) > Math.abs(signed)) signed = value;
  const scale = largest > 0 ? Math.sign(signed) / largest : 1;
  return full.map((value) => value * scale);
}

function failure(code: string, message: string): BucklingSolveResult {
  return { ok: false, error: { code, message } };
}
