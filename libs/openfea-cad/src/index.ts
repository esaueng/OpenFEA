/**
 * STEP files in, display triangles per B-rep face or a mesh for the analysis
 * out. The work is done by Remus and by our mesher, compiled to one
 * WebAssembly file (see README.md).
 */
export type CadBody = {
  /** Product or solid name; empty when the file gives none. */
  name: string;
  /** Millimetres. A point on an edge exists once per face. */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Start of each face's triangles in `indices`, then the end of the last. */
  faceOffsets: Uint32Array;
  /** What each face lies on, which its triangles only come close to. Null for the kinds nothing asks for yet. */
  surfaces: Array<CadSurface | null>;
};

/** `origin` is a point on the axis. */
export type CadSurface = { kind: "plane" } | { kind: "cylinder"; origin: [number, number, number]; axis: [number, number, number]; radius: number };

export type CadRefusalCode = "not-solid" | "inside-out" | "mixed-sides" | "unreadable" | "no-solids" | "too-large" | "unmeasurable" | "untriangulated" | "not-closed" | "unsupported" | "unmeshed" | "no-joining" | /** Bodies overlap and could not be joined. */ "overlap" | /** They are not of the same material. This one the app says. */ "materials" | "stopped" | "damaged";

/** The file was not read, or not meshed; nothing of it is returned. */
export class CadRefusal extends Error {
  constructor(readonly code: CadRefusalCode, message: string) {
    super(message);
    this.name = "CadRefusal";
  }
}

type TriangleLimits = {
  maxBodies?: number;
  maxFaces?: number;
  maxVertices?: number;
  maxTriangles?: number;
};

export type CadReadOptions = TriangleLimits & {
  /** Largest distance between triangle and face, as a share of the mean side of the box around all bodies. */
  chordRatio: number;
  /** Largest turn of the surface normal between neighbours, in radians. */
  angle: number;
};

/** Lengths in millimetres. */
export type MeshStepOptions = {
  size: number;
  /** How small the elements may get at curves and thin walls; a fifth of `size` without it. */
  minSize?: number;
  /** 12 without it. */
  elementsPerCircle?: number;
  /** Elements get longer or larger to stay within it. */
  maxNodes?: number;
  /** Sizes for the elements on single faces, by the numbers that `readStep` gives them. From the face they grow by half the distance. */
  faceSizes?: ReadonlyArray<{ face: number; size: number }>;
  /** Needed for a file with several bodies. */
  bodies?: BodySelection;
};

/**
 * Which bodies to mesh, by the place that `readStep` gives them: all without `only`. Each has a mesh of its own in the answer.
 * `fuse` joins those of each group first, or all that touch.
 * With `share` bodies that touch on a wall have the same nodes and triangles there: all of them, or those of each group among themselves. Where they touch only along a line or in a point nothing connects them, and `lines` of the answer says so. Bodies that overlap are refused, or joined with `"overlapping"` for `fuse`, and a group that is not one piece is refused. Nothing is asked of bodies in different groups or in none, which have nodes of their own.
 */
export type BodySelection = { only?: readonly number[]; fuse?: "touching" | "overlapping" | ReadonlyArray<readonly number[]>; share?: boolean | ReadonlyArray<readonly number[]> };

/** What became of a size on a face: `docs/architecture/mesher.md` says what each number means. */
export type FaceSizeMade = { face: number; requestedSize: number; usedSize: number | null; meanEdge: number | null; longestEdge: number | null; unused: "not-finer" | "no-such-face" | "finer-rule" | "not-meshed" | null };

