import { facetQuadrature, integrateFacet, normalizeModelJson, type NormalizedOpenFEAModel } from "@openfea/core";
import { assembleMeshConnectionConductance, type ConnectionAssemblyDiagnostics } from "./connections";
import { collectElementCoordinates } from "./element";
import { computeTet4Geometry } from "./geometry";
import {
  computeTet10PhysicalGradients,
  computeTet10Volume,
  TET10_GAUSS_POINTS,
  TET10_GAUSS_WEIGHT,
  TET10_NODE_BARYCENTRIC,
  TET10_NODE_COUNT
} from "./element-tet10";
import { LinearSystem, type LinearSolverDiagnostics } from "./linear-system";
import { boundedThermalMaxDofs } from "./limits";
import { nodeLayout } from "./node-layout";
import { elementNodeCountForBlock } from "./solver";
import {
  addSparseEntry,
  allFinite,
  createSparseMatrixBuilder,
  csrMatVec,
  estimateCsrMemoryBytes,
  NON_FINITE_ERROR,
  reduceCsrSystem,
  toCsrMatrix,
  type ConjugateGradientConvergenceDiagnostics,
  type CsrMatrix
} from "./sparse";
import { SPARSE_ALGEBRA_POLICY } from "./sparse-policy";
import { addCsrMatrices } from "./stiffness-assembly";
import type { CpuSolverError, CpuSolverInput, CpuSolverOptions } from "./types";

export type SteadyStateThermalResult = {
  temperature: Float64Array;
  heatFlux: Float64Array;
  heatFluxMagnitude: Float64Array;
  reactionHeat: Float64Array;
  units: {
    temperature: "°C";
    heatFlux: "W/m^2" | "W/mm^2";
    heatRate: "W";
  };
};

export type SteadyStateThermalDiagnostics = {
  dofs: number;
  freeDofs: number;
  constrainedDofs: number;
  iterations: number;
  /** True relative residual ‖b − Ax‖/‖b‖ of the reduced system. */
  relativeResidual: number;
  matrixNonZeros: number;
  estimatedMatrixBytes: number;
  /** Conjugate gradients only. */
  preconditioner?: "ssor" | "jacobi" | "none";
  linearSolver?: LinearSolverDiagnostics;
  appliedSurfaceHeatW: number;
  generatedHeatW: number;
  reactionHeatW: number;
  /** Heat the fluid gives to the body, when a convection condition acts. */
  convectionHeatW?: number;
  /** Heat gained from and lost to fluids, each on its own, and the larger of them as a share of the heat that passes through the body. */
  convectionExchange?: { gainedW: number; lostW: number; share: number };
  energyBalanceRelativeError: number;
  /** Ties and contacts, which conduct as if the parts were one. */
  connections?: Pick<ConnectionAssemblyDiagnostics, "connectionCount" | "unmatchedSourceNodes">;
  solver: "opencae-core-steady-thermal-cg";
} & ConjugateGradientConvergenceDiagnostics;

export type SteadyStateThermalSolveResult =
  | { ok: true; result: SteadyStateThermalResult; diagnostics: SteadyStateThermalDiagnostics }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<SteadyStateThermalDiagnostics> };

