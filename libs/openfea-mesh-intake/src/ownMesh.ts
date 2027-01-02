// Hands a mesh of our own mesher to the intake. One place for the app, the
// engine package and the accuracy checks, so that all solve the same model.
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import type { CoreVolumeMeshArtifact } from "./types";

export type OwnMeshInput = {
  /** A number for each node, which the elements name it by. */
  nodeTags: ArrayLike<number>;
  /** Three per node, in millimetres. */
  coordinates: ArrayLike<number>;
  /** Four for elements with straight edges, ten for curved ones, in the node order of `@openfea/core`. */
  nodesPerElement: 4 | 10;
  /** The elements of each body. The name says which body they are, where that matters. */
  bodies: ReadonlyArray<{ name?: string; elements: Uint32Array }>;
  /** The boundary triangles on each face, with three nodes each or six. One can be on several faces where bodies were joined. */
  faces: ReadonlyArray<{ number: number; id: string; triangles: ArrayLike<number> }>;
  diagnostics?: string[];
};

/** The name of the surface set of a face. */
export const surfaceSetOf = (face: number) => `surface_${face + 1}`;

/**
 * The mesh as the app keeps it, with a surface set per face. A triangle that is
 * not the outside of an element is passed over, so the caller has to compare
 * `surfaceFacets.length` with what it gave. The quality gate comes after that.
 */
export function intakeOwnMesh({ nodeTags, coordinates, nodesPerElement, bodies, faces, diagnostics }: OwnMeshInput): CoreVolumeMeshArtifact {
  const isLinear = nodesPerElement === 4;
  return parseGmshMeshToCoreVolumeMesh({
    nodeTags,
    coordinates,
    physicalNames: [
      ...bodies.flatMap(({ name }, body) => name ? [{ dimension: 3 as const, tag: body + 1, name }] : []),
      ...faces.map(({ number }) => ({ dimension: 2 as const, tag: number + 1, name: surfaceSetOf(number) }))
    ],
    blocks: [
      ...bodies.map(({ name, elements }, body) => ({ typeCode: isLinear ? 4 : 11, ...(name ? { physicalTag: body + 1 } : {}), nodes: isLinear ? elements : inGmshOrder(elements) })),
      ...faces.map(({ number, triangles }) => ({ typeCode: isLinear ? 2 : 9, physicalTag: number + 1, nodes: triangles }))
    ]
  }, {
    units: "mm",
    source: "openfea",
    ...(diagnostics ? { diagnostics } : {}),
    sourceSelectionRefs: Object.fromEntries(faces.map(({ number, id }) => [surfaceSetOf(number), { sourceFaceId: id }]))
  });
}

/** The intake reads the node order of Gmsh, where the last two middle nodes are the other way round. */
function inGmshOrder(tets: Uint32Array): Uint32Array {
  const turned = tets.slice();
  for (let start = 0; start < tets.length; start += 10) {
    turned[start + 8] = tets[start + 9]!;
    turned[start + 9] = tets[start + 8]!;
  }
  return turned;
}