/** Ten-node tetrahedra that passed every check of the mesher (docs/architecture/mesher.md). */
export type SolidMesh = {
  /** Three per node, in millimetres. */
  coordinates: Float64Array;
  /** Ten per element, middle nodes in the order of `@openfea/core`. */
  tets: Uint32Array;
  /** Six per boundary triangle. Its corners turn counter-clockwise seen from outside. */
  triangles: Uint32Array;
  /** The face that each boundary triangle lies on, by the number that `readStep` gives it. Of a triangle in `walls` the faces of both bodies. */
  faces: Uint32Array;
  /** How many faces the body has. Each should have a triangle. Left out with `bodies`. */
  faceCount?: number;
  /** Only with `bodies`: each of the numbers in `faces` is a place in this list, and there are the faces of the file, two or more where joined bodies lie flush. */
  sources?: number[][];
  /** Only with `bodies`: one for each mesh in the answer, in the order in which the arrays hold them. They share no nodes unless `share` asks for it. */
  bodies?: MeshedBody[];
  /** Only with `bodies`: for each element the body it is in, by the place that `readStep` gives it, and the lowest of those that were joined. */
  tetBodies?: Uint32Array;
  /** Only with `bodies`: the faces of the meshed bodies, by their number in the file, that have no triangle because they are inside a joined body. */
  hiddenFaces?: number[];
  /** Only with `share`: where two bodies touch. Each such triangle is in `triangles` once, after those on the outside of all bodies, and turns counter-clockwise seen from outside the first of the two. */
  walls?: SharedWall[];
  /** Only with `share`, and only if there are any: bodies that touch along a line or in a point and have no wall in common. They share no nodes there. */
  lines?: BodyLine[];
  /** Only with `"overlapping"` for `fuse`, and only if there are any: bodies that were joined, one after the other. */
  joined?: JoinedBodies[];
  /** The worst shape of an element with its curved edges. */
  minSicn: number;
  /** Set when all elements had to be larger to fit the node limit. Of several bodies that of the one with the largest factor, with the nodes of all. */
  coarsening: { requestedSize: number; usedSize: number; factor: number; neededNodes: number | null; maxNodes: number } | null;
  /** Set when they had to be longer along straight pieces. Of several bodies all pieces, with the largest of each number. `Stretching` in `src/mesh.rs` says what each number means. */
  stretching: { factor: number; across: number; twist: number; walls: number; panel: number; runs: Array<{ from: [number, number, number]; to: [number, number, number]; factor: number }>; neededNodes: number | null; maxNodes: number } | null;
  /** Edges on curved faces that had to stay straight: where, and by how much they are off. `faces` has the numbers that `faces` of the mesh has. */
  straightened: Array<{ faces: [number, number]; at: [number, number, number]; by: number; length: number }>;
  /** One for each size asked for on a face, in the same order. */
  faceSizes: FaceSizeMade[];
};

/** One of the meshes of an answer with several: that of a body, or of some that were joined. */
export type MeshedBody = Pick<SolidMesh, "minSicn" | "coarsening" | "stretching" | "straightened"> & {
  /** The bodies of the file that it is made of, by the place that `readStep` gives them, the lowest first. */
  bodies: number[];
  /** How many of the nodes of the answer are its own. Those of the meshes before it come first, and so with the next two. With `share` how many its elements have, in no order, and a node on a common wall counts for both bodies. */
  nodes: number;
  /** How many of the elements. */
  tets: number;
  /** How many of the boundary triangles. With `share` only those on the outside, without `walls`. */
  triangles: number;
};

/** Where two bodies touch and have the same nodes. */
export type SharedWall = {
  /** The two bodies, as `tetBodies` names them. */
  bodies: [number, number];
  /** The faces of the file that lie on each other there, those of each of the two. */
  faces: [number[], number[]];
  /** Its first triangle in `triangles`. The others follow it. */
  first: number;
  /** How many triangles it has. */
  triangles: number;
};

/** Two bodies, as `tetBodies` names them, and a place where they touch. */
export type BodyLine = { bodies: [number, number]; at: [number, number, number] };

/** The bodies on both sides, by the place that `readStep` gives them, and a place where they overlapped. A side has several when those were joined before. */
export type JoinedBodies = { bodies: [number[], number[]]; at: [number, number, number] };

