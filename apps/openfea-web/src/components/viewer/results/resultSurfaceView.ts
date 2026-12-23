import type { ResultField } from "@openfea/schema";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { packedPreparedPlaybackFieldSlot, packedPreparedPlaybackFrameOrdinal, type PackedPreparedPlaybackCache } from "../../../resultPlaybackCache";
import type { LeftOutWithin } from "../../../state/answer";
import type { ResultMode, StressComponent } from "../../../workspaceViewTypes";
import { createResultSurfaceUniforms, deformWithResult } from "./resultMaterials";
import { assertSurfaceFieldAligned, ResultSurfaceGeometry } from "./resultSurfaceGeometry";
import { ResultSurfaceMesh } from "./ResultSurfaceMesh";

const FEATURE_EDGE_COLOR = "#4d555d";
const ELEMENT_EDGE_COLOR = "#1c1f22";

/** Everything the GPU holds for one solver surface; created and released as a unit. */
export class ResultSurfaceView {
  readonly geometry: ResultSurfaceGeometry;
  readonly uniforms = createResultSurfaceUniforms();
  readonly mesh: ResultSurfaceMesh;
  readonly featureEdgeMaterial: THREE.LineBasicMaterial;
  readonly elementEdgeMaterial: THREE.LineBasicMaterial;

  constructor(readonly surfaceMesh: SolverSurfaceMesh) {
    this.geometry = new ResultSurfaceGeometry(surfaceMesh);
    this.mesh = new ResultSurfaceMesh(this.geometry, this.uniforms);
    this.featureEdgeMaterial = deformWithResult(new THREE.LineBasicMaterial({ color: FEATURE_EDGE_COLOR, toneMapped: false }), this.uniforms);
    this.elementEdgeMaterial = deformWithResult(new THREE.LineBasicMaterial({ color: ELEMENT_EDGE_COLOR, transparent: true, opacity: 0.45, toneMapped: false }), this.uniforms);
  }

  /** Hatches the surface as far as this from its sharp corners and held edges. */
  hatchWithin({ corner = -1, held_edge: heldEdge = -1 }: LeftOutWithin): void {
    const { distancesMm } = this.surfaceMesh;
    if (distancesMm && !this.mesh.geometry.hasAttribute("resultDistances")) this.geometry.setDistances(distancesMm);
    this.uniforms.hatchedWithin.value.set(distancesMm ? corner : -1, distancesMm ? heldEdge : -1);
  }

  setDeformationScale(scale: number): void {
    this.uniforms.deformationScale.value = scale;
    this.mesh.invalidateBounds();
  }

  /** Shows result fields solved on this surface; throws for fields that were not. */
  showFields(scalarField: ResultField, displacementField: ResultField | undefined): void {
    assertSurfaceFieldAligned(this.surfaceMesh, scalarField, "scalar");
    if (displacementField) assertSurfaceFieldAligned(this.surfaceMesh, displacementField, "displacement");
    this.geometry.setScalar(scalarField.values, 0, scalarField.type === "safety_factor");
    this.geometry.setDisplacement(this.uniforms.deformationScale.value !== 0 ? displacementField?.vectors ?? null : null);
    this.mesh.invalidateBounds();
  }

  /**
   * Shows one frame of a packed playback cache. Returns false, leaving the surface as it is,
   * when the cache has no nodal values for this result on this mesh.
   */
  showPackedFrame(cache: PackedPreparedPlaybackCache, framePosition: number, resultMode: ResultMode, stressComponent: StressComponent): boolean {
    const ordinal = packedPreparedPlaybackFrameOrdinal(cache, framePosition);
    const scalar = packedSurfaceScalarSlot(cache, ordinal, resultMode, stressComponent, this.surfaceMesh);
    if (!scalar) return false;
    this.geometry.setScalar(cache.values, scalar.offset, resultMode === "safety_factor");
    if (this.uniforms.deformationScale.value !== 0) {
      const deformingType = resultMode === "mode_shape" ? "mode_shape" : "displacement";
      const displacement = packedPreparedPlaybackFieldSlot(cache, ordinal, deformingType, "node", undefined, this.surfaceMesh.id);
      this.geometry.setDisplacement(displacement?.vectorLength === this.surfaceMesh.nodes.length
        ? { array: cache.vectors, offset: displacement.vectorOffset * 3 }
        : null);
      this.mesh.invalidateBounds();
    }
    return true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.mesh.dispose();
    this.featureEdgeMaterial.dispose();
    this.elementEdgeMaterial.dispose();
    this.uniforms.resultLookup.value.dispose();
  }
}

export function packedSurfaceScalarSlot(
  cache: PackedPreparedPlaybackCache,
  frameOrdinal: number,
  resultMode: ResultMode,
  stressComponent: StressComponent,
  surfaceMesh: SolverSurfaceMesh
) {
  const slot = packedPreparedPlaybackFieldSlot(cache, frameOrdinal, resultMode, "node", stressComponent, surfaceMesh.id);
  return slot?.length === surfaceMesh.nodes.length ? slot : null;
}
