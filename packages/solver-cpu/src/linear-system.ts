import { createKernelSync, KernelFaultError, KernelInputError, KernelStoppedError, type FactorInfo, type Kernel, type RefinedSolution, type SparseFactor } from "@openfea/kernel";
import { FREE_MOTION_ERROR, FREE_MOTION_WARNING } from "./free-motion";
import { faultError, interruptionError, memoryShortage, outOfMemoryError, shortageError } from "./memory";
import {
  allFinite,
  conjugateGradient,
  conjugateGradientConvergenceDiagnostics,
  NON_FINITE_ERROR,
  withMirrorEntries,
  type ConjugateGradientConvergenceDiagnostics,
  type ConjugateGradientConvergenceSample,
  type ConjugateGradientResult,
  type CsrMatrix
} from "./sparse";
import type { CpuSolverError, SolverHooks } from "./types";

/**
 * `direct` factors the matrix once and solves each right-hand side to rounding
 * level. `iterative` is preconditioned conjugate gradients, which needs far
 * less memory but slows down badly on slender parts. `auto` is direct unless
 * the factor does not fit in memory.
 */
export type LinearSolverMethod = "auto" | "direct" | "iterative";

/**
 * The method for studies that solve many times with one matrix. Iterating
 * every time would take hours, so they refuse a model that `auto` would hand
 * to the iterative solver.
 */
export function directUnlessIterative(method: LinearSolverMethod | undefined): LinearSolverMethod {
  return method === "iterative" ? "iterative" : "direct";
}

export type LinearSystemOptions = {
  linearSolver?: LinearSolverMethod;
  /** Kernel to use, for example one with helper threads. Defaults to a shared single-threaded one. */
  kernel?: Kernel;
  hooks?: SolverHooks;
  /** How many eigenvectors the caller will ask for; finding them takes memory next to the factor. */
  modeCount?: number;
  /** Conjugate gradients only. */
  tolerance?: number;
  maxIterations?: number;
  preconditioner?: "none" | "jacobi" | "ssor";
  ssorOmega?: number;
};

export type LinearSolverDiagnostics = {
  method: "direct" | "iterative";
  threads?: number;
  /** Nonzeros of the factor L. */
  factorEntries?: number;
  factorBytes?: number;
  factorFlops?: number;
  /** Smallest pivot relative to its diagonal; near 1e-13 means nearly singular. */
  minPivotRatio?: number;
  /** Worst normwise backward error ‖b − Ax‖∞ / (‖A‖∞‖x‖∞ + ‖b‖∞) over the solves. */
  backwardError?: number;
  refinementSteps?: number;
  /**
   * Set when supports and contacts leave part of the model free to move, but the
   * load does not push it that way. Stresses are unique; displacement is only
   * known up to that motion.
   */
  unconstrainedMotionWarning?: string;
  /** Why `auto` fell back to the iterative solver. */
  fallbackReason?: "factor-exceeds-memory" | "kernel-fault";
  /** What went wrong in the direct solver, for a bug report. Only with `kernel-fault`. */
  fallbackDetail?: string;
  /** Memory the direct solver would have needed, and had. */
  requiredBytes?: number;
  availableBytes?: number;
};

export type LinearSolveResult = ConjugateGradientResult;

type Create = { ok: true; system: LinearSystem } | { ok: false; error: CpuSolverError };

/**
 * A singular system still has a solution when the load does not drive the free
 * motion, for example a block resting on a frictionless contact and pressed
 * straight down. Equilibrium must then hold to this relative residual.
 */
const SINGULAR_RELATIVE_RESIDUAL = 1e-8;

/**
 * A pivot this far below its diagonal is rounding, not stiffness. Free motion
 * leaves pivots of 1e-13 to 5e-13 on meshes of 20,000 to 70,000 unknowns. A held
 * strip 2,000 times as long as it is thick still has 1e-10.
 */
const SINGULAR_PIVOT_RATIO = 1e-12;

/**
 * Rounding can hide free motion from the pivots, most of all on large meshes.
 * The solution then fails to balance the load by about the whole load, where
 * the strip above is within 0.3%.
 */
const UNBALANCED_RELATIVE_RESIDUAL = 1e-2;

