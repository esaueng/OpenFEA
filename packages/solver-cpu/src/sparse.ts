import type { CpuSolverError, SolverHooks } from "./types";
import {
  retainSparseAssemblyValue,
  sparseCurvatureTolerance,
  sparseDiagonalTolerance,
  SPARSE_ALGEBRA_POLICY,
  usableSparseDiagonal,
  validSparseSsorOmega
} from "./sparse-policy";

export type CsrMatrix = {
  rowCount: number;
  colCount: number;
  rowPtr: Int32Array;
  colInd: Int32Array;
  values: Float64Array;
};

/**
 * COO triplet accumulator backed by grow-by-doubling typed arrays.
 * Only the first `entryCount` slots of each buffer are valid.
 */
export type SparseMatrixBuilder = {
  rowCount: number;
  colCount: number;
  entryCount: number;
  rowIndices: Int32Array;
  colIndices: Int32Array;
  entryValues: Float64Array;
};

export type ConjugateGradientResult =
  | {
      ok: true;
      solution: Float64Array;
      /** Total iterations, including any true-residual restart cycles. */
      iterations: number;
      /** True residual norm ‖b − Ax‖, recomputed from the returned solution. */
      residualNorm: number;
      /** True relative residual ‖b − Ax‖/‖b‖ of the returned solution (same as trueRelativeResidual). */
      relativeResidual: number;
      /** True relative residual ‖b − Ax‖/‖b‖ recomputed after CG terminated. */
      trueRelativeResidual: number;
      /** CG's recursively updated relative residual when it last stopped. It can drift below the true residual. */
      recursiveRelativeResidual: number;
      /** True only when the recomputed true residual meets the requested tolerance. */
      converged: boolean;
      tolerance: number;
      /** Restart cycles run because the recursive residual met tolerance but the true residual did not. */
      restartCycles: number;
    }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
      };
      iterations: number;
      residualNorm: number;
      relativeResidual: number;
    };

export type ConjugateGradientOptions = {
  tolerance?: number;
  maxIterations?: number;
  preconditioner?: "none" | "jacobi" | "ssor";
  ssorOmega?: number;
  initialGuess?: Float64Array;
  hooks?: SolverHooks;
};

export class CooAccumulator {
  private readonly builder: SparseMatrixBuilder;

  constructor(rowCount: number, colCount = rowCount) {
    this.builder = createSparseMatrixBuilder(rowCount, colCount);
  }

  addEntry(row: number, col: number, value: number): void {
    addSparseEntry(this.builder, row, col, value);
  }

  finalizeCsr(): CsrMatrix {
    return toCsrMatrix(this.builder);
  }
}

const INITIAL_TRIPLET_CAPACITY = 256;

export function createSparseMatrixBuilder(
  rowCount: number,
  colCount = rowCount,
  initialCapacity = INITIAL_TRIPLET_CAPACITY
): SparseMatrixBuilder {
  const capacity = Number.isFinite(initialCapacity)
    ? Math.max(Math.floor(initialCapacity), INITIAL_TRIPLET_CAPACITY)
    : INITIAL_TRIPLET_CAPACITY;
  return {
    rowCount,
    colCount,
    entryCount: 0,
    rowIndices: new Int32Array(capacity),
    colIndices: new Int32Array(capacity),
    entryValues: new Float64Array(capacity)
  };
}

export function addSparseEntry(builder: SparseMatrixBuilder, row: number, col: number, value: number): void {
  if (!retainSparseAssemblyValue(value)) return;
  if (builder.entryCount === builder.rowIndices.length) growTripletBuffers(builder);
  const index = builder.entryCount;
  builder.rowIndices[index] = row;
  builder.colIndices[index] = col;
  builder.entryValues[index] = value;
  builder.entryCount = index + 1;
}

function growTripletBuffers(builder: SparseMatrixBuilder): void {
  const capacity = Math.max(builder.rowIndices.length * 2, INITIAL_TRIPLET_CAPACITY);
  const rowIndices = new Int32Array(capacity);
  rowIndices.set(builder.rowIndices);
  const colIndices = new Int32Array(capacity);
  colIndices.set(builder.colIndices);
  const entryValues = new Float64Array(capacity);
  entryValues.set(builder.entryValues);
  builder.rowIndices = rowIndices;
  builder.colIndices = colIndices;
  builder.entryValues = entryValues;
}

