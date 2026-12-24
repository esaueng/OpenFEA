import type { ResultField } from "@openfea/schema";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { reciprocalSafetyFactor } from "../../../resultSelection";
import { buildSurfaceTopology, type SurfaceTopology } from "./surfaceTopology";

export function finiteOr0(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0;
}

const FAR = 1e9;

/** Displacement per surface node: tuples from a result field, or a slice of a packed cache. */
export type NodeVectors =
  | readonly (readonly [number, number, number])[]
  | { array: ArrayLike<number>; offset: number };

/**
 * GPU buffers for one solver surface, shared by the contour surface, its outline and its
 * element edges. They hold the undeformed shape; displacement, colour range and scale are
 * applied by the shaders (see resultMaterials.ts), so none of those changes touches geometry.
 *
 * Triangles keep the order of `surfaceMesh.triangles`, so a ray hit's face index addresses
 * the solver mesh directly.
 */
export class ResultSurfaceGeometry {
  readonly topology: SurfaceTopology;
  readonly surface = new THREE.BufferGeometry();
  readonly featureEdges: THREE.BufferGeometry;
  private elementEdgeGeometry: THREE.BufferGeometry | null = null;
  private readonly scalar: THREE.BufferAttribute;
  private readonly displacement: THREE.BufferAttribute;
  private readonly normalLinear: THREE.BufferAttribute;
  private readonly normalQuadratic: THREE.BufferAttribute;
  /** Length of each vertex's undeformed area normal, the unit of the two normal terms. */
  private readonly areaNormalLength: Float32Array;
  private displaced = false;

  constructor(surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles">) {
    assertSurfaceMeshTopology(surfaceMesh);
    this.topology = buildSurfaceTopology(surfaceMesh);
    const { vertexNode, indices, featureEdges } = this.topology;
    const count = vertexNode.length;
    const positions = new Float32Array(count * 3);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const node = surfaceMesh.nodes[vertexNode[vertex]!]!;
      for (let axis = 0; axis < 3; axis += 1) positions[vertex * 3 + axis] = finiteOr0(node[axis]);
    }
    const { normals, lengths } = areaNormals(positions, indices);
    this.areaNormalLength = lengths;

