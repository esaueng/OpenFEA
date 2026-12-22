import {
  assembleNodalLoadVectorWithDiagnostics,
  normalizeModelJson,
  type BoundaryConditionJson,
  type LoadAssemblyDiagnostics,
  type NormalizedElementBlock,
  type NormalizedOpenFEAModel,
} from "@openfea/core";
import { collectTetCoordinates, recoverStress, recoverTet4Strain } from "./element";
import type { Kernel } from "@openfea/kernel";
import { computeTet4ElementStiffness, computeTet4Geometry, computeVonMisesStress } from "./element";
import { computeTet10ElementStiffness, computeTet10Volume, recoverTet10CentroidStrain, recoverTet10NodalStrains, TET10_NODE_COUNT } from "./element-tet10";
import { solveDenseLinearSystem } from "./linear-solve";
import { LinearSystem, nodesOfFreeDofs, type LinearSolveResult, type LinearSystemOptions } from "./linear-system";
import { boundedStructuralMaxDofs, structuralDofCount, structuralDofLimitError } from "./limits";
import { computeLinearElasticDMatrix } from "./material";
import { assembleMeshConnectionStiffness, separableContacts, type ConnectionAssemblyDiagnostics } from "./connections";
import { assembleElasticSupportStiffness, elasticSupportForce, type ElasticSupportDiagnostics } from "./elastic-support";
import { staticCoreResultFromSolve } from "./results";
import { SPARSE_ALGEBRA_POLICY } from "./sparse-policy";
import {
  createSparseMatrixBuilder,
  csrMatVec,
  estimateCsrMemoryBytes,
  reduceCsrRhs,
  reduceCsrSystem,
  toCsrMatrix,
  type CsrMatrix
} from "./sparse";
import { addCsrMatrices, assembleElementStiffness } from "./stiffness-assembly";
import type {
  CpuSolverDiagnostics,
  CpuSolverError,
  CpuSolverInput,
  CpuSolverOptions,
  SolverHooks,
  StaticLinearTet4CpuResult,
  StaticLinearTet4CpuSolveResult
} from "./types";

const COMPONENT_INDEX = {
  x: 0,
  y: 1,
  z: 2
} as const;

export type PreparedStaticLinearTetSystem = {
  model: NormalizedOpenFEAModel;
  /** Global stiffness including any elastic-support (foundation) terms. */
  stiffness: CsrMatrix;
  /** Foundation stiffness alone, kept so reactions include the elastic-support forces. */
  supportStiffness?: CsrMatrix;
  elasticSupports?: ElasticSupportDiagnostics;
  reducedStiffness: CsrMatrix;
  constraints: Map<number, number>;
  free: Int32Array;
  dofs: number;
  connections?: ConnectionAssemblyDiagnostics;
  /** Factorization shared by the load cases. Created by the first solve; free it with `dispose`. */
  linearSystem?: LinearSystem;
};

export type PreparedStaticLinearTetResult =
  | { ok: true; system: PreparedStaticLinearTetSystem }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<CpuSolverDiagnostics> };

export type PreparedStaticLoadCaseSolveResult = StaticLinearTet4CpuSolveResult & {
  reducedSolution?: Float64Array;
};

export type StaticLoadCaseInput = {
  id: string;
  loadNames: string[];
};

export type StaticLoadCaseSolve = {
  id: string;
  result: StaticLinearTet4CpuResult;
  diagnostics: CpuSolverDiagnostics;
  reducedSolution: Float64Array;
};

export type StaticLoadCaseBatchSolveResult =
  | { ok: true; prepared: PreparedStaticLinearTetSystem; cases: StaticLoadCaseSolve[] }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<CpuSolverDiagnostics>; caseId?: string };

export function solveStaticLinearTet4Cpu(
  input: CpuSolverInput,
  options: CpuSolverOptions = {}
): StaticLinearTet4CpuSolveResult {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok) {
    return {
      ok: false,
      error: modelResult.error
    };
  }

  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs);
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError) return failure(limitError.code, limitError.message, { dofs });

  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "staticLinear") {
    return failure("invalid-step", "Selected step must exist and have type staticLinear.", { dofs });
  }

  const constraints = collectConstraints(model, step.boundaryConditions);
  if (!constraints.ok) {
    return failure(constraints.error.code, constraints.error.message, { dofs });
  }

  const constrainedDofs = constraints.values.size;
  const freeDofs = dofs - constrainedDofs;
  if (freeDofs <= 0) {
    return failure("no-free-dofs", "Model has no free DOFs to solve.", {
      dofs,
      constrainedDofs,
      freeDofs
    });
  }

  const free = enumerateFreeDofs(dofs, constraints.values);
  const loadAssembly = assembleNodalForcesWithDiagnostics(model, step.loads);
  if (!loadAssembly.ok) {
    return failure(loadAssembly.error.code, loadAssembly.error.message, {
      dofs,
      constrainedDofs,
      freeDofs
    });
  }
  const loads = loadAssembly.forces;
  const reportedLoadAssembly = hasAdvancedLoadPrimitives(model, step.loads) ? loadAssembly.diagnostics : undefined;
  const refused = refuseSeparableContacts(model);
  if (refused) return failure(refused.code, refused.message, { dofs });
  const solverMode = selectSolverMode(dofs, options, model, step.loads);

  if (solverMode === "dense") {
    const assembly = assembleDenseStiffness(model, options.hooks, step.boundaryConditions);
    if (!assembly.ok) return failure(assembly.error.code, assembly.error.message, { dofs });
    return solveDenseSystem(model, assembly.stiffness, loads, constraints.values, free, options, reportedLoadAssembly, assembly.elasticSupport);
  }

  const assembly = assembleSparseStiffness(model, options.hooks, step.boundaryConditions, options.kernel);
  if (!assembly.ok) return failure(assembly.error.code, assembly.error.message, { dofs });
  return solveSparseSystem(model, assembly.stiffness, loads, constraints.values, free, options, reportedLoadAssembly, assembly.connections, assembly.elasticSupport);
}

