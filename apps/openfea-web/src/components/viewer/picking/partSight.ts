import * as THREE from "three";
import type { PartFaces } from "../results/solvedFaces";

/** Calls back for each triangle of the part, in display coordinates, with its normal of twice its area. The vectors are used again. */
function eachTriangle({ tessellation: { positions, indices, triangleFaceIndex, faceIds, unitScale }, offset }: PartFaces, visit: (faceId: string, corners: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3], normal: THREE.Vector3) => void) {
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const [normal, side] = [new THREE.Vector3(), new THREE.Vector3()];
  const [x, y, z] = offset;
  for (let triangle = 0; triangle < triangleFaceIndex.length; triangle += 1) {
    corners.forEach((corner, index) => {
      const vertex = 3 * indices[3 * triangle + index]!;
      corner.set(positions[vertex]! * unitScale + x, positions[vertex + 1]! * unitScale + y, positions[vertex + 2]! * unitScale + z);
    });
    normal.subVectors(corners[1], corners[0]).cross(side.subVectors(corners[2], corners[0]));
    visit(faceIds[triangleFaceIndex[triangle]!]!, corners, normal);
  }
}

/** The faces a straight line meets, from the front to the back. */
export function facesOnLine(part: PartFaces, line: THREE.Ray, isSeen: (point: THREE.Vector3) => boolean): string[] {
  const met: Array<{ faceId: string; distance: number }> = [];
  const point = new THREE.Vector3();
  eachTriangle(part, (faceId, [a, b, c]) => {
    if (line.intersectTriangle(a, b, c, false, point) && isSeen(point)) met.push({ faceId, distance: line.origin.distanceTo(point) });
  });
  return [...new Set(met.sort((left, right) => left.distance - right.distance).map(({ faceId }) => faceId))];
}

/** The faces of which every triangle is turned away from the eye, the largest first. For a parallel view `eye` is the way to it, and `w` is 0. */
export function facesTurnedAway(part: PartFaces, eye: THREE.Vector4): string[] {
  const areas = new Map<string, number>();
  eachTriangle(part, (faceId, [corner], normal) => {
    const towards = normal.x * (eye.x - eye.w * corner.x) + normal.y * (eye.y - eye.w * corner.y) + normal.z * (eye.z - eye.w * corner.z);
    const area = normal.length();
    if (towards > 1e-6 * area) areas.set(faceId, -1);
    else if (areas.get(faceId) !== -1) areas.set(faceId, (areas.get(faceId) ?? 0) + area);
  });
  return [...areas].filter(([, area]) => area > 0).sort((left, right) => right[1] - left[1]).map(([faceId]) => faceId);
}
