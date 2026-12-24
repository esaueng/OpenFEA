import * as THREE from "three";
import { createContourMaterial, type ResultSurfaceUniforms } from "./resultMaterials";
import type { ResultSurfaceGeometry } from "./resultSurfaceGeometry";

/**
 * The contour surface as a scene object. The GPU moves its vertices, so anything that reads
 * the shape on the CPU (picking, framing, report capture) goes through the overrides here,
 * which work from the shape as drawn.
 */
export class ResultSurfaceMesh extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> {
  /** three.js prefers an object's own bounds over its geometry's when both exist. */
  boundingBox: THREE.Box3 | null = null;
  boundingSphere: THREE.Sphere | null = null;
  private readonly drawn = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  private drawnKey = "";

  constructor(readonly buffers: ResultSurfaceGeometry, readonly uniforms: ResultSurfaceUniforms) {
    super(buffers.surface, createContourMaterial(uniforms));
    this.drawn.geometry.setIndex(buffers.surface.getIndex());
    this.drawn.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buffers.topology.vertexNode.length * 3), 3));
    // Culling runs before the overrides below could follow a playing frame.
    this.frustumCulled = false;
  }

  /** Vertex positions as drawn, in mesh coordinates. */
  drawnGeometry(): THREE.BufferGeometry {
    if (this.shapeKey !== this.drawnKey) {
      const position = this.drawn.geometry.getAttribute("position") as THREE.BufferAttribute;
      this.buffers.deformedPositions(this.uniforms.deformationScale.value, position.array as Float32Array);
      position.needsUpdate = true;
      this.drawn.geometry.computeBoundingBox();
      this.drawn.geometry.computeBoundingSphere();
      this.drawnKey = this.shapeKey;
    }
    return this.drawn.geometry;
  }

  /** How far a vertex is drawn from its unloaded place, in mesh coordinates. */
  shiftOf(vertex: number, target: THREE.Vector3): THREE.Vector3 {
    return target.fromBufferAttribute(this.geometry.getAttribute("resultDisplacement"), vertex).multiplyScalar(this.uniforms.deformationScale.value);
  }

  /** Changes whenever the drawn shape does. */
  get shapeKey(): string {
    return `${this.buffers.displacementVersion}:${this.uniforms.deformationScale.value}`;
  }

  computeBoundingBox(): void {
    this.boundingBox = this.drawnGeometry().boundingBox!.clone();
  }

  computeBoundingSphere(): void {
    this.boundingSphere = this.drawnGeometry().boundingSphere!.clone();
  }

  /** Call after the displacement or its scale changed. */
  invalidateBounds(): void {
    this.boundingBox = null;
    this.boundingSphere = null;
  }

  override raycast(raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
    this.drawnGeometry();
    this.drawn.matrixWorld.copy(this.matrixWorld);
    const start = intersects.length;
    this.drawn.raycast(raycaster, intersects);
    for (let index = start; index < intersects.length; index += 1) intersects[index]!.object = this;
  }

  dispose(): void {
    this.material.dispose();
    (this.drawn.material as THREE.Material).dispose();
  }
}
