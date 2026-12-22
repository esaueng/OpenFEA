import * as THREE from "three";
import { BEAM_PAYLOAD } from "../../../blockSampleGeometry";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";

export const BEAM_DEPTH = 0.36;
export const BEAM_HEIGHT = 0.28;
const BEAM_CENTER_Y = BEAM_HEIGHT / 2;
/** The solved cantilever, 180 x 24 x 24 mm, drawn 3.8 units long. */
export const CANTILEVER_SIZE = [3.8, (3.8 * 24) / 180, (3.8 * 24) / 180] as const;
export const CANTILEVER_CENTER_Y = 0.18;
const BEAM_PAYLOAD_HEIGHT = 0.42;
export const BEAM_PAYLOAD_OBJECT_ID = "payload-display-plate";
export const BEAM_PAYLOAD_LABEL = "end payload mass";
export const BEAM_PAYLOAD_CENTER = BEAM_PAYLOAD.center;
export const BEAM_PAYLOAD_VOLUME_M3 = BEAM_PAYLOAD.volumeM3;
const BRACKET_HOLE_SEGMENTS = 64;
type Point2 = [number, number];

/**
 * The closed boundary of the solved bracket, face by face: a flat L-shaped plate with a rib in
 * the corner, two vertical holes through the base and one across the upright. Neighbouring
 * faces share their edge points, so the surface has no gaps and no hidden inner walls.
 */
export function createBracketGeometry(): THREE.BufferGeometry {
  const { outerX, innerX, endX, bottomY, baseTopY, topY, halfWidth, ribEndX, ribTopY, ribHalfWidth, baseHoles, uprightHoles } = BRACKET_DISPLAY;
  const positions: number[] = [];
  const normals: number[] = [];

  const flat = (normal: [number, number, number], outline: Point2[], place: (point: Point2) => [number, number, number], holes: Point2[][] = []) => {
    const points = [...outline, ...holes.flat()].map(place);
    const asVectors = (ring: Point2[]) => ring.map(([u, v]) => new THREE.Vector2(u, v));
    for (const triangle of THREE.ShapeUtils.triangulateShape(asVectors(outline), holes.map(asVectors))) {
      pushTriangle(positions, triangle.map((index) => points[index]!), normal);
      for (let corner = 0; corner < 3; corner += 1) normals.push(...normal);
    }
  };
  const circle = (u: number, v: number, radius: number): Point2[] => Array.from({ length: BRACKET_HOLE_SEGMENTS }, (_value, index) => {
    const angle = (index / BRACKET_HOLE_SEGMENTS) * Math.PI * 2;
    return [u + radius * Math.cos(angle), v + radius * Math.sin(angle)];
  });
  const bore = (centre: Point2, ring: Point2[], from: number, to: number, place: (point: Point2, depth: number) => [number, number, number]) => {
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
        const triangle = [corners[a]!, corners[b]!, corners[c]!];
        const flipped = pushTriangle(positions, triangle.map((corner) => corner.at), facing);
        for (const corner of flipped ? [triangle[0]!, triangle[2]!, triangle[1]!] : triangle) normals.push(...corner.normal);
      }
    });
  };

  const baseRings = baseHoles.map((hole) => circle(hole.x, hole.z, hole.radius));
  const uprightRings = uprightHoles.map((hole) => circle(hole.x, hole.y, hole.radius));
  const profile: Point2[] = [[outerX, bottomY], [endX, bottomY], [endX, baseTopY], [innerX, baseTopY], [innerX, topY], [outerX, topY]];
  for (const side of [1, -1]) flat([0, 0, side], profile, ([x, y]) => [x, y, side * halfWidth], uprightRings);
  flat([0, -1, 0], [[outerX, -halfWidth], [endX, -halfWidth], [endX, halfWidth], [outerX, halfWidth]], ([x, z]) => [x, bottomY, z], baseRings);
  flat([0, 1, 0], [[outerX, -halfWidth], [innerX, -halfWidth], [innerX, halfWidth], [outerX, halfWidth]], ([x, z]) => [x, topY, z]);
  flat([-1, 0, 0], [[bottomY, -halfWidth], [topY, -halfWidth], [topY, halfWidth], [bottomY, halfWidth]], ([y, z]) => [outerX, y, z]);
  flat([1, 0, 0], [[bottomY, -halfWidth], [baseTopY, -halfWidth], [baseTopY, halfWidth], [bottomY, halfWidth]], ([y, z]) => [endX, y, z]);
  // The base top and the upright's inner side are notched where the rib grows out of them.
  const notched = (corner: number, far: number, ribFar: number): Point2[] => [
    [corner, -halfWidth], [far, -halfWidth], [far, halfWidth], [corner, halfWidth],
    [corner, ribHalfWidth], [ribFar, ribHalfWidth], [ribFar, -ribHalfWidth], [corner, -ribHalfWidth]
  ];
  flat([0, 1, 0], notched(innerX, endX, ribEndX), ([x, z]) => [x, baseTopY, z], baseRings);
  flat([1, 0, 0], notched(baseTopY, topY, ribTopY), ([y, z]) => [innerX, y, z]);
  for (const side of [1, -1]) {
    flat([0, 0, side], [[innerX, baseTopY], [ribEndX, baseTopY], [innerX, ribTopY]], ([x, y]) => [x, y, side * ribHalfWidth]);
  }
  const slope = new THREE.Vector3(ribTopY - baseTopY, ribEndX - innerX, 0).normalize().toArray();
  flat(slope, [[0, -ribHalfWidth], [1, -ribHalfWidth], [1, ribHalfWidth], [0, ribHalfWidth]], ([t, z]) => (
    t === 0 ? [ribEndX, baseTopY, z] : [innerX, ribTopY, z]
  ));
  baseHoles.forEach((hole, index) => bore([hole.x, hole.z], baseRings[index]!, bottomY, baseTopY, ([x, z], y) => [x, y, z]));
  uprightHoles.forEach((hole, index) => bore([hole.x, hole.y], uprightRings[index]!, -halfWidth, halfWidth, ([x, y], z) => [x, y, z]));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return geometry;
}

/** Appends a triangle wound to face along `facing`; says whether it had to be turned over. */
function pushTriangle(positions: number[], corners: Array<[number, number, number]>, facing: readonly [number, number, number]): boolean {
  const [a, b, c] = corners.map((corner) => new THREE.Vector3(...corner)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  const flipped = b.clone().sub(a).cross(c.clone().sub(a)).dot(new THREE.Vector3(...facing)) < 0;
  for (const vertex of flipped ? [a, c, b] : [a, b, c]) positions.push(vertex.x, vertex.y, vertex.z);
  return flipped;
}

export function createBeamGeometry() {
  const geometry = new THREE.BoxGeometry(3.8, BEAM_HEIGHT, BEAM_DEPTH, 64, 6, 8);
  geometry.translate(0, BEAM_CENTER_Y, 0);
  geometry.computeVertexNormals();
  return geometry;
}

export function createBeamPayloadGeometry() {
  const geometry = new THREE.BoxGeometry(BEAM_PAYLOAD.length, BEAM_PAYLOAD_HEIGHT, 0.5, 8, 6, 8);
  geometry.translate(...BEAM_PAYLOAD_CENTER);
  geometry.computeVertexNormals();
  return geometry;
}
