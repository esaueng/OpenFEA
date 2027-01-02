// Meshes the bodies of a STEP file with our own mesher (docs/architecture/mesher.md)
// and hands the mesh to the intake that Gmsh's meshes go through, with the same
// quality gate. Throws when it can not, or can not tell which face is which;
// wasmMeshing.ts then asks for a mesh by Gmsh.
import { CadRefusal, type BodySelection, type CadReader, type SolidMesh } from "@openfea/cad";
import { displayMeshOf, stepFacePlaces, type DisplayMesh, type FacePlaces } from "@openfea/cad/agreement";
import type { CoreVolumeMeshArtifact, FacetAttributionReport, LocalSizeTarget, LocalSizingReport, StepAttributionTessellation } from "@openfea/mesh-intake";
import { stepDisplayTessellationParameters } from "../stepDisplayTessellation";
import { bodyNames } from "../bodyNames";
import type { MeshWorkerPayloads, MeshWorkerPhase, MeshWorkerResults } from "./meshProtocol";

type Intake = typeof import("@openfea/mesh-intake");
type Payload = MeshWorkerPayloads["meshStepFile"];

export type OwnMesh = {
  artifact: CoreVolumeMeshArtifact;
  mesh: SolidMesh;
  attribution: FacetAttributionReport;
  localSizing?: LocalSizingReport;
  /** Set when bodies were made one piece without materials of their own, as the report of a union by Gmsh is. */
  multiBodyFusion?: MeshWorkerResults["meshStepFile"]["multiBodyFusion"];
} & Pick<MeshWorkerResults["meshStepFile"], "bodyLines" | "separatePieces" | "joinedBodies">;

export function meshWithOwnMesher(intake: Intake, reader: CadReader, payload: Payload, onPhase: (phase: MeshWorkerPhase) => void): OwnMesh {
  const { ownMesher, elementOrder = 2 } = payload;
  if (!ownMesher) throw new CadRefusal("unsupported", "the faces of the part are not known");
  const content = new Uint8Array(payload.stepContent);

  onPhase("import");
  const part = partOf(reader, content, payload);

  onPhase("mesh");
  const mesh = meshedBy(reader, part, content, {
    size: ownMesher.sizeMm,
    minSize: ownMesher.minSizeMm,
    ...(payload.curvatureSegments ? { elementsPerCircle: payload.curvatureSegments } : {}),
    maxNodes: elementOrder === 1 ? NODES_PER_CORNER * ownMesher.maxNodes : ownMesher.maxNodes,
    ...(payload.localSizing?.length ? { faceSizes: payload.localSizing.map(({ faceId, size }) => ({ face: part.numberOf(faceId), size })) } : {}),
    ...(part.selection ? { bodies: part.selection } : {})
  });

  onPhase("parse");
  const bodies = bodiesOf(mesh, part, payload);
  const artifact = intakeOf(intake, mesh, { elementOrder, part });
  intake.enforceWasmMeshQualityGate(artifact, elementOrder === 1 ? lowestSicnOfCorners(mesh) : mesh.minSicn);
  const multiBodyFusion = fusionOf(mesh, payload);
  return {
    artifact,
    mesh,
    attribution: attributionOf(artifact, part),
    ...(payload.localSizing?.length ? { localSizing: localSizingOf(intake, mesh, payload.localSizing, ownMesher.sizeMm) } : {}),
    ...(multiBodyFusion ? { multiBodyFusion } : {}),
    ...bodies
  };
}

/** The mesh, or a refusal that names the bodies as the project counts them. */
function meshedBy(reader: CadReader, { bodyAt }: Part, ...request: Parameters<CadReader["meshStep"]>): SolidMesh {
  try {
    return reader.meshStep(...request);
  } catch (error) {
    if (!(error instanceof CadRefusal)) throw error;
    throw new CadRefusal(error.code, error.message.replace(/\b(?:body|bodies) (\d+(?:(?:, | and )\d+)*)(?!, counted from 0)/g, (_, list: string) =>
      bodyNames(list.split(/, | and /).map((number) => bodyAt(Number(number) - 1)))));
  }
}

/** The bodies and faces of the project in the numbers of the mesher, which counts as Remus does. */
type Part = {
  by: FacePlaces["by"];
  /** What the project calls each face of the file. */
  faceIds: readonly string[];
  /** The faces that have to be on the mesh, without those of bodies that are left out. */
  meshed: ReadonlySet<number>;
  numberOf: (faceId: string) => number;
  /** What the project calls a body of the file. Both count from zero. */
  bodyAt: (body: number) => number;
  /** What the elements of each body of the file are called, if its material is its own. */
  elementNames?: readonly string[];
  selection?: BodySelection;
};