/**
 * A refined direct solve has a backward error near 1e-16. Anything above this
 * level means the factorization itself lost accuracy.
 */
const CONVERGED_BACKWARD_ERROR = 1e-13;

export function hasVanishingPivot({ perturbedPivots, minPivotRatio }: Pick<FactorInfo, "perturbedPivots" | "minPivotRatio">): boolean {
  return perturbedPivots > 0 || minPivotRatio < SINGULAR_PIVOT_RATIO;
}

/** Above this the mode-count check would add minutes, about as long as the factorization itself. */
const MAX_COUNT_CHECK_FLOPS = 2e11;

/** WebAssembly memory never shrinks, so a kernel that grew past this is replaced. */
const RETAINED_KERNEL_BYTES = 512 * 2 ** 20;

let shared: Kernel | undefined;

export function sharedKernel(): Kernel {
  if (!shared?.usable) shared = createKernelSync();
  return shared;
}

/** One symmetric positive definite matrix, prepared for repeated solves. */
export class LinearSystem {
  private factor?: SparseFactor;
  private info?: FactorInfo;
  private worstBackwardError = 0;
  private refinementSteps = 0;
  private fallback?: Pick<LinearSolverDiagnostics, "fallbackReason" | "fallbackDetail" | "requiredBytes" | "availableBytes">;

  private constructor(private matrix: CsrMatrix, private readonly options: LinearSystemOptions) {}

  /**
   * `nodeOfUnknown` groups unknowns of one mesh node; the ordering works on
   * nodes when it is given.
   */
  static create(matrix: CsrMatrix, nodeOfUnknown: Int32Array | undefined, options: LinearSystemOptions = {}): Create {
    const system = new LinearSystem(matrix, options);
    const method = options.linearSolver ?? "auto";
    if (!allFinite(matrix.values)) return { ok: false, error: NON_FINITE_ERROR };
    if (method === "iterative" || matrix.rowCount === 0) return { ok: true, system };
    const error = system.prepareFactor(nodeOfUnknown, method);
    return error ? { ok: false, error } : { ok: true, system };
  }

  get method(): "direct" | "iterative" {
    return this.factor ? "direct" : "iterative";
  }

  /** The factorization, for callers that need more than solves, such as the eigensolver. */
  get sparseFactor(): SparseFactor | undefined {
    return this.factor;
  }

  /** Some motion meets no resistance. Never set by the iterative method, which cannot tell. */
  get singular(): boolean {
    // The matrix is positive definite by construction, so a negative pivot is a
    // vanishing one that rounding pushed below zero.
    return this.info !== undefined && (hasVanishingPivot(this.info) || this.info.negativePivots > 0);
  }

  /** `initialGuess` and `tolerance` only affect the iterative method. */
  solve(rhs: Float64Array, request: { initialGuess?: Float64Array; tolerance?: number; hooks?: SolverHooks } = {}): LinearSolveResult {
    const tolerance = request.tolerance ?? this.options.tolerance;
    if (!this.factor) {
      return conjugateGradient(this.matrix, rhs, {
        tolerance,
        maxIterations: this.options.maxIterations,
        preconditioner: this.options.preconditioner,
        ssorOmega: this.options.ssorOmega,
        initialGuess: request.initialGuess,
        hooks: request.hooks ?? this.options.hooks
      });
    }
    if (!allFinite(rhs)) return unsolved(NON_FINITE_ERROR);
    let refined: RefinedSolution;
    try {
      refined = this.factor.solveRefined(rhs);
    } catch (error) {
      const fault = faultError(error);
      if (!fault) throw error;
      return unsolved(fault);
    }
    // Without a vanishing pivot only an overflow leads here.
    if (Number.isNaN(refined.relativeResidual) && !this.singular) return unsolved(NON_FINITE_ERROR);
    this.worstBackwardError = Math.max(this.worstBackwardError, refined.backwardError);
    this.refinementSteps += refined.refinementSteps;
    const { solution, relativeResidual } = refined;
    if (!(relativeResidual <= (this.singular ? SINGULAR_RELATIVE_RESIDUAL : UNBALANCED_RELATIVE_RESIDUAL))) {
      return { ok: false, error: FREE_MOTION_ERROR, iterations: 0, residualNorm: relativeResidual * euclideanNorm(rhs), relativeResidual };
    }
    return {
      ok: true,
      solution,
      iterations: 0,
      residualNorm: relativeResidual * euclideanNorm(rhs),
      relativeResidual,
      trueRelativeResidual: relativeResidual,
      recursiveRelativeResidual: relativeResidual,
      // On slender parts Ku is a cancellation of terms far larger than the load,
      // so the relative residual stalls above any tight tolerance even though
      // the solution is as accurate as the matrix allows. The backward error is
      // the measure that says so.
      converged: refined.backwardError <= CONVERGED_BACKWARD_ERROR,
      tolerance: CONVERGED_BACKWARD_ERROR,
      restartCycles: 0
    };
  }