function hasAdvancedLoadPrimitives(model: NormalizedOpenFEAModel, loadNames: string[]): boolean {
  const selected = new Set(loadNames);
  return model.loads.some((load) => selected.has(load.name) && (
    load.type === "surfaceTraction"
    || load.type === "bodyForceDensity"
    || load.type === "remoteForce"
    || load.type === "equivalentBoltPreload"
  ));
}

export function solveStaticLinearTet(
  input: CpuSolverInput,
  options: CpuSolverOptions = {}
): StaticLinearTet4CpuSolveResult {
  const method = options.method ?? options.solverMode ?? "auto";
  return solveStaticLinearTet4Cpu(input, {
    ...options,
    solverMode: method
  });
}

/** What a linear solve does with contacts that can come apart: refuse them, hold them closed, or leave them out. */
export type SeparableContactHandling = "refuse" | "hold" | "omit";

function refuseSeparableContacts(model: NormalizedOpenFEAModel): CpuSolverError | undefined {
  return separableContacts(model).length
    ? { code: "nonlinear-contact", message: "This model has contacts that can come apart. Solve it with solveStaticContact." }
    : undefined;
}

/** Assemble and reduce the shared stiffness matrix once for a family of load cases. */
export function prepareStaticLinearTetSystem(
  input: CpuSolverInput,
  boundaryConditionNames: string[],
  options: CpuSolverOptions = {},
  contacts: SeparableContactHandling = "refuse"
): PreparedStaticLinearTetResult {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok) return modelResult;
  const model = modelResult.model;
  const refused = contacts === "refuse" ? refuseSeparableContacts(model) : undefined;
  if (refused) return preparedFailure(refused.code, refused.message);
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs);
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError) return preparedFailure(limitError.code, limitError.message, { dofs });
  const constraints = collectConstraints(model, boundaryConditionNames);
  if (!constraints.ok) return preparedFailure(constraints.error.code, constraints.error.message, { dofs });
  const free = enumerateFreeDofs(dofs, constraints.values);
  if (!free.length) {
    return preparedFailure("no-free-dofs", "Model has no free DOFs to solve.", {
      dofs,
      constrainedDofs: constraints.values.size,
      freeDofs: 0
    });
  }
  const assembled = assembleSparseStiffness(model, options.hooks, boundaryConditionNames, options.kernel, contacts === "omit");
  if (!assembled.ok) return preparedFailure(assembled.error.code, assembled.error.message, { dofs });
  const reduced = reduceCsrSystem(assembled.stiffness, new Float64Array(dofs), free, constraints.values);
  return {
    ok: true,
    system: {
      model,
      stiffness: assembled.stiffness,
      ...(assembled.elasticSupport ? { supportStiffness: assembled.elasticSupport.matrix, elasticSupports: assembled.elasticSupport.diagnostics } : {}),
      reducedStiffness: reduced.matrix,
      constraints: constraints.values,
      free,
      dofs,
      ...(assembled.connections ? { connections: assembled.connections } : {})
    }
  };
}

/** Solve and recover one right-hand side against a prepared shared system. */
export function solvePreparedStaticLoadCase(
  prepared: PreparedStaticLinearTetSystem,
  loadNames: string[],
  options: CpuSolverOptions = {},
  initialGuess?: Float64Array
): PreparedStaticLoadCaseSolveResult {
  const loadAssembly = assembleNodalForcesWithDiagnostics(prepared.model, loadNames);
  if (!loadAssembly.ok) {
    return failure(loadAssembly.error.code, loadAssembly.error.message, {
      dofs: prepared.dofs,
      constrainedDofs: prepared.constraints.size,
      freeDofs: prepared.free.length
    });
  }
  const reducedRhs = reduceCsrRhs(prepared.stiffness, loadAssembly.forces, prepared.free, prepared.constraints);
  if (!prepared.linearSystem) {
    const created = LinearSystem.create(prepared.reducedStiffness, nodesOfFreeDofs(prepared.free), staticLinearSystemOptions(options));
    if (!created.ok) {
      return failure(created.error.code, created.error.message, {
        dofs: prepared.dofs,
        constrainedDofs: prepared.constraints.size,
        freeDofs: prepared.free.length,
        solverMode: "sparse",
        converged: false
      });
    }
    prepared.linearSystem = created.system;
  }
  const linearSystem = prepared.linearSystem;
  const solve = linearSystem.solve(reducedRhs, { initialGuess, hooks: options.hooks });
  if (!solve.ok) {
    return failure(solve.error.code, solve.error.message, {
      dofs: prepared.dofs,
      constrainedDofs: prepared.constraints.size,
      freeDofs: prepared.free.length,
      relativeResidual: solve.relativeResidual,
      solverMode: "sparse",
      iterations: solve.iterations,
      converged: false
    });
  }
  const finished = finishSolve(
    prepared.model,
    loadAssembly.forces,
    prepared.constraints,
    prepared.free,
    solve.solution,
    (displacement) => csrMatVec(prepared.stiffness, displacement),
    {
      ...(prepared.elasticSupports ? { elasticSupports: prepared.elasticSupports } : {}),
      solverMode: "sparse",
      ...linearSolveDiagnostics(linearSystem, solve, options),
      matrixRows: prepared.dofs,
      matrixNonZeros: prepared.stiffness.values.length,
      estimatedMatrixBytes: estimateCsrMemoryBytes(prepared.stiffness),
      visualizationSmoothing: options.visualizationSmoothing,
      ...(hasAdvancedLoadPrimitives(prepared.model, loadNames) ? { loadAssembly: loadAssembly.diagnostics } : {}),
      ...(prepared.connections ? { connections: prepared.connections } : {})
    },
    prepared.supportStiffness
  );
  return finished.ok ? { ...finished, reducedSolution: solve.solution } : finished;
}

