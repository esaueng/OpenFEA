import { MAX_MODE_COUNT, type NormalizedOpenFEAModel } from "@openfea/core";
import { modalMassParticipation, solverMassUnits } from "./modal-participation";
import { modalCoreResultFromSolve } from "./results";
import type { Kernel } from "@openfea/kernel";
import { directUnlessIterative, LinearSystem, nodesOfFreeDofs, stageHooks, type LinearSolverDiagnostics, type LinearSolverMethod } from "./linear-system";
import { boundedStructuralMaxDofs, structuralDofCount, structuralDofLimitError } from "./limits";
import { interruptionError } from "./memory";
import { getNormalizedModel } from "./solver";
import { allFinite, csrDiagonal, csrMatVec, NON_FINITE_ERROR, norm, type CsrMatrix } from "./sparse";
import { sparseRoundingGamma } from "./sparse-policy";
import { expandFreeVector, prepareStructuralSystem, type PreparedStructuralSystem } from "./structural-system";
import type {
  CpuSolverError,
  CpuSolverInput,
  ModalCpuDiagnostics,
  ModalCpuOptions,
  ModalCpuSolveResult,
  ModalMode
} from "./types";

const DEFAULT_MODE_COUNT = 6;
const DEFAULT_MODAL_TOLERANCE = 1e-6;
const DEFAULT_SUBSPACE_ITERATIONS = 30;
// Earlier subspace passes use a looser forcing term and are warm-started below.
// Keep the final inverse solves at 1e-9: the large-model Tet4 projection showed
// that 1e-8 can plateau just above the unchanged 1e-6 exported mode residual.
// A vector whose own representation floor lies above 1e-9 is solved to that
// floor instead (see the inner solve in solveModalSubspace).
const DEFAULT_INNER_TOLERANCE = 1e-9;
const FREQUENCY_ESTIMATE_INNER_TOLERANCE = 1e-8;
const DEFAULT_FREQUENCY_ESTIMATE_ITERATIONS = 4;
/** Relative eigenvalue gap wide enough to place the mode-count limit in. */
const MODE_GAP = 1e-3;
/** Shares of the progress meter: factorization, then the eigensolver, then checking the modes. */
const FACTORED = 0.6;
const SEEDED = 0.95;
/**
 * Products summed in one row of r = Kx - lambda*M*x beyond the stiffness row:
 * the lumped-mass product and the subtraction. Sizes the gamma_n rounding bound.
 */
const MODAL_RESIDUAL_EXTRA_TERMS = 2;
/**
 * A mode inside its rounding floor counts as stalled there once a subspace
 * pass shrinks its residual by less than this factor. Dimensionless.
 */
const MODAL_FLOOR_STAGNATION_RATIO = 0.5;
/** Jacobi stop for the projected Rayleigh-Ritz problem: |a_pq| <= eps * sqrt(|a_pp a_qq|). */
const RAYLEIGH_RITZ_RELATIVE_OFF_DIAGONAL = Number.EPSILON;

export type ModalSubspaceMode = {
  modeIndex: number;
  eigenvalue: number;
  frequencyHz: number;
  scaledResidual: number;
  /**
   * Dimensionless rounding floor of `scaledResidual` for this vector:
   * gamma_n * ||(|K||x| + |lambda| M|x|)|| / max(||Kx||, |lambda| ||Mx||), with n
   * the longest stiffness row plus the mass term. A residual at or below it is
   * indistinguishable from zero in double precision. Unit-invariant.
   */
  residualFloor: number;
  vector: Float64Array;
};

export type ModalPrecisionLimitedMode = {
  modeIndex: number;
  scaledResidual: number;
  residualFloor: number;
};

export type ModalSubspaceResult =
  | {
      ok: true;
      modes: ModalSubspaceMode[];
      requestedModeCount: number;
      blockSize: number;
      subspaceIterations: number;
      warning?: string;
      /** Modes accepted at their rounding floor because the requested tolerance is below it. */
      precisionLimitedModes?: ModalPrecisionLimitedMode[];
      precisionLimitWarning?: string;
      linearSolver: LinearSolverDiagnostics;
      modeCountCheck?: ModeCountCheck;
    }
  | { ok: false; error: CpuSolverError };

/**
 * Independent count of the natural frequencies below a limit just above the
 * highest reported mode. `counted` above `reported` means a mode was missed.
 */
export type ModeCountCheck = { belowHz: number; counted: number; reported: number };