/** What a file holds, whether or not its bodies are closed solids. */
export type StepCheck = {
  solids: number;
  /** Of all bodies, also of sheets and loose faces. */
  faces: number;
  /** Faces that belong to no solid. */
  looseFaces: number;
  /** Edges with a face on one side only. */
  openEdges: number;
  /** Faces that the file names without holding all of them. They are in no other count, and a body that lost one is no solid. */
  unreadFaces: number;
  hasSolidWithoutVolume: boolean;
  /** Solids whose faces all point inwards. A repair turns them round, and the triangles here are turned already. */
  insideOutSolids: number;
  /** Solids of which some faces point inwards and others outwards. Nothing tells what they enclose, and no repair does either. */
  mixedSolids: number;
  /** The triangles of each body, when they were asked for. Bodies that are no solids come last, as one. */
  bodies: Array<Pick<CadBody, "positions" | "indices" | "faceOffsets">>;
};

type StepMeasures = { solids: number; openEdges: number; looseFaces: number; /** Cubic millimetres, from triangles: up to about 1% low on round parts. Only for comparing before with after. */ volume: number | null; /** Of the box around everything. */ diagonal: number };

/** Why a closed part may not be the one that was meant. */
export type StepRepairDoubt = "several-new-faces" | "curved-face" | "separate-pieces" | "several-solids" | "unread-faces" | "unplaced-bodies" | "turned-solids" | "turned-faces" | "other";

/** A part before and after its gaps were closed. Whether that is good enough is for the caller to say. */
export type StepRepair = {
  /** The part as an exact STEP file. Empty when there is no solid to write. */
  step: Uint8Array;
  tolerance: number;
  /** New faces over openings. */
  caps: number;
  /** Empty when gaps were only joined, or one flat side was missing. */
  doubts: StepRepairDoubt[];
  before: StepMeasures;
  after: StepMeasures & { faces: number; hasSolidWithoutVolume: boolean };
};

type Exports = {
  memory: WebAssembly.Memory;
  cad_alloc(length: number): number;
  cad_read_step(input: number, length: number, chordRatio: number, angle: number, bodies: number, faces: number, vertices: number, triangles: number): number;
  cad_mesh_step(input: number, length: number, size: number, minSize: number, elementsPerCircle: number, maxNodes: number): number;
  cad_mesh_arena(input: number, length: number, size: number, minSize: number, elementsPerCircle: number, maxNodes: number): number;
  cad_mesh_step_with(input: number, length: number, options: number, optionsLength: number): number;
  cad_mesh_arena_with(input: number, length: number, options: number, optionsLength: number): number;
  /** Only when it was compiled with the feature `solids`, as the committed one is. */
  cad_check_step(input: number, length: number, bodies: number, faces: number, vertices: number, triangles: number): number;
  /** Only with the feature `repair`. */
  cad_repair_step(input: number, length: number): number;
  cad_free(block: number): void;
};

type ArrayHeader = { offset: number; count: number };
type Header = {
  refusal?: { code: CadRefusalCode; message: string };
  bodies: Array<{ name: string; positions: ArrayHeader; normals: ArrayHeader; indices: ArrayHeader; faceOffsets: ArrayHeader; surfaces: CadBody["surfaces"] }>;
};

export type CadReader = {
  /** Every solid of the file, or a `CadRefusal`. */
  readStep(content: Uint8Array, options: CadReadOptions): CadBody[];
  /** A mesh of the only body of the file, or of those chosen with `bodies`, or a `CadRefusal`. */
  meshStep(content: Uint8Array, options: MeshStepOptions): SolidMesh;
  /** The same for a body of Remus as it is, in the bytes of its `serializeSolids`. Lengths, also those of the options, are in its own unit, and a face has its place in the body as its number. */
  meshArena(content: Uint8Array, options: MeshStepOptions): SolidMesh;
  /** Whether the bodies of a file are closed solids. A `CadRefusal` says that this reader can not tell, for example because a face got no triangles, and not that the file is bad. */
  checkStep(content: Uint8Array, options: { triangles: boolean }): StepCheck;
  /** Joins faces that nearly meet and covers openings. A `CadRefusal` says that this reader can not do it, though another may. */
  repairStep(content: Uint8Array): StepRepair;
};