/**
 * Sort-and-merge the COO triplets into CSR: duplicates summed in insertion order,
 * exact-zero sums dropped, column indices ascending within each row. This matches
 * the historical Map-per-row builder output bit for bit (same rowPtr/colInd/values).
 */
export function toCsrMatrix(builder: SparseMatrixBuilder): CsrMatrix {
  const { rowCount, colCount, entryCount } = builder;

  // Counting sort by row; iterating in insertion order keeps the bucketing stable.
  const rowStart = new Int32Array(rowCount + 1);
  for (let i = 0; i < entryCount; i += 1) rowStart[builder.rowIndices[i] + 1] += 1;
  for (let row = 0; row < rowCount; row += 1) rowStart[row + 1] += rowStart[row];
  const cursor = rowStart.slice(0, rowCount);
  const bucketedCols = new Int32Array(entryCount);
  const bucketedValues = new Float64Array(entryCount);
  for (let i = 0; i < entryCount; i += 1) {
    const slot = cursor[builder.rowIndices[i]];
    cursor[builder.rowIndices[i]] = slot + 1;
    bucketedCols[slot] = builder.colIndices[i];
    bucketedValues[slot] = builder.entryValues[i];
  }

  const rowPtr = new Int32Array(rowCount + 1);
  let nonZeroCount = 0;
  let keyScratch = new Float64Array(0);
  let valueScratch = new Float64Array(0);
  for (let row = 0; row < rowCount; row += 1) {
    rowPtr[row] = nonZeroCount;
    const start = rowStart[row];
    const length = rowStart[row + 1] - start;
    if (length === 0) continue;
    if (keyScratch.length < length) {
      keyScratch = new Float64Array(length);
      valueScratch = new Float64Array(length);
    }
    // Pack (col, local insertion index) into one number so the typed-array numeric
    // sort orders by column with insertion order preserved among duplicates. Values
    // stay below 2^53 (col < colCount, local < length), so decoding is exact.
    for (let local = 0; local < length; local += 1) {
      keyScratch[local] = bucketedCols[start + local] * length + local;
      valueScratch[local] = bucketedValues[start + local];
    }
    const keys = keyScratch.subarray(0, length);
    keys.sort();
    let currentCol = -1;
    let sum = 0;
    let hasEntry = false;
    for (let k = 0; k < length; k += 1) {
      const key = keys[k];
      const local = key % length;
      const col = (key - local) / length;
      const value = valueScratch[local];
      if (hasEntry && col === currentCol) {
        sum += value;
      } else {
        if (hasEntry && retainSparseAssemblyValue(sum)) {
          bucketedCols[nonZeroCount] = currentCol;
          bucketedValues[nonZeroCount] = sum;
          nonZeroCount += 1;
        }
        currentCol = col;
        sum = value;
        hasEntry = true;
      }
    }
    if (hasEntry && retainSparseAssemblyValue(sum)) {
      bucketedCols[nonZeroCount] = currentCol;
      bucketedValues[nonZeroCount] = sum;
      nonZeroCount += 1;
    }
  }
  rowPtr[rowCount] = nonZeroCount;
  return {
    rowCount,
    colCount,
    rowPtr,
    colInd: bucketedCols.slice(0, nonZeroCount),
    values: bucketedValues.slice(0, nonZeroCount)
  };
}

export function csrMatVec(matrix: CsrMatrix, vector: Float64Array): Float64Array {
  const result = new Float64Array(matrix.rowCount);
  csrMatVecInto(matrix, vector, result);
  return result;
}

function csrMatVecInto(matrix: CsrMatrix, vector: Float64Array, result: Float64Array): void {
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let sum = 0;
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      sum += matrix.values[entry] * vector[matrix.colInd[entry]];
    }
    result[row] = sum;
  }
}

export const sparseMatVec = csrMatVec;

export function csrDiagonal(matrix: CsrMatrix): Float64Array {
  const diagonal = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      if (matrix.colInd[entry] === row) {
        diagonal[row] = matrix.values[entry];
        break;
      }
    }
  }
  return diagonal;
}