export function solveModalLinearTet(input: CpuSolverInput, options: ModalCpuOptions = {}): ModalCpuSolveResult {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const { model } = normalized;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  const dofLimit = { maximum: maxDofs, appliedTo: "solve_model" as const, sourceDofs: dofs, solveDofs: dofs };
  if (limitError) return failure(limitError.code, limitError.message, { dofs, sourceDofs: dofs, dofLimit });
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "modal") {
    return failure("invalid-modal-step", "Selected modal solve requires a modal step.");
  }
  if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
    return failure(
      "insufficient-modal-constraints",
      "The part can still move as a whole. A vibration study needs supports that hold it in every direction."
    );
  }
  const requestedModeCount = clampModeCount(options.modeCount ?? step.modeCount);
  const prepared = prepareStructuralSystem(model, step.boundaryConditions, [], options.hooks, "Modal", undefined, options.kernel);
  if (!prepared.ok) return prepared;
  const tolerance = finitePositive(options.modalTolerance) ?? DEFAULT_MODAL_TOLERANCE;
  const subspace = solveModalSubspace(prepared.system, requestedModeCount, {
    tolerance,
    maxSubspaceIterations: positiveInteger(options.maxSubspaceIterations) ?? DEFAULT_SUBSPACE_ITERATIONS,
    maxCgIterations: options.maxIterations,
    preconditioner: modalPreconditioner(options.preconditioner),
    ssorOmega: options.ssorOmega,
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks
  });
  if (!subspace.ok) return subspace;
  const modes = subspace.modes.map((mode): ModalMode => ({
    modeIndex: mode.modeIndex,
    eigenvalue: mode.eigenvalue,
    frequencyHz: mode.frequencyHz,
    scaledResidual: mode.scaledResidual,
    shape: normalizedModeShape(model, prepared.system, mode.vector)
  }));
  const massParticipation = modalMassParticipation({
    mass: prepared.system.mass,
    free: prepared.system.free,
    totalMass: prepared.system.totalMass,
    massUnits: solverMassUnits(model),
    computedOnProjectedModel: false,
    // Report Γ with the same sign as the exported, sign-normalized shape.
    modes: subspace.modes.map((mode) => ({ modeIndex: mode.modeIndex, vector: signAlignedModeVector(mode.vector) }))
  });
  const diagnostics: ModalCpuDiagnostics = {
    dofs,
    sourceDofs: dofs,
    dofLimit,
    freeDofs: prepared.system.free.length,
    constrainedDofs: prepared.system.constraints.size,
    requestedModeCount,
    convergedModeCount: modes.length,
    blockSize: subspace.blockSize,
    subspaceIterations: subspace.subspaceIterations,
    tolerance,
    totalMass: prepared.system.totalMass,
    ...(subspace.warning ? { partialConvergenceWarning: subspace.warning } : {}),
    ...(subspace.precisionLimitedModes?.length ? {
      precisionLimitedModes: subspace.precisionLimitedModes,
      precisionLimitWarning: subspace.precisionLimitWarning
    } : {}),
    linearSolver: subspace.linearSolver,
    ...(subspace.modeCountCheck ? { modeCountCheck: subspace.modeCountCheck } : {}),
    solver: "opencae-core-block-shift-invert"
  };
  const result = { modes, massParticipation };
  return {
    ok: true,
    result: { ...result, coreResult: modalCoreResultFromSolve(model, result, diagnostics) },
    diagnostics
  };
}

export function solveModalSubspace(
  system: PreparedStructuralSystem,
  requestedModeCount: number,
  options: {
    tolerance?: number;
    maxSubspaceIterations?: number;
    maxCgIterations?: number;
    preconditioner?: "none" | "jacobi" | "ssor";
    ssorOmega?: number;
    linearSolver?: LinearSolverMethod;
    kernel?: Kernel;
    hooks?: ModalCpuOptions["hooks"];
    /**
     * Dynamic Rayleigh calibration compatibility path. Modal analysis never
     * supplies this seed and therefore always uses the block algorithm below.
     */
    frequencyEstimateSeed?: Float64Array;
    frequencyEstimateIterations?: number;
  } = {}
): ModalSubspaceResult {
  const size = system.free.length;
  if (size === 0) return insufficientConstraints();
  if (!allFinite(system.stiffness.values) || !allFinite(system.mass)) return { ok: false, error: NON_FINITE_ERROR };
  if (csrDiagonal(system.stiffness).every((value) => value === 0)) return insufficientConstraints();
  const target = Math.min(clampModeCount(requestedModeCount), size);
  if (options.frequencyEstimateSeed) {
    if (target !== 1 || options.frequencyEstimateSeed.length !== size) return insufficientConstraints();
    return solveFrequencyEstimate(system, options.frequencyEstimateSeed, {
      iterations: positiveInteger(options.frequencyEstimateIterations) ?? DEFAULT_FREQUENCY_ESTIMATE_ITERATIONS,
      maxCgIterations: options.maxCgIterations,
      linearSolver: options.linearSolver,
      kernel: options.kernel,
      hooks: options.hooks
    });
  }
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: directUnlessIterative(options.linearSolver),
    kernel: options.kernel,
    maxIterations: options.maxCgIterations,
    preconditioner: options.preconditioner ?? "jacobi",
    ssorOmega: options.ssorOmega,
    hooks: stageHooks(options.hooks, 0, FACTORED),
    modeCount: iteratedModes(target, size)
  });
  if (!created.ok) return created;
  const linearSystem = created.system;
  try {
    return iterateSubspace(system, linearSystem, target, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted) throw error;
    return { ok: false, error: interrupted };
  } finally {
    linearSystem.dispose();
  }
}

