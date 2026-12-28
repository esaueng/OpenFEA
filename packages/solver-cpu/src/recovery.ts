import type { NormalizedElementBlock, NormalizedOpenFEAModel } from "@openfea/core";
import { collectTetCoordinates, computeTet4Geometry, computeVonMisesStress, recoverStress, recoverTet4Strain } from "./element";
import { cyclicVonMises } from "./cycle";
import { computeTet10Volume, recoverTet10CentroidStrain, recoverTet10GaussStrains, TET10_NODE_COUNT, TET10_NODE_FROM_GAUSS, TET10_NODE_FROM_NEAREST_GAUSS } from "./element-tet10";
import { computeLinearElasticDMatrix } from "./material";
import { collectElementCoordinates } from "./solver";
import { elementThermalStrain } from "./thermal-strain";
import type { CpuSolverDiagnostics, CpuSolverError, InterfaceNodalStress, StressErrorEstimate } from "./types";

/** Tensor components in [xx, yy, zz, xy, yz, xz] order. */
const COMPONENTS = 6;

export type ElementResultRecovery = {
  /** Total strain, stress and von Mises stress at element centroids. */
  strain: Float64Array;
  stress: Float64Array;
  vonMises: Float64Array;
  /** Highest von Mises stress of each element over its centroid and its own, unaveraged, node values. */
  vonMisesPeak: Float64Array;
  /** Volume node of each element's peak, or -1 when the centroid governs. */
  vonMisesPeakNode: Int32Array;
  nodalStress: Float64Array;
  interfaceNodalStress?: InterfaceNodalStress;
  /** Von Mises stress of `nodalStress`. */
  nodalVonMises: Float64Array;
};

/** Stress of one element, valid until the next element is visited. */
type ElementStress = {
  index: number;
  block: NormalizedElementBlock;
  offset: number;
  nodeCount: number;
  volume: number;
  strain: Float64Array;
  stress: Float64Array;
  /** The element's own stress at each of its nodes. */
  nodeStress: Float64Array;
  /** Integral of stress times mechanical strain over the element: twice its strain energy. */
  energy: number;
  /** The same integral if the thermal strain were fully resisted. */
  thermalEnergy: number;
};

/**
 * Stresses from a displacement field, less the thermal strain of
 * `temperatureChange` (one value per node) and the `plasticStrain` (six
 * components per Gauss point, see `PlasticState`) when given. Tet4 stress is constant in the element.
 * Tet10 stress is taken at the Gauss points, where it is most accurate, and
 * extrapolated linearly to the nodes; where the material yields it is copied
 * there, because extrapolation would leave the yield surface. Nodal stress is the volume-weighted
 * average of the elements of one material; every surface measure is derived
 * from that averaged tensor.
 */