/** `source` is what `cad.wasm` of this package compiles to, or its bytes. */
export async function createCadReader(source: WebAssembly.Module | BufferSource): Promise<CadReader> {
  const answerTo = callsOf(await moduleOf(source));
  const limitsOf = ({ maxBodies = 10_000, maxFaces = 20_000, maxVertices = 1_000_000, maxTriangles = 1_000_000 }: TriangleLimits) =>
    [maxBodies, maxFaces, maxVertices, maxTriangles] as const;

  const checkStep: CadReader["checkStep"] = (content, { triangles }) =>
    decodeCheck(answerTo(content, ({ cad_check_step }, input) => cad_check_step(input, content.byteLength, ...(triangles ? limitsOf({}) : [0, 0, 0, 0] as const))));
  const repairStep: CadReader["repairStep"] = (content) =>
    decodeRepair(answerTo(content, ({ cad_repair_step }, input) => cad_repair_step(input, content.byteLength)));

  return {
    checkStep,
    repairStep,
    readStep: (content, options) => decode(answerTo(content, ({ cad_read_step }, input) => cad_read_step(input, content.byteLength, options.chordRatio, options.angle, ...limitsOf(options)))),
    meshStep: (content, options) => meshWith(answerTo, "cad_mesh_step", content, options),
    meshArena: (content, options) => meshWith(answerTo, "cad_mesh_arena", content, options)
  };
}

/** Only `meshArena`, which is all that the file built without the feature `step` has: the `mesher.wasm` of `packages/engine`. */
export async function createArenaMesher(source: WebAssembly.Module | BufferSource): Promise<Pick<CadReader, "meshArena">> {
  const answerTo = callsOf(await moduleOf(source));
  return { meshArena: (content, options) => meshWith(answerTo, "cad_mesh_arena", content, options) };
}

async function moduleOf(source: WebAssembly.Module | BufferSource): Promise<WebAssembly.Module> {
  return source instanceof WebAssembly.Module ? source : WebAssembly.compile(source);
}

/** What `call` answers about the content, copied out of the memory of the module. */
type Answers = (content: Uint8Array, call: (exports: Exports, input: number) => number) => ArrayBuffer;

function callsOf(module: WebAssembly.Module): Answers {
  let exports: Exports | null = null;
  return (content, call) => {
    exports ??= new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const { memory, cad_free } = exports;
    try {
      const block = call(exports, given(exports, content));
      const [address, length] = new Uint32Array(memory.buffer, block, 2) as unknown as [number, number];
      const answer = memory.buffer.slice(address, address + length);
      cad_free(block);
      return answer;
    } catch (error) {
      if (error instanceof CadRefusal) throw error;
      // A panic in Rust stops the module for good, so the next file gets a new one.
      exports = null;
      throw new CadRefusal("stopped", error instanceof Error ? error.message : String(error));
    }
  };
}

function meshWith(answerTo: Answers, call: "cad_mesh_step" | "cad_mesh_arena", content: Uint8Array, options: MeshStepOptions): SolidMesh {
  return decodeMesh(answerTo(content, (exported, input) => {
    const { size, minSize = 0, elementsPerCircle = 0, maxNodes = 0, faceSizes, bodies } = options;
    if (!faceSizes?.length && !bodies) return exported[call](input, content.byteLength, size, minSize, elementsPerCircle, maxNodes);
    // Zero stands for the default, which a document leaves out.
    const document = new TextEncoder().encode(JSON.stringify({ size, minSize: minSize || undefined, elementsPerCircle: elementsPerCircle || undefined, maxNodes: maxNodes || undefined, faceSizes, bodies }));
    return exported[`${call}_with`](input, content.byteLength, given(exported, document), document.byteLength);
  }));
}

/** Puts bytes into the memory of the module, for a call that gives them back. */
function given({ memory, cad_alloc }: Exports, bytes: Uint8Array): number {
  const at = cad_alloc(bytes.byteLength);
  if (!at) throw new CadRefusal("too-large", "no memory for the file");
  new Uint8Array(memory.buffer, at, bytes.byteLength).set(bytes);
  return at;
}