/** The last modes of a block converge slowly, so two more are iterated than asked for. */
function iteratedModes(target: number, size: number): number {
  return Math.min(target + 2, size);
}

type SubspaceOptions = NonNullable<Parameters<typeof solveModalSubspace>[2]>;

function iterateSubspace(
  system: PreparedStructuralSystem,
  linearSystem: LinearSystem,
  target: number,
  options: SubspaceOptions
): ModalSubspaceResult {
  if (linearSystem.singular) return insufficientConstraints();
  const direct = linearSystem.method === "direct";
  const size = system.free.length;
  const blockSize = iteratedModes(target, size);
  const tolerance = finitePositive(options.tolerance) ?? DEFAULT_MODAL_TOLERANCE;
  const maxSubspaceIterations = positiveInteger(options.maxSubspaceIterations) ?? DEFAULT_SUBSPACE_ITERATIONS;
  // The eigensolver leaves the passes below to check its modes; without a
  // factorization they start from a fixed pattern and find the modes themselves.
  const seeding = stageHooks(options.hooks, FACTORED, SEEDED);
  const seeds = linearSystem.lowestModes(system.mass, blockSize, (fraction) => {
    seeding?.onProgress?.({ phase: "solve", completed: fraction, total: 1 });
    return seeding?.shouldCancel?.() ?? false;
  }) ?? [];
  let basis = [...seeds, ...deterministicInitialBlock(size, blockSize).slice(seeds.length)];
  if (!massOrthonormalize(basis, system.mass)) return insufficientConstraints();
  const residualGamma = sparseRoundingGamma(csrMaxRowNonZeros(system.stiffness) + MODAL_RESIDUAL_EXTRA_TERMS);
  let latestModes: ModalSubspaceMode[] = [];
  let latestConverged: ModalSubspaceMode[] = [];
  let completedIterations = 0;
  let basisEigenvalues: number[] | undefined;
  let basisInnerFloors: number[] | undefined;

  for (let iteration = 1; iteration <= maxSubspaceIterations; iteration += 1) {
    if (options.hooks?.shouldCancel?.()) return failureResult("cancelled", "Solve cancelled.");
    const inverseBlock: Float64Array[] = [];
    for (let blockIndex = 0; blockIndex < basis.length; blockIndex += 1) {
      const vector = basis[blockIndex];
      const rhs = massProduct(system.mass, vector);
      const solved = linearSystem.solve(rhs, {
        // Never ask CG for a relative residual below this vector's own
        // representation floor: past it, more CG iterations shrink only the
        // recursive residual while the true residual stays put.
        tolerance: Math.max(modalInnerTolerance(iteration), basisInnerFloors?.[blockIndex] ?? 0),
        initialGuess: modalInverseInitialGuess(vector, basisEigenvalues?.[blockIndex]),
        hooks: modalInnerSolveHooks(
          options.hooks,
          iteration,
          blockIndex,
          blockSize,
          maxSubspaceIterations
        )
      });
      if (!solved.ok) return unsolvable(solved.error);
      inverseBlock.push(solved.solution);
    }
    if (!massOrthonormalize(inverseBlock, system.mass)) return insufficientConstraints();
    const projected = projectedStiffness(system, inverseBlock);
    const eigensystem = symmetricEigenDecomposition(projected, blockSize);
    basisEigenvalues = eigensystem.values;
    const ritzVectors = rotateBlock(inverseBlock, eigensystem.vectors);
    if (!massOrthonormalize(ritzVectors, system.mass)) return insufficientConstraints();
    const blockModes = eigensystem.values.map((eigenvalue, index) => {
      const vector = ritzVectors[index];
      const residual = modalResidual(system, vector, eigenvalue);
      const mode: ModalSubspaceMode = {
        modeIndex: index + 1,
        eigenvalue,
        frequencyHz: eigenvalue > 0 ? Math.sqrt(eigenvalue) / (2 * Math.PI) : 0,
        scaledResidual: residual.scaledResidual,
        residualFloor: residualGamma * residual.roundingScale,
        vector
      };
      return { mode, innerFloor: Number.EPSILON * residual.roundingScale };
    });
    basisInnerFloors = blockModes.map((entry) => entry.innerFloor);
    const previousResiduals = latestModes.map((mode) => mode.scaledResidual);
    latestModes = blockModes.slice(0, target).map((entry) => entry.mode);
    completedIterations = iteration;
    const converged = latestModes.filter((mode, index) => modalModeConverged(mode, tolerance, previousResiduals[index]));
    latestConverged = converged;
    options.hooks?.onProgress?.({
      phase: "solve",
      ...(direct
        ? { completed: SEEDED + (1 - SEEDED) * (converged.length / target), total: 1 }
        : { completed: iteration, total: maxSubspaceIterations }),
      iteration,
      relativeResidual: latestModes.reduce((maximum, mode) => Math.max(maximum, mode.scaledResidual), 0)
    });
    if (converged.length === target) {
      const linearSolver = linearSystem.diagnostics();
      const modeCountCheck = countModes(system, linearSystem, blockModes.map((entry) => entry.mode), target);
      return {
        ok: true,
        modes: converged,
        requestedModeCount: target,
        blockSize,
        subspaceIterations: iteration,
        ...precisionLimitReport(converged, tolerance),
        linearSolver,
        ...(modeCountCheck ? { modeCountCheck } : {}),
        ...(modeCountCheck && modeCountCheck.counted > modeCountCheck.reported ? {
          warning: `The part has ${modeCountCheck.counted} natural frequencies below ${modeCountCheck.belowHz.toPrecision(4)} Hz, ` +
            `but only ${modeCountCheck.reported} were found. Ask for more shapes to see the rest.`
        } : {})
      };
    }
    basis = ritzVectors;
  }

  const converged = latestConverged;
  const residualSummary = latestModes
    .map((mode) => `shape ${mode.modeIndex}: ${mode.scaledResidual.toExponential(3)}`)
    .join(", ");
  const warning = `Only ${converged.length} of the ${target} shapes asked for were solved closely enough. Ask for fewer shapes, or use a finer mesh.` +
    (residualSummary ? ` Relative error left, at most ${tolerance} allowed: ${residualSummary}.` : "");
  return {
    ok: true,
    modes: converged,
    requestedModeCount: target,
    blockSize,
    subspaceIterations: completedIterations,
    warning,
    ...precisionLimitReport(converged, tolerance),
    linearSolver: linearSystem.diagnostics()
  };
}