export function jacobiPreconditioner(matrix: CsrMatrix): Float64Array {
  const diagonal = csrDiagonal(matrix);
  const diagonalTolerance = sparseDiagonalTolerance(diagonal);
  const inverse = new Float64Array(diagonal.length);
  for (let i = 0; i < diagonal.length; i += 1) {
    inverse[i] = usableSparseDiagonal(diagonal[i], diagonalTolerance) ? 1 / diagonal[i] : 1;
  }
  return inverse;
}

export function conjugateGradient(
  matrix: CsrMatrix,
  rhs: Float64Array,
  options: { tolerance?: number; maxIterations?: number; jacobi?: boolean; preconditioner?: "none" | "jacobi" | "ssor"; ssorOmega?: number; initialGuess?: Float64Array; hooks?: SolverHooks } = {}
): ConjugateGradientResult {
  return solveConjugateGradient(matrix, rhs, {
    tolerance: options.tolerance,
    maxIterations: options.maxIterations,
    preconditioner: options.preconditioner ?? (options.jacobi === false ? "none" : "jacobi"),
    ssorOmega: options.ssorOmega,
    initialGuess: options.initialGuess,
    hooks: options.hooks
  });
}

export function solveConjugateGradient(
  matrix: CsrMatrix,
  rhs: Float64Array,
  options: ConjugateGradientOptions = {}
): ConjugateGradientResult {
  // Without a load the matrix would never be looked at.
  if (!allFinite(matrix.values)) return { ok: false, error: NON_FINITE_ERROR, iterations: 0, residualNorm: NaN, relativeResidual: NaN };
  const tolerance = options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance;
  const maxIterations = options.maxIterations ?? Math.max(100, matrix.rowCount * 20);
  const onProgress = options.hooks?.onProgress;
  const shouldCancel = options.hooks?.shouldCancel;
  const emitProgress = (iteration: number, relativeResidual: number): void => {
    onProgress?.({ phase: "solve", completed: iteration, total: maxIterations, iteration, relativeResidual });
  };
  const hasGuess = options.initialGuess !== undefined && options.initialGuess.length === rhs.length;
  const x = hasGuess ? Float64Array.from(options.initialGuess!) : new Float64Array(rhs.length);
  const r = Float64Array.from(rhs);
  const ax = hasGuess ? csrMatVec(matrix, x) : undefined;
  if (ax) {
    for (let i = 0; i < r.length; i += 1) r[i] -= ax[i];
  }
  const z = new Float64Array(rhs.length);
  const p = new Float64Array(rhs.length);
  const preconditioner = options.preconditioner ?? "jacobi";
  const diagonal = preconditioner === "none" ? undefined : csrDiagonal(matrix);
  const diagonalTolerance = diagonal ? sparseDiagonalTolerance(diagonal) : 0;
  const ssorOmega = validSparseSsorOmega(options.ssorOmega);
  const ssorForward = preconditioner === "ssor" ? new Float64Array(rhs.length) : undefined;
  applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
  p.set(z);
  let rzOld = dot(r, z);
  const rhsNorm = norm(rhs);
  const initialResidualNorm = norm(r);
  // Finite numbers can still be too large for the products.
  if (![rhsNorm, initialResidualNorm, rzOld].every(Number.isFinite)) {
    return { ok: false, error: NON_FINITE_ERROR, iterations: 0, residualNorm: initialResidualNorm, relativeResidual: NaN };
  }
  const residualReference = rhsNorm > 0 ? rhsNorm : initialResidualNorm;
  const relativeResidualFor = (residualNorm: number): number =>
    residualReference > 0 ? residualNorm / residualReference : 0;
  const initialRelativeResidual = relativeResidualFor(initialResidualNorm);
  if (initialRelativeResidual <= tolerance) {
    // r was formed explicitly as b − A x0, so the recursive and true residuals coincide.
    emitProgress(0, initialRelativeResidual);
    return {
      ok: true,
      solution: x,
      iterations: 0,
      residualNorm: initialResidualNorm,
      relativeResidual: initialRelativeResidual,
      trueRelativeResidual: initialRelativeResidual,
      recursiveRelativeResidual: initialRelativeResidual,
      converged: true,
      tolerance,
      restartCycles: 0
    };
  }

  // Scratch belongs to this solve, including reentrant solves from hooks. The
  // initial product is no longer needed after forming r and can be reused.
  const ap = ax ?? new Float64Array(matrix.rowCount);
  // True-residual verification: the recursive update r -= alpha*A*p drifts
  // from b − A x in long ill-conditioned runs, so convergence is gated on the
  // recomputed residual, with bounded restarts from the current x.
  let restartCycles = 0;
  let cycleStart = 0;
  let cycleLimit = maxIterations;
  let firstCycleIterations = 0;
  let best: { solution: Float64Array; residualNorm: number; recursiveRelativeResidual: number } | undefined;
  /** Overwrites r with the true residual b − A x and returns its norm. */
  const recomputeTrueResidual = (): number => {
    csrMatVecInto(matrix, x, ap);
    for (let i = 0; i < r.length; i += 1) r[i] = rhs[i] - ap[i];
    return norm(r);
  };
  const verifiedResult = (
    iterations: number,
    solution: Float64Array,
    trueResidualNorm: number,
    recursiveRelativeResidual: number
  ): ConjugateGradientResult => {
    const trueRelativeResidual = relativeResidualFor(trueResidualNorm);
    emitProgress(iterations, trueRelativeResidual);
    return {
      ok: true,
      solution,
      iterations,
      residualNorm: trueResidualNorm,
      relativeResidual: trueRelativeResidual,
      trueRelativeResidual,
      recursiveRelativeResidual,
      converged: trueRelativeResidual <= tolerance,
      tolerance,
      restartCycles
    };
  };
  /** Returns whichever of the current x and the best earlier snapshot has the smaller true residual. */
  const partialResult = (iterations: number, trueResidualNorm: number, recursiveRelativeResidual: number): ConjugateGradientResult =>
    best && best.residualNorm < trueResidualNorm
      ? verifiedResult(iterations, best.solution, best.residualNorm, best.recursiveRelativeResidual)
      : verifiedResult(iterations, x, trueResidualNorm, recursiveRelativeResidual);

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    if (shouldCancel?.()) {
      const residualNorm = norm(r);
      const relativeResidual = relativeResidualFor(residualNorm);
      emitProgress(iteration - 1, relativeResidual);
      return {
        ok: false,
        error: {
          code: "cancelled",
          message: "Solve cancelled."
        },
        iterations: iteration - 1,
        residualNorm,
        relativeResidual
      };
    }
    csrMatVecInto(matrix, p, ap);
    const denominator = dot(p, ap);
    const denominatorTolerance = sparseCurvatureTolerance(norm(p), norm(ap));
    if (!Number.isFinite(denominator) || denominator <= denominatorTolerance) {
      const residualNorm = norm(r);
      const relativeResidual = relativeResidualFor(residualNorm);
      emitProgress(iteration, relativeResidual);
      return {
        ok: false,
        error: {
          code: "singular-system",
          message: "The equations have no single answer, because something is free to move."
        },
        iterations: iteration,
        residualNorm,
        relativeResidual
      };
    }
    const alpha = rzOld / denominator;
    for (let i = 0; i < x.length; i += 1) {
      x[i] += alpha * p[i];
      r[i] -= alpha * ap[i];
    }
    const residualNorm = norm(r);
    const relativeResidual = relativeResidualFor(residualNorm);
    if (relativeResidual <= tolerance) {
      const trueResidualNorm = recomputeTrueResidual();
      const trueRelativeResidual = relativeResidualFor(trueResidualNorm);
      if (trueRelativeResidual <= tolerance) return verifiedResult(iteration, x, trueResidualNorm, relativeResidual);
      if (restartCycles === 0) firstCycleIterations = iteration;
      const remaining = maxIterations - iteration;
      const stagnated = best !== undefined
        && trueResidualNorm > best.residualNorm * SPARSE_ALGEBRA_POLICY.trueResidualRestartMinimumReduction;
      if (restartCycles >= SPARSE_ALGEBRA_POLICY.trueResidualRestartCycles || remaining <= 0 || stagnated) {
        return partialResult(iteration, trueResidualNorm, relativeResidual);
      }
      if (!best || trueResidualNorm < best.residualNorm) {
        best = { solution: Float64Array.from(x), residualNorm: trueResidualNorm, recursiveRelativeResidual: relativeResidual };
      }
      restartCycles += 1;
      cycleStart = iteration;
      cycleLimit = Math.min(
        remaining,
        Math.max(1, Math.ceil(SPARSE_ALGEBRA_POLICY.trueResidualRestartIterationFraction * firstCycleIterations))
      );
      emitProgress(iteration, trueRelativeResidual);
      // r now holds the true residual: restart the Krylov space from it.
      applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
      p.set(z);
      rzOld = dot(r, z);
      continue;
    }
    if (restartCycles > 0 && iteration - cycleStart >= cycleLimit) {
      return partialResult(iteration, recomputeTrueResidual(), relativeResidual);
    }
    if (iteration % 25 === 0) {
      emitProgress(iteration, relativeResidual);
    }
    applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
    const rzNew = dot(r, z);
    const beta = rzNew / rzOld;
    for (let i = 0; i < p.length; i += 1) {
      p[i] = z[i] + beta * p[i];
    }
    rzOld = rzNew;
  }

  const residualNorm = norm(r);
  const relativeResidual = relativeResidualFor(residualNorm);
  emitProgress(maxIterations, relativeResidual);
  return {
    ok: false,
    error: {
      code: "cg-not-converged",
      message: "The equations could not be solved closely enough. Look for places that are hardly held, or use a coarser mesh."
    },
    iterations: maxIterations,
    residualNorm,
    relativeResidual
  };
}