function partOf(reader: CadReader, content: Uint8Array, { ownMesher, attribution: shown, bodyIdentities }: Payload): Part {
  const { faceIds: known, bodies } = ownMesher!;
  if (!known && !shown) throw new CadRefusal("unsupported", "the faces of the part are not known");
  const names = known ?? shown!.faceIds;
  const faceCounts = bodies?.faceCounts ?? [names.length];
  const places = known ? null : placesOf(reader, content, shown!, faceCounts);
  const faceIds = new Array<string>(names.length);
  names.forEach((faceId, face) => { faceIds[places?.faces[face] ?? face] = faceId; });
  const numbers = new Map(faceIds.map((faceId, number) => [faceId, number]));
  const bodyOf = (body: number) => places?.bodies[body] ?? body;
  const only = bodies?.only ?? faceCounts.map((_, body) => body);
  const starts = faceCounts.map((_, body) => faceCounts.slice(0, body).reduce((sum, count) => sum + count, 0));
  const meshed = only.flatMap((body) => names.slice(starts[body]!, starts[body]! + faceCounts[body]!)).map((faceId) => numbers.get(faceId)!);
  if (bodyIdentities && bodyIdentities.length !== faceCounts.length) throw new CadRefusal("unsupported", "its bodies could not be told apart");
  const elementNames: string[] = [];
  bodyIdentities?.forEach(({ name }, body) => { elementNames[bodyOf(body)] = name; });
  const ownBodies = new Map(faceCounts.map((_, body) => [bodyOf(body), body]));
  const share = typeof bodies?.share === "object" ? bodies.share.map((group) => group.map(bodyOf)) : bodies?.share ?? false;
  return {
    by: places?.by ?? "number",
    faceIds,
    meshed: new Set(meshed),
    numberOf: (faceId) => numbers.get(faceId) ?? NO_FACE,
    bodyAt: (body) => ownBodies.get(body) ?? body,
    ...(bodyIdentities ? { elementNames } : {}),
    // Without that in the build a mesh of bodies that overlap is refused.
    ...(bodies ? { selection: { only: only.map(bodyOf).sort((left, right) => left - right), share, ...(share && reader.canJoin ? { fuse: "overlapping" as const } : {}) } } : {})
  };
}

/** A number that no face has. The mesher says so then, and leaves that size out. */
const NO_FACE = 0xffff_ffff;

/** Where the faces of the project are among those that the mesher counts. */
function placesOf(reader: CadReader, content: Uint8Array, shown: StepAttributionTessellation, faceCounts: readonly number[]): FacePlaces {
  const { linearDeflection, angularDeflection } = stepDisplayTessellationParameters("detailed");
  const read = reader.readStep(content, { chordRatio: linearDeflection!, angle: angularDeflection! }).map(displayMeshOf);
  const places = stepFacePlaces(displayMeshesOf(shown, faceCounts), read);
  if (!places) throw new CadRefusal("unsupported", "its faces could not be told apart");
  return places;
}

/**
 * The mesher counts ten nodes per element, of which linear elements keep the
 * corners. A closed surface has three edges per corner, and the inside more, so
 * with four nodes per corner allowed the corners alone always fit.
 */
const NODES_PER_CORNER = 4;

