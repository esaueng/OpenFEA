import {
  createKernelSync,
  KernelFaultError,
  KernelInputError,
  KernelStoppedError,
  MultigridUnsuitableError,
  type FactorInfo,
  type Kernel,
  type Multigrid,
  type NodeLayout,
  type RefinedSolution,
  type SparseFactor
} from "@openfea/kernel";
import { FREE_MOTION_ERROR, FREE_MOTION_WARNING } from "./free-motion";
import { prefersMultigrid } from "./limits";
import { faultError, interruptionError, isMemoryShortage, memoryShortage, multigridShortage, outOfMemoryError, shortageError } from "./memory";
import {
  allFinite,
  conjugateGradient,
  conjugateGradientConvergenceDiagnostics,
  NON_FINITE_ERROR,
  norm,
  withMirrorEntries,
  type ConjugateGradientConvergenceDiagnostics,
  type ConjugateGradientConvergenceSample,
  type ConjugateGradientResult,
  type CsrMatrix
} from "./sparse";
import { SPARSE_ALGEBRA_POLICY } from "./sparse-policy";
import type { CpuSolverError, SolverHooks } from "./types";

/**
 * `direct` factors the matrix once and solves each right-hand side to rounding
 * level. `multigrid` does so by iteration, with little more memory than the
 * matrix and in time that grows with the number of unknowns, not its square.
 * `iterative` is plain conjugate gradients, which needs no kernel but slows
 * down badly on large meshes and slender parts.
 *
 * `auto` takes multigrid for a large model with few right-hand sides
 * (`prefersMultigrid`) and the direct solver for any other. Each stands in where
 * the other cannot go on, and plain iteration where neither can.
 */
export type LinearSolverMethod = "auto" | "direct" | "multigrid" | "iterative";

/**
 * The method for studies that need the factorization itself, or solve with it
 * hundreds of times. They refuse a model whose factor does not fit in memory.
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
  /** How many right-hand sides will follow. Defaults to one. */
  solveCount?: number;
  /** The mesh behind the matrix. `auto` cannot take multigrid without it. */
  nodes?: () => NodeLayout;
  /** Relative residual to reach by iteration. */
  tolerance?: number;
  /** Plain conjugate gradients only, like the preconditioner. */
  maxIterations?: number;
  preconditioner?: "none" | "jacobi" | "ssor";
  ssorOmega?: number;
};