/** Convergence fields shared by solver diagnostics that run one or more sparse CG solves. */
export type ConjugateGradientConvergenceDiagnostics = {
  /** True only when every CG solve's recomputed true residual met tolerance. */
  converged: boolean;
  /** Worst true relative residual ‖b − Ax‖/‖b‖ of the reduced CG system(s). */
  trueRelativeResidual: number;
  /** Worst CG recursively updated relative residual at termination. */
  recursiveRelativeResidual: number;
  /** Total true-residual restart cycles. */
  trueResidualRestarts: number;
  /** Present when the true residual stayed above tolerance; the solution is usable but less accurate than requested. */
  partialConvergenceWarning?: string;
};

export type ConvergedConjugateGradientResult = Extract<ConjugateGradientResult, { ok: true }>;

/** The convergence fields of a successful CG solve, without its solution vector. */
export type ConjugateGradientConvergenceSample = Pick<
  ConvergedConjugateGradientResult,
  "trueRelativeResidual" | "recursiveRelativeResidual" | "converged" | "tolerance" | "restartCycles"
>;

/**
 * Summarize one or more successful CG solves for diagnostics. A solve whose
 * true residual stays above tolerance is still returned (it used to be
 * reported as converged), but it is labelled as partially converged.
 */
export function conjugateGradientConvergenceDiagnostics(
  solves: readonly ConjugateGradientConvergenceSample[]
): ConjugateGradientConvergenceDiagnostics {
  let trueRelativeResidual = 0;
  let recursiveRelativeResidual = 0;
  let trueResidualRestarts = 0;
  let unconverged = 0;
  let worst: ConjugateGradientConvergenceSample | undefined;
  for (const solve of solves) {
    trueResidualRestarts += solve.restartCycles;
    recursiveRelativeResidual = Math.max(recursiveRelativeResidual, solve.recursiveRelativeResidual);
    trueRelativeResidual = Math.max(trueRelativeResidual, solve.trueRelativeResidual);
    if (!solve.converged) {
      unconverged += 1;
      if (!worst || solve.trueRelativeResidual > worst.trueRelativeResidual) worst = solve;
    }
  }
  const diagnostics: ConjugateGradientConvergenceDiagnostics = {
    converged: unconverged === 0,
    trueRelativeResidual,
    recursiveRelativeResidual,
    trueResidualRestarts
  };
  if (worst) {
    const where = solves.length > 1 ? ` in ${unconverged} of ${solves.length} solves` : "";
    diagnostics.partialConvergenceWarning =
      `The equations are solved only partly: an error of ${formatResidual(worst.trueRelativeResidual)} of the load is left${where}, ` +
      `where at most ${formatResidual(worst.tolerance)} was asked for. The results can be used, but are less accurate.`;
  }
  return diagnostics;
}