    this.scalar = new THREE.BufferAttribute(new Float32Array(count), 1);
    this.displacement = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.normalLinear = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.normalQuadratic = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    for (const attribute of [this.scalar, this.displacement, this.normalLinear, this.normalQuadratic]) {
      attribute.setUsage(THREE.DynamicDrawUsage);
    }
    this.surface.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.surface.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    this.surface.setAttribute("resultScalar", this.scalar);
    this.surface.setAttribute("resultDisplacement", this.displacement);
    this.surface.setAttribute("resultNormalLinear", this.normalLinear);
    this.surface.setAttribute("resultNormalQuadratic", this.normalQuadratic);
    this.surface.setIndex(new THREE.BufferAttribute(indices, 1));
    this.surface.computeBoundingBox();
    this.surface.computeBoundingSphere();
    this.featureEdges = this.sharing(featureEdges);
  }

  /** Built on first use: most views never show the element edges. */
  get elementEdges(): THREE.BufferGeometry {
    return this.elementEdgeGeometry ??= this.sharing(this.topology.elementEdges);
  }

  /**
   * One value per surface node. With `reciprocal`, 1/value is stored: a safety factor is an
   * allowable over a stress, so its reciprocal is what varies linearly over a facet, and it
   * stays finite where the stress is zero.
   */
  setScalar(values: ArrayLike<number>, offset = 0, reciprocal = false): void {
    const { vertexNode } = this.topology;
    const target = this.scalar.array as Float32Array;
    for (let vertex = 0; vertex < target.length; vertex += 1) {
      const value = values[offset + vertexNode[vertex]!];
      target[vertex] = reciprocal ? reciprocalSafetyFactor(value) : finiteOr0(value);
    }
    this.scalar.needsUpdate = true;
  }

  /** For each surface node the distances past which its stress is left out around a sharp corner and a held edge. A place the part does not have is far from all. */
  setDistances({ corner, held_edge: heldEdge }: NonNullable<SolverSurfaceMesh["distancesMm"]>): void {
    const distances = new Float32Array(this.topology.vertexNode.length * 2);
    this.topology.vertexNode.forEach((node, vertex) => distances.set([corner?.[node] ?? FAR, heldEdge?.[node] ?? FAR], vertex * 2));
    this.surface.setAttribute("resultDistances", new THREE.BufferAttribute(distances, 2));
  }

  /** Displacement in the field's units, or null for an undeformed frame. */
  setDisplacement(vectors: NodeVectors | null): void {
    if (!vectors) {
      if (!this.displaced) return;
      this.displaced = false;
      for (const attribute of [this.displacement, this.normalLinear, this.normalQuadratic]) {
        attribute.array.fill(0);
        attribute.needsUpdate = true;
      }
      return;
    }
    this.displaced = true;
    const { vertexNode } = this.topology;
    const target = this.displacement.array as Float32Array;
    if ("array" in vectors) {
      for (let vertex = 0; vertex < vertexNode.length; vertex += 1) {
        const source = vectors.offset + vertexNode[vertex]! * 3;
        target[vertex * 3] = finiteOr0(vectors.array[source]);
        target[vertex * 3 + 1] = finiteOr0(vectors.array[source + 1]);
        target[vertex * 3 + 2] = finiteOr0(vectors.array[source + 2]);
      }
    } else {
      for (let vertex = 0; vertex < vertexNode.length; vertex += 1) {
        const vector = vectors[vertexNode[vertex]!];
        target[vertex * 3] = finiteOr0(vector?.[0]);
        target[vertex * 3 + 1] = finiteOr0(vector?.[1]);
        target[vertex * 3 + 2] = finiteOr0(vector?.[2]);
      }
    }
    this.displacement.needsUpdate = true;
    this.updateNormalTerms();
  }

  /** Changes whenever the displacement does; lets readers cache what they derive from it. */
  get displacementVersion(): number {
    return this.displacement.version;
  }

  /** Vertex positions as drawn at a deformation scale, for ray casting and framing. */
  deformedPositions(scale: number, target: Float32Array): void {
    const positions = this.surface.getAttribute("position").array;
    const displacement = this.displacement.array;
    for (let index = 0; index < target.length; index += 1) {
      target[index] = positions[index]! + scale * displacement[index]!;
    }
  }

  dispose(): void {
    // The three share attributes, so releasing one alone would drop buffers still in use.
    this.surface.dispose();
    this.featureEdges.dispose();
    this.elementEdgeGeometry?.dispose();
  }

  /** Lines or triangles over the vertices of the surface. */
  sharing(index: Uint32Array): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", this.surface.getAttribute("position"));
    geometry.setAttribute("resultDisplacement", this.displacement);
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.boundingBox = this.surface.boundingBox!.clone();
    geometry.boundingSphere = this.surface.boundingSphere!.clone();
    return geometry;
  }

  /**
   * A facet with edges e1, e2 moved by s·d1, s·d2 has the area normal
   *   e1×e2 + s (e1×d2 + d1×e2) + s² (d1×d2),
   * exactly. Summing the last two per vertex lets the shader form the deformed normal for
   * any scale s.
   */
  private updateNormalTerms(): void {
    const { indices } = this.topology;
    const p = this.surface.getAttribute("position").array;
    const d = this.displacement.array;
    const linear = this.normalLinear.array as Float32Array;
    const quadratic = this.normalQuadratic.array as Float32Array;
    linear.fill(0);
    quadratic.fill(0);
    for (let corner = 0; corner < indices.length; corner += 3) {
      const a = indices[corner]! * 3, b = indices[corner + 1]! * 3, c = indices[corner + 2]! * 3;
      const e1x = p[b]! - p[a]!, e1y = p[b + 1]! - p[a + 1]!, e1z = p[b + 2]! - p[a + 2]!;
      const e2x = p[c]! - p[a]!, e2y = p[c + 1]! - p[a + 1]!, e2z = p[c + 2]! - p[a + 2]!;
      const d1x = d[b]! - d[a]!, d1y = d[b + 1]! - d[a + 1]!, d1z = d[b + 2]! - d[a + 2]!;
      const d2x = d[c]! - d[a]!, d2y = d[c + 1]! - d[a + 1]!, d2z = d[c + 2]! - d[a + 2]!;
      const lx = e1y * d2z - e1z * d2y + d1y * e2z - d1z * e2y;
      const ly = e1z * d2x - e1x * d2z + d1z * e2x - d1x * e2z;
      const lz = e1x * d2y - e1y * d2x + d1x * e2y - d1y * e2x;
      const qx = d1y * d2z - d1z * d2y, qy = d1z * d2x - d1x * d2z, qz = d1x * d2y - d1y * d2x;
      linear[a]! += lx; linear[a + 1]! += ly; linear[a + 2]! += lz;
      linear[b]! += lx; linear[b + 1]! += ly; linear[b + 2]! += lz;
      linear[c]! += lx; linear[c + 1]! += ly; linear[c + 2]! += lz;
      quadratic[a]! += qx; quadratic[a + 1]! += qy; quadratic[a + 2]! += qz;
      quadratic[b]! += qx; quadratic[b + 1]! += qy; quadratic[b + 2]! += qz;
      quadratic[c]! += qx; quadratic[c + 1]! += qy; quadratic[c + 2]! += qz;
    }
    for (let vertex = 0; vertex < this.areaNormalLength.length; vertex += 1) {
      const length = this.areaNormalLength[vertex]!;
      const inverse = length > 0 ? 1 / length : 0;
      for (let index = vertex * 3; index < vertex * 3 + 3; index += 1) {
        linear[index]! *= inverse;
        quadratic[index]! *= inverse;
      }
    }
    this.normalLinear.needsUpdate = true;
    this.normalQuadratic.needsUpdate = true;
  }
}