export function solveSteadyStateThermal(
  input: CpuSolverInput,
  options: CpuSolverOptions = {}
): SteadyStateThermalSolveResult {
  const normalized = isNormalized(input) ? { ok: true as const, model: input } : normalizeModelJson(input);
  if (!normalized.ok) return { ok: false, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: normalized.report } };
  const model = normalized.model;
  const nodeCount = model.counts.nodes;
  const maxDofs = boundedThermalMaxDofs(options.maxDofs);
  if (nodeCount > maxDofs) {
    return fail("max-dofs-exceeded", `The mesh has ${nodeCount.toLocaleString("en-US")} nodes, more than the ${maxDofs.toLocaleString("en-US")} that can be solved here. Use a coarser mesh.`);
  }
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "steadyStateThermal") return fail("invalid-step", "Selected step must have type steadyStateThermal.");

  const assembled = assembleThermalConductivity(model, options);
  if (!assembled.ok) return assembled;
  const constraints = collectTemperatureConstraints(model, step.boundaryConditions);
  if (!constraints.ok) return constraints;
  if (constraints.values.size === 0 && !convections(model, step.boundaryConditions).length) {
    return fail("missing-thermal-temperature", "A heat study needs a temperature or convection on at least one face.");
  }
  const loads = assembleThermalLoads(model, step.loads);
  if (!loads.ok) return loads;
  const film = assembleConvection(model, step.boundaryConditions);
  const matrix = film ? addCsrMatrices(assembled.matrix, film.matrix) : assembled.matrix;
  const heat = film ? loads.vector.map((value, node) => value + film.ambientHeat[node]) : loads.vector;
  // Heat where the temperature is given is not in the reduced equations, only in the balance.
  if (!allFinite(heat)) return fail(NON_FINITE_ERROR.code, NON_FINITE_ERROR.message);

  const free = enumerateFreeNodes(nodeCount, constraints.values);
  const reduced = reduceCsrSystem(matrix, heat, free, constraints.values);
  const preconditioner = options.preconditioner === "none" || options.preconditioner === "jacobi" ? options.preconditioner : "ssor";
  const created = LinearSystem.create(reduced.matrix, undefined, {
    linearSolver: options.linearSolver,
    nodes: () => nodeLayout(model, free, 1),
    kernel: options.kernel,
    tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
    maxIterations: options.maxIterations,
    preconditioner,
    ssorOmega: options.ssorOmega,
    hooks: options.hooks
  });
  if (!created.ok) return fail(created.error.code, created.error.message, { dofs: nodeCount, freeDofs: free.length, constrainedDofs: constraints.values.size });
  const linearSystem = created.system;
  const solved = linearSystem.solve(reduced.rhs);
  const linearSolver = linearSystem.diagnostics();
  const convergence = solved.ok ? linearSystem.convergence([solved]) : undefined;
  linearSystem.dispose();
  if (!solved.ok) return fail(solved.error.code, solved.error.message, {
    dofs: nodeCount,
    freeDofs: free.length,
    constrainedDofs: constraints.values.size,
    iterations: solved.iterations,
    relativeResidual: solved.relativeResidual
  });

  const temperature = new Float64Array(nodeCount);
  for (const [node, value] of constraints.values) temperature[node] = value;
  for (let index = 0; index < free.length; index += 1) temperature[free[index]] = solved.solution[index];
  const internal = csrMatVec(matrix, temperature);
  const reactionHeat = new Float64Array(nodeCount);
  for (let node = 0; node < nodeCount; node += 1) reactionHeat[node] = internal[node] - heat[node];
  const flux = recoverNodalHeatFlux(model, temperature);
  if (!flux.ok) return flux;
  let reactionHeatW = 0;
  let exchangedHeatW = 0;
  for (const node of constraints.values.keys()) {
    reactionHeatW += reactionHeat[node];
    exchangedHeatW += Math.abs(reactionHeat[node]) / 2;
  }
  let gainedW = 0;
  let lostW = 0;
  if (film) {
    csrMatVec(film.matrix, temperature).forEach((lost, node) => {
      const gained = film.ambientHeat[node] - lost;
      if (gained > 0) gainedW += gained;
      else lostW -= gained;
    });
    exchangedHeatW += (gainedW + lostW) / 2;
  }
  const convectionHeatW = gainedW - lostW;
  const appliedHeatW = loads.appliedSurfaceHeatW + loads.generatedHeatW;
  // Without applied heat, the balance is measured against the heat that passes through.
  const balanceDenominator = Math.max(Math.abs(appliedHeatW), exchangedHeatW, 1e-12);
  const units = model.coordinateSystem.solverUnits === "m-N-s-Pa" ? "W/m^2" as const : "W/mm^2" as const;
  return {
    ok: true,
    result: {
      temperature,
      heatFlux: flux.vectors,
      heatFluxMagnitude: flux.magnitude,
      reactionHeat,
      units: { temperature: "°C", heatFlux: units, heatRate: "W" }
    },
    diagnostics: {
      dofs: nodeCount,
      freeDofs: free.length,
      constrainedDofs: constraints.values.size,
      iterations: solved.iterations,
      relativeResidual: solved.relativeResidual,
      matrixNonZeros: matrix.values.length,
      estimatedMatrixBytes: estimateCsrMemoryBytes(matrix),
      ...(linearSolver.method === "iterative" ? { preconditioner } : {}),
      linearSolver,
      appliedSurfaceHeatW: loads.appliedSurfaceHeatW,
      generatedHeatW: loads.generatedHeatW,
      reactionHeatW,
      ...(film ? { convectionHeatW, convectionExchange: { gainedW, lostW, share: Math.min(1, Math.max(gainedW, lostW) / balanceDenominator) } } : {}),
      energyBalanceRelativeError: Math.abs(reactionHeatW + appliedHeatW + convectionHeatW) / balanceDenominator,
      ...(assembled.connections ? { connections: assembled.connections } : {}),
      solver: "opencae-core-steady-thermal-cg",
      ...convergence!
    }
  };
}