/** The mesh as the app keeps it, with a surface set per face. A wall where two bodies are one piece is inside, as in a fused part. */
function intakeOf(intake: Intake, mesh: SolidMesh, { elementOrder, part }: { elementOrder: 1 | 2; part: Part }): CoreVolumeMeshArtifact {
  const { sources, walls = [], joined, hiddenFaces = [] } = mesh;
  const onWalls = walls.reduce((sum, wall) => sum + wall.triangles, 0);
  const trianglesByFace = new Map<number, number[]>();
  // Those on walls come last.
  mesh.faces.subarray(0, mesh.faces.length - onWalls).forEach((tag, triangle) => {
    const faces = sources?.[tag] ?? [tag];
    // Where bodies were joined, faces of both can lie on each other.
    if (!faces.length || (faces.length > 1 && !joined)) throw new CadRefusal("unmeshed", "a triangle of the surface is on no face, or on several");
    for (const face of faces) {
      const own = trianglesByFace.get(face);
      if (own) own.push(triangle);
      else trianglesByFace.set(face, [triangle]);
    }
  });
  const numbers = [...trianglesByFace.keys()].sort((left, right) => left - right);
  const covered = new Set([...numbers, ...walls.flatMap((wall) => wall.faces.flat()), ...hiddenFaces]);
  if (covered.size !== part.meshed.size || [...covered].some((face) => !part.meshed.has(face))) {
    throw new CadRefusal("unmeshed", `the mesh covers ${[...covered].filter((face) => part.meshed.has(face)).length} of the ${part.meshed.size} faces`);
  }
  const isLinear = elementOrder === 1;
  const nodeTags = isLinear ? cornersOf(mesh) : Uint32Array.from({ length: mesh.coordinates.length / 3 }, (_, node) => node);
  const bodies = bodyBlocksOf(mesh, part);
  const artifact = intake.parseGmshMeshToCoreVolumeMesh({
    nodeTags,
    coordinates: isLinear ? Float64Array.from({ length: 3 * nodeTags.length }, (_, at) => mesh.coordinates[3 * nodeTags[Math.floor(at / 3)]! + at % 3]!) : mesh.coordinates,
    physicalNames: [
      ...bodies.flatMap(({ name }, body) => name ? [{ dimension: 3 as const, tag: body + 1, name }] : []),
      ...numbers.map((face) => ({ dimension: 2 as const, tag: face + 1, name: surfaceSetOf(face) }))
    ],
    blocks: [
      ...bodies.map(({ name, tets }, body) => ({ typeCode: isLinear ? 4 : 11, ...(name ? { physicalTag: body + 1 } : {}), nodes: isLinear ? firstOfEach(tets, 10, 4) : inGmshOrder(tets) })),
      ...numbers.map((face) => ({
        typeCode: isLinear ? 2 : 9,
        physicalTag: face + 1,
        nodes: trianglesByFace.get(face)!.flatMap((triangle) => Array.from(mesh.triangles.subarray(6 * triangle, 6 * triangle + (isLinear ? 3 : 6))))
      }))
    ]
  }, {
    units: "mm",
    source: "openfea",
    diagnostics: [`openfea mesher meshStepFile (faces by ${part.by})`],
    sourceSelectionRefs: Object.fromEntries(numbers.map((face) => [surfaceSetOf(face), { sourceFaceId: part.faceIds[face]! }]))
  });
  // The intake passes over a triangle that is not the outside of an element.
  if (artifact.surfaceFacets.length !== mesh.faces.length - onWalls) throw new CadRefusal("unmeshed", "some triangles of the surface belong to no element");
  if (!joined) return artifact;
  // A triangle carries the name of one face. The others it is on have it in a set of their own name, where loads and supports look too.
  const named = numbers.map((face) => ({ faceId: part.faceIds[face]!, facets: artifact.surfaceSets.find(({ name }) => name === surfaceSetOf(face))!.facets }))
    .filter(({ faceId, facets }) => facets.some((facet) => artifact.surfaceFacets[facet]!.sourceFaceId !== faceId));
  return { ...artifact, surfaceSets: [...artifact.surfaceSets, ...named.map(({ faceId, facets }) => ({ name: faceId, facets: [...facets] }))] };
}