function formatResidual(value: number): string {
  return Number.isFinite(value) ? value.toExponential(2) : String(value);
}

export function reduceCsrSystem(
  matrix: CsrMatrix,
  rhs: Float64Array,
  free: Int32Array,
  constraints: Map<number, number>
): { matrix: CsrMatrix; rhs: Float64Array } {
  const reducedIndex = new Int32Array(matrix.colCount).fill(-1);
  free.forEach((dof, index) => { reducedIndex[dof] = index; });
  const rowPtr = new Int32Array(free.length + 1);
  for (let row = 0; row < free.length; row += 1) {
    let count = 0;
    for (let entry = matrix.rowPtr[free[row]]; entry < matrix.rowPtr[free[row] + 1]; entry += 1) {
      if (reducedIndex[matrix.colInd[entry]] >= 0 && retainSparseAssemblyValue(matrix.values[entry])) count += 1;
    }
    rowPtr[row + 1] = rowPtr[row] + count;
  }
  // `free` ascends, so kept columns stay sorted.
  const colInd = new Int32Array(rowPtr[free.length]);
  const values = new Float64Array(rowPtr[free.length]);
  let next = 0;
  for (const fullRow of free) {
    for (let entry = matrix.rowPtr[fullRow]; entry < matrix.rowPtr[fullRow + 1]; entry += 1) {
      const column = reducedIndex[matrix.colInd[entry]];
      if (column < 0 || !retainSparseAssemblyValue(matrix.values[entry])) continue;
      colInd[next] = column;
      values[next] = matrix.values[entry];
      next += 1;
    }
  }
  return {
    matrix: { rowCount: free.length, colCount: free.length, rowPtr, colInd, values },
    rhs: reduceCsrRhs(matrix, rhs, free, constraints)
  };
}