function assembleThermalConductivity(model: NormalizedOpenFEAModel, options: CpuSolverOptions):
  | { ok: true; matrix: ReturnType<typeof toCsrMatrix>; connections?: SteadyStateThermalDiagnostics["connections"] }
  | { ok: false; error: CpuSolverError } {
  const builder = createSparseMatrixBuilder(model.counts.nodes);
  let elementOrdinal = 0;
  const total = model.counts.elements;
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (!nodeCount) return fail("unsupported-element-type", "Steady thermal analysis supports Tet4 and Tet10 elements.");
    const conductivity = model.materials[block.materialIndex]?.thermalConductivity;
    if (!(conductivity && conductivity > 0)) return fail("missing-thermal-conductivity", `Material ${block.material} requires positive thermalConductivity.`);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount, elementOrdinal += 1) {
      if (options.hooks?.shouldCancel?.()) return fail("cancelled", "Thermal solve cancelled.");
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const local = block.type === "Tet4"
        ? tet4Conductivity(coordinates, conductivity)
        : tet10Conductivity(coordinates, conductivity);
      if (!local.ok) return local;
      for (let row = 0; row < nodeCount; row += 1) {
        const globalRow = block.connectivity[offset + row];
        for (let col = 0; col < nodeCount; col += 1) {
          addSparseEntry(builder, globalRow, block.connectivity[offset + col], local.matrix[row * nodeCount + col]);
        }
      }
      if (elementOrdinal % 100 === 0 || elementOrdinal + 1 === total) options.hooks?.onProgress?.({ phase: "assemble", completed: elementOrdinal + 1, total });
    }
  }
  const joined = assembleMeshConnectionConductance(builder, model);
  if (!joined.ok) return joined;
  return { ok: true, matrix: toCsrMatrix(builder), connections: joined.diagnostics };
}

function tet4Conductivity(coordinates: Float64Array, conductivity: number): { ok: true; matrix: Float64Array; volume: number } | { ok: false; error: CpuSolverError } {
  const geometry = computeTet4Geometry(coordinates);
  if (!geometry.ok) return geometry;
  const matrix = new Float64Array(16);
  for (let row = 0; row < 4; row += 1) for (let col = 0; col < 4; col += 1) {
    let dot = 0;
    for (let axis = 0; axis < 3; axis += 1) dot += geometry.gradients[row * 3 + axis] * geometry.gradients[col * 3 + axis];
    matrix[row * 4 + col] = conductivity * geometry.volume * dot;
  }
  return { ok: true, matrix, volume: geometry.volume };
}

function tet10Conductivity(coordinates: Float64Array, conductivity: number): { ok: true; matrix: Float64Array; volume: number } | { ok: false; error: CpuSolverError } {
  const matrix = new Float64Array(TET10_NODE_COUNT * TET10_NODE_COUNT);
  let volume = 0;
  for (const point of TET10_GAUSS_POINTS) {
    const local = computeTet10PhysicalGradients(coordinates, point);
    if (!local.ok) return local;
    const weight = local.detJ * TET10_GAUSS_WEIGHT;
    volume += weight;
    for (let row = 0; row < TET10_NODE_COUNT; row += 1) for (let col = 0; col < TET10_NODE_COUNT; col += 1) {
      let dot = 0;
      for (let axis = 0; axis < 3; axis += 1) dot += local.gradients[row * 3 + axis] * local.gradients[col * 3 + axis];
      matrix[row * TET10_NODE_COUNT + col] += conductivity * weight * dot;
    }
  }
  return { ok: true, matrix, volume };
}

