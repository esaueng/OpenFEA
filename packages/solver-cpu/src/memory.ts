import { KernelMemoryError, KernelStoppedError, KernelTrapError, type FactorPlan, type Kernel } from "@openfea/kernel";
import { directSolveBytes, SMALLER_MESH } from "./limits";
import type { CsrMatrix } from "./sparse";
import type { CpuSolverError } from "./types";

export type MemoryShortage = { requiredBytes: number; availableBytes: number };

/** Set when a factorization, and `modeCount` eigenvectors found with it, will not fit in the kernel's memory. */
export function memoryShortage(kernel: Kernel, plan: FactorPlan, matrix: CsrMatrix, modeCount = 0): MemoryShortage | undefined {
  const requiredBytes = directSolveBytes(plan.factorBytes, matrix.rowCount, matrix.values.length) + eigensolverBytes(matrix.rowCount, modeCount);
  return requiredBytes > kernel.maxMemoryBytes ? { requiredBytes, availableBytes: kernel.maxMemoryBytes } : undefined;
}

/**
 * Vectors of the Lanczos iteration: about 30 and 9 more per mode, measured for
 * 3 to 100 modes of a block, a bracket and a slender bar (0.7 to 1.8 times as
 * many as were used).
 */
function eigensolverBytes(unknowns: number, modeCount: number): number {
  return modeCount > 0 ? 8 * unknowns * (30 + 9 * modeCount) : 0;
}

export function shortageError({ requiredBytes, availableBytes }: MemoryShortage): CpuSolverError {
  return {
    code: "factor-exceeds-memory",
    message: `This model needs about ${gigabytes(requiredBytes)} of memory to solve, and this browser can use ${gigabytes(availableBytes)} for it. Use ${SMALLER_MESH}.`
  };
}

/** The failure behind an error that means memory ran out. Undefined for every other error. */
export function outOfMemoryError(error: unknown): CpuSolverError | undefined {
  if (!(error instanceof KernelMemoryError || error instanceof KernelTrapError || isAllocationFailure(error))) return undefined;
  return {
    code: "out-of-memory",
    message: `The browser ran out of memory during the solve. Close other tabs and try again. If that does not help, use ${SMALLER_MESH}.`
  };
}

/** A smaller load step cannot help against these. */
export function isMemoryShortage({ code }: CpuSolverError): boolean {
  return code === "factor-exceeds-memory" || code === "out-of-memory";
}

/** The failure behind an interrupted solve, whether the user stopped it or memory ran out. */
export function interruptionError(error: unknown): CpuSolverError | undefined {
  return error instanceof KernelStoppedError ? { code: "cancelled", message: "Solve cancelled." } : outOfMemoryError(error);
}

/** Browsers have no error type for a refused array or an overfull collection, so the message has to tell. */
function isAllocationFailure(error: unknown): boolean {
  return error instanceof Error && /^(Range|Internal|DataClone)Error$/.test(error.name) &&
    /allocation|out of memory|maximum (memory )?size exceeded|array (buffer )?length(?!: -)/i.test(error.message);
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}