/** Batch static cases on one factorization, or with warm starts when the solver is iterative. */
export function solveStaticLinearTetLoadCases(
  input: CpuSolverInput,
  boundaryConditionNames: string[],
  cases: StaticLoadCaseInput[],
  options: CpuSolverOptions = {}
): StaticLoadCaseBatchSolveResult {
  const prepared = prepareStaticLinearTetSystem(input, boundaryConditionNames, options);
  if (!prepared.ok) return prepared;
  const solvedCases: StaticLoadCaseSolve[] = [];
  let initialGuess: Float64Array | undefined;
  try {
    for (const loadCase of cases) {
      const solved = solvePreparedStaticLoadCase(prepared.system, loadCase.loadNames, options, initialGuess);
      if (!solved.ok) return { ...solved, caseId: loadCase.id };
      initialGuess = solved.reducedSolution;
      solvedCases.push({
        id: loadCase.id,
        result: solved.result,
        diagnostics: solved.diagnostics,
        reducedSolution: solved.reducedSolution!
      });
    }
  } finally {
    prepared.system.linearSystem?.dispose();
    prepared.system.linearSystem = undefined;
  }
  return { ok: true, prepared: prepared.system, cases: solvedCases };
}

/** Superpose linear tensor/vector quantities, then recompute nonlinear stress measures. */
export function combineStaticLinearTetResults(
  prepared: PreparedStaticLinearTetSystem,
  terms: Array<{ factor: number; result: StaticLinearTet4CpuResult }>,
  options: CpuSolverOptions = {}
): StaticLinearTet4CpuSolveResult {
  if (!terms.length || terms.some((term) => !Number.isFinite(term.factor))) {
    return failure("invalid-load-combination", "A static load combination requires at least one finite signed factor.", { dofs: prepared.dofs });
  }
  const displacement = weightedArray(terms, "displacement", prepared.dofs);
  const reactionForce = weightedArray(terms, "reactionForce", prepared.dofs);
  const strain = weightedArray(terms, "strain", prepared.model.counts.elements * 6);
  const stress = weightedArray(terms, "stress", prepared.model.counts.elements * 6);
  const recovered = recoverElementResults(prepared.model, displacement);
  if (!recovered.ok) return failure(recovered.error.code, recovered.error.message, { dofs: prepared.dofs });
  const vonMises = new Float64Array(prepared.model.counts.elements);
  for (let element = 0; element < vonMises.length; element += 1) {
    vonMises[element] = computeVonMisesStress(stress.subarray(element * 6, element * 6 + 6));
  }
  const result: StaticLinearTet4CpuResult = {
    displacement,
    reactionForce,
    strain,
    stress,
    vonMises,
    nodalVonMises: recovered.nodalVonMises,
    vonMisesPeak: recovered.vonMisesPeak,
    vonMisesPeakNode: recovered.vonMisesPeakNode,
    provenance: terms[0]!.result.provenance
  };
  const diagnostics: CpuSolverDiagnostics = {
    dofs: prepared.dofs,
    freeDofs: prepared.free.length,
    constrainedDofs: prepared.constraints.size,
    residualNorm: 0,
    relativeResidual: 0,
    maxDisplacement: maxNodeVectorNorm(displacement),
    maxVonMisesStress: maxAbs(recovered.vonMisesPeak),
    solverMode: "sparse",
    iterations: 0,
    converged: true,
    matrixRows: prepared.dofs,
    matrixNonZeros: prepared.stiffness.values.length,
    visualizationSmoothing: options.visualizationSmoothing
  };
  result.coreResult = staticCoreResultFromSolve(prepared.model, result, diagnostics);
  return { ok: true, result, diagnostics };
}

function weightedArray(
  terms: Array<{ factor: number; result: StaticLinearTet4CpuResult }>,
  key: "displacement" | "reactionForce" | "strain" | "stress",
  length: number
): Float64Array {
  const combined = new Float64Array(length);
  for (const term of terms) {
    const values = term.result[key];
    if (values.length !== length) throw new Error(`Cannot combine ${key} arrays with different lengths.`);
    for (let index = 0; index < length; index += 1) combined[index] += term.factor * values[index];
  }
  return combined;
}

export function getNormalizedModel(input: CpuSolverInput):
  | { ok: true; model: NormalizedOpenFEAModel }
  | { ok: false; error: CpuSolverError } {
  if (isNormalizedModel(input)) {
    return { ok: true, model: input };
  }

  const result = normalizeModelJson(input);
  if (!result.ok) {
    const densityError = result.report.errors.find((issue) =>
      issue.code === "missing-dynamic-material-density" || issue.code === "missing-inertial-material-density"
    );
    const hasModalStep = Array.isArray(input.steps) && input.steps.some((step) => step.type === "modal");
    // Only modal solves are gated on modal supports: a model carrying an
    // incomplete modal step alongside a valid static step must still solve
    // statically. The modal entry points surface this error for modal steps.
    const modalSupportError = hasModalStep
      ? result.report.errors.find((issue) => issue.code === "missing-modal-support")
      : undefined;
    return {
      ok: false,
      error: {
        code: modalSupportError ? "insufficient-modal-constraints" : "validation-failed",
        message: modalSupportError
          ? "Model is insufficiently constrained for modal analysis. Add or revise supports in the Supports step."
          : densityError
            ? hasModalStep ? "Modal solve requires material density." : "Dynamic solve requires material density."
            : "Input model failed OpenFEA Core validation.",
        report: result.report
      }
    };
  }

  return { ok: true, model: result.model };
}

export type AssembledElasticSupport = { matrix: CsrMatrix; diagnostics: ElasticSupportDiagnostics };

/**
 * Dense global stiffness. Elastic supports (plan 036 R1.5) named in
 * `boundaryConditionNames` add their foundation matrix; it is also returned
 * on its own so reactions can include the foundation forces.
 */
export function assembleDenseStiffness(model: NormalizedOpenFEAModel, hooks?: SolverHooks, boundaryConditionNames?: readonly string[]):
  | { ok: true; stiffness: Float64Array; elasticSupport?: AssembledElasticSupport }
  | { ok: false; error: CpuSolverError } {
  const dofs = model.counts.nodes * 3;
  const stiffness = new Float64Array(dofs * dofs);

  const elementAssembly = assembleElementStiffnesses(model, {
    add(block, elementOffset, elementStiffness, nodeCount) {
      scatterDenseElementStiffness(stiffness, dofs, block, elementOffset, elementStiffness, nodeCount);
    }
  }, hooks);
  if (!elementAssembly.ok) return elementAssembly;

  const foundation = assembleElasticSupportStiffness(model, boundaryConditionNames);
  if (!foundation.ok) return foundation;
  const elasticSupport = foundation.assembly.matrix && foundation.assembly.diagnostics
    ? { matrix: foundation.assembly.matrix, diagnostics: foundation.assembly.diagnostics }
    : undefined;
  if (elasticSupport) {
    const matrix = elasticSupport.matrix;
    for (let row = 0; row < matrix.rowCount; row += 1) {
      for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
        stiffness[row * dofs + matrix.colInd[entry]] += matrix.values[entry];
      }
    }
  }

  return { ok: true, stiffness, ...(elasticSupport ? { elasticSupport } : {}) };
}