/** The elements of each body, or of all where none has a name. */
function bodyBlocksOf({ tets, tetBodies, bodies }: SolidMesh, { elementNames }: Part): Array<{ name?: string; tets: Uint32Array }> {
  if (!elementNames) return [{ tets }];
  if (!bodies || !tetBodies) return [{ name: elementNames[0], tets }];
  let first = 0;
  return bodies.map((body) => {
    const block = { name: elementNames[body.bodies[0]!], tets: tets.subarray(10 * first, 10 * (first + body.tets)) };
    if (!block.name) throw new CadRefusal("unmeshed", "a body of the mesh has no name");
    first += body.tets;
    return block;
  });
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

/** The bodies that the project counts, in the form the comparison of the STEP readers takes. */
function displayMeshesOf({ positions, indices, triangleFaceIndex, faceIds }: StepAttributionTessellation, faceCounts: readonly number[]): DisplayMesh[] {
  const ranges = faceIds.map(() => ({ first: 0, last: -1, color: null }));
  triangleFaceIndex.forEach((face, triangle) => {
    const range = ranges[face]!;
    if (range.last < range.first) range.first = triangle;
    range.last = triangle;
  });
  // Only its corners count for the size of a body, so each gets those of its own triangles.
  let next = 0;
  return faceCounts.map((count) => {
    const own = ranges.slice(next, next += count);
    const [from, to] = [3 * (own[0]?.first ?? 0), 3 * ((own.at(-1)?.last ?? -1) + 1)];
    const corners = indices.subarray(from, to);
    return {
      attributes: { position: { array: Float64Array.from({ length: 3 * corners.length }, (_, at) => positions[3 * corners[Math.floor(at / 3)]! + at % 3]!) } },
      index: { array: corners.map((_, corner) => corner) },
      brep_faces: own.map(({ first, last, color }) => ({ first: first - from / 3, last: last - from / 3, color }))
    };
  });
}

/** What became of each size on a face, as Gmsh's path reports it: with the size that was used, which to fit the node limit can be larger than the one asked for. */
function localSizingOf(intake: Intake, { faceSizes }: SolidMesh, targets: readonly LocalSizeTarget[], globalSize: number): LocalSizingReport {
  const report: LocalSizingReport = { globalSize, growthRate: intake.LOCAL_MESH_SIZE_GROWTH_RATE, applied: [], unmatched: [] };
  // Bodies that share no nodes are made coarser each on its own.
  const factors = new Map(faceSizes.flatMap(({ face, requestedSize, usedSize }) => usedSize === null ? [] : [[face, usedSize / requestedSize]]));
  targets.forEach(({ id: targetId, faceId, size }, at) => {
    const { face, usedSize, unused } = faceSizes[at]!;
    // Under a finer size on the same face this one holds too.
    if (unused === null || unused === "finer-rule") report.applied.push({ targetId, faceId, size: usedSize ?? size * (factors.get(face) ?? 1), surfaceTags: [face + 1], mode: "exact" });
    else report.unmatched.push({ targetId, faceId, reason: unused === "not-finer" ? "not_finer_than_global" : "no_matching_surface" });
  });
  return report;
}

function fusionOf(mesh: SolidMesh, { ownMesher, bodyIdentities }: Payload): OwnMesh["multiBodyFusion"] {
  const { bodies, walls } = mesh;
  const share = ownMesher?.bodies?.share;
  // With materials of their own all stay bodies, and nobody is told that they hang together.
  if (!share || !bodies || !walls || (share === true && bodyIdentities)) return undefined;
  const fusedVolumeCount = piecesOf(mesh).length;
  return fusedVolumeCount < bodies.length ? { inputVolumeCount: bodies.reduce((sum, body) => sum + body.bodies.length, 0), fusedVolumeCount } : undefined;
}

/** The bodies of the file in each piece of the mesh, by the walls they have in common. */
function piecesOf({ bodies = [], walls = [] }: SolidMesh): number[][] {
  const piece = new Map(bodies.map(({ bodies: [body] }) => [body!, body!]));
  for (const { bodies: [left, right] } of walls) {
    const [kept, joined] = [piece.get(left)!, piece.get(right)!];
    for (const [body, of] of piece) if (of === joined) piece.set(body, kept);
  }
  return [...new Set(piece.values())].map((of) => bodies.flatMap((body) => piece.get(body.bodies[0]!) === of ? body.bodies : []));
}

/** Where bodies are not connected, and which were joined. Throws where joined ones are of different materials. */
function bodiesOf(mesh: SolidMesh, { bodyAt }: Part, { ownMesher }: Payload): Pick<OwnMesh, "bodyLines" | "separatePieces" | "joinedBodies"> {
  const { bodies = [], lines, joined } = mesh;
  const { share, materials } = ownMesher?.bodies ?? {};
  const inProject = (some: readonly number[]) => some.map(bodyAt).sort((left, right) => left - right);
  const meshOf = (first: number) => inProject(bodies.find((body) => body.bodies[0] === first)!.bodies);
  for (const own of bodies.map((body) => inProject(body.bodies))) {
    if (new Set(own.map((body) => materials?.[body])).size > 1) throw new CadRefusal("materials", `${bodyNames(own)} overlap and are not of the same material, so it is not clear what the place where they overlap is made of`);
  }
  // With ties and contacts the run tells whether these join all of them.
  const pieces = share === true ? piecesOf(mesh) : [];
  return {
    ...(lines ? { bodyLines: lines.map(({ bodies: [one, other], at }) => ({ bodies: [meshOf(one), meshOf(other)], at })) } : {}),
    ...(pieces.length > 1 ? { separatePieces: pieces.map(inProject) } : {}),
    ...(joined ? { joinedBodies: joined.map(({ bodies: [one, other], at }) => ({ bodies: [inProject(one), inProject(other)], at })) } : {})
  };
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

function attributionOf({ surfaceFacets, surfaceSets }: CoreVolumeMeshArtifact, { faceIds }: Part): FacetAttributionReport {
  const sets = faceIds.flatMap((faceId, face) => surfaceSets.filter(({ name }) => name === surfaceSetOf(face)).map(({ name, facets }) => (
    { surfaceSet: name, facetCount: facets.length, sampleCount: 0, faceId, agreement: 1, votes: [] }
  )));
  return {
    sets,
    attributedSetCount: sets.length,
    attributedFacetCount: surfaceFacets.length,
    totalSurfaceFacetCount: surfaceFacets.length
  };
}