export function recoverElementResults(
  model: NormalizedOpenFEAModel,
  displacement: Float64Array,
  temperatureChange?: Float64Array,
  plasticStrain?: Float64Array
):
  | ({ ok: true } & ElementResultRecovery)
  | { ok: false; error: CpuSolverError } {
  const elements = model.counts.elements;
  const strain = new Float64Array(elements * COMPONENTS);
  const stress = new Float64Array(elements * COMPONENTS);
  const vonMises = new Float64Array(elements);
  const vonMisesPeak = new Float64Array(elements);
  const vonMisesPeakNode = new Int32Array(elements).fill(-1);
  const materialNodes = indexMaterialNodes(model);
  const averaged = new Float64Array(materialNodes.count * COMPONENTS);
  const weight = new Float64Array(materialNodes.count);

  const visited = visitElementStress(model, displacement, { temperatureChange, plasticStrain }, (element) => {
    strain.set(element.strain, element.index * COMPONENTS);
    stress.set(element.stress, element.index * COMPONENTS);
    let peak = computeVonMisesStress(element.stress);
    let peakNode = -1;
    vonMises[element.index] = peak;
    for (let local = 0; local < element.nodeCount; local += 1) {
      const node = element.block.connectivity[element.offset + local];
      const nodeStress = element.nodeStress.subarray(local * COMPONENTS, (local + 1) * COMPONENTS);
      const nodeVonMises = computeVonMisesStress(nodeStress);
      if (nodeVonMises > peak || (peakNode < 0 && nodeVonMises === peak)) peakNode = node;
      peak = Math.max(peak, nodeVonMises);
      const entry = materialNodes.entry(node, element.block.materialIndex);
      weight[entry] += element.volume;
      for (let component = 0; component < COMPONENTS; component += 1) {
        averaged[entry * COMPONENTS + component] += nodeStress[component] * element.volume;
      }
    }
    vonMisesPeak[element.index] = peak;
    vonMisesPeakNode[element.index] = peakNode;
  });
  if (!visited.ok) return visited;

  for (let entry = 0; entry < materialNodes.count; entry += 1) {
    if (!(weight[entry] > 0)) continue;
    for (let component = 0; component < COMPONENTS; component += 1) averaged[entry * COMPONENTS + component] /= weight[entry];
  }
  const nodes = model.counts.nodes;
  const nodalStress = averaged.slice(0, nodes * COMPONENTS);
  const nodalVonMises = new Float64Array(nodes);
  for (let node = 0; node < nodes; node += 1) {
    nodalVonMises[node] = computeVonMisesStress(nodalStress.subarray(node * COMPONENTS, (node + 1) * COMPONENTS));
  }
  return {
    ok: true,
    strain,
    stress,
    vonMises,
    vonMisesPeak,
    vonMisesPeakNode,
    nodalStress,
    ...(materialNodes.count > nodes ? {
      interfaceNodalStress: {
        nodes: Int32Array.from(materialNodes.interfaceNodes),
        materialIndices: Int32Array.from(materialNodes.interfaceMaterials),
        stress: averaged.slice(nodes * COMPONENTS)
      }
    } : {}),
    nodalVonMises
  };
}

/** Largest von Mises stress of each element over a cycle, laid out like the static measures of `ElementResultRecovery`. */
export type CyclicElementStress = { vonMises: Float64Array; vonMisesPeak: Float64Array; vonMisesPeakNode: Int32Array };

/** Element stress of the motion `real` cos θ + `quadrature` sin θ, each element at its own worst moment. */
export function recoverCyclicElementStress(model: NormalizedOpenFEAModel, real: Float64Array, quadrature: Float64Array):
  | ({ ok: true } & CyclicElementStress)
  | { ok: false; error: CpuSolverError } {
  const elements = model.counts.elements;
  // Every element's stress in phase with the load: at its centroid, then at its nodes.
  const samples = TET10_NODE_COUNT + 1;
  const inPhase = new Float64Array(elements * samples * COMPONENTS);
  const first = visitElementStress(model, real, {}, (element) => {
    const start = element.index * samples * COMPONENTS;
    inPhase.set(element.stress, start);
    inPhase.set(element.nodeStress, start + COMPONENTS);
  });
  if (!first.ok) return first;
  const vonMises = new Float64Array(elements);
  const vonMisesPeak = new Float64Array(elements);
  const vonMisesPeakNode = new Int32Array(elements).fill(-1);
  const second = visitElementStress(model, quadrature, {}, (element) => {
    const start = element.index * samples * COMPONENTS;
    const own = (sample: number) => inPhase.subarray(start + sample * COMPONENTS, start + (sample + 1) * COMPONENTS);
    let peak = cyclicVonMises(own(0), element.stress);
    vonMises[element.index] = peak;
    for (let local = 0; local < element.nodeCount; local += 1) {
      const value = cyclicVonMises(own(local + 1), element.nodeStress.subarray(local * COMPONENTS, (local + 1) * COMPONENTS));
      if (value < peak || (value === peak && vonMisesPeakNode[element.index] >= 0)) continue;
      peak = value;
      vonMisesPeakNode[element.index] = element.block.connectivity[element.offset + local];
    }
    vonMisesPeak[element.index] = peak;
  });
  return second.ok ? { ok: true, vonMises, vonMisesPeak, vonMisesPeakNode } : second;
}

