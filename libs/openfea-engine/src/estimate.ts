import { estimateFactorCost, multigridBytes, directSolveBytes, LARGEST_MODEL_DOFS, prefersMultigrid } from "@openfea/solver-cpu/limits";
import type { Mesh, SolveEstimate, SolveLimits } from "./api";
import { EngineError } from "./errors";

const DEFAULT_MAX_UNKNOWNS = 300_000;
const DEFAULT_MAX_MEMORY_BYTES = 2 * 2 ** 30;

/** Of one element. The mesher takes no lower limit. */
export const LEAST_NODES = 10;

/** Of a row of the matrix: between 70 and 82 for the parts that were measured. */
const ENTRIES_PER_UNKNOWN = 80;
/** The mesh, the matrix and the results outside the kernel: 2.7 to 3.5 kB were measured. */
const BYTES_OUTSIDE_KERNEL = 3500;
/** Volume by surface and diagonal of a cube, for which a factorization needs the most. */
const CUBE = { volume: 1, surfaceArea: 6, diagonal: Math.sqrt(3) };

export function estimateSolve(mesh: Mesh, limits: SolveLimits = {}): SolveEstimate {
  const maxUnknowns = Math.min(positive(limits.maxUnknowns ?? DEFAULT_MAX_UNKNOWNS, "maxUnknowns"), LARGEST_MODEL_DOFS.multigrid);
  const maxMemoryBytes = positive(limits.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES, "maxMemoryBytes");
  const unknowns = mesh.nodesMm.length;
  const memoryBytes = solveBytes(unknowns);
  const mostNodes = Math.floor(mostUnknowns(maxUnknowns, maxMemoryBytes) / 3);
  const maxNodes = mostNodes < LEAST_NODES ? 0 : mostNodes;
  const share = unknowns / 3 / Math.max(maxNodes, 1);
  return {
    unknowns,
    memoryBytes,
    fits: unknowns <= maxUnknowns && memoryBytes <= maxMemoryBytes,
    limit: {
      maxUnknowns,
      maxMemoryBytes,
      maxNodes,
      // The nodes of a compact part go with the third power of the size, those of a thin one with the second.
      // This takes the one that leaves room.
      sizeFactor: share > 1 ? share ** (1 / 2) : share ** (1 / 3)
    }
  };
}

function positive(value: unknown, name: keyof SolveLimits): number {
  if (typeof value !== "number" || !(value > 0)) throw new EngineError("invalid-solve-options", `The limit ${name} has to be above 0.`, { path: name });
  return value;
}

/** Grows with the unknowns everywhere, although the solver changes its method on the way. */
function solveBytes(unknowns: number): number {
  return Math.round(BYTES_OUTSIDE_KERNEL * unknowns + kernelBytes(unknowns));
}

function kernelBytes(unknowns: number): number {
  const factorized = (count: number) => directSolveBytes(estimateFactorCost(count, CUBE).factorBytes, count, ENTRIES_PER_UNKNOWN * count);
  return prefersMultigrid(unknowns, 1)
    ? Math.max(multigridBytes(unknowns, ENTRIES_PER_UNKNOWN * unknowns), factorized(largestFactorized()))
    : factorized(unknowns);
}

/** The largest model that is still factorized. */
function largestFactorized(): number {
  let [low, high] = [0, LARGEST_MODEL_DOFS.multigrid];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (prefersMultigrid(middle, 1)) high = middle;
    else low = middle;
  }
  return low;
}

function mostUnknowns(maxUnknowns: number, maxMemoryBytes: number): number {
  if (solveBytes(maxUnknowns) <= maxMemoryBytes) return Math.floor(maxUnknowns);
  let [low, high] = [0, Math.floor(maxUnknowns)];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (solveBytes(middle) <= maxMemoryBytes) low = middle;
    else high = middle;
  }
  return low;
}
