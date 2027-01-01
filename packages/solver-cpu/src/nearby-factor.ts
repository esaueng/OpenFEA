import type { SparseFactor } from "@openfea/kernel";
import { csrMatVec, dot, type CsrMatrix } from "./sparse";

/** Unbalanced force that a solution with an earlier factor may leave, relative to the one it is for. Newton's next step takes care of the rest, and a smaller share saves none. */
const REUSE_TOLERANCE = 1e-3;
/** Operations of a factorization per entry of the factor and iteration, so that all iterations take about half its time. */
const FLOPS_PER_ENTRY = 50;
/** Least stiffness in a direction, relative to the earlier tangent. */
const LEAST_HOLD = 1e-4;

/**
 * Solves with the factor of an earlier tangent. From one step to the next only
 * the points that open, close or slide change their stiffness, and conjugate
 * gradients take about one iteration for each direction in which they do
 * (Hestenes and Stiefel, 1952). Undefined where that would take longer than a new
 * factor, or where so little holds a part now that only a new factor can tell.
 */
export function solveWithNearbyFactor(matrix: CsrMatrix, factor: SparseFactor, rhs: Float64Array): Float64Array | undefined {
  const { factorFlops, factorEntries } = factor.plan;
  const mostIterations = Math.floor(factorFlops / (FLOPS_PER_ENTRY * factorEntries));
  const enough = REUSE_TOLERANCE * Math.sqrt(dot(rhs, rhs));
  const solution = new Float64Array(rhs.length);
  const residual = rhs.slice();
  const direction = new Float64Array(rhs.length);
  // The earlier tangent times `direction`.
  const before = new Float64Array(rhs.length);
  let last = 1;
  for (let iteration = 0; iteration < mostIterations; iteration += 1) {
    const [step] = factor.solve([residual]);
    const size = dot(residual, step);
    const share = iteration === 0 ? 0 : size / last;
    for (let row = 0; row < rhs.length; row += 1) {
      direction[row] = step[row] + share * direction[row];
      before[row] = residual[row] + share * before[row];
    }
    const now = csrMatVec(matrix, direction);
    const curvature = dot(direction, now);
    if (!(curvature > LEAST_HOLD * dot(direction, before))) return undefined;
    const length = size / curvature;
    for (let row = 0; row < rhs.length; row += 1) {
      solution[row] += length * direction[row];
      residual[row] -= length * now[row];
    }
    last = size;
    if (Math.sqrt(dot(residual, residual)) <= enough) return solution;
  }
  return undefined;
}
