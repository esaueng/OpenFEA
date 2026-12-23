import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { ResultSurfaceMesh } from "../results/ResultSurfaceMesh";

/** How far off the part its solved surface can lie, in shares of the size of the part. */
const REACH = 0.02;
/** Shares of the way to the middle of the triangle. At the edge of a face the two surfaces can miss each other by a little. */
const INWARD = [0, 0.05, 0.5];

/**
 * A click on a bent result, moved to the same place of the part without load, which is in the
 * scene unseen. What it means there is then found as on the plain part. Null where the result
 * has no part behind it.
 */
export function eventOnPart<Event extends ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>>(event: Event, surface: ResultSurfaceMesh, part: THREE.Object3D): Event | null {
  if (event.object === surface) {
    const hit = hitOnPart(event, surface, part);
    return hit && { ...event, ...hit, intersections: [] };
  }
  // The target over a hole and the payload block are carried along by a group around each.
  const { object } = event;
  const seen = event.intersections.find((hit) => hit.object === surface);
  const hit = seen && hitOnPart(seen, surface, part);
  const point = object.worldToLocal(event.point.clone()).applyMatrix4(object.matrix).applyMatrix4(object.parent!.parent!.matrixWorld);
  return { ...event, point, intersections: hit ? [hit] : [] } as Event;
}

function hitOnPart({ point, faceIndex }: THREE.Intersection, surface: ResultSurfaceMesh, part: THREE.Object3D): (THREE.Intersection & { ray: THREE.Ray; eventObject: THREE.Object3D }) | null {
  if (typeof faceIndex !== "number") return null;
  const index = surface.geometry.getIndex()!;
  const corners = (geometry: THREE.BufferGeometry) => [0, 1, 2].map((corner) => new THREE.Vector3().fromBufferAttribute(geometry.getAttribute("position"), index.getX(3 * faceIndex + corner))) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  const triangle = new THREE.Triangle(...corners(surface.geometry));
  const place = THREE.Triangle.getInterpolation(surface.worldToLocal(point.clone()), ...corners(surface.drawnGeometry()), triangle.a, triangle.b, triangle.c, new THREE.Vector3());
  if (!place) return null;
  const middle = triangle.getMidpoint(new THREE.Vector3());
  const out = triangle.getNormal(new THREE.Vector3()).transformDirection(surface.matrixWorld);
  const reach = new THREE.Box3().setFromObject(part).getSize(new THREE.Vector3()).length() * REACH;
  for (const share of INWARD) {
    const target = place.clone().lerp(middle, share).applyMatrix4(surface.matrixWorld);
    const raycaster = new THREE.Raycaster(target.addScaledVector(out, reach), out.clone().negate(), 0, 2 * reach);
    const hits: THREE.Intersection[] = [];
    part.traverse((object) => {
      if ((object as THREE.Mesh).isMesh && object.visible) THREE.Mesh.prototype.raycast.call(object, raycaster, hits);
    });
    const [nearest] = hits
      .filter(({ face, object }) => face!.normal.clone().transformDirection(object.matrixWorld).dot(out) > 0)
      .sort((left, right) => Math.abs(left.distance - reach) - Math.abs(right.distance - reach));
    if (nearest) return { ...nearest, eventObject: nearest.object, ray: raycaster.ray };
  }
  return null;
}