/** Checks for missed modes at a frequency between the last reported mode and the next one. */
function countModes(
  system: PreparedStructuralSystem,
  linearSystem: LinearSystem,
  modes: ModalSubspaceMode[],
  target: number
): ModeCountCheck | undefined {
  // The limit must fall in a gap: repeated frequencies continue past the target.
  for (let reported = target; reported < modes.length; reported += 1) {
    const below = modes[reported - 1].eigenvalue;
    const above = modes[reported].eigenvalue;
    if (!(above > below * (1 + MODE_GAP))) continue;
    const limit = Math.sqrt(below * above);
    const counted = linearSystem.countModesBelow(limit, system.mass);
    return counted === undefined ? undefined : { belowHz: Math.sqrt(limit) / (2 * Math.PI), counted, reported };
  }
  return undefined;
}

/**
 * A mode converges when its scaled residual meets the requested tolerance, or
 * when that tolerance is below what double precision can resolve for the
 * vector: the residual is within the vector's own gamma_n rounding floor AND
 * the last subspace pass no longer reduced it by MODAL_FLOOR_STAGNATION_RATIO.
 * The second condition keeps a mode that is still converging geometrically
 * (the worst-case gamma_n bound is loose) iterating toward the tolerance.
 *
 * On slender, finely meshed parts the floor of the lowest bending modes grows
 * roughly with (L/H)^2 (L/h)^2 and can cross the 1e-6 default; there the
 * residual plateaus at the floor however many passes run, and without this
 * branch the fundamental modes would be dropped. On well-conditioned parts
 * the floor is orders of magnitude below the tolerance, so the test is
 * unchanged there.
 */
