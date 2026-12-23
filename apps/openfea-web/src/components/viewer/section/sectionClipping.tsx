import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { SectionPlaneState } from "../../../workspaceViewTypes";
import { hasSectionClippableAncestor, isClosedTriangleMesh, isPointCutAwayBySection } from "../../sectionView";
import { SceneLabel } from "../annotations/sceneLabels";
import { boundaryMarkerScale } from "../model/displayModelBounds";
import { stepFaceIdFromPickObject } from "../selection";

type SectionClippingMaterialState = {
  clippingPlanes: THREE.Plane[] | null;
  clipIntersection: boolean;
};

/** What the objects were like before the section, to put it back. */
type Unclipped = { materials: Map<THREE.Material, SectionClippingMaterialState>; raycasts: Map<THREE.Object3D, THREE.Object3D["raycast"]> };

const unclipped = (): Unclipped => ({ materials: new Map(), raycasts: new Map() });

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
  const previous = unclipped();
  applySectionClipping(root, plane, previous);
  return () => restoreSectionClipping(previous);
}

function applySectionClipping(
  root: THREE.Object3D,
  plane: THREE.Plane,
  { materials: previous, raycasts }: Unclipped
) {
  root.traverse((object) => {
    if (!hasSectionClippableAncestor(object)) return;
    const { isMesh, isLine } = object as THREE.Object3D & { isMesh?: boolean; isLine?: boolean };
    if ((isMesh || isLine) && !raycasts.has(object)) {
      raycasts.set(object, object.raycast);
      object.raycast = isMesh ? raycastOfSection(object as THREE.Mesh, plane) : raycastOfKeptEdges(object, plane);
    }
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

function restoreSectionClipping({ materials, raycasts }: Unclipped) {
  for (const [material, state] of materials) {
    material.clippingPlanes = state.clippingPlanes;
    material.clipIntersection = state.clipIntersection;
    material.needsUpdate = true;
  }
  materials.clear();
  for (const [object, raycast] of raycasts) object.raycast = raycast;
  raycasts.clear();
}

/** An edge is picked as the face beside it. */
function raycastOfKeptEdges(edges: THREE.Object3D, plane: THREE.Plane): THREE.Object3D["raycast"] {
  const { raycast } = edges;
  return (raycaster, hits) => {
    const found: THREE.Intersection[] = [];
    raycast.call(edges, raycaster, found);
    hits.push(...found.filter(({ point }) => !isPointCutAwayBySection(plane, point)));
  };
}

/** Whether this is the invisible target over the opening of a hole, and the section cuts that hole open. */
function isCutOpening(mesh: THREE.Mesh, plane: THREE.Plane): boolean {
  if (!stepFaceIdFromPickObject(mesh)) return false;
  const { position } = mesh.geometry.attributes;
  const rim = Array.from({ length: position!.count }, (_, index) => new THREE.Vector3().fromBufferAttribute(position!, index).applyMatrix4(mesh.matrixWorld));
  return rim.some((point) => isPointCutAwayBySection(plane, point));
}

const BOTH_SIDES = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

/**
 * three.js clips only what it draws, and a pick would hit what is cut away.
 * This hits what is seen: the kept part, or the cut face that hides it.
 */
function raycastOfSection(mesh: THREE.Mesh, plane: THREE.Plane): THREE.Mesh["raycast"] {
  const { raycast } = mesh;
  return (raycaster, hits) => {
    const { material } = mesh;
    const { ray } = raycaster;
    const found: THREE.Intersection[] = [];
    mesh.material = BOTH_SIDES;
    raycast.call(mesh, raycaster, found);
    mesh.material = material;
    if (found.length && isCutOpening(mesh, plane)) return;
    const kept = found.filter(({ point }) => !isPointCutAwayBySection(plane, point)).sort((left, right) => left.distance - right.distance);
    const fromInside = ({ face }: THREE.Intersection) => Boolean(face && face.normal.clone().transformDirection(mesh.matrixWorld).dot(ray.direction) > 0);
    // A ray that first leaves the solid on the kept side entered it on the other, so it went through the cut face.
    const crossesCut = isPointCutAwayBySection(plane, ray.origin) && kept[0] && fromInside(kept[0]) && isClosedTriangleMesh(mesh.geometry);
    const cut = crossesCut ? ray.intersectPlane(plane, new THREE.Vector3()) : null;
    const showsInside = [material].flat().some(({ side }) => side === THREE.DoubleSide);
    if (cut) hits.push({ distance: ray.origin.distanceTo(cut), point: cut, object: mesh });
    else hits.push(...kept.filter((hit) => showsInside || !fromInside(hit)));
  };
}

/** Whether this is the cut face of a section. It is no face of the part, and hides what lies behind it. */
export function isSectionCutHit({ object, face }: Pick<THREE.Intersection, "object" | "face">): boolean {
  return (object as THREE.Mesh).isMesh && !face;
}

export function SectionClippingController({ state, bounds }: { state: SectionPlaneState; bounds: THREE.Box3 | null }) {
  const { invalidate, scene } = useThree();
  const previousRef = useRef(unclipped());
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