/** The head of an answer, and where its arrays start. Throws the refusal it may hold. */
function headerOf<Header extends { refusal?: { code: CadRefusalCode; message: string } }>(answer: ArrayBuffer): { header: Header; start: number } {
  const length = new DataView(answer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(answer, 4, length))) as Header;
  if (header.refusal) throw new CadRefusal(header.refusal.code, header.refusal.message);
  return { header, start: 4 + length };
}

type MeshHeader = Pick<SolidMesh, "minSicn" | "coarsening" | "stretching" | "straightened"> & {
  refusal?: { code: CadRefusalCode; message: string };
  nodes: number;
  tets: number;
  triangles: number;
  faceCount?: number;
  /** Left out where none were asked for. */
  faceSizes?: FaceSizeMade[];
  /** These three only with `bodies`. One more array follows the others then. */
  faces?: number[][];
  bodies?: MeshedBody[];
  hiddenFaces?: number[];
  /** Only with `share`. */
  walls?: SharedWall[];
  lines?: BodyLine[];
  joined?: JoinedBodies[];
};

function decodeMesh(answer: ArrayBuffer): SolidMesh {
  const { header, start } = headerOf<MeshHeader>(answer);
  const { nodes, tets, triangles, faceCount, minSicn, coarsening, stretching, straightened, faceSizes = [], faces, bodies, hiddenFaces, walls, lines, joined } = header;
  const tetStart = start + 24 * nodes;
  const triangleStart = tetStart + 40 * tets;
  const faceStart = triangleStart + 24 * triangles;
  return {
    coordinates: new Float64Array(answer, start, 3 * nodes),
    tets: new Uint32Array(answer, tetStart, 10 * tets),
    triangles: new Uint32Array(answer, triangleStart, 6 * triangles),
    faces: new Uint32Array(answer, faceStart, triangles),
    ...(faceCount !== undefined && { faceCount }),
    ...(bodies && { sources: faces, bodies, tetBodies: new Uint32Array(answer, faceStart + 4 * triangles, tets), hiddenFaces }),
    ...(walls && { walls }),
    ...(lines && { lines }),
    ...(joined && { joined }),
    minSicn, coarsening, stretching, straightened, faceSizes
  };
}

function decodeCheck(answer: ArrayBuffer): StepCheck {
  const { header: { pictures, ...check }, start } = headerOf<Omit<StepCheck, "bodies"> & { refusal?: { code: CadRefusalCode; message: string }; pictures: Array<[positions: number, indices: number, faceOffsets: number]> }>(answer);
  let offset = start;
  // Copies, because the caller hands each array over on its own.
  const next = (count: number) => answer.slice(offset, offset += 4 * count);
  return {
    ...check,
    bodies: pictures.map(([positions, indices, faceOffsets]) => ({
      positions: new Float32Array(next(positions)),
      indices: new Uint32Array(next(indices)),
      faceOffsets: new Uint32Array(next(faceOffsets))
    }))
  };
}

function decodeRepair(answer: ArrayBuffer): StepRepair {
  const { header: { refusal: _, ...repair }, start } = headerOf<Omit<StepRepair, "step"> & { refusal?: { code: CadRefusalCode; message: string } }>(answer);
  return { ...repair, step: new Uint8Array(answer.slice(start)) };
}

function decode(answer: ArrayBuffer): CadBody[] {
  const { header, start } = headerOf<Header>(answer);
  const floats = ({ offset, count }: ArrayHeader) => new Float32Array(answer.slice(start + offset, start + offset + count * 4));
  const words = ({ offset, count }: ArrayHeader) => new Uint32Array(answer.slice(start + offset, start + offset + count * 4));
  return header.bodies.map((body) => ({
    name: body.name,
    positions: floats(body.positions),
    normals: floats(body.normals),
    indices: words(body.indices),
    faceOffsets: words(body.faceOffsets),
    surfaces: body.surfaces
  }));
}