/** Reduce only the right-hand side against a previously reduced stiffness matrix. */
export function reduceCsrRhs(
  matrix: CsrMatrix,
  rhs: Float64Array,
  free: Int32Array,
  constraints: Map<number, number>
): Float64Array {
  const reducedRhs = Float64Array.from(free, (dof) => rhs[dof]);
  const prescribed = new Float64Array(matrix.colCount);
  let homogeneous = true;
  for (const [dof, value] of constraints) {
    prescribed[dof] = value;
    if (value !== 0) homogeneous = false;
  }
  if (homogeneous) return reducedRhs;
  for (let reducedRow = 0; reducedRow < free.length; reducedRow += 1) {
    const fullRow = free[reducedRow];
    for (let entry = matrix.rowPtr[fullRow]; entry < matrix.rowPtr[fullRow + 1]; entry += 1) {
      reducedRhs[reducedRow] -= matrix.values[entry] * prescribed[matrix.colInd[entry]];
    }
  }
  return reducedRhs;
}

function applyPreconditioner(
  matrix: CsrMatrix,
  source: Float64Array,
  target: Float64Array,
  diagonal: Float64Array | undefined,
  diagonalTolerance: number,
  preconditioner: "none" | "jacobi" | "ssor",
  omega: number,
  ssorForward: Float64Array | undefined
): void {
  if (preconditioner === "ssor" && diagonal) {
    applySsorPreconditionerInto(matrix, source, target, diagonal, omega, diagonalTolerance, ssorForward);
    return;
  }
  for (let i = 0; i < source.length; i += 1) {
    const d = diagonal?.[i];
    target[i] = d !== undefined && usableSparseDiagonal(d, diagonalTolerance) ? source[i] / d : source[i];
  }
}

/** Apply M^-1 for M=(D+wL)D^-1(D+wU)/(w(2-w)); suitable for SPD CG. */
export function applySsorPreconditioner(
  matrix: CsrMatrix,
  source: Float64Array,
  target: Float64Array,
  diagonal = csrDiagonal(matrix),
  omega = 1,
  diagonalTolerance = sparseDiagonalTolerance(diagonal)
): void {
  applySsorPreconditionerInto(matrix, source, target, diagonal, omega, diagonalTolerance);
}

