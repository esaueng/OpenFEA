import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { SectionPlaneState } from "../../../workspaceViewTypes";
import { hasSectionClippableAncestor } from "../../sectionView";
import { SceneLabel } from "../annotations/sceneLabels";
import { boundaryMarkerScale } from "../model/displayModelBounds";

type SectionClippingMaterialState = {
  clippingPlanes: THREE.Plane[] | null;
  clipIntersection: boolean;
};

/**
 * Keeps the half away from the home view, which looks from +X +Y +Z, so the cut face is what
 * the viewer sees. "Flip" keeps the near half.
 */
export function sectionPlaneForBounds(state: SectionPlaneState, bounds: THREE.Box3 | null): THREE.Plane | null {
  if (!state.enabled || !bounds || bounds.isEmpty()) return null;
  const axisIndex = state.axis === "x" ? 0 : state.axis === "y" ? 1 : 2;
  const minimum = bounds.min.getComponent(axisIndex);
  const maximum = bounds.max.getComponent(axisIndex);
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum - minimum <= Number.EPSILON) return null;
  const coordinate = THREE.MathUtils.lerp(minimum, maximum, THREE.MathUtils.clamp(state.offset, 0, 1));
  const direction = state.flipped ? 1 : -1;
  const normal = new THREE.Vector3();
  normal.setComponent(axisIndex, direction);
  return new THREE.Plane(normal, -direction * coordinate);
}

export function applySectionClippingToObject(root: THREE.Object3D, plane: THREE.Plane): () => void {
  const previous = new Map<THREE.Material, SectionClippingMaterialState>();
  applySectionClipping(root, plane, previous);
  return () => restoreSectionClipping(previous);
}

function applySectionClipping(
  root: THREE.Object3D,
  plane: THREE.Plane,
  previous: Map<THREE.Material, SectionClippingMaterialState>
) {
  root.traverse((object) => {
    if (!hasSectionClippableAncestor(object)) return;
    const materialValue = (object as THREE.Mesh | THREE.LineSegments).material;
    const materials = Array.isArray(materialValue) ? materialValue : materialValue ? [materialValue] : [];
    for (const material of materials) {
      if (previous.has(material) && material.clippingPlanes?.at(-1) === plane) continue;
      if (!previous.has(material)) {
        previous.set(material, {
          clippingPlanes: material.clippingPlanes ? [...material.clippingPlanes] : material.clippingPlanes,
          clipIntersection: material.clipIntersection
        });
      }
      const baseline = previous.get(material)!.clippingPlanes ?? [];
      material.clippingPlanes = [...baseline, plane];
      material.clipIntersection = false;
      material.needsUpdate = true;
    }
  });
}

function restoreSectionClipping(previous: Map<THREE.Material, SectionClippingMaterialState>) {
  for (const [material, state] of previous) {
    material.clippingPlanes = state.clippingPlanes;
    material.clipIntersection = state.clipIntersection;
    material.needsUpdate = true;
  }
  previous.clear();
}

export function SectionClippingController({ state, bounds }: { state: SectionPlaneState; bounds: THREE.Box3 | null }) {
  const { invalidate, scene } = useThree();
  const previousRef = useRef(new Map<THREE.Material, SectionClippingMaterialState>());
  const plane = useMemo(() => sectionPlaneForBounds(state, bounds), [bounds, state]);
  useEffect(() => {
    restoreSectionClipping(previousRef.current);
    if (plane) applySectionClipping(scene, plane, previousRef.current);
    invalidate();
    return () => restoreSectionClipping(previousRef.current);
  }, [invalidate, plane, scene]);
  useFrame(() => {
    if (plane) applySectionClipping(scene, plane, previousRef.current);
  });
  return null;
}

export const SECTION_CAP_COLOR_DARK = "#5b6878";
export const SECTION_CAP_COLOR_LIGHT = "#9aa6b4";

/**
 * On the section plane, above the model along world up (Z), or past the far Y edge for a Z
 * section: lifting along the cut axis would park the label over the cut-away half.
 */
export function openSectionLabelPosition(state: SectionPlaneState, bounds: THREE.Box3): THREE.Vector3 | null {
  const plane = sectionPlaneForBounds(state, bounds);
  if (!plane) return null;
  const position = bounds.getCenter(new THREE.Vector3());
  const axisIndex = state.axis === "x" ? 0 : state.axis === "y" ? 1 : 2;
  position.setComponent(axisIndex, -plane.constant / plane.normal.getComponent(axisIndex));
  const size = bounds.getSize(new THREE.Vector3());
  const liftAxis = axisIndex === 2 ? 1 : 2;
  return position.setComponent(liftAxis, bounds.max.getComponent(liftAxis) + Math.max(0.12, size.getComponent(liftAxis) * 0.06));
}

export function OpenSectionLabel({ bounds, state }: { bounds: THREE.Box3; state: SectionPlaneState }) {
  const position = openSectionLabelPosition(state, bounds);
  return position && <SceneLabel label="Open section" position={position.toArray()} tone="section" scale={boundaryMarkerScale(bounds)} />;
}
