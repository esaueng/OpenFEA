// Meshes a STEP part of one body with our own mesher (docs/architecture/mesher.md)
// and hands the mesh to the intake that Gmsh's meshes go through, with the same
// quality gate. Throws when it can not, or can not tell which face is which;
// wasmMeshing.ts then asks for a mesh by Gmsh.
import { CadRefusal, type CadReader, type SolidMesh } from "@openfea/cad";
import { displayMeshOf, stepReaderDifference, type DisplayMesh } from "@openfea/cad/agreement";
import type { CoreVolumeMeshArtifact, FacetAttributionReport, StepAttributionTessellation } from "@openfea/mesh-intake";
import { stepDisplayTessellationParameters } from "../stepDisplayTessellation";
import type { MeshWorkerPayloads, MeshWorkerPhase } from "./meshProtocol";

type Intake = typeof import("@openfea/mesh-intake");
type Payload = MeshWorkerPayloads["meshStepFile"];

export type OwnMesh = { artifact: CoreVolumeMeshArtifact; mesh: SolidMesh; attribution: FacetAttributionReport };

export function meshWithOwnMesher(intake: Intake, reader: CadReader, payload: Payload, onPhase: (phase: MeshWorkerPhase) => void): OwnMesh {
  const { ownMesher, elementOrder = 2 } = payload;
  if (!ownMesher) throw new CadRefusal("unsupported", "the faces of the part are not known");
  const content = new Uint8Array(payload.stepContent);

  onPhase("import");
  const { by, facesOf } = facesByName(intake, reader, content, payload);

  onPhase("mesh");
  const mesh = reader.meshStep(content, {
    size: ownMesher.sizeMm,
    minSize: ownMesher.minSizeMm,
    ...(payload.curvatureSegments ? { elementsPerCircle: payload.curvatureSegments } : {}),
    maxNodes: elementOrder === 1 ? NODES_PER_CORNER * ownMesher.maxNodes : ownMesher.maxNodes
  });

  onPhase("parse");
  const faceIds = facesOf(mesh);
  const artifact = intakeOf(intake, mesh, {
    elementOrder,
    faceIds,
    // Without materials of its own the body has no name.
    body: payload.bodyIdentities?.[0]?.name,
    diagnostics: [`openfea mesher meshStepFile (faces by ${by})`]
  });
  intake.enforceWasmMeshQualityGate(artifact, elementOrder === 1 ? lowestSicnOfCorners(mesh) : mesh.minSicn);
  return { artifact, mesh, attribution: attributionOf(artifact) };
}

/** How the faces of the mesh get the names that the project has for them. */
function facesByName(intake: Intake, reader: CadReader, content: Uint8Array, { ownMesher, attribution: part }: Payload): { by: "number" | "place"; facesOf: (mesh: SolidMesh) => readonly string[] } {
  const known = ownMesher?.faceIds;
  if (known) return { by: "number", facesOf: () => known };
  if (!part) throw new CadRefusal("unsupported", "the faces of the part are not known");
  const { linearDeflection, angularDeflection } = stepDisplayTessellationParameters("detailed");
  const read = reader.readStep(content, { chordRatio: linearDeflection!, angle: angularDeflection! }).map(displayMeshOf);
  const shown = displayMeshOfPart(part);
  return stepReaderDifference([shown], read) === null
    ? { by: "number", facesOf: () => part.faceIds }
    : { by: "place", facesOf: (mesh) => faceIdsByPlace(intake, mesh, part, shown, read) };
}

/**
 * The mesher counts ten nodes per element, of which linear elements keep the
 * corners. A closed surface has three edges per corner, and the inside more, so
 * with four nodes per corner allowed the corners alone always fit.
 */
const NODES_PER_CORNER = 4;

type IntakeOptions = { elementOrder: 1 | 2; faceIds?: readonly string[]; body?: string; diagnostics?: string[] };

