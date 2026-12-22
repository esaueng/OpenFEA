import { facetQuadrature, type NormalizedOpenFEAModel } from "@openfea/core";
import { addSparseEntry, createSparseMatrixBuilder, csrMatVec, toCsrMatrix, type CsrMatrix } from "./sparse";
import type { CpuSolverError, ElasticSupportDiagnostics } from "./types";

export type { ElasticSupportDiagnostics } from "./types";

/**
 * Elastic (Winkler foundation) supports, plan 036 R1.5.
 *
 * Each support face carries distributed linear springs with a normal and a
 * tangential stiffness per unit area per unit displacement (foundation modulus
 * k, N/m^3 in m-N-s-Pa models and N/mm^3 in mm-N-s-MPa models). The face
 * stiffness is the consistent matrix
 *
 *   K_e = integral over the face of N^T N dA  (x)  (k_n n n^T + k_t (I - n n^T))
 *
 * with the facet's own unit normal n, which varies along a curved Tri6 facet.
 * The quadrature is exact on flat facets. K_e is symmetric positive semidefinite per facet, and positive definite on the face
 * DOFs when both stiffnesses are positive, so a model held only by such a face
 * has no rigid-body modes.
 *
 * Approximations, stated wherever the support is shown: the springs act
 * independently (no shear coupling through the foundation) and carry tension
 * as well as compression (no lift-off).
 */

export type ElasticSupportAssembly = {
  /** Global 3N x 3N foundation stiffness, or undefined when no active elastic support exists. */
  matrix?: CsrMatrix;
  diagnostics?: ElasticSupportDiagnostics;
};

/** Active elastic-support conditions of a step. */
export function activeElasticSupports(model: NormalizedOpenFEAModel, boundaryConditionNames: readonly string[] | undefined) {
  if (!boundaryConditionNames?.length) return [];
  const active = new Set(boundaryConditionNames);
  return model.boundaryConditions.flatMap((condition) => condition.type === "elasticSupport" && active.has(condition.name) ? [condition] : []);
}

/** Scalar consistent face matrix entry count for one facet (for triplet capacity). */
export function elasticSupportTripletCount(model: NormalizedOpenFEAModel, boundaryConditionNames: readonly string[] | undefined): number {
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (!supports.length) return 0;
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set]));
  let count = 0;
  for (const support of supports) {
    for (const facetId of surfaceSets.get(support.surfaceSet)?.facets ?? []) {
      const nodes = facets.get(facetId)?.nodes.length ?? 0;
      count += (3 * nodes) ** 2;
    }
  }
  return count;
}

/** Assembles the foundation stiffness of every elastic support active in the step. */
export function assembleElasticSupportStiffness(
  model: NormalizedOpenFEAModel,
  boundaryConditionNames: readonly string[] | undefined
): { ok: true; assembly: ElasticSupportAssembly } | { ok: false; error: CpuSolverError } {
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (!supports.length) return { ok: true, assembly: {} };
  const dofs = model.counts.nodes * 3;
  const builder = createSparseMatrixBuilder(dofs, dofs, elasticSupportTripletCount(model, boundaryConditionNames));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set]));
  const coordinates = model.nodes.coordinates;
  let facetCount = 0;
  let totalArea = 0;
  for (const support of supports) {
    const kn = support.normalStiffness;
    const kt = support.tangentialStiffness;
    if (!(kn >= 0) || !(kt >= 0) || !Number.isFinite(kn) || !Number.isFinite(kt) || !(kn > 0 || kt > 0)) {
      return failure("invalid-elastic-support", `Elastic support ${support.name} needs finite, non-negative stiffnesses with at least one positive.`);
    }
    const surfaceSet = surfaceSets.get(support.surfaceSet);
    if (!surfaceSet?.facets.length) {
      return failure("missing-elastic-support-surface", `Elastic support ${support.name} references an empty or missing surface set ${support.surfaceSet}.`);
    }
    let supportArea = 0;
    for (const facetId of surfaceSet.facets) {
      const facet = facets.get(facetId);
      if (!facet) return failure("missing-surface-facet", `Elastic support ${support.name} references missing surface facet ${facetId}.`);
      const nodes = facet.nodes;
      let facetArea = 0;
      const block = new Float64Array((3 * nodes.length) ** 2);
      for (const { shape, normal, area } of facetQuadrature(coordinates, nodes)) {
        facetArea += area;
        for (let row = 0; row < 3 * nodes.length; row += 1) {
          const i = row % 3;
          for (let column = 0; column < 3 * nodes.length; column += 1) {
            const j = column % 3;
            const spring = (kn - kt) * (normal[i] * normal[j]) + (i === j ? kt : 0);
            block[row * 3 * nodes.length + column] += area * (shape[(row - i) / 3] * shape[(column - j) / 3]) * spring;
          }
        }
      }
      if (!(facetArea > 0)) continue;
      block.forEach((value, entry) => {
        const [row, column] = [Math.floor(entry / (3 * nodes.length)), entry % (3 * nodes.length)];
        if (value !== 0) addSparseEntry(builder, nodes[Math.floor(row / 3)] * 3 + (row % 3), nodes[Math.floor(column / 3)] * 3 + (column % 3), value);
      });
      supportArea += facetArea;
      facetCount += 1;
    }
    if (!(supportArea > 0)) {
      return failure("degenerate-elastic-support-surface", `Elastic support ${support.name} has no facet with positive area.`);
    }
    totalArea += supportArea;
  }
  return {
    ok: true,
    assembly: {
      matrix: toCsrMatrix(builder),
      diagnostics: { supportCount: supports.length, facetCount, area: totalArea, formulation: "consistent-face-winkler-foundation" }
    }
  };
}

/** Foundation force on the body, -K_found u, at every DOF. */
export function elasticSupportForce(matrix: CsrMatrix | undefined, displacement: Float64Array): Float64Array | undefined {
  if (!matrix) return undefined;
  const force = csrMatVec(matrix, displacement);
  for (let index = 0; index < force.length; index += 1) force[index] = -force[index]!;
  return force;
}

function failure(code: string, message: string): { ok: false; error: CpuSolverError } {
  return { ok: false, error: { code, message } };
}