/**
 * Sparse global stiffness. Elastic supports (plan 036 R1.5) named in
 * `boundaryConditionNames` add their foundation matrix; it is also returned
 * on its own so reactions can include the foundation forces.
 */
export function assembleSparseStiffness(
  model: NormalizedOpenFEAModel,
  hooks?: SolverHooks,
  boundaryConditionNames?: readonly string[],
  kernel?: Kernel,
  omitSeparableContacts = false
):
  | { ok: true; stiffness: CsrMatrix; connections?: ConnectionAssemblyDiagnostics; elasticSupport?: AssembledElasticSupport }
  | { ok: false; error: CpuSolverError } {
  const dofs = model.counts.nodes * 3;
  const foundation = assembleElasticSupportStiffness(model, boundaryConditionNames);
  if (!foundation.ok) return foundation;
  const elasticSupport = foundation.assembly.matrix && foundation.assembly.diagnostics
    ? { matrix: foundation.assembly.matrix, diagnostics: foundation.assembly.diagnostics }
    : undefined;
  const elements = assembleElementStiffness(model, kernel);
  if (!elements.ok) return elements;
  hooks?.onProgress?.({ phase: "assemble", completed: model.counts.elements, total: model.counts.elements });
  let stiffness = elements.stiffness;

  const builder = createSparseMatrixBuilder(dofs, dofs, connectionTripletCapacity(model));
  const connections = assembleMeshConnectionStiffness(builder, model, omitSeparableContacts);
  if (!connections.ok) return connections;
  if (builder.entryCount > 0) stiffness = addCsrMatrices(stiffness, toCsrMatrix(builder));
  if (elasticSupport) stiffness = addCsrMatrices(stiffness, elasticSupport.matrix);

  return { ok: true, stiffness, connections: connections.diagnostics, ...(elasticSupport ? { elasticSupport } : {}) };
}

function connectionTripletCapacity(model: NormalizedOpenFEAModel): number {
  let capacity = 0;
  if (!model.meshConnections.length) return capacity;
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
  for (const connection of model.meshConnections) {
    if (connection.type !== "tie" && connection.type !== "contact") continue;
    const sourceSet = surfaceSets.get(connection.source);
    const targetSet = surfaceSets.get(connection.target);
    if (!sourceSet || !targetSet) continue;
    const sourceNodes = new Set<number>();
    for (const facetId of sourceSet.facets) {
      for (const node of facets.get(facetId)?.nodes ?? []) sourceNodes.add(node);
    }
    let targetNodeCount = 0;
    for (const facetId of targetSet.facets) {
      targetNodeCount = Math.max(targetNodeCount, facets.get(facetId)?.nodes.length ?? 0);
    }
    const scalarTerms = 1 + targetNodeCount;
    const equationEntries = connection.type === "tie"
      ? 3 * scalarTerms * scalarTerms
      : (3 * scalarTerms) ** 2;
    capacity += sourceNodes.size * equationEntries;
  }
  return capacity;
}

export function assembleNodalForces(model: NormalizedOpenFEAModel, loadNames: string[]): Float64Array {
  const result = assembleNodalForcesWithDiagnostics(model, loadNames);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.forces;
}

export function assembleNodalForcesWithDiagnostics(model: NormalizedOpenFEAModel, loadNames: string[]):
  | { ok: true; forces: Float64Array; diagnostics: LoadAssemblyDiagnostics }
  | { ok: false; error: CpuSolverError } {
  const result = assembleNodalLoadVectorWithDiagnostics(model, loadNames);
  if (result.diagnostics.errors.length > 0) {
    const firstError = result.diagnostics.errors[0];
    return {
      ok: false,
      error: {
        code: firstError.code,
        message: result.diagnostics.errors.map((error) => error.message).join("; ")
      }
    };
  }
  return { ok: true, forces: result.vector, diagnostics: result.diagnostics };
}

export function collectConstraints(model: NormalizedOpenFEAModel, boundaryConditionNames: string[]):
  | { ok: true; values: Map<number, number> }
  | { ok: false; error: CpuSolverError } {
  const values = new Map<number, number>();
  const activeBoundaryConditions = new Set(boundaryConditionNames);
  const nodeSets = new Map(model.nodeSets.map((nodeSet) => [nodeSet.name, nodeSet.nodes]));
  const surfaceSets = new Map(model.surfaceSets.map((surfaceSet) => [surfaceSet.name, surfaceSet]));
  const surfaceFacetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));

  for (const boundaryCondition of model.boundaryConditions) {
    if (!activeBoundaryConditions.has(boundaryCondition.name)) {
      continue;
    }
    const nodes = nodesForBoundaryCondition(boundaryCondition, nodeSets, surfaceSets, surfaceFacetById);

    if (boundaryCondition.type === "fixed") {
      for (const component of boundaryCondition.components) {
        for (const node of nodes) {
          const conflict = setConstraint(values, node * 3 + COMPONENT_INDEX[component], 0);
          if (conflict) return conflict;
        }
      }
    } else if (boundaryCondition.type === "prescribedDisplacement") {
      for (const node of nodes) {
        const conflict = setConstraint(
          values,
          node * 3 + COMPONENT_INDEX[boundaryCondition.component],
          boundaryCondition.value
        );
        if (conflict) return conflict;
      }
    }
  }

  return { ok: true, values };
}

