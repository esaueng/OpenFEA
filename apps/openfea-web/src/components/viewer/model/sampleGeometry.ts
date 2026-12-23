import * as THREE from "three";
import { BEAM_PAYLOAD, BLOCK_SAMPLE_BOXES, blockFaceIdAt, type BlockSampleId, PAYLOAD_FACE_ID } from "../../../blockSampleGeometry";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";

const BEAM_PAYLOAD_HEIGHT = 0.42;
export const BEAM_PAYLOAD_OBJECT_ID = "payload-display-plate";
export const BEAM_PAYLOAD_LABEL = "end payload mass";
export const BEAM_PAYLOAD_CENTER = BEAM_PAYLOAD.center;
export const BEAM_UNDER_PAYLOAD: [number, number, number] = [BEAM_PAYLOAD.center[0], BEAM_PAYLOAD.center[1] - BEAM_PAYLOAD_HEIGHT / 2, BEAM_PAYLOAD.center[2]];
export const BEAM_PAYLOAD_VOLUME_M3 = BEAM_PAYLOAD.volumeM3;
const BRACKET_HOLE_SEGMENTS = 64;
type Point2 = [number, number];

/** The sample face each triangle of a sample's geometry belongs to. */
export function sampleFaceIds(geometry: THREE.BufferGeometry): readonly string[] {
  return (geometry.userData.faceIds as string[] | undefined) ?? [];
}

/** The part of a sample's surface that is one of its faces; null when the geometry does not have it. */
export function sampleFaceGeometry(geometry: THREE.BufferGeometry, faceId: string): THREE.BufferGeometry | null {
  const source = geometry.getAttribute("position");
  const corners = sampleFaceIds(geometry).flatMap((id, triangle) => id === faceId ? [0, 1, 2].map((corner) => triangle * 3 + corner) : []);
  if (!corners.length) return null;
  const positions = corners.flatMap((corner) => {
    const vertex = geometry.index ? geometry.index.getX(corner) : corner;
    return [source.getX(vertex), source.getY(vertex), source.getZ(vertex)];
  });
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
}

/**
 * The closed boundary of the solved bracket, face by face: a flat L-shaped plate with a rib in
 * the corner, two vertical holes through the base and one across the upright. Neighbouring
 * faces share their edge points, so the surface has no gaps and no hidden inner walls. Each
 * triangle belongs to one selectable face, `sampleFaceIds`.
 */