function modalModeConverged(mode: ModalSubspaceMode, tolerance: number, previousResidual: number | undefined): boolean {
  if (!(mode.eigenvalue > 0) || !Number.isFinite(mode.frequencyHz)) return false;
  if (mode.scaledResidual <= tolerance) return true;
  return mode.scaledResidual <= mode.residualFloor &&
    previousResidual !== undefined &&
    mode.scaledResidual > MODAL_FLOOR_STAGNATION_RATIO * previousResidual;
}

function precisionLimitReport(
  converged: ModalSubspaceMode[],
  tolerance: number
): { precisionLimitedModes?: ModalPrecisionLimitedMode[]; precisionLimitWarning?: string } {
  const limited = converged
    .filter((mode) => mode.scaledResidual > tolerance)
    .map((mode) => ({ modeIndex: mode.modeIndex, scaledResidual: mode.scaledResidual, residualFloor: mode.residualFloor }));
  if (limited.length === 0) return {};
  const detail = limited
    .map((mode) => `shape ${mode.modeIndex}: ${mode.scaledResidual.toExponential(3)} (at best ${mode.residualFloor.toExponential(3)})`)
    .join(", ");
  return {
    precisionLimitedModes: limited,
    precisionLimitWarning: `${limited.length === 1 ? "Shape" : "Shapes"} ${limited.map((mode) => mode.modeIndex).join(", ")} ` +
      `could be solved only as closely as the numbers of a computer allow. Relative error left, where ${tolerance} was asked for: ${detail}.`
  };
}

/**
 * Keep nested CG progress monotonic across all vectors and subspace passes.
 * The raw CG max-iteration fraction previously drove the whole run meter to
 * roughly 36%, then every new right-hand side restarted at zero. The run
 * stream clamps progress monotonically, so the UI appeared frozen even while
 * later inverse solves were active. The CG iteration/residual stay visible in
 * logs, while completed/total now describe the enclosing modal workload.
 */
function modalInnerSolveHooks(
  hooks: ModalCpuOptions["hooks"] | undefined,
  subspaceIteration: number,
  blockIndex: number,
  blockSize: number,
  maxSubspaceIterations: number
): ModalCpuOptions["hooks"] | undefined {
  if (!hooks) return undefined;
  return {
    shouldCancel: hooks.shouldCancel,
    onProgress: hooks.onProgress
      ? (event) => {
          const innerFraction = event.total > 0
            ? Math.min(Math.max(event.completed / event.total, 0), 1)
            : 0;
          hooks.onProgress?.({
            ...event,
            completed: (subspaceIteration - 1) + (blockIndex + innerFraction) / blockSize,
            total: maxSubspaceIterations
          });
        }
      : undefined
  };
}

function modalPreconditioner(value: ModalCpuOptions["preconditioner"]): "none" | "jacobi" | "ssor" {
  return value === "none" || value === "jacobi" || value === "ssor" ? value : "jacobi";
}

function modalInnerTolerance(subspaceIteration: number): number {
  if (subspaceIteration <= 1) return 1e-3;
  if (subspaceIteration === 2) return 1e-5;
  if (subspaceIteration === 3) return 1e-7;
  return DEFAULT_INNER_TOLERANCE;
}

function modalInverseInitialGuess(vector: Float64Array, eigenvalue: number | undefined): Float64Array | undefined {
  if (!(eigenvalue && eigenvalue > 0 && Number.isFinite(eigenvalue))) return undefined;
  const guess = new Float64Array(vector.length);
  const inverseEigenvalue = 1 / eigenvalue;
  for (let index = 0; index < vector.length; index += 1) guess[index] = vector[index] * inverseEigenvalue;
  return guess;
}

/**
 * Preserve the retired dynamic solver's four-step inverse estimate inside the
 * shared modal module. It is intentionally not used for exported modal modes:
 * its finite iteration count is load-seed dependent and may not meet the modal
 * residual tolerance, but it keeps established Rayleigh damping unchanged.
 */
function solveFrequencyEstimate(
  system: PreparedStructuralSystem,
  seed: Float64Array,
  options: { iterations: number; maxCgIterations?: number; linearSolver?: LinearSolverMethod; kernel?: Kernel; hooks?: ModalCpuOptions["hooks"] }
): ModalSubspaceResult {
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: directUnlessIterative(options.linearSolver),
    kernel: options.kernel,
    tolerance: FREQUENCY_ESTIMATE_INNER_TOLERANCE,
    maxIterations: options.maxCgIterations,
    preconditioner: "jacobi",
    hooks: options.hooks
  });
  if (!created.ok) return created;
  try {
    return created.system.singular ? insufficientConstraints() : iterateFrequencyEstimate(system, created.system, seed, options);
  } finally {
    created.system.dispose();
  }
}

