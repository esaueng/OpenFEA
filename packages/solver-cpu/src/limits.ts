import { deviceMemoryBytes, kernelMemoryBudget } from "@openfea/kernel/memory";
import type { CpuSolverError } from "./types";

/** Load steps of a nonlinear solve that names none. Yielding depends on the path of the load; contact alone is found in one. */
export const DEFAULT_LOAD_STEPS = { yielding: 10, contactOnly: 1 } as const;

/** What to do about a model that is too large. */
export const SMALLER_MESH = "a coarser mesh, or a fine mesh only where it matters (local sizes)";

/**
 * The most unknowns any model may have. The memory of the factorization is the
 * real limit and depends on the shape (`memoryShortage`); this one protects
 * what comes before and after it. At this size the mesh, the matrices and the
 * results take about 1.3 GB outside the kernel with Tet10 elements, and the
 * factor of the most slender part still fits in 4 GB. Measurements:
 * docs/validation/solve-ladder.md.
 */
const LARGEST_MODEL_DOFS = 500_000;
const SMALL_DEVICE_DOFS = 150_000;
/** Below this a device gets its share of `LARGEST_MODEL_DOFS`. */
const FULL_SIZE_DEVICE_BYTES = 8 * 2 ** 30;

export const DEFAULT_STRUCTURAL_MAX_DOFS = structuralDofCeiling();
/** Temperature has one unknown per node, so this is the same mesh as the largest structural model. */
export const DEFAULT_THERMAL_MAX_DOFS = Math.floor(LARGEST_MODEL_DOFS / 3);

function structuralDofCeiling(): number {
  const share = (deviceMemoryBytes() ?? FULL_SIZE_DEVICE_BYTES) / FULL_SIZE_DEVICE_BYTES;
  return Math.min(LARGEST_MODEL_DOFS, Math.max(SMALL_DEVICE_DOFS, share * LARGEST_MODEL_DOFS));
}

type StructuralNodeModel = {
  nodes: {
    coordinates: ArrayLike<number>;
  };
};

export function structuralDofCount(model: StructuralNodeModel): number {
  return Math.floor(model.nodes.coordinates.length / 3) * 3;
}

/** A caller may lower the structural cap but cannot raise the solver-owned product ceiling. */
export function boundedStructuralMaxDofs(
  requested: unknown
): number {
  const requestedLimit = positiveInteger(requested);
  return requestedLimit === undefined
    ? DEFAULT_STRUCTURAL_MAX_DOFS
    : Math.min(requestedLimit, DEFAULT_STRUCTURAL_MAX_DOFS);
}

/** A caller may lower the thermal temperature-DOF cap but cannot raise the solver-owned ceiling. */
export function boundedThermalMaxDofs(
  requested: unknown
): number {
  const requestedLimit = positiveInteger(requested);
  return requestedLimit === undefined
    ? DEFAULT_THERMAL_MAX_DOFS
    : Math.min(requestedLimit, DEFAULT_THERMAL_MAX_DOFS);
}

export function structuralDofLimitError(dofs: number, maxDofs: number): CpuSolverError | undefined {
  return dofs > maxDofs
    ? { code: "max-dofs-exceeded", message: `The mesh has ${count(dofs / 3)} nodes, more than the ${count(Math.floor(maxDofs / 3))} that can be solved here. Use ${SMALLER_MESH}.` }
    : undefined;
}

/** What factoring the stiffness matrix of a mesh costs. */
export type FactorCost = { factorBytes: number; factorFlops: number };

/** A row index and a value per matrix entry. */
const BYTES_PER_ENTRY = 12;
/** Ordering, solution vectors and scratch; measured 60 to 250 bytes. */
const WORKING_BYTES_PER_UNKNOWN = 256;

/** Kernel memory for one factorization: the factor, the kernel's copy of the matrix and working arrays. */
export function directSolveBytes(factorBytes: number, unknowns: number, matrixEntries: number): number {
  return factorBytes + BYTES_PER_ENTRY * matrixEntries + WORKING_BYTES_PER_UNKNOWN * unknowns;
}

/** Kernel memory for multigrid: the matrix as it arrives and by nodes, the coarse levels and working arrays. */
export function multigridBytes(unknowns: number, matrixEntries: number): number {
  return 14 * matrixEntries + 1250 * unknowns;
}

const MULTIGRID_UNKNOWNS = 30_000;
const MULTIGRID_SOLVES = 10;

/**
 * Whether multigrid should be faster than the factorization, whose work grows
 * with the square of the unknowns. The first right-hand side is, from this size
 * on. Each further one is cheaper with the factor at hand, which on a slender
 * bar, the easiest part to factorize, pays off after 11 of them at any size:
 * docs/validation/solve-ladder.md.
 */
export function prefersMultigrid(unknowns: number, solveCount: number): boolean {
  return unknowns >= MULTIGRID_UNKNOWNS && solveCount <= MULTIGRID_SOLVES;
}

/** Size of a part, in any one length unit. */
export type PartShape = { volume: number; surfaceArea: number; diagonal: number };

/** V/(S·D) of a cube and of a sphere; no solid part has more. */
const MOST_COMPACT = 0.0962;

/**
 * Cost of a structural mesh before it exists. The factor holds the coupling
 * across cuts through the part, so a long or thin part, whose cuts are small,
 * needs far less than a block with as many unknowns. For bars, plates and
 * blocks alike the operations go with N²·V/(S·D). Fitted on kernel plans of
 * eleven shapes from 30,000 to 600,000 unknowns: the memory is within a third,
 * the operations within a factor of 2.2 (most within 1.3). Meshes of nine STEP
 * parts needed 0.7 to 1.03 times the memory and 0.55 to 1.03 times the
 * operations.
 */
export function estimateFactorCost(dofs: number, { volume, surfaceArea, diagonal }: PartShape): FactorCost {
  const compactness = Math.min(volume / (surfaceArea * diagonal), MOST_COMPACT);
  const shape = compactness > 0 ? compactness : MOST_COMPACT;
  return {
    factorBytes: 381 * dofs ** (4 / 3) * shape ** 0.353,
    factorFlops: 148 * dofs ** 2 * shape ** 0.885
  };
}

/** Nonzeros per row of a Tet10 stiffness matrix. */
const TET10_ENTRIES_PER_ROW = 80;
/** Room for the error of `estimateFactorCost`. */
const ESTIMATE_MARGIN = 0.8;

/** The most unknowns a part can be meshed with so that the direct solver should still fit. */
export function structuralDofBudget(part: PartShape): number {
  const available = ESTIMATE_MARGIN * kernelMemoryBudget();
  const fits = (dofs: number) => directSolveBytes(estimateFactorCost(dofs, part).factorBytes, dofs, TET10_ENTRIES_PER_ROW * dofs) <= available;
  let low = 0;
  let high = DEFAULT_STRUCTURAL_MAX_DOFS;
  if (fits(high)) return high;
  while (high - low > 100) {
    const middle = Math.round((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return low;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}