function collectTemperatureConstraints(model: NormalizedOpenFEAModel, names: string[]):
  | { ok: true; values: Map<number, number> }
  | { ok: false; error: CpuSolverError } {
  const active = new Set(names);
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set.nodes]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet.nodes]));
  const values = new Map<number, number>();
  for (const boundary of model.boundaryConditions) {
    if (!active.has(boundary.name) || boundary.type !== "prescribedTemperature") continue;
    if (!Number.isFinite(boundary.value)) return fail(NON_FINITE_ERROR.code, NON_FINITE_ERROR.message);
    const nodeSetName = "nodeSet" in boundary ? boundary.nodeSet : undefined;
    const surfaceSetName = "surfaceSet" in boundary ? boundary.surfaceSet : undefined;
    const nodes = nodeSetName
      ? nodeSets.get(nodeSetName) ?? []
      : nodesForSurface(surfaceSetName ? surfaceSets.get(surfaceSetName) : undefined, facets);
    for (const node of nodes) {
      const previous = values.get(node);
      if (previous !== undefined && Math.abs(previous - boundary.value) > 1e-9) return fail("conflicting-temperature", `Two different temperatures act on the same place (node ${node}).`);
      values.set(node, boundary.value);
    }
  }
  return { ok: true, values };
}

function convections(model: NormalizedOpenFEAModel, names: string[]) {
  return model.boundaryConditions.flatMap((condition) => condition.type === "convection" && names.includes(condition.name) ? [condition] : []);
}

/** Film matrix ∫ h N Nᵀ dA and heat ∫ h T∞ N dA of the convection conditions. */
function assembleConvection(model: NormalizedOpenFEAModel, names: string[]): { matrix: CsrMatrix; ambientHeat: Float64Array } | undefined {
  const active = convections(model, names);
  if (!active.length) return undefined;
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet.nodes]));
  const builder = createSparseMatrixBuilder(model.counts.nodes);
  const ambientHeat = new Float64Array(model.counts.nodes);
  for (const { surfaceSet, coefficient, ambientTemperature } of active) {
    for (const facetId of surfaceSets.get(surfaceSet) ?? []) {
      const nodes = facets.get(facetId)!;
      for (const { shape, area } of facetQuadrature(model.nodes.coordinates, nodes)) {
        for (let row = 0; row < nodes.length; row += 1) {
          const weight = coefficient * area;
          ambientHeat[nodes[row]] += weight * shape[row] * ambientTemperature;
          for (let column = 0; column < nodes.length; column += 1) addSparseEntry(builder, nodes[row], nodes[column], weight * (shape[row] * shape[column]));
        }
      }
    }
  }
  return { matrix: toCsrMatrix(builder), ambientHeat };
}

function assembleThermalLoads(model: NormalizedOpenFEAModel, names: string[]):
  | { ok: true; vector: Float64Array; appliedSurfaceHeatW: number; generatedHeatW: number }
  | { ok: false; error: CpuSolverError } {
  const active = new Set(names);
  const vector = new Float64Array(model.counts.nodes);
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const elementSets = new Map(model.elementSets.map((set) => [set.name, new Set(set.elements)]));
  let appliedSurfaceHeatW = 0;
  let generatedHeatW = 0;
  for (const load of model.loads) {
    if (!active.has(load.name)) continue;
    if (load.type === "surfaceHeatFlux") {
      for (const facetId of surfaceSets.get(load.surfaceSet) ?? []) {
        const facet = facets.get(facetId);
        if (!facet) continue;
        const { area, shapeAreas } = integrateFacet(model.nodes.coordinates, facet.nodes);
        appliedSurfaceHeatW += load.flux * area;
        shapeAreas.forEach((shapeArea, local) => { vector[facet.nodes[local]] += load.flux * shapeArea; });
      }
    } else if (load.type === "volumetricHeatGeneration") {
      const selected = elementSets.get(load.elementSet) ?? new Set<number>();
      let globalElement = 0;
      for (const block of model.elementBlocks) {
        const nodeCount = elementNodeCountForBlock(block)!;
        for (let offset = 0; offset < block.connectivity.length; offset += nodeCount, globalElement += 1) {
          if (!selected.has(globalElement)) continue;
          const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
          const volumeResult = block.type === "Tet4" ? computeTet4Geometry(coordinates) : computeTet10Volume(coordinates);
          if (!volumeResult.ok) return volumeResult;
          const heat = load.generation * volumeResult.volume;
          generatedHeatW += heat;
          if (nodeCount === 4) {
            for (let local = 0; local < 4; local += 1) vector[block.connectivity[offset + local]] += heat / 4;
          } else {
            for (let local = 0; local < 4; local += 1) vector[block.connectivity[offset + local]] -= heat / 20;
            for (let local = 4; local < 10; local += 1) vector[block.connectivity[offset + local]] += heat / 5;
          }
        }
      }
    }
  }
  return { ok: true, vector, appliedSurfaceHeatW, generatedHeatW };
}