function iterateFrequencyEstimate(
  system: PreparedStructuralSystem,
  linearSystem: LinearSystem,
  seed: Float64Array,
  options: { iterations: number; hooks?: ModalCpuOptions["hooks"] }
): ModalSubspaceResult {
  const size = system.free.length;
  let vector = Float64Array.from(seed);
  let seeded = false;
  for (const value of vector) {
    if (value !== 0) {
      seeded = true;
      break;
    }
  }
  if (!seeded) vector.fill(1);

  for (let iteration = 0; iteration < options.iterations; iteration += 1) {
    if (options.hooks?.shouldCancel?.()) return failureResult("cancelled", "Solve cancelled.");
    const massNorm = Math.sqrt(massDot(system.mass, vector, vector));
    if (!(massNorm > 0) || !Number.isFinite(massNorm)) return insufficientConstraints();
    const rhs = new Float64Array(size);
    for (let index = 0; index < size; index += 1) rhs[index] = (system.mass[index] * vector[index]) / massNorm;
    const solved = linearSystem.solve(rhs, { initialGuess: vector });
    if (!solved.ok) return unsolvable(solved.error);
    vector = Float64Array.from(solved.solution);
  }

  const stiffnessProduct = csrMatVec(system.stiffness, vector);
  const numerator = dot(vector, stiffnessProduct);
  const denominator = massDot(system.mass, vector, vector);
  if (!(numerator > 0) || !(denominator > 0)) return insufficientConstraints();
  const eigenvalue = numerator / denominator;
  const frequencyHz = Math.sqrt(eigenvalue) / (2 * Math.PI);
  if (!Number.isFinite(frequencyHz) || !(frequencyHz > 0)) return insufficientConstraints();
  const residual = modalResidual(system, vector, eigenvalue);
  return {
    ok: true,
    modes: [{
      modeIndex: 1,
      eigenvalue,
      frequencyHz,
      scaledResidual: residual.scaledResidual,
      residualFloor: sparseRoundingGamma(csrMaxRowNonZeros(system.stiffness) + MODAL_RESIDUAL_EXTRA_TERMS) * residual.roundingScale,
      vector
    }],
    requestedModeCount: 1,
    blockSize: 1,
    subspaceIterations: options.iterations,
    linearSolver: linearSystem.diagnostics()
  };
}

function projectedStiffness(system: PreparedStructuralSystem, basis: Float64Array[]): Float64Array {
  const size = basis.length;
  const projected = new Float64Array(size * size);
  const stiffnessProducts = basis.map((vector) => csrMatVec(system.stiffness, vector));
  for (let row = 0; row < size; row += 1) {
    for (let column = row; column < size; column += 1) {
      const value = dot(basis[row], stiffnessProducts[column]);
      projected[row * size + column] = value;
      projected[column * size + row] = value;
    }
  }
  return projected;
}

/**
 * Scaled residual ||Kx - lambda Mx|| / max(||Kx||, |lambda| ||Mx||) plus its
 * rounding scale ||(|K||x| + |lambda| M|x|)|| / max(...). The rounding scale is
 * >= 1 and dimensionless; it grows when Kx is a heavy cancellation of large
 * terms, as for the lowest bending modes of slender, fine meshes.
 */
function modalResidual(
  system: PreparedStructuralSystem,
  vector: Float64Array,
  eigenvalue: number
): { scaledResidual: number; roundingScale: number } {
  const { product: stiffnessProduct, absoluteProduct } = csrMatVecWithAbsolute(system.stiffness, vector);
  const massProductVector = massProduct(system.mass, vector);
  const absoluteEigenvalue = Math.abs(eigenvalue);
  const residual = new Float64Array(vector.length);
  const absoluteTerms = new Float64Array(vector.length);
  for (let index = 0; index < residual.length; index += 1) {
    residual[index] = stiffnessProduct[index] - eigenvalue * massProductVector[index];
    absoluteTerms[index] = absoluteProduct[index] + absoluteEigenvalue * Math.abs(massProductVector[index]);
  }
  const scale = Math.max(norm(stiffnessProduct), absoluteEigenvalue * norm(massProductVector));
  if (!(scale > 0) || !Number.isFinite(scale)) {
    return { scaledResidual: Number.POSITIVE_INFINITY, roundingScale: Number.POSITIVE_INFINITY };
  }
  return { scaledResidual: norm(residual) / scale, roundingScale: norm(absoluteTerms) / scale };
}