function areaNormals(positions: Float32Array, indices: Uint32Array): { normals: Float32Array; lengths: Float32Array } {
  const normals = new Float32Array(positions.length);
  for (let corner = 0; corner < indices.length; corner += 3) {
    const a = indices[corner]! * 3, b = indices[corner + 1]! * 3, c = indices[corner + 2]! * 3;
    const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const vertex of [a, b, c]) {
      normals[vertex]! += nx;
      normals[vertex + 1]! += ny;
      normals[vertex + 2]! += nz;
    }
  }
  const lengths = new Float32Array(positions.length / 3);
  for (let vertex = 0; vertex < lengths.length; vertex += 1) {
    const base = vertex * 3;
    const length = Math.hypot(normals[base]!, normals[base + 1]!, normals[base + 2]!);
    lengths[vertex] = length;
    if (!(length > 0)) continue;
    normals[base]! /= length;
    normals[base + 1]! /= length;
    normals[base + 2]! /= length;
  }
  return { normals, lengths };
}

/** Computed fields are only drawn on the mesh they were solved on, node for node. */
export function assertSurfaceFieldAligned(surfaceMesh: SolverSurfaceMesh, field: ResultField, role: "scalar" | "displacement"): void {
  if (field.location !== "node" || field.surfaceMeshRef !== surfaceMesh.id || field.values.length !== surfaceMesh.nodes.length) {
    throw new Error(`Solver surface ${role} field is not aligned to surface mesh nodes.`);
  }
  if (role === "displacement" && field.vectors && field.vectors.length !== surfaceMesh.nodes.length) {
    throw new Error("Solver surface displacement vectors are not aligned to surface mesh nodes.");
  }
}

export function assertSurfaceMeshTopology(surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles">): void {
  if (!surfaceMesh.nodes.length) throw new Error("Solver surface mesh has no nodes.");
  if (!surfaceMesh.triangles.length) throw new Error("Solver surface mesh has no triangles.");
  for (const triangle of surfaceMesh.triangles) {
    if (triangle.length !== 3) throw new Error("Solver surface triangle is malformed.");
    for (const node of triangle) {
      if (!Number.isInteger(node) || node < 0 || node >= surfaceMesh.nodes.length) {
        throw new Error("Solver surface triangle references a missing surface node.");
      }
    }
  }
}