  /**
   * Approximate lowest eigenvectors of A x = λ diag(mass) x, lowest first, by
   * block Lanczos on the factorization. Undefined for the iterative method.
   */
  lowestModes(mass: Float64Array, count: number, onProgress?: (fraction: number) => boolean): Float64Array[] | undefined {
    return this.factor?.eigen({ operator: mass, count, onProgress }).vectors;
  }

  /**
   * Number of eigenvalues of A x = λ diag(mass) x below `shift`, counted from
   * the signs of the pivots of A − shift·diag(mass). It replaces the
   * factorization, so the system cannot solve afterwards. Undefined when it
   * would cost too much or the shift sits on an eigenvalue.
   */
  countModesBelow(shift: number, mass: Float64Array): number | undefined {
    const { factor, matrix } = this;
    if (!factor || factor.plan.factorFlops > MAX_COUNT_CHECK_FLOPS) return undefined;
    const values = matrix.values.slice();
    for (let row = 0; row < matrix.rowCount; row += 1) {
      for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
        if (matrix.colInd[entry] === row) values[entry] -= shift * mass[row];
      }
    }
    const { negativePivots, perturbedPivots } = factor.factorize(values);
    this.dispose();
    return perturbedPivots === 0 ? negativePivots : undefined;
  }

  diagnostics(): LinearSolverDiagnostics {
    if (!this.factor || !this.info) {
      return { method: "iterative", ...this.fallback };
    }
    const { factorBytes, factorEntries, factorFlops } = this.factor.plan;
    return {
      method: "direct",
      threads: this.kernel.threadCount,
      factorEntries,
      factorBytes,
      factorFlops,
      minPivotRatio: this.info.minPivotRatio,
      backwardError: this.worstBackwardError,
      refinementSteps: this.refinementSteps,
      ...(this.singular ? { unconstrainedMotionWarning: FREE_MOTION_WARNING } : {})
    };
  }

  /** Convergence fields for result diagnostics. */
  convergence(solves: readonly ConjugateGradientConvergenceSample[]): ConjugateGradientConvergenceDiagnostics {
    if (!this.factor) return conjugateGradientConvergenceDiagnostics(solves);
    const worst = solves.reduce((maximum, solve) => Math.max(maximum, solve.trueRelativeResidual), 0);
    const converged = solves.every((solve) => solve.converged);
    return {
      converged,
      trueRelativeResidual: worst,
      recursiveRelativeResidual: worst,
      trueResidualRestarts: 0,
      ...(converged ? {} : {
        partialConvergenceWarning: `The equations were solved less exactly than they should be: the error is ${this.worstBackwardError.toExponential(2)}, ` +
          `above ${CONVERGED_BACKWARD_ERROR.toExponential(0)}. The part is hardly held, or something very soft sits beside something very stiff.`
      })
    };
  }

  /** Frees the factorization. The system cannot solve afterwards. */
  dispose(): void {
    this.factor?.dispose();
    this.factor = undefined;
    this.info = undefined;
    if (shared && shared.memoryBytes > RETAINED_KERNEL_BYTES) shared = undefined;
  }

  private get kernel(): Kernel {
    return this.options.kernel?.usable ? this.options.kernel : sharedKernel();
  }

  private prepareFactor(nodeOfUnknown: Int32Array | undefined, method: "auto" | "direct"): CpuSolverError | undefined {
    const { kernel, matrix } = this;
    const { hooks } = this.options;
    let factor: SparseFactor | undefined;
    try {
      ({ factor, matrix: this.matrix } = analyzeSymmetric(kernel, matrix, nodeOfUnknown));
      const shortage = memoryShortage(kernel, factor.plan, matrix, this.options.modeCount);
      if (shortage) {
        factor.dispose();
        if (method === "direct") return shortageError(shortage);
        this.fallback = { fallbackReason: "factor-exceeds-memory", ...shortage };
        return undefined;
      }
      hooks?.onProgress?.({ phase: "solve", completed: 0, total: 1 });
      if (hooks?.shouldCancel?.()) throw new KernelStoppedError();
      const info = factor.factorize(undefined, (fraction) => {
        hooks?.onProgress?.({ phase: "solve", completed: fraction, total: 1 });
        return hooks?.shouldCancel?.() ?? false;
      });
      hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
      this.factor = factor;
      this.info = info;
      return undefined;
    } catch (error) {
      factor?.dispose();
      const failure = interruptionError(error);
      if (!failure) throw error;
      if (method === "direct" || failure.code === "cancelled") return failure;
      if (error instanceof KernelFaultError) {
        this.fallback = { fallbackReason: "kernel-fault", fallbackDetail: error.detail };
        return undefined;
      }
      // Iterating would not make sense of these equations either.
      if (error instanceof KernelInputError) return failure;
      // The browser gave less memory than it promised.
      this.fallback = { fallbackReason: "factor-exceeds-memory" };
      return undefined;
    }
  }
}

