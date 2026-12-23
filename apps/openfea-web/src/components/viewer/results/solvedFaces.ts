import { buildStepAttributionTessellation, createFaceFinder, type StepAttributionTessellation } from "@openfea/mesh-intake/facetFaceAttribution";
import * as THREE from "three";
import type { SampleModelKind } from "../../../modelSelection";
import type { SolverSurfaceMesh } from "../../../projectFile";
import type { StepFaceRegistry } from "../../../stepFaces";
import { createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry, sampleFaceIds } from "../model/sampleGeometry";

/** The part as drawn, each triangle with its face, in display coordinates less the offset. */
export interface PartFaces { tessellation: StepAttributionTessellation; offset: readonly [number, number, number] }

/** Null while the faces of a STEP part are not read yet. */
export function partFaces(kind: SampleModelKind, registry: StepFaceRegistry | null): PartFaces | null {
  if (kind === "uploaded") {
    return registry && {
      tessellation: buildStepAttributionTessellation(registry.meshes.map(({ positions, indices, faceRanges }) => ({ positions, indices, brepFaces: faceRanges })), { unitScale: registry.normalization.scale }),
      offset: registry.normalization.offset
    };
  }
  if (kind === "blank") return null;
  const geometries = kind === "bracket" ? [createBracketGeometry()] : [createBlockGeometry(kind), ...(kind === "plate" ? [createBeamPayloadGeometry()] : [])];
  const meshes = geometries.map((geometry) => {
    const faceIds = sampleFaceIds(geometry);
    return {
      positions: geometry.getAttribute("position").array,
      indices: geometry.index?.array ?? faceIds.flatMap((_, triangle) => [3 * triangle, 3 * triangle + 1, 3 * triangle + 2]),
      brepFaces: faceIds.map((_, triangle) => ({ first: triangle, last: triangle }))
    };
  });
  return { tessellation: buildStepAttributionTessellation(meshes, { unitScale: 1, faceIds: geometries.flatMap(sampleFaceIds) }), offset: [0, 0, 0] };
}

/** The given faces of the part, in display coordinates. Null when it has none of them. */
export function faceTriangles({ tessellation: { positions, indices, triangleFaceIndex, faceIds, unitScale }, offset }: PartFaces, wanted: readonly string[]): THREE.BufferGeometry | null {
  const isWanted = faceIds.map((faceId) => wanted.includes(faceId));
  const corners: number[] = [];
  triangleFaceIndex.forEach((face, triangle) => {
    if (isWanted[face]) corners.push(...indices.subarray(3 * triangle, 3 * triangle + 3));
  });
  if (!corners.length) return null;
  const vertices = Float32Array.from({ length: 3 * corners.length }, (_, index) => positions[3 * corners[Math.floor(index / 3)]! + index % 3]! * unitScale + offset[index % 3]!);
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(vertices, 3));
}

/** A triangle of the solved surface and the way that leads out of the part there, in the coordinates of the surface. */
export interface Facet { triangle: readonly [number, number, number]; middle: THREE.Vector3; out: THREE.Vector3 }

/** One side of a triangle on the rim of a face. */
export interface RimEdge { from: number; to: number; out: THREE.Vector3 }

export interface SolvedFaces {
  /** The triangles of the solved surface that came from a face of the part. None for a face the surface does not hold. */
  facetsOf: (faceId: string) => readonly Facet[];
  /** The face a triangle of the solved surface came from. */
  faceOf: (triangle: number) => string | undefined;
  /** The given point of a face, or the nearest free one where the part covers it. In display coordinates. */
  freePoint: (faceId: string, point: readonly [number, number, number], room: number) => [number, number, number];
}

/** The surface does not say which face a triangle came from, so each is looked up on the part as drawn, as the mesher does. */
export function solvedFaces({ nodes, triangles }: Pick<SolverSurfaceMesh, "nodes" | "triangles">, { tessellation, offset }: PartFaces, displayToSurface: THREE.Matrix4): SolvedFaces {
  const faceAt = createFaceFinder(tessellation);
  const surfaceToDisplay = displayToSurface.clone().invert();
  const surfaceToPart = new THREE.Matrix4().makeTranslation(...offset).invert().multiply(surfaceToDisplay);
  const points = nodes.map((node) => new THREE.Vector3(...node));
  const shape = new THREE.Triangle();
  const shapeOf = ([a, b, c]: Facet["triangle"]) => shape.set(points[a]!, points[b]!, points[c]!);
  const facets = triangles.map((triangle): Facet => ({ triangle, middle: shapeOf(triangle).getMidpoint(new THREE.Vector3()), out: shape.getNormal(new THREE.Vector3()) }));
  const known = new Map<string, readonly Facet[]>();

  const point = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const onPart = ({ middle }: Facet) => point.copy(middle).applyMatrix4(surfaceToPart);
  const faceAtFacet = (facet: Facet) => faceAt({ point: onPart(facet).toArray(), normal: normal.copy(facet.out).transformDirection(surfaceToPart).toArray() });
  const facetsOf = (faceId: string) => {
    const found = known.get(faceId);
    if (found) return found;
    const bounds = faceBounds(tessellation, faceId);
    const facetsOfFace = facets.filter((facet) => bounds.containsPoint(onPart(facet)) && faceAtFacet(facet) === faceId);
    known.set(faceId, facetsOfFace);
    return facetsOfFace;
  };

  const freePoint: SolvedFaces["freePoint"] = (faceId, wanted, room) => {
    const point = new THREE.Vector3(...wanted).applyMatrix4(displayToSurface);
    const free = room * displayToSurface.getMaxScaleOnAxis();
    const ofFace = facetsOf(faceId);
    const nearest = new THREE.Vector3();
    if (!ofFace.length || ofFace.some(({ triangle }) => shapeOf(triangle).closestPointToPoint(point, nearest).distanceTo(point) < free / 2)) return [...wanted];
    const rim = faceRim(ofFace).flat().map(({ from }) => points[from]!);
    const byDistance = [...ofFace].sort((a, b) => a.middle.distanceTo(point) - b.middle.distanceTo(point));
    const { middle } = byDistance.find(({ middle }) => rim.every((corner) => corner.distanceTo(middle) > free)) ?? byDistance[0]!;
    return middle.clone().applyMatrix4(surfaceToDisplay).toArray();
  };
  return { facetsOf, faceOf: (triangle) => faceAtFacet(facets[triangle]!), freePoint };
}

function faceBounds({ positions, indices, triangleFaceIndex, faceIds, unitScale }: StepAttributionTessellation, faceId: string): THREE.Box3 {
  const [all, face] = [new THREE.Box3(), new THREE.Box3()];
  const corner = new THREE.Vector3();
  indices.forEach((vertex, index) => {
    corner.fromArray(positions, 3 * vertex).multiplyScalar(unitScale);
    all.expandByPoint(corner);
    if (faceIds[triangleFaceIndex[Math.floor(index / 3)]!] === faceId) face.expandByPoint(corner);
  });
  // The two surfaces are of different fineness.
  return face.isEmpty() ? face : face.expandByScalar(all.getSize(corner).length() * 0.01);
}

/** The rim of a face, as runs of joined edges between surface nodes. */
export function faceRim(facets: readonly Facet[]): RimEdge[][] {
  const rim = new Map<string, RimEdge>();
  for (const { triangle: [a, b, c], out } of facets) for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
    // Neighbours run along the side they share in opposite ways.
    if (!rim.delete(`${to},${from}`)) rim.set(`${from},${to}`, { from, to, out });
  }
  return joined([...rim.values()]);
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