/** Consistent P1 and P2 mass matrices of a straight-sided tetrahedron, times 20 / V and 420 / V. */
const TET4_MASS = [
  2, 1, 1, 1,
  1, 2, 1, 1,
  1, 1, 2, 1,
  1, 1, 1, 2
];
const TET10_MASS = [
  6, 1, 1, 1, -4, -6, -4, -4, -6, -6,
  1, 6, 1, 1, -4, -4, -6, -6, -4, -6,
  1, 1, 6, 1, -6, -4, -4, -6, -6, -4,
  1, 1, 1, 6, -6, -6, -6, -4, -4, -4,
  -4, -4, -6, -6, 32, 16, 16, 16, 16, 8,
  -6, -4, -4, -6, 16, 32, 16, 8, 16, 16,
  -4, -6, -4, -6, 16, 16, 32, 16, 8, 16,
  -4, -6, -6, -4, 16, 8, 16, 32, 16, 16,
  -6, -4, -6, -4, 16, 16, 8, 16, 32, 16,
  -6, -6, -4, -4, 8, 16, 16, 16, 16, 32
];

/**
 * Zienkiewicz–Zhu estimate of the discretization error. The averaged nodal
 * stress, interpolated by the element's shape functions, stands in for the
 * exact stress; its difference from the raw stress is measured in the energy
 * norm. Averaging stays within a material, so a real stress jump at an
 * interface does not count as error. Curved elements use the mass matrix of a
 * straight-sided element of the same volume.
 */
export function estimateStressError(
  model: NormalizedOpenFEAModel,
  displacement: Float64Array,
  recovery: Pick<ElementResultRecovery, "nodalStress" | "interfaceNodalStress">,
  temperatureChange?: Float64Array
): StressErrorEstimate | undefined {
  const nodal = nodalStressReader(model, recovery);
  const difference = new Float64Array(TET10_NODE_COUNT * COMPONENTS);
  let errorEnergy = 0;
  let solutionEnergy = 0;
  let thermalEnergy = 0;
  const visited = visitElementStress(model, displacement, { temperatureChange }, (element) => {
    solutionEnergy += element.energy;
    thermalEnergy += element.thermalEnergy;
    const { nodeCount, block } = element;
    for (let local = 0; local < nodeCount; local += 1) {
      const smooth = nodal(block.connectivity[element.offset + local], block.materialIndex);
      for (let component = 0; component < COMPONENTS; component += 1) {
        const index = local * COMPONENTS + component;
        difference[index] = smooth[component] - element.nodeStress[index];
      }
    }
    const [mass, divisor] = nodeCount === 4 ? [TET4_MASS, 20] : [TET10_MASS, 420];
    const { youngModulus, poissonRatio } = model.materials[block.materialIndex];
    let energy = 0;
    for (let row = 0; row < nodeCount; row += 1) {
      for (let column = 0; column < nodeCount; column += 1) {
        energy += mass[row * nodeCount + column] * complementaryEnergy(difference, row * COMPONENTS, column * COMPONENTS, poissonRatio);
      }
    }
    errorEnergy += energy * element.volume / (divisor * youngModulus);
  });
  if (!visited.ok) return undefined;
  const total = solutionEnergy + errorEnergy;
  return {
    method: "zienkiewicz_zhu_nodal_average",
    // Free expansion leaves only rounding errors, which say nothing about the mesh.
    relativeErrorPercent: total > 1e-14 * thermalEnergy ? 100 * Math.sqrt(errorEnergy / total) : 0,
    errorEnergyNorm: Math.sqrt(errorEnergy),
    solutionEnergyNorm: Math.sqrt(solutionEnergy)
  };
}