function unsolved(error: CpuSolverError): LinearSolveResult {
  return { ok: false, error, iterations: 0, residualNorm: NaN, relativeResidual: NaN };
}

/**
 * Orders a matrix for factorization. The kernel refuses one that couples two
 * nodes in one direction only, which rounding can do to a valid model.
 */
function analyzeSymmetric(kernel: Kernel, matrix: CsrMatrix, nodeOfUnknown: Int32Array | undefined): { factor: SparseFactor; matrix: CsrMatrix } {
  try {
    return { factor: kernel.analyze(matrix, nodeOfUnknown), matrix };
  } catch (error) {
    const whole = error instanceof KernelInputError ? withMirrorEntries(matrix) : matrix;
    if (whole === matrix) throw error;
    return { factor: kernel.analyze(whole, nodeOfUnknown), matrix: whole };
  }
}

/**
 * Number of negative eigenvalues of a symmetric matrix, by Sylvester's law of
 * inertia. Undefined when the matrix is singular or too costly to factor.
 */
export function countNegativePivots(matrix: CsrMatrix, free: Int32Array, options: Pick<LinearSystemOptions, "kernel" | "hooks">): number | undefined {
  const kernel = options.kernel?.usable ? options.kernel : sharedKernel();
  let factor: SparseFactor | undefined;
  try {
    ({ factor } = analyzeSymmetric(kernel, matrix, nodesOfFreeDofs(free)));
    if (factor.plan.factorFlops > MAX_COUNT_CHECK_FLOPS || memoryShortage(kernel, factor.plan, matrix)) return undefined;
    const { negativePivots, perturbedPivots } = factor.factorize(undefined, () => options.hooks?.shouldCancel?.() ?? false);
    return perturbedPivots === 0 ? negativePivots : undefined;
  } catch (error) {
    if (outOfMemoryError(error)) return undefined;
    throw error;
  } finally {
    factor?.dispose();
  }
}

/** Reports the 0–1 progress of one stage as the share `from`–`to` of the whole solve. */
export function stageHooks(hooks: SolverHooks | undefined, from: number, to: number): SolverHooks | undefined {
  if (!hooks) return undefined;
  const { onProgress } = hooks;
  return {
    shouldCancel: hooks.shouldCancel,
    onProgress: onProgress && ((event) => {
      const fraction = event.total > 0 ? Math.min(Math.max(event.completed / event.total, 0), 1) : 0;
      onProgress({ ...event, completed: from + (to - from) * fraction, total: 1 });
    })
  };
}

/** Mesh node of each free structural unknown. */
export function nodesOfFreeDofs(free: Int32Array): Int32Array {
  return free.map((dof) => Math.floor(dof / 3));
}

function euclideanNorm(values: Float64Array): number {
  let sum = 0;
  for (const value of values) sum += value * value;
  return Math.sqrt(sum);
}