function nodesForBoundaryCondition(
  boundaryCondition: BoundaryConditionJson,
  nodeSets: Map<string, Uint32Array>,
  surfaceSets: Map<string, NormalizedOpenFEAModel["surfaceSets"][number]>,
  facetById: Map<number, NormalizedOpenFEAModel["surfaceFacets"][number]>
): number[] {
  if (boundaryCondition.type === "fixed" && "surfaceSet" in boundaryCondition && boundaryCondition.surfaceSet) {
    return nodesFromSurfaceSet(surfaceSets.get(boundaryCondition.surfaceSet), facetById);
  }
  if ("nodeSet" in boundaryCondition && boundaryCondition.nodeSet) {
    return Array.from(nodeSets.get(boundaryCondition.nodeSet) ?? []);
  }
  return [];
}

function nodesFromSurfaceSet(
  surfaceSet: NormalizedOpenFEAModel["surfaceSets"][number] | undefined,
  facetById: Map<number, NormalizedOpenFEAModel["surfaceFacets"][number]>
): number[] {
  const nodes = new Set<number>();
  if (!surfaceSet) return [];
  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet) continue;
    for (const node of facet.nodes) nodes.add(node);
  }
  return [...nodes];
}

export function enumerateFreeDofs(dofs: number, constraints: Map<number, number>): Int32Array {
  const free = new Int32Array(dofs - constraints.size);
  let freeIndex = 0;
  for (let dof = 0; dof < dofs; dof += 1) {
    if (!constraints.has(dof)) {
      free[freeIndex] = dof;
      freeIndex += 1;
    }
  }
  return free;
}

function solveDenseSystem(
  model: NormalizedOpenFEAModel,
  stiffness: Float64Array,
  loads: Float64Array,
  constraints: Map<number, number>,
  free: Int32Array,
  options: CpuSolverOptions,
  loadAssembly: LoadAssemblyDiagnostics | undefined,
  elasticSupport?: AssembledElasticSupport
): StaticLinearTet4CpuSolveResult {
  const dofs = model.counts.nodes * 3;
  const freeDofs = free.length;
  const singularTolerance = options.singularTolerance ?? 1e-12;
  const kff = new Float64Array(freeDofs * freeDofs);
  const rhs = new Float64Array(freeDofs);
  for (let rowIndex = 0; rowIndex < freeDofs; rowIndex += 1) {
    const rowDof = free[rowIndex];
    rhs[rowIndex] = loads[rowDof];
    for (const [constrainedDof, value] of constraints) {
      rhs[rowIndex] -= stiffness[rowDof * dofs + constrainedDof] * value;
    }
    for (let colIndex = 0; colIndex < freeDofs; colIndex += 1) {
      kff[rowIndex * freeDofs + colIndex] = stiffness[rowDof * dofs + free[colIndex]];
    }
  }

  const solve = solveDenseLinearSystem(kff, rhs, singularTolerance);
  if (!solve.ok) {
    return failure(solve.error.code, solve.error.message, {
      dofs,
      constrainedDofs: constraints.size,
      freeDofs,
      solverMode: "dense"
    });
  }

  return finishSolve(model, loads, constraints, free, solve.solution, multiplyDenseMatrixVector(stiffness, dofs), {
    solverMode: "dense",
    iterations: freeDofs,
    converged: true,
    matrixRows: dofs,
    matrixNonZeros: dofs * dofs,
    visualizationSmoothing: options.visualizationSmoothing,
    ...(loadAssembly ? { loadAssembly } : {}),
    ...(elasticSupport ? { elasticSupports: elasticSupport.diagnostics } : {})
  }, elasticSupport?.matrix);
}

function solveSparseSystem(
  model: NormalizedOpenFEAModel,
  stiffness: CsrMatrix,
  loads: Float64Array,
  constraints: Map<number, number>,
  free: Int32Array,
  options: CpuSolverOptions,
  loadAssembly: LoadAssemblyDiagnostics | undefined,
  connections?: ConnectionAssemblyDiagnostics,
  elasticSupport?: AssembledElasticSupport
): StaticLinearTet4CpuSolveResult {
  const reduced = reduceCsrSystem(stiffness, loads, free, constraints);
  const created = LinearSystem.create(reduced.matrix, nodesOfFreeDofs(free), staticLinearSystemOptions(options));
  if (!created.ok) {
    return failure(created.error.code, created.error.message, {
      dofs: model.counts.nodes * 3,
      constrainedDofs: constraints.size,
      freeDofs: free.length,
      solverMode: "sparse",
      converged: false
    });
  }
  const linearSystem = created.system;
  const solve = linearSystem.solve(reduced.rhs);
  const solveDiagnostics = solve.ok ? linearSolveDiagnostics(linearSystem, solve, options) : undefined;
  linearSystem.dispose();
  if (!solve.ok) {
    return failure(solve.error.code, solve.error.message, {
      dofs: model.counts.nodes * 3,
      constrainedDofs: constraints.size,
      freeDofs: free.length,
      relativeResidual: solve.relativeResidual,
      solverMode: "sparse",
      iterations: solve.iterations,
      converged: false
    });
  }

  return finishSolve(model, loads, constraints, free, solve.solution, (displacement) => csrMatVec(stiffness, displacement), {
    solverMode: "sparse",
    ...solveDiagnostics,
    matrixRows: model.counts.nodes * 3,
    matrixNonZeros: stiffness.values.length,
    estimatedMatrixBytes: estimateCsrMemoryBytes(stiffness),
    visualizationSmoothing: options.visualizationSmoothing,
    ...(loadAssembly ? { loadAssembly } : {}),
    ...(connections ? { connections } : {}),
    ...(elasticSupport ? { elasticSupports: elasticSupport.diagnostics } : {})
  }, elasticSupport?.matrix);
}

function staticLinearSystemOptions(options: CpuSolverOptions): LinearSystemOptions {
  return {
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks,
    tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
    maxIterations: options.maxIterations,
    preconditioner: resolvePreconditioner(options),
    ssorOmega: options.ssorOmega
  };
}

function linearSolveDiagnostics(system: LinearSystem, solve: Extract<LinearSolveResult, { ok: true }>, options: CpuSolverOptions) {
  return {
    iterations: solve.iterations,
    ...system.convergence([solve], "Static sparse"),
    linearSolver: system.diagnostics(),
    ...(system.method === "iterative" ? { preconditioner: resolvePreconditioner(options) } : {})
  };
}