export function createBracketGeometry(): THREE.BufferGeometry {
  const { outerX, innerX, endX, bottomY, baseTopY, topY, halfWidth, ribEndX, ribTopY, ribHalfWidth, baseHoles, uprightHoles } = BRACKET_DISPLAY;
  const positions: number[] = [];
  const normals: number[] = [];
  const faceIds: string[] = [];

  const flat = (faceId: string, normal: [number, number, number], outline: Point2[], place: (point: Point2) => [number, number, number], holes: Point2[][] = [], triangulation?: number[][]) => {
    const points = [...outline, ...holes.flat()].map(place);
    const asVectors = (ring: Point2[]) => ring.map(([u, v]) => new THREE.Vector2(u, v));
    for (const triangle of triangulation ?? THREE.ShapeUtils.triangulateShape(asVectors(outline), holes.map(asVectors))) {
      faceIds.push(faceId);
      pushTriangle(positions, triangle.map((index) => points[index]!), normal);
      for (let corner = 0; corner < 3; corner += 1) normals.push(...normal);
    }
  };
  const circle = (u: number, v: number, radius: number): Point2[] => Array.from({ length: BRACKET_HOLE_SEGMENTS }, (_value, index) => {
    const angle = (index / BRACKET_HOLE_SEGMENTS) * Math.PI * 2;
    return [u + radius * Math.cos(angle), v + radius * Math.sin(angle)];
  });
  const bore = (faceId: string, centre: Point2, ring: Point2[], from: number, to: number, place: (point: Point2, depth: number) => [number, number, number]) => {
    ring.forEach((start, index) => {
      const end = ring[(index + 1) % ring.length]!;
      const inward = (point: Point2) => {
        const origin = new THREE.Vector3(...place(centre, 0));
        return origin.sub(new THREE.Vector3(...place(point, 0))).normalize().toArray();
      };
      const [startNormal, endNormal] = [inward(start), inward(end)];
      const facing = inward([(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]);
      const corners = [
        { at: place(start, from), normal: startNormal }, { at: place(end, from), normal: endNormal },
        { at: place(end, to), normal: endNormal }, { at: place(start, to), normal: startNormal }
      ];
      for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]] as const) {
        faceIds.push(faceId);
        const triangle = [corners[a]!, corners[b]!, corners[c]!];
        const flipped = pushTriangle(positions, triangle.map((corner) => corner.at), facing);
        for (const corner of flipped ? [triangle[0]!, triangle[2]!, triangle[1]!] : triangle) normals.push(...corner.normal);
      }
    });
  };

  const baseRings = baseHoles.map((hole) => circle(hole.x, hole.z, hole.radius));
  const uprightRings = uprightHoles.map((hole) => circle(hole.x, hole.y, hole.radius));
  const baseSide: Point2[] = [[outerX, bottomY], [endX, bottomY], [endX, baseTopY], [innerX, baseTopY], [outerX, baseTopY]];
  const uprightSide: Point2[] = [[outerX, baseTopY], [innerX, baseTopY], [innerX, topY], [outerX, topY]];
  for (const [side, name] of [[1, "front"], [-1, "back"]] as const) {
    const place = ([x, y]: Point2): [number, number, number] => [x, y, side * halfWidth];
    // A fan keeps the point where the upright starts, which a triangulation drops from a straight edge.
    flat(`face-base-${name}`, [0, 0, side], baseSide, place, [], [[0, 1, 2], [0, 2, 3], [0, 3, 4]]);
    flat(`face-upright-${name}`, [0, 0, side], uprightSide, place, uprightRings);
  }
  flat("face-base-left", [0, -1, 0], [[outerX, -halfWidth], [endX, -halfWidth], [endX, halfWidth], [outerX, halfWidth]], ([x, z]) => [x, bottomY, z], baseRings);
  flat("face-load-top", [0, 1, 0], [[outerX, -halfWidth], [innerX, -halfWidth], [innerX, halfWidth], [outerX, halfWidth]], ([x, z]) => [x, topY, z]);
  flat("face-upright-left", [-1, 0, 0], [[baseTopY, -halfWidth], [topY, -halfWidth], [topY, halfWidth], [baseTopY, halfWidth]], ([y, z]) => [outerX, y, z]);
  flat("face-base-heel", [-1, 0, 0], [[bottomY, -halfWidth], [baseTopY, -halfWidth], [baseTopY, halfWidth], [bottomY, halfWidth]], ([y, z]) => [outerX, y, z]);
  flat("face-base-end", [1, 0, 0], [[bottomY, -halfWidth], [baseTopY, -halfWidth], [baseTopY, halfWidth], [bottomY, halfWidth]], ([y, z]) => [endX, y, z]);
  // The base top and the upright's inner side are notched where the rib grows out of them.
  const notched = (corner: number, far: number, ribFar: number): Point2[] => [
    [corner, -halfWidth], [far, -halfWidth], [far, halfWidth], [corner, halfWidth],
    [corner, ribHalfWidth], [ribFar, ribHalfWidth], [ribFar, -ribHalfWidth], [corner, -ribHalfWidth]
  ];
  flat("face-base-bottom", [0, 1, 0], notched(innerX, endX, ribEndX), ([x, z]) => [x, baseTopY, z], baseRings);
  flat("face-upright-right", [1, 0, 0], notched(baseTopY, topY, ribTopY), ([y, z]) => [innerX, y, z]);
  for (const [side, name] of [[1, "front"], [-1, "back"]] as const) {
    flat(`face-web-${name}`, [0, 0, side], [[innerX, baseTopY], [ribEndX, baseTopY], [innerX, ribTopY]], ([x, y]) => [x, y, side * ribHalfWidth]);
  }
  const slope = new THREE.Vector3(ribTopY - baseTopY, ribEndX - innerX, 0).normalize().toArray();
  flat("face-rib-side", slope, [[0, -ribHalfWidth], [1, -ribHalfWidth], [1, ribHalfWidth], [0, ribHalfWidth]], ([t, z]) => (
    t === 0 ? [ribEndX, baseTopY, z] : [innerX, ribTopY, z]
  ));
  baseHoles.forEach((hole, index) => bore(`face-base-hole-${index + 1}`, [hole.x, hole.z], baseRings[index]!, bottomY, baseTopY, ([x, z], y) => [x, y, z]));
  uprightHoles.forEach((hole, index) => bore("face-upright-hole", [hole.x, hole.y], uprightRings[index]!, -halfWidth, halfWidth, ([x, y], z) => [x, y, z]));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.userData.faceIds = faceIds;
  return geometry;
}

/** Appends a triangle wound to face along `facing`; says whether it had to be turned over. */
function pushTriangle(positions: number[], corners: Array<[number, number, number]>, facing: readonly [number, number, number]): boolean {
  const [a, b, c] = corners.map((corner) => new THREE.Vector3(...corner)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  const flipped = b.clone().sub(a).cross(c.clone().sub(a)).dot(new THREE.Vector3(...facing)) < 0;
  for (const vertex of flipped ? [a, c, b] : [a, b, c]) positions.push(vertex.x, vertex.y, vertex.z);
  return flipped;
}

export function createBlockGeometry(sample: BlockSampleId): THREE.BufferGeometry {
  const { size, centerY } = BLOCK_SAMPLE_BOXES[sample];
  const geometry = new THREE.BoxGeometry(...size).translate(0, centerY, 0);
  const position = geometry.getAttribute("position");
  const index = geometry.index!;
  geometry.userData.faceIds = Array.from({ length: index.count / 3 }, (_value, triangle) => {
    const middle = new THREE.Vector3();
    for (let corner = 0; corner < 3; corner += 1) middle.add(new THREE.Vector3().fromBufferAttribute(position, index.getX(triangle * 3 + corner)));
    return blockFaceIdAt(sample, middle.divideScalar(3));
  });
  return geometry;
}

export function createBeamPayloadGeometry() {
  const geometry = new THREE.BoxGeometry(BEAM_PAYLOAD.length, BEAM_PAYLOAD_HEIGHT, 0.5, 8, 6, 8);
  geometry.translate(...BEAM_PAYLOAD_CENTER);
  geometry.computeVertexNormals();
  geometry.userData.faceIds = new Array<string>(geometry.index!.count / 3).fill(PAYLOAD_FACE_ID);
  return geometry;
}