/** One CSR pass computing A x and |A||x| together. */
function csrMatVecWithAbsolute(matrix: CsrMatrix, vector: Float64Array): { product: Float64Array; absoluteProduct: Float64Array } {
  const product = new Float64Array(matrix.rowCount);
  const absoluteProduct = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let sum = 0;
    let absoluteSum = 0;
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const term = matrix.values[entry] * vector[matrix.colInd[entry]];
      sum += term;
      absoluteSum += Math.abs(term);
    }
    product[row] = sum;
    absoluteProduct[row] = absoluteSum;
  }
  return { product, absoluteProduct };
}

function csrMaxRowNonZeros(matrix: CsrMatrix): number {
  let maximum = 0;
  for (let row = 0; row < matrix.rowCount; row += 1) {
    maximum = Math.max(maximum, matrix.rowPtr[row + 1] - matrix.rowPtr[row]);
  }
  return maximum;
}

function massOrthonormalize(vectors: Float64Array[], mass: Float64Array): boolean {
  for (let index = 0; index < vectors.length; index += 1) {
    const vector = vectors[index];
    for (let pass = 0; pass < 2; pass += 1) {
      for (let previous = 0; previous < index; previous += 1) {
        const projection = massDot(mass, vectors[previous], vector);
        for (let component = 0; component < vector.length; component += 1) {
          vector[component] -= projection * vectors[previous][component];
        }
      }
    }
    const vectorNorm = Math.sqrt(massDot(mass, vector, vector));
    if (!(vectorNorm > 1e-14) || !Number.isFinite(vectorNorm)) return false;
    for (let component = 0; component < vector.length; component += 1) vector[component] /= vectorNorm;
  }
  return true;
}

function deterministicInitialBlock(size: number, blockSize: number): Float64Array[] {
  return Array.from({ length: blockSize }, (_, column) => {
    const vector = new Float64Array(size);
    for (let row = 0; row < size; row += 1) {
      vector[row] = Math.sin((row + 1) * (column + 1) * 0.6180339887498948) +
        0.5 * Math.cos((row + 1) * (column + 2) * 0.414213562373095);
    }
    vector[column % size] += 1;
    return vector;
  });
}

function rotateBlock(basis: Float64Array[], eigenvectors: Float64Array): Float64Array[] {
  const size = basis.length;
  return Array.from({ length: size }, (_, outputColumn) => {
    const vector = new Float64Array(basis[0].length);
    for (let inputColumn = 0; inputColumn < size; inputColumn += 1) {
      const coefficient = eigenvectors[inputColumn * size + outputColumn];
      for (let row = 0; row < vector.length; row += 1) vector[row] += coefficient * basis[inputColumn][row];
    }
    return vector;
  });
}