export type LinearSolverDiagnostics = {
  method: "direct" | "multigrid" | "iterative";
  threads?: number;
  /** Levels of the multigrid solver, the finest and the factorized coarsest one included. */
  levels?: number;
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
  /**
   * Why `auto` had to take plain conjugate gradients, or, with `kernel-fault`,
   * a method other than the first it tried.
   */
  fallbackReason?: "factor-exceeds-memory" | "kernel-fault";
  /** What went wrong in the kernel, for a bug report. Only with `kernel-fault`. */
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

/** A part that takes multigrid this many iterations is one for the direct solver. */
const MULTIGRID_ITERATIONS = 300;

/** Share of its progress that multigrid spends on the coarse levels. */
const MULTIGRID_SETUP_SHARE = 0.25;

/** Above this the mode-count check would add minutes, about as long as the factorization itself. */
const MAX_COUNT_CHECK_FLOPS = 2e11;

/** WebAssembly memory never shrinks, so a kernel that grew past this is replaced. */
const RETAINED_KERNEL_BYTES = 512 * 2 ** 20;

let shared: Kernel | undefined;

export function sharedKernel(): Kernel {
  if (!shared?.usable) shared = createKernelSync();
  return shared;
}

type Method = Exclude<LinearSolverMethod, "auto">;

/** The methods to try, in order, for a matrix with this many unknowns. */
function methodsFor(unknowns: number, { linearSolver = "auto", solveCount = 1, nodes }: LinearSystemOptions): Method[] {
  if (linearSolver !== "auto") return [linearSolver];
  const byMultigrid: Method[] = nodes ? ["multigrid"] : [];
  const byKernel: Method[] = prefersMultigrid(unknowns, solveCount) ? [...byMultigrid, "direct"] : ["direct", ...byMultigrid];
  // Plain iteration can take minutes for one right-hand side.
  return solveCount > 1 ? byKernel : [...byKernel, "iterative"];
}

/** One symmetric positive definite matrix, prepared for repeated solves. */
export class LinearSystem {
  private factor?: SparseFactor;
  private info?: FactorInfo;
  private multigrid?: Multigrid;
  private solves = 0;
  private worstBackwardError = 0;
  private refinementSteps = 0;
  private shortage?: Pick<LinearSolverDiagnostics, "requiredBytes" | "availableBytes">;
  private fault?: string;
  /** Progress shown so far, and when the present method began. */
  private reached = 0;
  private begun = 0;
  /** Methods not tried yet. */
  private readonly methods: Method[];

  private constructor(private matrix: CsrMatrix, private readonly nodeOfUnknown: Int32Array | undefined, private readonly options: LinearSystemOptions) {
    this.methods = matrix.rowCount === 0 ? ["iterative"] : methodsFor(matrix.rowCount, options);
  }

  /**
   * `nodeOfUnknown` groups unknowns of one mesh node; the ordering works on
   * nodes when it is given.
   */
  static create(matrix: CsrMatrix, nodeOfUnknown: Int32Array | undefined, options: LinearSystemOptions = {}): Create {
    if (!allFinite(matrix.values)) return { ok: false, error: NON_FINITE_ERROR };
    const system = new LinearSystem(matrix, nodeOfUnknown, options);
    const error = system.takeNextMethod();
    return error ? { ok: false, error } : { ok: true, system };
  }

  get method(): Method {
    return this.factor ? "direct" : this.multigrid ? "multigrid" : "iterative";
  }

  /** The factorization, for callers that need more than solves, such as the eigensolver. */
  get sparseFactor(): SparseFactor | undefined {
    return this.factor;
  }

  /**
   * Some motion meets no resistance. Only the direct solver can tell; multigrid
   * hands such a matrix over to it.
   */
  get singular(): boolean {
    // The matrix is positive definite by construction, so a negative pivot is a
    // vanishing one that rounding pushed below zero.
    return this.info !== undefined && (hasVanishingPivot(this.info) || this.info.negativePivots > 0);
  }

  /** `initialGuess` and `tolerance` do not affect the direct method. */
  solve(rhs: Float64Array, request: { initialGuess?: Float64Array; tolerance?: number; hooks?: SolverHooks } = {}): LinearSolveResult {
    if (this.factor) return this.solveDirectly(this.factor, rhs);
    if (this.multigrid) return this.solveByMultigrid(this.multigrid, rhs, request);
    return conjugateGradient(this.matrix, rhs, {
      tolerance: request.tolerance ?? this.options.tolerance,
      maxIterations: this.options.maxIterations,
      preconditioner: this.options.preconditioner,
      ssorOmega: this.options.ssorOmega,
      initialGuess: request.initialGuess,
      hooks: this.remaining(request.hooks ?? this.options.hooks)
    });
  }

  private solveDirectly(factor: SparseFactor, rhs: Float64Array): LinearSolveResult {
    if (!allFinite(rhs)) return unsolved(NON_FINITE_ERROR);
    let refined: RefinedSolution;
    try {
      refined = factor.solveRefined(rhs);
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
      return { ok: false, error: FREE_MOTION_ERROR, iterations: 0, residualNorm: relativeResidual * norm(rhs), relativeResidual };
    }
    // On slender parts Ku is a cancellation of terms far larger than the load,
    // so the relative residual stalls above any tight tolerance even though
    // the solution is as accurate as the matrix allows. The backward error is
    // the measure that says so.
    return solved(refined, norm(rhs), 0, refined.backwardError <= CONVERGED_BACKWARD_ERROR, CONVERGED_BACKWARD_ERROR);
  }

  /** Hands over to the next method when the iteration does not get there. */
  private solveByMultigrid(multigrid: Multigrid, rhs: Float64Array, request: { tolerance?: number; hooks?: SolverHooks }): LinearSolveResult {
    if (!allFinite(rhs)) return unsolved(NON_FINITE_ERROR);
    const tolerance = request.tolerance ?? this.options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance;
    const share = (1 - MULTIGRID_SETUP_SHARE) / (this.options.solveCount ?? 1);
    const from = Math.min(MULTIGRID_SETUP_SHARE + share * this.solves, 1);
    const hooks = stageHooks(this.remaining(request.hooks ?? this.options.hooks), from, Math.min(from + share, 1));
    let guess: Float64Array | undefined;
    let failure = UNSUITED;
    try {
      const result = multigrid.solve(rhs, { tolerance, maxIterations: MULTIGRID_ITERATIONS, onProgress: kernelProgress(hooks) });
      if (result.converged && result.relativeResidual <= UNBALANCED_RELATIVE_RESIDUAL) {
        hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
        this.solves += 1;
        this.worstBackwardError = Math.max(this.worstBackwardError, result.backwardError);
        return solved(result, norm(rhs), result.iterations, true, tolerance);
      }
      if (allFinite(result.solution)) guess = result.solution;
    } catch (error) {
      failure = this.failureOf(error, "multigrid");
      if (failure.final) return unsolved(failure.error);
    }
    const error = this.takeNextMethod(failure);
    return error ? unsolved(error) : this.solve(rhs, { ...request, initialGuess: guess });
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
    const fault = this.fault === undefined ? {} : { fallbackReason: "kernel-fault", fallbackDetail: this.fault } as const;
    if (this.multigrid) {
      return { method: "multigrid", threads: this.kernel.threadCount, levels: this.multigrid.levels, backwardError: this.worstBackwardError, ...fault };
    }
    if (!this.factor || !this.info) {
      return { method: "iterative", ...(this.shortage ? { fallbackReason: "factor-exceeds-memory", ...this.shortage } : {}), ...fault };
    }
    const { factorBytes, factorEntries, factorFlops } = this.factor.plan;
    return {
      method: "direct",
      ...fault,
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

  /** Frees the kernel's memory. The system cannot solve afterwards. */
  dispose(): void {
    this.factor?.dispose();
    this.multigrid?.dispose();
    this.factor = undefined;
    this.info = undefined;
    this.multigrid = undefined;
    if (shared && shared.memoryBytes > RETAINED_KERNEL_BYTES) shared = undefined;
  }

  /** Gives a method the progress that the ones before it have left, so that a change of method does not take any back. */
  private remaining(hooks: SolverHooks | undefined): SolverHooks | undefined {
    const onProgress = hooks?.onProgress;
    if (!onProgress) return hooks;
    const noted: SolverHooks = {
      ...hooks,
      onProgress: (event) => {
        if (event.total > 0) this.reached = Math.max(this.reached, event.completed / event.total);
        onProgress(event);
      }
    };
    return this.begun > 0 ? stageHooks(noted, this.begun, 1) : noted;
  }

  private get kernel(): Kernel {
    return this.options.kernel?.usable ? this.options.kernel : sharedKernel();
  }

  /** Prepares the next method that works, after one that ended with `failure`. Returns why none does. */
  private takeNextMethod(failure: Failure = UNSUITED): CpuSolverError | undefined {
    this.dispose();
    for (let method = this.methods.shift(); method; method = this.methods.shift()) {
      this.begun = this.reached;
      if (method === "iterative") return undefined;
      const reason = method === "direct" ? this.prepareFactor() : this.prepareMultigrid();
      if (!reason) return undefined;
      // Multigrid says nothing a user could act on that the direct solver does not say too.
      if (reason.final || method === "direct" || failure === UNSUITED) failure = reason;
      if (reason.final) break;
    }
    return failure.error;
  }

  private failureOf(error: unknown, method: "direct" | "multigrid"): Failure {
    if (error instanceof MultigridUnsuitableError) return UNSUITED;
    if (error instanceof KernelFaultError) this.fault ??= error.detail;
    const failure = interruptionError(error);
    if (!failure) throw error;
    // Equations the direct solver cannot read make no sense to any other. Multigrid may only have the mesh wrong.
    const unreadable = error instanceof KernelInputError;
    if (unreadable && method === "multigrid") this.fault ??= error.message;
    return { error: failure, final: failure.code === "cancelled" || (unreadable && method === "direct") };
  }

  private prepareMultigrid(): Failure | undefined {
    const { kernel, matrix } = this;
    const { nodes } = this.options;
    if (!nodes) return UNSUITED;
    const shortage = multigridShortage(kernel, matrix);
    if (shortage) return { error: shortageError(shortage), final: false };
    const setupHooks = stageHooks(this.remaining(this.options.hooks), 0, MULTIGRID_SETUP_SHARE);
    try {
      setupHooks?.onProgress?.({ phase: "solve", completed: 0, total: 1 });
      const multigrid = kernel.createMultigrid(matrix, nodes(), kernelProgress(setupHooks));
      if (multigrid.minPivotRatio < SINGULAR_PIVOT_RATIO) {
        multigrid.dispose();
        return UNSUITED;
      }
      this.multigrid = multigrid;
      return undefined;
    } catch (error) {
      return this.failureOf(error, "multigrid");
    }
  }

  private prepareFactor(): Failure | undefined {
    const { kernel, matrix } = this;
    const hooks = this.remaining(this.options.hooks);
    let factor: SparseFactor | undefined;
    try {
      ({ factor, matrix: this.matrix } = analyzeSymmetric(kernel, matrix, this.nodeOfUnknown));
      const shortage = memoryShortage(kernel, factor.plan, matrix, this.options.modeCount);
      if (shortage) {
        factor.dispose();
        this.shortage = shortage;
        return { error: shortageError(shortage), final: false };
      }
      hooks?.onProgress?.({ phase: "solve", completed: 0, total: 1 });
      if (hooks?.shouldCancel?.()) throw new KernelStoppedError();
      const info = factor.factorize(undefined, kernelProgress(hooks));
      hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
      this.factor = factor;
      this.info = info;
      return undefined;
    } catch (error) {
      factor?.dispose();
      const failure = this.failureOf(error, "direct");
      // The browser gave less memory than it promised.
      if (isMemoryShortage(failure.error)) this.shortage = {};
      return failure;
    }
  }
}

/** Shows how far a kernel call is, and stops it when the user asks. */
function kernelProgress(hooks: SolverHooks | undefined): (fraction: number) => boolean {
  let reached = 0;
  return (fraction) => {
    // Building the coarse levels ends with a factorization, which counts its own work from zero.
    reached = Math.max(reached, fraction);
    hooks?.onProgress?.({ phase: "solve", completed: reached, total: 1 });
    return hooks?.shouldCancel?.() ?? false;
  };
}

/** Why a method does not solve a matrix, and whether that ends the solve whatever other methods there are. */
type Failure = { error: CpuSolverError; final: boolean };

const UNSUITED: Failure = {
  error: { code: "solver-unsuitable", message: "The multigrid solver cannot solve these equations." },
  final: false
};

function solved(
  { solution, relativeResidual }: { solution: Float64Array; relativeResidual: number },
  loadNorm: number,
  iterations: number,
  converged: boolean,
  tolerance: number
): LinearSolveResult {
  return {
    ok: true,
    solution,
    iterations,
    residualNorm: relativeResidual * loadNorm,
    relativeResidual,
    trueRelativeResidual: relativeResidual,
    recursiveRelativeResidual: relativeResidual,
    converged,
    tolerance,
    restartCycles: 0
  };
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