function applySsorPreconditionerInto(
  matrix: CsrMatrix,
  source: Float64Array,
  target: Float64Array,
  diagonal: Float64Array,
  omega: number,
  diagonalTolerance: number,
  forward: Float64Array = new Float64Array(source.length)
): void {
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let value = source[row];
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const col = matrix.colInd[entry];
      if (col < row) value -= omega * matrix.values[entry] * forward[col];
    }
    const d = diagonal[row];
    forward[row] = usableSparseDiagonal(d, diagonalTolerance) ? value / d : value;
  }
  const factor = omega * (2 - omega);
  for (let row = matrix.rowCount - 1; row >= 0; row -= 1) {
    let value = diagonal[row] * forward[row];
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const col = matrix.colInd[entry];
      if (col > row) value -= omega * matrix.values[entry] * target[col];
    }
    const d = diagonal[row];
    target[row] = usableSparseDiagonal(d, diagonalTolerance) ? value / d : value;
  }
  // Back substitution consumes unscaled later rows. Scaling each row early
  // changes the triangular solve and makes M^-1 nonsymmetric when omega != 1.
  if (factor !== 1) {
    for (let row = 0; row < matrix.rowCount; row += 1) target[row] *= factor;
  }
}

export const NON_FINITE_ERROR: CpuSolverError = {
  code: "non-finite-values",
  message: "A value in this run is not a finite number, so there is nothing to solve. Check the loads, supports and materials for missing or extremely large values."
};

export function allFinite(values: Float64Array): boolean {
  for (let index = 0; index < values.length; index += 1) if (!Number.isFinite(values[index])) return false;
  return true;
}

/** Largest entry, relative to the larger diagonal of its two unknowns, that rounding can leave where the exact sum is zero. */
const CANCELLED = 1e-12;

/**
 * Adds zeros where only one of a[i][j] and a[j][i] is stored. Assembly drops
 * sums that cancel to exactly zero, and rounding can let one of the two cancel
 * and not the other. An entry too large for that is left alone, because the
 * matrix is then not symmetric. Returns the same matrix when nothing is added.
 */
export function withMirrorEntries(matrix: CsrMatrix): CsrMatrix {
  const { rowCount, rowPtr, colInd, values } = matrix;
  const diagonal = csrDiagonal(matrix);
  const added = new Map<number, number[]>();
  // Rows ascend, so the mirror images of one row's entries are asked for in order.
  const next = rowPtr.slice(0, rowCount);
  let count = 0;
  for (let row = 0; row < rowCount; row += 1) {
    for (let entry = rowPtr[row]; entry < rowPtr[row + 1]; entry += 1) {
      const column = colInd[entry];
      while (next[column] < rowPtr[column + 1] && colInd[next[column]] < row) next[column] += 1;
      if (next[column] < rowPtr[column + 1] && colInd[next[column]] === row) continue;
      if (Math.abs(values[entry]) > CANCELLED * Math.max(Math.abs(diagonal[row]), Math.abs(diagonal[column]))) continue;
      const columns = added.get(column);
      if (columns) columns.push(row);
      else added.set(column, [row]);
      count += 1;
    }
  }
  if (count === 0) return matrix;
  const whole: CsrMatrix = { ...matrix, rowPtr: new Int32Array(rowCount + 1), colInd: new Int32Array(colInd.length + count), values: new Float64Array(values.length + count) };
  let used = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const extra = added.get(row) ?? [];
    let taken = 0;
    for (let entry = rowPtr[row]; entry <= rowPtr[row + 1]; entry += 1) {
      const column = entry < rowPtr[row + 1] ? colInd[entry] : rowCount;
      while (taken < extra.length && extra[taken] < column) whole.colInd[used++] = extra[taken++];
      if (column === rowCount) break;
      whole.colInd[used] = column;
      whole.values[used++] = values[entry];
    }
    whole.rowPtr[row + 1] = used;
  }
  return whole;
}

export function estimateCsrMemoryBytes(matrix: CsrMatrix): number {
  return matrix.rowPtr.byteLength + matrix.colInd.byteLength + matrix.values.byteLength;
}

export function dot(a: Float64Array, b: Float64Array): number {
  let result = 0;
  for (let i = 0; i < a.length; i += 1) result += a[i] * b[i];
  return result;
}

export function axpy(alpha: number, x: Float64Array, y: Float64Array): void {
  for (let i = 0; i < y.length; i += 1) {
    y[i] += alpha * x[i];
  }
}

export function norm(values: Float64Array): number {
  const plain = Math.sqrt(dot(values, values));
  if (plain < Infinity) return plain;
  // Only where the squares overflow, because dividing first changes the last digits.
  const largest = values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  return largest < Infinity ? largest * Math.sqrt(values.reduce((sum, value) => sum + (value / largest) ** 2, 0)) : plain;
}