function symmetricEigenDecomposition(matrix: Float64Array, size: number): { values: number[]; vectors: Float64Array } {
  const a = Float64Array.from(matrix);
  const vectors = new Float64Array(size * size);
  for (let index = 0; index < size; index += 1) vectors[index * size + index] = 1;
  const limit = Math.max(32, size * size * 100);
  for (let sweep = 0; sweep < limit; sweep += 1) {
    let p = 0;
    let q = 0;
    let maximum = 0;
    let diagonalScale = 0;
    for (let row = 0; row < size; row += 1) diagonalScale = Math.max(diagonalScale, Math.abs(a[row * size + row]));
    // Pivot on and stop by the off-diagonal size relative to its own diagonal
    // pair (Demmel-Veselic). A threshold relative to the largest diagonal lets
    // the lowest Ritz pairs of a widely spread block mix at roughly
    // 1e-14 * lambda_max / lambda_min; on a 5-DOF diagonal pencil that alone
    // held every residual near 5e-14 instead of ~6e-16.
    for (let row = 0; row < size; row += 1) {
      for (let column = row + 1; column < size; column += 1) {
        const pairScale = Math.sqrt(Math.abs(a[row * size + row] * a[column * size + column]));
        const reference = pairScale > 0 ? pairScale : diagonalScale;
        const value = reference > 0 ? Math.abs(a[row * size + column]) / reference : Math.abs(a[row * size + column]);
        if (value > maximum) {
          maximum = value;
          p = row;
          q = column;
        }
      }
    }
    if (maximum <= RAYLEIGH_RITZ_RELATIVE_OFF_DIAGONAL) break;
    const app = a[p * size + p];
    const aqq = a[q * size + q];
    const apq = a[p * size + q];
    const angle = 0.5 * Math.atan2(2 * apq, aqq - app);
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    for (let row = 0; row < size; row += 1) {
      if (row === p || row === q) continue;
      const arp = a[row * size + p];
      const arq = a[row * size + q];
      const nextP = cosine * arp - sine * arq;
      const nextQ = sine * arp + cosine * arq;
      a[row * size + p] = nextP;
      a[p * size + row] = nextP;
      a[row * size + q] = nextQ;
      a[q * size + row] = nextQ;
    }
    a[p * size + p] = cosine * cosine * app - 2 * sine * cosine * apq + sine * sine * aqq;
    a[q * size + q] = sine * sine * app + 2 * sine * cosine * apq + cosine * cosine * aqq;
    a[p * size + q] = 0;
    a[q * size + p] = 0;
    for (let row = 0; row < size; row += 1) {
      const vrp = vectors[row * size + p];
      const vrq = vectors[row * size + q];
      vectors[row * size + p] = cosine * vrp - sine * vrq;
      vectors[row * size + q] = sine * vrp + cosine * vrq;
    }
  }
  const order = Array.from({ length: size }, (_, index) => index)
    .sort((left, right) => a[left * size + left] - a[right * size + right] || left - right);
  const sortedVectors = new Float64Array(size * size);
  const values = order.map((sourceColumn, outputColumn) => {
    for (let row = 0; row < size; row += 1) {
      sortedVectors[row * size + outputColumn] = vectors[row * size + sourceColumn];
    }
    return a[sourceColumn * size + sourceColumn];
  });
  return { values, vectors: sortedVectors };
}

function normalizedModeShape(
  model: NormalizedOpenFEAModel,
  system: PreparedStructuralSystem,
  reduced: Float64Array
): Float64Array {
  const full = expandFreeVector(model.counts.nodes * 3, system.free, reduced);
  let maximumVectorMagnitude = 0;
  let signComponent = 0;
  let signMagnitude = 0;
  for (let node = 0; node < model.counts.nodes; node += 1) {
    maximumVectorMagnitude = Math.max(maximumVectorMagnitude, Math.hypot(full[node * 3], full[node * 3 + 1], full[node * 3 + 2]));
  }
  for (const component of full) {
    if (Math.abs(component) > signMagnitude) {
      signMagnitude = Math.abs(component);
      signComponent = component;
    }
  }
  const scale = maximumVectorMagnitude > 0 ? (signComponent < 0 ? -1 : 1) / maximumVectorMagnitude : 1;
  for (let index = 0; index < full.length; index += 1) full[index] *= scale;
  return full;
}

/** Mirrors normalizedModeShape's sign rule: the largest-magnitude component is positive. */
function signAlignedModeVector(reduced: Float64Array): Float64Array {
  let signComponent = 0;
  for (const component of reduced) {
    if (Math.abs(component) > Math.abs(signComponent)) signComponent = component;
  }
  return signComponent < 0 ? reduced.map((component) => -component) : reduced;
}

function massProduct(mass: Float64Array, vector: Float64Array): Float64Array {
  const result = new Float64Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) result[index] = mass[index] * vector[index];
  return result;
}

function massDot(mass: Float64Array, left: Float64Array, right: Float64Array): number {
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result += mass[index] * left[index] * right[index];
  return result;
}

function dot(left: Float64Array, right: Float64Array): number {
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result += left[index] * right[index];
  return result;
}

function clampModeCount(value: number): number {
  return Math.min(MAX_MODE_COUNT, Math.max(1, Math.floor(Number.isFinite(value) ? value : DEFAULT_MODE_COUNT)));
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Only equations without an answer point at the supports. A cancelled run or a fault has another cause. */
function unsolvable(error: CpuSolverError): ModalSubspaceResult {
  return error.code === "singular-system" || error.code === "cg-not-converged" ? insufficientConstraints() : { ok: false, error };
}

function insufficientConstraints(): ModalSubspaceResult {
  return failureResult(
    "insufficient-modal-constraints",
    "The part can still move as a whole. A vibration study needs supports that hold it in every direction."
  );
}

function failureResult(code: string, message: string): ModalSubspaceResult {
  return { ok: false, error: { code, message } };
}

function failure(code: string, message: string, diagnostics?: Partial<ModalCpuDiagnostics>): ModalCpuSolveResult {
  return { ok: false, error: { code, message }, ...(diagnostics ? { diagnostics } : {}) };
}