/** σₐ : C⁻¹ : σᵦ times Young's modulus, for two tensors in one array. */
function complementaryEnergy(values: Float64Array, a: number, b: number, poissonRatio: number): number {
  const normal = values[a] * values[b] + values[a + 1] * values[b + 1] + values[a + 2] * values[b + 2];
  const shear = values[a + 3] * values[b + 3] + values[a + 4] * values[b + 4] + values[a + 5] * values[b + 5];
  const trace = (values[a] + values[a + 1] + values[a + 2]) * (values[b] + values[b + 1] + values[b + 2]);
  return (1 + poissonRatio) * (normal + 2 * shear) - poissonRatio * trace;
}

/** Reads the averaged stress a node has within one material. */
export function nodalStressReader(
  model: NormalizedOpenFEAModel,
  { nodalStress, interfaceNodalStress }: Pick<ElementResultRecovery, "nodalStress" | "interfaceNodalStress">
): (node: number, materialIndex: number) => Float64Array {
  const interfaceEntry = new Map<number, number>();
  const materials = model.materials.length;
  interfaceNodalStress?.nodes.forEach((node, entry) => {
    interfaceEntry.set(node * materials + interfaceNodalStress.materialIndices[entry], entry);
  });
  return (node, materialIndex) => {
    const entry = interfaceEntry.size > 0 ? interfaceEntry.get(node * materials + materialIndex) : undefined;
    return entry !== undefined
      ? interfaceNodalStress!.stress.subarray(entry * COMPONENTS, (entry + 1) * COMPONENTS)
      : nodalStress.subarray(node * COMPONENTS, (node + 1) * COMPONENTS);
  };
}

/**
 * Laplacian smoothing of the nodal stress tensor for display, within each
 * material: every pass moves a node by `alpha` towards the mean of itself and
 * the nodes it shares an element with.
 */
export function smoothNodalStress(
  model: NormalizedOpenFEAModel,
  recovery: Pick<ElementResultRecovery, "nodalStress" | "interfaceNodalStress">,
  smoothing: CpuSolverDiagnostics["visualizationSmoothing"]
): { smoothed: boolean } & Pick<ElementResultRecovery, "nodalStress" | "interfaceNodalStress"> {
  const iterations = Math.max(0, Math.floor(smoothing?.iterations ?? 0));
  const alpha = Math.max(0, Math.min(1, smoothing?.alpha ?? 0));
  const { nodalStress, interfaceNodalStress } = recovery;
  if (iterations <= 0 || alpha <= 0) return { smoothed: false, nodalStress, interfaceNodalStress };

  const materialNodes = indexMaterialNodes(model);
  const neighbors = Array.from({ length: materialNodes.count }, () => new Set<number>());
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const entries = Array.from(block.connectivity.subarray(offset, offset + nodeCount), (node) => materialNodes.entry(node, block.materialIndex));
      for (const entry of entries) for (const neighbor of entries) if (neighbor !== entry) neighbors[entry].add(neighbor);
    }
  }
  let current = new Float64Array(materialNodes.count * COMPONENTS);
  current.set(nodalStress);
  if (interfaceNodalStress) current.set(interfaceNodalStress.stress, nodalStress.length);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = new Float64Array(current.length);
    for (let entry = 0; entry < materialNodes.count; entry += 1) {
      for (let component = 0; component < COMPONENTS; component += 1) {
        const own = current[entry * COMPONENTS + component];
        let sum = own;
        for (const neighbor of neighbors[entry]) sum += current[neighbor * COMPONENTS + component];
        next[entry * COMPONENTS + component] = (1 - alpha) * own + alpha * sum / (neighbors[entry].size + 1);
      }
    }
    current = next;
  }
  return {
    smoothed: true,
    nodalStress: current.slice(0, nodalStress.length),
    ...(interfaceNodalStress ? { interfaceNodalStress: { ...interfaceNodalStress, stress: current.slice(nodalStress.length) } } : {})
  };
}

