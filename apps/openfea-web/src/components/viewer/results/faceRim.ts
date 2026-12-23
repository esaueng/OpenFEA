import type { DisplayFace } from "@openfea/schema";
import * as THREE from "three";
import { pointOnAxis } from "../../../bearingFaces";
import { faceNormalIsUsable } from "../../../loadPreview";
import type { SolverSurfaceMesh } from "../../../projectFile";

/** One side of a triangle on the rim of a face, and the way that leads out of the part there. */
export interface RimEdge { from: number; to: number; out: THREE.Vector3 }

/** Neighbouring triangles of one curved face turn less than this, as in `surfaceTopology`. */
const SMOOTH_COSINE = Math.cos(35 * Math.PI / 180);

/**
 * The rim of a face of the part on the solved surface, as runs of joined edges between surface
 * nodes. The surface does not say which face a triangle came from, so the face is found by its
 * shape: from the nearest triangle that fits its plane or cylinder outwards. A face the surface
 * does not hold has no rim.
 */
export function faceRim({ nodes, triangles }: Pick<SolverSurfaceMesh, "nodes" | "triangles">, face: DisplayFace, displayToSurface: THREE.Matrix4): RimEdge[][] {
  const points = nodes.map((node) => new THREE.Vector3(...node));
  const size = new THREE.Box3().setFromPoints(points).getSize(new THREE.Vector3()).length();
  const center = new THREE.Vector3(...face.center).applyMatrix4(displayToSurface);
  const fits = triangleTest(face, displayToSurface, center, size * 0.01);
  const shape = new THREE.Triangle();
  const facets = triangles.flatMap((triangle) => {
    shape.set(points[triangle[0]]!, points[triangle[1]]!, points[triangle[2]]!);
    const middle = shape.getMidpoint(new THREE.Vector3());
    const out = shape.getNormal(new THREE.Vector3());
    return fits(middle, out) ? [{ triangle, out, distance: middle.distanceToSquared(center) }] : [];
  });
  if (!facets.length) return [];

  const sideKey = (a: number, b: number) => Math.min(a, b) * nodes.length + Math.max(a, b);
  const sidesOf = ([a, b, c]: readonly [number, number, number]) => [[a, b], [b, c], [c, a]] as const;
  const bySide = new Map<number, typeof facets>();
  for (const facet of facets) for (const [a, b] of sidesOf(facet.triangle)) {
    const key = sideKey(a, b);
    const known = bySide.get(key);
    if (known) known.push(facet);
    else bySide.set(key, [facet]);
  }
  const nearest = facets.reduce((best, facet) => (facet.distance < best.distance ? facet : best));
  const found = new Set([nearest]);
  const rim: RimEdge[] = [];
  // A Set runs over what is added on the way.
  for (const facet of found) for (const [from, to] of sidesOf(facet.triangle)) {
    const neighbour = bySide.get(sideKey(from, to))!.find((other) => other !== facet && other.out.dot(facet.out) > SMOOTH_COSINE);
    if (neighbour) found.add(neighbour);
    else rim.push({ from, to, out: facet.out });
  }
  return joined(rim);
}

function triangleTest(face: DisplayFace, displayToSurface: THREE.Matrix4, center: THREE.Vector3, tolerance: number): (middle: THREE.Vector3, out: THREE.Vector3) => boolean {
  const mean = new THREE.Vector3(...face.normal);
  const normal = mean.clone().transformDirection(displayToSurface);
  const axisPoint = face.surfaceAxis && face.surfaceRadius ? pointOnAxis(face, face.surfaceAxis) : null;
  if (axisPoint && face.surfaceAxis && face.surfaceRadius) {
    const scale = displayToSurface.getMaxScaleOnAxis();
    const axis = new THREE.Vector3(...face.surfaceAxis).transformDirection(displayToSurface);
    const origin = new THREE.Vector3(...axisPoint).applyMatrix4(displayToSurface);
    const radius = face.surfaceRadius * scale;
    const halfLength = (face.surfaceLength ?? Infinity) * scale / 2 + tolerance;
    const arcCosine = Math.cos(arcHalfAngle(mean.length())) - 0.1;
    const across = new THREE.Vector3();
    return (middle, out) => {
      const along = across.copy(middle).sub(origin).dot(axis);
      const distance = across.addScaledVector(axis, -along).length();
      return Math.abs(along) <= halfLength && distance > radius * 0.85 && distance < radius * 1.05 && Math.abs(out.dot(axis)) < 0.2 && out.dot(normal) >= arcCosine;
    };
  }
  if (face.surfaceType === "curved" || face.surfaceType === "cylindrical" || !faceNormalIsUsable(face)) return () => true;
  return (middle, out) => out.dot(normal) > 0.98 && Math.abs(middle.sub(center).dot(normal)) < tolerance;
}

/** How far round a cylinder a face goes to each side: its mean normal is sin(angle) / angle long. */
function arcHalfAngle(meanNormalLength: number): number {
  let [low, high] = [0, Math.PI];
  for (let step = 0; step < 24; step += 1) {
    const angle = (low + high) / 2;
    if (Math.sin(angle) / angle > meanNormalLength) low = angle;
    else high = angle;
  }
  return low;
}

/** Triangles run round their face the same way, so the end of one edge is the start of the next. */
function joined(edges: readonly RimEdge[]): RimEdge[][] {
  const next = new Map(edges.map((edge) => [edge.from, edge]));
  const left = new Set(edges);
  const runs: RimEdge[][] = [];
  for (const first of edges) {
    const run: RimEdge[] = [];
    for (let edge: RimEdge | undefined = first; edge && left.delete(edge); edge = next.get(edge.to)) run.push(edge);
    if (run.length) runs.push(run);
  }
  return runs;
}
