import { DEFAULT_STRUCTURAL_MAX_DOFS } from "@openfea/solver-cpu/limits";

export { boundedStructuralMaxDofs, estimateFactorCost, LARGEST_MODEL_DOFS, prefersMultigrid, structuralDofBudget, type FactorCost, type PartShape, type StudySolver } from "@openfea/solver-cpu/limits";

/**
 * Resource limits applied by the browser pipeline's bounded solver settings.
 * The first seven entries mirror the retired deployed runner; transient bytes
 * and integration steps provide explicit memory/runtime ceilings.
 */
export type SolveLimits = {
  maxDofs: number;
  maxIterations: number;
  tolerance: number;
  maxFrames: number;
  endTimeSeconds: number;
  minTimeStepSeconds: number;
  minOutputIntervalSeconds: number;
  transientFieldBytes: number;
  maxTimeSteps: number;
};

/**
 * Retired runner limits retained for golden-fixture parity. maxTimeSteps is
 * endTimeSeconds / minTimeStepSeconds; the former service also had a 300 s
 * wall-clock supervisor timeout.
 */
export const CLOUD_SOLVER_LIMITS: SolveLimits = {
  maxDofs: 100000,
  maxIterations: 50000,
  tolerance: 1e-10,
  maxFrames: 2000,
  endTimeSeconds: 10,
  minTimeStepSeconds: 0.0001,
  minOutputIntervalSeconds: 0.0005,
  transientFieldBytes: 1.5e9,
  maxTimeSteps: 100000
};

/**
 * Active CPU browser limits. maxDofs is for linear static studies; those that
 * need a factorization may have half as many (`boundedStructuralMaxDofs`). It
 * only protects the browser while it holds the mesh, the matrices and the
 * results; the solver itself refuses a model whose factorization needs more
 * memory than there is, which can happen far below this count
 * (docs/validation/solve-ladder.md).
 * Memory and integration-step ceilings remain tighter than the retired runner
 * because the browser has no external wall-clock supervisor. The number of steps
 * bounds the work, so a step may be as short as the integrator takes: small
 * stiff parts vibrate at tens of kilohertz.
 *
 * Keeping this in a lightweight subpath lets preflight/UI orchestration share
 * the authoritative cap without pulling solver implementations into the main
 * browser bundle. Every accepted-request deviation still appears in result
 * diagnostics through the browser pipeline.
 */
export const BROWSER_SOLVE_LIMITS: SolveLimits = {
  ...CLOUD_SOLVER_LIMITS,
  maxDofs: DEFAULT_STRUCTURAL_MAX_DOFS,
  minTimeStepSeconds: 1e-6,
  minOutputIntervalSeconds: 1e-6,
  transientFieldBytes: 256e6,
  maxTimeSteps: 20000
};

/** Frames next to one per output interval: the start, a last one at the end time, and up to three peaks in between. */
const TRANSIENT_EXTRA_FRAMES = 5;

/**
 * The frames of a run over time that fit in the memory for its fields.
 *
 * During result conversion each stored frame retains both the raw dynamic fields
 * and the Core result fields. Budget the peak, not only the raw frame: nodal
 * displacement/velocity/acceleration, stress, reactions and derived surface
 * fields plus element strain/stress/von Mises/safety-factor fields, all Float64.
 * The byte budget is configurable for deterministic fixture replay.
 */
export function transientFrameBudget({ nodes, elements }: { nodes: number; elements: number }, transientFieldBytes: number): number {
  const bytesPerFrame = (nodes * 36 + elements * 17) * 8;
  return Math.max(Math.floor(transientFieldBytes / bytesPerFrame), TRANSIENT_EXTRA_FRAMES + 1);
}

/** The shortest output interval, in whole time steps, that stores a run over time in this many frames. */
export function shortestOutputInterval(maxFrames: number, { startTime, endTime, timeStep }: { startTime: number; endTime: number; timeStep: number }): number {
  const intervals = Math.max(maxFrames - TRANSIENT_EXTRA_FRAMES, 1);
  return Math.ceil((endTime - startTime) / intervals / timeStep - 1e-9) * timeStep;
}