/** The mesh as the app keeps it, with a surface set per face. Without `faceIds` the faces have no names. */
function intakeOf(intake: Intake, mesh: SolidMesh, { elementOrder, faceIds, body, diagnostics }: IntakeOptions): CoreVolumeMeshArtifact {
  const numbers = [...new Set(mesh.faces)].sort((left, right) => left - right);
  // Face numbers follow each other from zero, so one that is missing has no triangles.
  if (faceIds && (numbers.length !== faceIds.length || numbers.at(-1) !== faceIds.length - 1)) {
    throw new CadRefusal("unmeshed", `the mesh covers ${numbers.length} of the ${faceIds.length} faces`);
  }
  const trianglesByFace = new Map(numbers.map((face) => [face, [] as number[]]));
  mesh.faces.forEach((face, triangle) => trianglesByFace.get(face)!.push(triangle));
  const isLinear = elementOrder === 1;
  const nodeTags = isLinear ? cornersOf(mesh) : Uint32Array.from({ length: mesh.coordinates.length / 3 }, (_, node) => node);
  const artifact = intake.parseGmshMeshToCoreVolumeMesh({
    nodeTags,
    coordinates: isLinear ? Float64Array.from({ length: 3 * nodeTags.length }, (_, at) => mesh.coordinates[3 * nodeTags[Math.floor(at / 3)]! + at % 3]!) : mesh.coordinates,
    physicalNames: [
      ...(body ? [{ dimension: 3 as const, tag: 1, name: body }] : []),
      ...numbers.map((face) => ({ dimension: 2 as const, tag: face + 1, name: surfaceSetOf(face) }))
    ],
    blocks: [
      { typeCode: isLinear ? 4 : 11, ...(body ? { physicalTag: 1 } : {}), nodes: isLinear ? firstOfEach(mesh.tets, 10, 4) : inGmshOrder(mesh.tets) },
      ...[...trianglesByFace].map(([face, triangles]) => ({
        typeCode: isLinear ? 2 : 9,
        physicalTag: face + 1,
        nodes: triangles.flatMap((triangle) => Array.from(mesh.triangles.subarray(6 * triangle, 6 * triangle + (isLinear ? 3 : 6))))
      }))
    ]
  }, {
    units: "mm",
    source: "openfea",
    ...(diagnostics ? { diagnostics } : {}),
    ...(faceIds ? { sourceSelectionRefs: Object.fromEntries(numbers.map((face) => [surfaceSetOf(face), { sourceFaceId: faceIds[face]! }])) } : {})
  });
  // The intake passes over a triangle that is not the outside of an element.
  if (artifact.surfaceFacets.length !== mesh.faces.length) throw new CadRefusal("unmeshed", "some triangles of the surface belong to no element");
  return artifact;
}

const surfaceSetOf = (face: number) => `surface_${face + 1}`;

/** The nodes that linear elements keep. The intake counts what it gets, and stops at 500,000. */
function cornersOf({ coordinates, tets }: SolidMesh): Uint32Array {
  const isCorner = new Uint8Array(coordinates.length / 3);
  for (const node of firstOfEach(tets, 10, 4)) isCorner[node] = 1;
  return Uint32Array.from(isCorner.keys()).filter((node) => isCorner[node]);
}