type MaterialNodes = {
  /** Mesh nodes plus one entry for each further material at an interface node. */
  count: number;
  entry(node: number, materialIndex: number): number;
  interfaceNodes: number[];
  interfaceMaterials: number[];
};

/**
 * Numbers every (node, material) pair. A node keeps its own number for the
 * material of the first element block that touches it.
 */
export function indexMaterialNodes(model: NormalizedOpenFEAModel): MaterialNodes {
  const nodes = model.counts.nodes;
  const materials = model.materials.length;
  const firstMaterial = new Int32Array(nodes).fill(-1);
  const extra = new Map<number, number>();
  const interfaceNodes: number[] = [];
  const interfaceMaterials: number[] = [];
  for (const block of model.elementBlocks) {
    for (const node of block.connectivity) {
      if (firstMaterial[node] === -1) firstMaterial[node] = block.materialIndex;
      const key = node * materials + block.materialIndex;
      if (firstMaterial[node] === block.materialIndex || extra.has(key)) continue;
      extra.set(key, nodes + interfaceNodes.length);
      interfaceNodes.push(node);
      interfaceMaterials.push(block.materialIndex);
    }
  }
  return {
    count: nodes + interfaceNodes.length,
    entry: (node, materialIndex) => firstMaterial[node] === materialIndex ? node : extra.get(node * materials + materialIndex)!,
    interfaceNodes,
    interfaceMaterials
  };
}

function visitElementStress(
  model: NormalizedOpenFEAModel,
  displacement: Float64Array,
  { temperatureChange, plasticStrain }: { temperatureChange?: Float64Array; plasticStrain?: Float64Array },
  visit: (element: ElementStress) => void
): { ok: true } | { ok: false; error: CpuSolverError } {
  let index = 0;
  /** First Gauss point of the element. */
  let firstPoint = 0;
  const none = new Float64Array(COMPONENTS);
  const plasticAt = (point: number) => plasticStrain?.subarray((firstPoint + point) * COMPONENTS, (firstPoint + point + 1) * COMPONENTS) ?? none;
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    const d = computeLinearElasticDMatrix(model.materials[block.materialIndex]);
    const elementDisplacement = new Float64Array(nodeCount * 3);
    const nodeStress = new Float64Array(nodeCount * COMPONENTS);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      for (let local = 0; local < nodeCount; local += 1) {
        const node = block.connectivity[offset + local];
        for (let axis = 0; axis < 3; axis += 1) elementDisplacement[local * 3 + axis] = displacement[node * 3 + axis];
      }
      const thermal = temperatureChange && elementThermalStrain(model, block, offset, temperatureChange);
      let strain: Float64Array;
      let volume: number;
      let energy = 0;
      if (block.type === "Tet4") {
        const geometry = computeTet4Geometry(collectTetCoordinates(model.nodes.coordinates, block.connectivity, offset));
        if (!geometry.ok) return geometry;
        volume = geometry.volume;
        strain = recoverTet4Strain(geometry.gradients, elementDisplacement);
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
        const centroid = recoverTet10CentroidStrain(coordinates, elementDisplacement);
        if (!centroid.ok) return centroid;
        strain = centroid.strain;
        const gauss = recoverTet10GaussStrains(coordinates, elementDisplacement);
        if (!gauss.ok) return gauss;
        volume = gauss.volumes.reduce((sum, value) => sum + value, 0);
        const gaussStress = gauss.strains.map((gaussStrain, point) => {
          const mechanical = elasticPart(gaussStrain, thermal?.[point + 1] ?? 0, plasticAt(point));
          const stress = recoverStress(d, mechanical);
          energy += gauss.volumes[point] * tensorWork(stress, mechanical);
          return stress;
        });
        stressAtNodes(nodeStress, gaussStress, TET10_NODE_FROM_GAUSS);
        const yieldStress = plasticStrain && model.materials[block.materialIndex].hardening?.[0][1];
        if (yieldStress !== undefined && (gaussStress.some((_, point) => plasticAt(point).some((value) => value !== 0)) || largestVonMises(nodeStress) > yieldStress)) {
          stressAtNodes(nodeStress, gaussStress, TET10_NODE_FROM_NEAREST_GAUSS);
        }
      }
      // Four symmetric points average to the value at the centroid.
      const plastic = block.type === "Tet4" ? plasticAt(0)
        : none.map((_, component) => (plasticAt(0)[component] + plasticAt(1)[component] + plasticAt(2)[component] + plasticAt(3)[component]) / 4);
      const mechanical = elasticPart(strain, thermal?.[0] ?? 0, plastic);
      const stress = recoverStress(d, mechanical);
      if (block.type === "Tet4") {
        energy = volume * tensorWork(stress, mechanical);
        for (let local = 0; local < nodeCount; local += 1) nodeStress.set(stress, local * COMPONENTS);
      }
      const thermalEnergy = thermal ? 3 * volume * (d[0] + d[1] + d[2]) * thermal[0] ** 2 : 0;
      visit({ index, block, offset, nodeCount, volume, strain, stress, nodeStress, energy, thermalEnergy });
      index += 1;
      firstPoint += block.type === "Tet4" ? 1 : 4;
    }
  }
  return { ok: true };
}