function resolvePreconditioner(options: CpuSolverOptions): "none" | "jacobi" | "ssor" {
  return options.preconditioner === "none" || options.preconditioner === "jacobi" || options.preconditioner === "ssor"
    ? options.preconditioner
    : "ssor";
}

/** Reactions, stresses and diagnostics of a known displacement on a prepared system. */
export function finishStaticSolve(
  prepared: PreparedStaticLinearTetSystem,
  loads: Float64Array,
  displacement: Float64Array,
  diagnostics: Parameters<typeof finishSolve>[6]
): StaticLinearTet4CpuSolveResult {
  return finishSolve(
    prepared.model,
    loads,
    prepared.constraints,
    prepared.free,
    Float64Array.from(prepared.free, (dof) => displacement[dof]),
    (full) => csrMatVec(prepared.stiffness, full),
    diagnostics,
    prepared.supportStiffness
  );
}

function finishSolve(
  model: NormalizedOpenFEAModel,
  loads: Float64Array,
  constraints: Map<number, number>,
  free: Int32Array,
  freeSolution: Float64Array,
  multiplyFull: (displacement: Float64Array) => Float64Array,
  diagnostics: Pick<CpuSolverDiagnostics, "solverMode" | "iterations" | "converged" | "trueRelativeResidual" | "recursiveRelativeResidual" | "trueResidualRestarts" | "partialConvergenceWarning" | "matrixRows" | "matrixNonZeros" | "preconditioner" | "estimatedMatrixBytes" | "visualizationSmoothing" | "loadAssembly" | "connections" | "elasticSupports" | "linearSolver">,
  supportStiffness?: CsrMatrix
): StaticLinearTet4CpuSolveResult {
  const dofs = model.counts.nodes * 3;
  const displacement = new Float64Array(dofs);
  for (const [dof, value] of constraints) displacement[dof] = value;
  for (let i = 0; i < free.length; i += 1) displacement[free[i]] = freeSolution[i];

  const internalForce = multiplyFull(displacement);
  // Support reactions on the body: K u - f at constrained DOFs, plus the
  // elastic-support (foundation) force -K_found u wherever it acts. With the
  // foundation inside K, K u - f vanishes at free DOFs, so without this term
  // an elastically supported model would report no reaction at all.
  const foundationForce = elasticSupportForce(supportStiffness, displacement);
  const reactionForce = new Float64Array(dofs);
  for (let i = 0; i < dofs; i += 1) reactionForce[i] = internalForce[i] - loads[i] + (foundationForce ? foundationForce[i] : 0);

  const residual = computeResidualStats(internalForce, loads, free);
  const recovery = recoverElementResults(model, displacement);
  if (!recovery.ok) {
    return failure(recovery.error.code, recovery.error.message, {
      dofs,
      constrainedDofs: constraints.size,
      freeDofs: free.length,
      residualNorm: residual.norm,
      relativeResidual: residual.relative,
      ...diagnostics
    });
  }

  const result: StaticLinearTet4CpuResult = {
    displacement,
    reactionForce,
    strain: recovery.strain,
    stress: recovery.stress,
    vonMises: recovery.vonMises,
    nodalVonMises: recovery.nodalVonMises,
    nodalStress: recovery.nodalStress,
    vonMisesPeak: recovery.vonMisesPeak,
    vonMisesPeakNode: recovery.vonMisesPeakNode,
    provenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-sparse-tet",
      resultSource: "computed",
      meshSource: model.meshProvenance?.meshSource === "actual_volume_mesh" ? "actual_volume_mesh" : "structured_block_core"
    }
  };

  const fullDiagnostics = {
    dofs,
    freeDofs: free.length,
    constrainedDofs: constraints.size,
    residualNorm: residual.norm,
    relativeResidual: residual.relative,
    maxDisplacement: maxNodeVectorNorm(displacement),
    maxVonMisesStress: maxAbs(recovery.vonMises),
    reactionBalance: computeReactionBalance(loads, reactionForce),
    ...diagnostics
  };
  result.coreResult = staticCoreResultFromSolve(model, result, fullDiagnostics);

  return {
    ok: true,
    result,
    diagnostics: fullDiagnostics
  };
}

export function elementNodeCountForBlock(block: NormalizedElementBlock): number | undefined {
  if (block.type === "Tet4") return 4;
  if (block.type === "Tet10") return TET10_NODE_COUNT;
  return undefined;
}

export function collectElementCoordinates(
  coordinates: Float64Array,
  connectivity: Uint32Array,
  elementOffset: number,
  nodeCount: number
): Float64Array {
  const elementCoordinates = new Float64Array(nodeCount * 3);
  for (let localNode = 0; localNode < nodeCount; localNode += 1) {
    const node = connectivity[elementOffset + localNode];
    elementCoordinates[localNode * 3] = coordinates[node * 3];
    elementCoordinates[localNode * 3 + 1] = coordinates[node * 3 + 1];
    elementCoordinates[localNode * 3 + 2] = coordinates[node * 3 + 2];
  }
  return elementCoordinates;
}

