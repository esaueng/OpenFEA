import type { NormalizedOpenFEAModel } from "@openfea/core";
import { findContactPoints, modelDiagonal } from "./contact-geometry";
import { addSparseEntry, type SparseMatrixBuilder } from "./sparse";
import type { CpuSolverError } from "./types";

export type ConnectionAssemblyDiagnostics = {
  connectionCount: number;
  equationCount: number;
  /** Source nodes left unconnected because they face nothing. */
  unmatchedSourceNodes: number;
  formulation: "mortar-penalty";
  kinematics: "small_sliding";
};

/** Contacts that may come apart, which only the contact solver can represent exactly. */
export function separableContacts(model: NormalizedOpenFEAModel): NormalizedOpenFEAModel["meshConnections"] {
  return model.meshConnections.filter((connection) => connection.type === "contact" && connection.separation === true);
}

/**
 * Linear stiffness of ties and contacts. Mortar averages hold the surfaces
 * together, so meshes that do not match still pass a uniform stress exactly.
 *
 * Vibration and the other linear analyses hold a separable contact closed, as
 * they do any other contact; `omitSeparable` leaves it to the contact solver.
 */
export function assembleMeshConnectionStiffness(
  builder: SparseMatrixBuilder,
  model: NormalizedOpenFEAModel,
  omitSeparable = false
): { ok: true; diagnostics: ConnectionAssemblyDiagnostics } | { ok: false; error: CpuSolverError } {
  const connections = model.meshConnections.filter((connection) => connection.type === "tie"
    || (connection.type === "contact" && !(omitSeparable && connection.separation)));
  const diagnostics: ConnectionAssemblyDiagnostics = {
    connectionCount: connections.length,
    equationCount: 0,
    unmatchedSourceNodes: 0,
    formulation: "mortar-penalty",
    kinematics: "small_sliding"
  };
  if (!connections.length) return { ok: true, diagnostics };
  const reach = defaultSearchDistance(model);
  const found = findContactPoints(model, connections.map((connection) => ({
    source: connection.source,
    target: connection.target,
    searchDistance: connection.searchTolerance ?? reach
  })));
  if (!found.ok) return found;
  const { points } = found;
  diagnostics.unmatchedSourceNodes = points.uncoveredNodes;
  const modulus = model.materials.reduce((largest, material) => Math.max(largest, material.youngModulus), 0);
  const blocks = new NodeBlocks(model.counts.nodes);
  for (let point = 0; point < points.count; point += 1) {
    const connection = connections[points.pair[point]];
    const tied = connection.type === "tie";
    diagnostics.equationCount += tied ? 3 : 1;
    const stiffness = (points.area[point] * modulus * (connection.penaltyScale ?? (tied ? 100 : 20))) / points.facetSize[point];
    const [nx, ny, nz] = points.normal.subarray(point * 3, point * 3 + 3);
    const direction = tied
      ? [1, 0, 0, 0, 1, 0, 0, 0, 1]
      : [nx * nx, nx * ny, nx * nz, ny * nx, ny * ny, ny * nz, nz * nx, nz * ny, nz * nz];
    const nodes = points.nodes[point];
    const weights = points.weights[point];
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = 0; j < nodes.length; j += 1) blocks.add(nodes[i], nodes[j], stiffness * weights[i] * weights[j], direction);
    }
  }
  blocks.writeTo(builder);
  return { ok: true, diagnostics };
}

/** Sums 3×3 blocks by node pair, so overlapping constraints do not multiply the triplets. */
class NodeBlocks {
  private readonly indexOf = new Map<number, number>();
  private values = new Float64Array(9 * 1024);

  constructor(private readonly nodeCount: number) {}

  add(row: number, column: number, factor: number, direction: number[]): void {
    const key = row * this.nodeCount + column;
    let index = this.indexOf.get(key);
    if (index === undefined) {
      index = this.indexOf.size;
      this.indexOf.set(key, index);
      if ((index + 1) * 9 > this.values.length) {
        const larger = new Float64Array(this.values.length * 2);
        larger.set(this.values);
        this.values = larger;
      }
    }
    for (let entry = 0; entry < 9; entry += 1) this.values[index * 9 + entry] += factor * direction[entry];
  }

  writeTo(builder: SparseMatrixBuilder): void {
    for (const [key, index] of this.indexOf) {
      const [row, column] = [Math.floor(key / this.nodeCount), key % this.nodeCount];
      for (let entry = 0; entry < 9; entry += 1) {
        const value = this.values[index * 9 + entry];
        if (value !== 0) addSparseEntry(builder, row * 3 + Math.floor(entry / 3), column * 3 + (entry % 3), value);
      }
    }
  }
}

/** A fifth of the typical element size. */
function defaultSearchDistance(model: NormalizedOpenFEAModel): number {
  return (0.2 * modelDiagonal(model.nodes.coordinates)) / Math.cbrt(Math.max(model.counts.elements, 1));
}