function stressAtNodes(nodeStress: Float64Array, gaussStress: readonly Float64Array[], weights: typeof TET10_NODE_FROM_GAUSS): void {
  nodeStress.fill(0);
  weights.forEach((row, local) => row.forEach((weight, point) => {
    for (let component = 0; component < COMPONENTS; component += 1) nodeStress[local * COMPONENTS + component] += weight * gaussStress[point][component];
  }));
}

function largestVonMises(stress: Float64Array): number {
  let largest = 0;
  for (let start = 0; start < stress.length; start += COMPONENTS) largest = Math.max(largest, computeVonMisesStress(stress.subarray(start, start + COMPONENTS)));
  return largest;
}

/** The strain that causes stress: the total without thermal expansion and plastic strain. */
function elasticPart(strain: Float64Array, thermal: number, plastic: Float64Array): Float64Array {
  return strain.map((value, component) => value - (component < 3 ? thermal : 0) - plastic[component]);
}

/**
 * Nodal averages of a Gauss-point value that is zero in much of the part, such
 * as plastic strain. It is copied to the nodes and not extrapolated, so it
 * stays within the range of the Gauss points, and weighted by element volume.
 */
export function averageAtNodes(model: NormalizedOpenFEAModel, values: Float64Array): Float64Array {
  const sums = new Float64Array(model.counts.nodes);
  const weights = new Float64Array(model.counts.nodes);
  let point = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const measured = nodeCount === 4 ? computeTet4Geometry(coordinates) : computeTet10Volume(coordinates);
      const volume = measured.ok ? measured.volume : 0;
      for (let local = 0; local < nodeCount; local += 1) {
        const node = block.connectivity[offset + local];
        const value = nodeCount === 4 ? values[point] : TET10_NODE_FROM_NEAREST_GAUSS[local].reduce((sum, weight, gauss) => sum + weight * values[point + gauss], 0);
        sums[node] += volume * value;
        weights[node] += volume;
      }
      point += nodeCount === 4 ? 1 : 4;
    }
  }
  return sums.map((sum, node) => (weights[node] > 0 ? sum / weights[node] : 0));
}

/** Stress times engineering strain. */
function tensorWork(stress: Float64Array, strain: Float64Array): number {
  let work = 0;
  for (let component = 0; component < COMPONENTS; component += 1) work += stress[component] * strain[component];
  return work;
}

function tetNodeCount(block: NormalizedElementBlock): number {
  return block.type === "Tet4" ? 4 : TET10_NODE_COUNT;
}