function assembleElementStiffnesses(
  model: NormalizedOpenFEAModel,
  scatter: {
    add(block: NormalizedElementBlock, elementOffset: number, stiffness: Float64Array, nodeCount: number): void;
  },
  hooks?: SolverHooks
): { ok: true } | { ok: false; error: CpuSolverError } {
  const onProgress = hooks?.onProgress;
  const totalElements = model.counts.elements;
  // Emit roughly every 5% of elements (and always at completion).
  const progressInterval = Math.max(1, Math.ceil(totalElements / 20));
  let completedElements = 0;
  const noteElementDone = (): void => {
    completedElements += 1;
    if (onProgress && (completedElements % progressInterval === 0 || completedElements === totalElements)) {
      onProgress({ phase: "assemble", completed: completedElements, total: totalElements });
    }
  };
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (nodeCount === undefined) {
      return {
        ok: false,
        error: {
          code: "unsupported-element-type",
          message: "CPU solver supports Tet4 and Tet10 element blocks."
        }
      };
    }
    const material = model.materials[block.materialIndex];
    if (!material || material.type !== "isotropicLinearElastic") {
      return {
        ok: false,
        error: {
          code: "unsupported-model",
          message: "CPU reference solver supports isotropicLinearElastic materials."
        }
      };
    }

    const d = computeLinearElasticDMatrix(material);
    for (let elementOffset = 0; elementOffset < block.connectivity.length; elementOffset += nodeCount) {
      if (block.type === "Tet4") {
        const coordinates = collectTetCoordinates(model.nodes.coordinates, block.connectivity, elementOffset);
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok) return geometry;
        const elementStiffness = computeTet4ElementStiffness(geometry, d);
        if (!elementStiffness.ok) return elementStiffness;
        scatter.add(block, elementOffset, elementStiffness.stiffness, nodeCount);
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, elementOffset, nodeCount);
        const elementStiffness = computeTet10ElementStiffness(coordinates, d);
        if (!elementStiffness.ok) return elementStiffness;
        scatter.add(block, elementOffset, elementStiffness.stiffness, nodeCount);
      }
      noteElementDone();
    }
  }
  return { ok: true };
}

function scatterDenseElementStiffness(
  global: Float64Array,
  dofs: number,
  block: NormalizedElementBlock,
  elementOffset: number,
  element: Float64Array,
  nodeCount: number
): void {
  const elementDofs = nodeCount * 3;
  for (let localRowNode = 0; localRowNode < nodeCount; localRowNode += 1) {
    const rowNode = block.connectivity[elementOffset + localRowNode];
    for (let rowComponent = 0; rowComponent < 3; rowComponent += 1) {
      const globalRow = rowNode * 3 + rowComponent;
      const localRow = localRowNode * 3 + rowComponent;
      for (let localColNode = 0; localColNode < nodeCount; localColNode += 1) {
        const colNode = block.connectivity[elementOffset + localColNode];
        for (let colComponent = 0; colComponent < 3; colComponent += 1) {
          const globalCol = colNode * 3 + colComponent;
          const localCol = localColNode * 3 + colComponent;
          global[globalRow * dofs + globalCol] += element[localRow * elementDofs + localCol];
        }
      }
    }
  }
}

function setConstraint(
  values: Map<number, number>,
  dof: number,
  value: number
): { ok: false; error: CpuSolverError } | undefined {
  const existing = values.get(dof);
  if (existing !== undefined && Math.abs(existing - value) > 1e-12) {
    return {
      ok: false,
      error: {
        code: "conflicting-prescribed-displacement",
        message: "A constrained DOF has conflicting prescribed displacement values."
      }
    };
  }
  values.set(dof, value);
  return undefined;
}

export function recoverElementResults(model: NormalizedOpenFEAModel, displacement: Float64Array):
  | { ok: true; strain: Float64Array; stress: Float64Array; vonMises: Float64Array; nodalVonMises: Float64Array; nodalStress: Float64Array; vonMisesPeak: Float64Array; vonMisesPeakNode: Int32Array }
  | { ok: false; error: CpuSolverError } {
  const strain = new Float64Array(model.counts.elements * 6);
  const stress = new Float64Array(model.counts.elements * 6);
  const vonMises = new Float64Array(model.counts.elements);
  const vonMisesPeak = new Float64Array(model.counts.elements);
  // Volume node carrying each element's peak sample, or -1 when the centroid governs.
  const vonMisesPeakNode = new Int32Array(model.counts.elements).fill(-1);
  const nodalSum = new Float64Array(model.counts.nodes);
  const nodalStressSum = new Float64Array(model.counts.nodes * 6);
  const nodalWeight = new Float64Array(model.counts.nodes);
  let globalElement = 0;

  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (nodeCount === undefined) {
      return {
        ok: false,
        error: {
          code: "unsupported-element-type",
          message: "CPU solver supports Tet4 and Tet10 element blocks."
        }
      };
    }
    const material = model.materials[block.materialIndex];
    const d = computeLinearElasticDMatrix(material);
    for (let elementOffset = 0; elementOffset < block.connectivity.length; elementOffset += nodeCount) {
      const elementDisplacement = new Float64Array(nodeCount * 3);
      for (let localNode = 0; localNode < nodeCount; localNode += 1) {
        const node = block.connectivity[elementOffset + localNode];
        elementDisplacement[localNode * 3] = displacement[node * 3];
        elementDisplacement[localNode * 3 + 1] = displacement[node * 3 + 1];
        elementDisplacement[localNode * 3 + 2] = displacement[node * 3 + 2];
      }

      let elementStrain: Float64Array;
      let elementVolume = 1;
      // Von Mises at each element node: constant for Tet4, linearly varying for Tet10,
      // where node sampling recovers the outer-fiber stress that centroid sampling clips.
      const nodalValues = new Float64Array(nodeCount);
      const nodalStresses = new Float64Array(nodeCount * 6);
      if (block.type === "Tet4") {
        const geometry = computeTet4Geometry(
          collectTetCoordinates(model.nodes.coordinates, block.connectivity, elementOffset)
        );
        if (!geometry.ok) return geometry;
        elementStrain = recoverTet4Strain(geometry.gradients, elementDisplacement);
        elementVolume = geometry.volume;
        const constantStress = recoverStress(d, elementStrain);
        nodalValues.fill(computeVonMisesStress(constantStress));
        for (let localNode = 0; localNode < nodeCount; localNode += 1) nodalStresses.set(constantStress, localNode * 6);
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, elementOffset, nodeCount);
        const recovered = recoverTet10CentroidStrain(coordinates, elementDisplacement);
        if (!recovered.ok) return recovered;
        elementStrain = recovered.strain;
        const volume = computeTet10Volume(coordinates);
        if (volume.ok) elementVolume = volume.volume;
        const nodalStrains = recoverTet10NodalStrains(coordinates, elementDisplacement);
        if (nodalStrains.ok) {
          for (let localNode = 0; localNode < nodeCount; localNode += 1) {
            const nodalStress = recoverStress(d, nodalStrains.strains.subarray(localNode * 6, localNode * 6 + 6));
            nodalStresses.set(nodalStress, localNode * 6);
            nodalValues[localNode] = computeVonMisesStress(nodalStress);
          }
        } else {
          const constantStress = recoverStress(d, elementStrain);
          nodalValues.fill(computeVonMisesStress(constantStress));
          for (let localNode = 0; localNode < nodeCount; localNode += 1) nodalStresses.set(constantStress, localNode * 6);
        }
      }
      const elementStress = recoverStress(d, elementStrain);
      strain.set(elementStrain, globalElement * 6);
      stress.set(elementStress, globalElement * 6);
      vonMises[globalElement] = computeVonMisesStress(elementStress);
      let peak = vonMises[globalElement];
      let peakNode = -1;
      for (let localNode = 0; localNode < nodeCount; localNode += 1) {
        const node = block.connectivity[elementOffset + localNode];
        if (nodalValues[localNode] > peak || (peakNode < 0 && nodalValues[localNode] === peak)) peakNode = node;
        peak = Math.max(peak, nodalValues[localNode]);
        nodalSum[node] += nodalValues[localNode] * elementVolume;
        nodalWeight[node] += elementVolume;
        for (let component = 0; component < 6; component += 1) {
          nodalStressSum[node * 6 + component] += nodalStresses[localNode * 6 + component] * elementVolume;
        }
      }
      vonMisesPeak[globalElement] = peak;
      vonMisesPeakNode[globalElement] = peakNode;
      globalElement += 1;
    }
  }

  const nodalVonMises = new Float64Array(model.counts.nodes);
  const nodalStress = new Float64Array(model.counts.nodes * 6);
  for (let node = 0; node < nodalVonMises.length; node += 1) {
    nodalVonMises[node] = nodalWeight[node] > 0 ? nodalSum[node] / nodalWeight[node] : 0;
    for (let component = 0; component < 6; component += 1) {
      nodalStress[node * 6 + component] = nodalWeight[node] > 0
        ? nodalStressSum[node * 6 + component] / nodalWeight[node]
        : 0;
    }
  }
  return { ok: true, strain, stress, vonMises, nodalVonMises, nodalStress, vonMisesPeak, vonMisesPeakNode };
}

