import * as THREE from "three";
import { closestPointOnSegment, distanceVec3, normalizeVec3, vec3FromVector, vectorFromVec3 } from "./math";
import { DEFAULT_SNAP_CONFIG, type CursorRay, type HoveredEntity, type SnapQueryContext, type Vec3 } from "./types";

interface TriangleHit {
  hitPoint: Vec3;
  normal: Vec3;
  vertices: [Vec3, Vec3, Vec3];
  object: THREE.Object3D;
}

export function queryHoveredEntity(cursorRay: CursorRay, context: SnapQueryContext): HoveredEntity | null {
  const raycaster = new THREE.Raycaster(vectorFromVec3(cursorRay.origin), vectorFromVec3(cursorRay.direction).normalize());
  const hit = raycaster.intersectObjects(context.objects, true)[0];
  if (!hit) return null;

  const triangleHit = triangleHitFromIntersection(hit);
  const hitPoint = vec3FromVector(hit.point);
  const thresholdWorld = context.thresholdWorld ?? DEFAULT_SNAP_CONFIG.thresholdWorld;
  const faceId = context.ownerFace?.id ?? faceIdForHit(triangleHit);
  const normal = context.ownerFace?.normal ?? triangleHit?.normal ?? [0, 0, 1];

  if (triangleHit) {
    const nearestVertex = triangleHit.vertices
      .map((vertex) => ({ vertex, distance: distanceVec3(hitPoint, vertex) }))
      .sort((left, right) => left.distance - right.distance)[0];
    if (nearestVertex && nearestVertex.distance <= thresholdWorld) {
      return {
        type: "vertex",
        id: `${faceId}:vertex:${nearestVertex.vertex.map((value) => value.toFixed(3)).join(",")}`,
        position: nearestVertex.vertex,
        normal,
        faceId,
        snapAxes: context.ownerFace?.snapAxes
      };
    }

    const nearestEdge = triangleEdges(triangleHit.vertices)
      .map((endpoints) => {
        const point = closestPointOnSegment(hitPoint, endpoints[0], endpoints[1]);
        return { endpoints, point, distance: distanceVec3(hitPoint, point) };
      })
      .filter(({ distance }) => distance <= thresholdWorld)
      .sort((left, right) => left.distance - right.distance)
      .find(({ endpoints, point }) => isPartEdge(endpoints, point, triangleHit, context.objects, thresholdWorld * 0.02));
    if (nearestEdge) {
      return {
        type: "edge",
        id: `${faceId}:edge:${nearestEdge.endpoints.flat().map((value) => value.toFixed(3)).join(",")}`,
        position: nearestEdge.point,
        normal,
        faceId,
        endpoints: nearestEdge.endpoints,
        snapAxes: context.ownerFace?.snapAxes
      };
    }
  }

  return {
    type: "face",
    id: faceId,
    position: context.ownerFace?.position ?? hitPoint,
    normal: normalizeVec3(normal),
    faceId,
    snapAxes: context.ownerFace?.snapAxes
  };
}

function triangleHitFromIntersection(hit: THREE.Intersection): TriangleHit | null {
  if (!hit.face || !(hit.object instanceof THREE.Mesh) || !(hit.object.geometry instanceof THREE.BufferGeometry)) return null;
  const positions = hit.object.geometry.getAttribute("position");
  if (!positions) return null;
  const matrix = hit.object.matrixWorld;
  const vertices = [hit.face.a, hit.face.b, hit.face.c].map((index) => {
    const vertex = new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(matrix);
    return vec3FromVector(vertex);
  }) as [Vec3, Vec3, Vec3];
  const normal = hit.face.normal.clone().transformDirection(matrix).normalize();
  return {
    hitPoint: vec3FromVector(hit.point),
    normal: vec3FromVector(normal),
    vertices,
    object: hit.object
  };
}

function triangleEdges([a, b, c]: [Vec3, Vec3, Vec3]): Array<[Vec3, Vec3]> {
  return [[a, b], [b, c], [c, a]];
}

/** A curved face turns by less than this from one of its triangles to the next. */
const SMOOTH_TURN = Math.cos(THREE.MathUtils.degToRad(30));

/** Whether the part has an edge there. Most sides of the triangles it is drawn with lie inside a face, where the surface goes on beyond them. */
function isPartEdge([start, end]: [Vec3, Vec3], point: Vec3, { hitPoint, normal: normalOfHit }: TriangleHit, objects: THREE.Object3D[], step: number): boolean {
  const normal = vectorFromVec3(normalOfHit);
  const beyond = vectorFromVec3(end).sub(vectorFromVec3(start)).cross(normal).normalize();
  if (beyond.dot(vectorFromVec3(point).sub(vectorFromVec3(hitPoint))) < 0) beyond.negate();
  const above = vectorFromVec3(point).addScaledVector(beyond, step).addScaledVector(normal, step);
  const [next] = new THREE.Raycaster(above, normal.clone().negate(), 0, 3 * step).intersectObjects(objects, true);
  return !next?.face || next.face.normal.clone().transformDirection(next.object.matrixWorld).dot(normal) < SMOOTH_TURN;
}

function faceIdForHit(hit: TriangleHit | null) {
  if (!hit) return "face-unknown";
  const normal = hit.normal.map((value) => value.toFixed(2)).join(",");
  const point = hit.hitPoint.map((value) => value.toFixed(2)).join(",");
  return String(hit.object.userData.openfeaFaceId ?? `face-hit:${normal}:${point}`);
}