function firstOfEach(values: Uint32Array, stride: number, kept: number): Uint32Array {
  const out = new Uint32Array(values.length / stride * kept);
  for (let from = 0, to = 0; from < values.length; from += stride, to += kept) out.set(values.subarray(from, from + kept), to);
  return out;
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

/** The faces that the project counts, as triangles in the form the comparison of the STEP readers takes. */
function displayMeshOfPart({ positions, indices, triangleFaceIndex, faceIds }: StepAttributionTessellation): DisplayMesh {
  const ranges = faceIds.map(() => ({ first: 0, last: -1, color: null }));
  triangleFaceIndex.forEach((face, triangle) => {
    const range = ranges[face]!;
    if (range.last < range.first) range.first = triangle;
    range.last = triangle;
  });
  return { attributes: { position: { array: positions } }, index: { array: indices }, brep_faces: ranges };
}

/**
 * The project's name for each face of the mesh where the two count the faces
 * in another order. Each face takes the name of the one it lies on, as for a mesh
 * by Gmsh. `read` has the faces as the mesher counts them. They are put in the
 * order of the project and compared again, and the mesh is refused if one differs.
 */
function faceIdsByPlace(intake: Intake, mesh: SolidMesh, part: StepAttributionTessellation, shown: DisplayMesh, read: DisplayMesh[]): string[] {
  const { sets } = intake.attributeFacetsToStepFaces(intakeOf(intake, mesh, { elementOrder: 2 }), part);
  const found = new Map(sets.map(({ surfaceSet, faceId }) => [surfaceSet, faceId]));
  const faceIds = Array.from({ length: sets.length }, (_, face) => found.get(surfaceSetOf(face)) ?? null);
  const numberOf = new Map(faceIds.map((faceId, face) => [faceId, face]));
  const order = part.faceIds.map((faceId) => numberOf.get(faceId));
  if (faceIds.length !== part.faceIds.length || order.includes(undefined)) {
    throw new CadRefusal("unsupported", "its faces could not be told apart");
  }
  const inOrder = read.map((body) => ({ ...body, brep_faces: order.flatMap((face) => body.brep_faces?.[face!] ?? []) }));
  const difference = stepReaderDifference([shown], inOrder);
  if (difference) throw new CadRefusal("unsupported", `its faces could not be told apart (${difference})`);
  return faceIds as string[];
}

/**
 * The lowest SICN of the elements with straight edges, 1 for a regular
 * tetrahedron: `3 det S / (|S| |adj S|)` in Frobenius norms, with S the edges as
 * multiples of those of a regular one (Freitag and Knupp, 2002).
 */
function lowestSicnOfCorners({ coordinates, tets }: SolidMesh): number {
  let lowest = Infinity;
  const [r3, r6] = [1 / Math.sqrt(3), 1 / Math.sqrt(6)];
  const edge = (from: number, to: number, axis: number) => coordinates[3 * tets[to]! + axis]! - coordinates[3 * tets[from]! + axis]!;
  const [s1, s2, s3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]] as [number[], number[], number[]];
  const cross = (left: number[], right: number[]) => [
    left[1]! * right[2]! - left[2]! * right[1]!, left[2]! * right[0]! - left[0]! * right[2]!, left[0]! * right[1]! - left[1]! * right[0]!
  ] as [number, number, number];
  const square = (vector: number[]) => vector[0]! ** 2 + vector[1]! ** 2 + vector[2]! ** 2;
  for (let start = 0; start < tets.length; start += 10) {
    for (let axis = 0; axis < 3; axis += 1) {
      const [e1, e2, e3] = [edge(start, start + 1, axis), edge(start, start + 2, axis), edge(start, start + 3, axis)];
      s1[axis] = e1;
      s2[axis] = (2 * e2 - e1) * r3;
      s3[axis] = (3 * e3 - e1 - e2) * r6;
    }
    const c12 = cross(s1, s2);
    const determinant = c12[0] * s3[0]! + c12[1] * s3[1]! + c12[2] * s3[2]!;
    const norms = (square(s1) + square(s2) + square(s3)) * (square(c12) + square(cross(s2, s3)) + square(cross(s3, s1)));
    lowest = Math.min(lowest, norms > 0 ? 3 * determinant / Math.sqrt(norms) : 0);
  }
  return lowest;
}

function attributionOf({ surfaceFacets, surfaceSets }: CoreVolumeMeshArtifact): FacetAttributionReport {
  return {
    sets: surfaceSets.map(({ name, facets }) => {
      const faceId = surfaceFacets[facets[0]!]!.sourceFaceId!;
      return { surfaceSet: name, facetCount: facets.length, sampleCount: 0, faceId, agreement: 1, votes: [] };
    }),
    attributedSetCount: surfaceSets.length,
    attributedFacetCount: surfaceFacets.length,
    totalSurfaceFacetCount: surfaceFacets.length
  };
}