function multiplyDenseMatrixVector(matrix: Float64Array, size: number): (vector: Float64Array) => Float64Array {
  return (vector) => {
    const result = new Float64Array(size);
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        result[row] += matrix[row * size + col] * vector[col];
      }
    }
    return result;
  };
}

function computeResidualStats(
  internalForce: Float64Array,
  externalForce: Float64Array,
  free: Int32Array
): { norm: number; relative: number } {
  let residualNormSquared = 0;
  let referenceNormSquared = 0;
  for (let i = 0; i < free.length; i += 1) {
    const residual = internalForce[free[i]] - externalForce[free[i]];
    residualNormSquared += residual * residual;
    referenceNormSquared += externalForce[free[i]] * externalForce[free[i]];
  }
  const residualNorm = Math.sqrt(residualNormSquared);
  const reference = Math.sqrt(referenceNormSquared);
  return {
    norm: residualNorm,
    relative: reference > 0 ? residualNorm / reference : residualNorm === 0 ? 0 : 1
  };
}

function computeReactionBalance(
  loads: Float64Array,
  reactionForce: Float64Array
): NonNullable<CpuSolverDiagnostics["reactionBalance"]> {
  const appliedLoad = sumVectorDofs(loads);
  const reaction = sumVectorDofs(reactionForce);
  const imbalance: [number, number, number] = [
    appliedLoad[0] + reaction[0],
    appliedLoad[1] + reaction[1],
    appliedLoad[2] + reaction[2]
  ];
  const reference = Math.max(Math.hypot(appliedLoad[0], appliedLoad[1], appliedLoad[2]), 1);
  return {
    appliedLoad,
    reaction,
    imbalance,
    relativeError: Math.hypot(imbalance[0], imbalance[1], imbalance[2]) / reference
  };
}

function sumVectorDofs(values: Float64Array): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let index = 0; index < values.length; index += 3) {
    sum[0] += values[index];
    sum[1] += values[index + 1];
    sum[2] += values[index + 2];
  }
  return sum;
}

export function maxNodeVectorNorm(displacement: Float64Array): number {
  let max = 0;
  for (let node = 0; node < displacement.length / 3; node += 1) {
    const ux = displacement[node * 3];
    const uy = displacement[node * 3 + 1];
    const uz = displacement[node * 3 + 2];
    max = Math.max(max, Math.sqrt(ux * ux + uy * uy + uz * uz));
  }
  return max;
}

export function maxAbs(values: Float64Array): number {
  let max = 0;
  for (const value of values) max = Math.max(max, Math.abs(value));
  return max;
}

function selectSolverMode(
  dofs: number,
  options: CpuSolverOptions,
  model: NormalizedOpenFEAModel,
  activeLoadNames: string[]
): "dense" | "sparse" {
  if (model.meshConnections.some((connection) => connection.type === "tie" || connection.type === "contact")) return "sparse";
  if (options.solverMode === "dense" || options.solverMode === "sparse") return options.solverMode;
  if (activeLoadsRequireSparse(model, activeLoadNames)) return "sparse";
  return dofs <= 300 ? "dense" : "sparse";
}

function activeLoadsRequireSparse(model: NormalizedOpenFEAModel, activeLoadNames: string[]): boolean {
  const active = new Set(activeLoadNames);
  return model.loads.some((load) => active.has(load.name) && load.type !== "nodalForce" && load.type !== "bodyGravity");
}

function failure(
  code: string,
  message: string,
  diagnostics?: Partial<CpuSolverDiagnostics>
): StaticLinearTet4CpuSolveResult {
  return {
    ok: false,
    error: { code, message },
    diagnostics
  };
}

function preparedFailure(
  code: string,
  message: string,
  diagnostics?: Partial<CpuSolverDiagnostics>
): PreparedStaticLinearTetResult {
  return { ok: false, error: { code, message }, diagnostics };
}

function isNormalizedModel(input: CpuSolverInput): input is NormalizedOpenFEAModel {
  return (
    typeof input === "object" &&
    input !== null &&
    "nodes" in input &&
    input.nodes.coordinates instanceof Float64Array &&
    "counts" in input
  );
}