function recoverNodalHeatFlux(model: NormalizedOpenFEAModel, temperature: Float64Array):
  | { ok: true; vectors: Float64Array; magnitude: Float64Array }
  | { ok: false; error: CpuSolverError } {
  const accumulated = new Float64Array(model.counts.nodes * 3);
  const weights = new Float64Array(model.counts.nodes);
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block)!;
    const conductivity = model.materials[block.materialIndex].thermalConductivity!;
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const fluxFromGradients = (gradients: Float64Array): [number, number, number] => {
        const q: [number, number, number] = [0, 0, 0];
        for (let source = 0; source < nodeCount; source += 1) {
          const value = temperature[block.connectivity[offset + source]];
          for (let axis = 0; axis < 3; axis += 1) q[axis] -= conductivity * gradients[source * 3 + axis] * value;
        }
        return q;
      };
      let constantFlux: [number, number, number] | null = null;
      let volume: number;
      if (block.type === "Tet4") {
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok) return geometry;
        constantFlux = fluxFromGradients(geometry.gradients);
        volume = geometry.volume;
      } else {
        const volumeResult = computeTet10Volume(coordinates);
        if (!volumeResult.ok) return volumeResult;
        volume = volumeResult.volume;
      }
      for (let local = 0; local < nodeCount; local += 1) {
        let q = constantFlux;
        if (!q) {
          // Quadratic temperature fields have varying gradients. On curved
          // elements the physical Jacobian also varies with the node location.
          const geometry = computeTet10PhysicalGradients(coordinates, TET10_NODE_BARYCENTRIC[local]);
          if (!geometry.ok) return geometry;
          q = fluxFromGradients(geometry.gradients);
        }
        const node = block.connectivity[offset + local];
        weights[node] += volume;
        for (let axis = 0; axis < 3; axis += 1) accumulated[node * 3 + axis] += q[axis] * volume;
      }
    }
  }
  const magnitude = new Float64Array(model.counts.nodes);
  for (let node = 0; node < model.counts.nodes; node += 1) {
    const weight = Math.max(weights[node], 1e-30);
    for (let axis = 0; axis < 3; axis += 1) accumulated[node * 3 + axis] /= weight;
    magnitude[node] = Math.hypot(accumulated[node * 3], accumulated[node * 3 + 1], accumulated[node * 3 + 2]);
  }
  return { ok: true, vectors: accumulated, magnitude };
}

function nodesForSurface(facetIds: Uint32Array | undefined, facets: Map<number, Uint32Array>): number[] {
  const nodes = new Set<number>();
  for (const id of facetIds ?? []) for (const node of facets.get(id) ?? []) nodes.add(node);
  return [...nodes];
}

function enumerateFreeNodes(count: number, constraints: Map<number, number>): Int32Array {
  const free = new Int32Array(count - constraints.size);
  let cursor = 0;
  for (let node = 0; node < count; node += 1) if (!constraints.has(node)) free[cursor++] = node;
  return free;
}

function isNormalized(input: CpuSolverInput): input is NormalizedOpenFEAModel {
  return input.nodes.coordinates instanceof Float64Array;
}

function fail(code: string, message: string, diagnostics?: Partial<SteadyStateThermalDiagnostics>): { ok: false; error: CpuSolverError; diagnostics?: Partial<SteadyStateThermalDiagnostics> } {
  return { ok: false, error: { code, message }, ...(diagnostics ? { diagnostics } : {}) };
}
