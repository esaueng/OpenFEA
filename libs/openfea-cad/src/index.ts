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

export type CadRefusalCode = "not-solid" | "unreadable" | "no-solids" | "too-large" | "unmeasurable" | "untriangulated" | "not-closed" | "unsupported" | "unmeshed" | "stopped" | "damaged";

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
};

/** Ten-node tetrahedra that passed every check of the mesher (docs/architecture/mesher.md). */
export type SolidMesh = {
  /** Three per node, in millimetres. */
  coordinates: Float64Array;
  /** Ten per element, middle nodes in the order of `@openfea/core`. */
  tets: Uint32Array;
  /** Six per boundary triangle. Its corners turn counter-clockwise seen from outside. */
  triangles: Uint32Array;
  /** The face that each boundary triangle lies on, by the number that `readStep` gives it. */
  faces: Uint32Array;
  /** The worst shape of an element with its curved edges. */
  minSicn: number;
  /** Set when all elements had to be larger to fit the node limit. */
  coarsening: { requestedSize: number; usedSize: number; factor: number; neededNodes: number | null; maxNodes: number } | null;
  /** Set when they had to be longer along straight pieces. `Stretching` in `src/mesh.rs` says what each number means. */
  stretching: { factor: number; across: number; twist: number; walls: number; panel: number; runs: Array<{ from: [number, number, number]; to: [number, number, number]; factor: number }>; neededNodes: number | null; maxNodes: number } | null;
  /** Edges on curved faces that had to stay straight: where, and by how much they are off. */
  straightened: Array<{ faces: [number, number]; at: [number, number, number]; by: number; length: number }>;
};

/** What a file holds, whether or not its bodies are closed solids. */
export type StepCheck = {
  solids: number;
  /** Of all bodies, also of sheets and loose faces. */
  faces: number;
  /** Faces that belong to no solid. */
  looseFaces: number;
  /** Edges with a face on one side only. */
  openEdges: number;
  hasSolidWithoutVolume: boolean;
  /** The triangles of each body, when they were asked for. Bodies that are no solids come last, as one. */
  bodies: Array<Pick<CadBody, "positions" | "indices" | "faceOffsets">>;
};

type StepMeasures = { solids: number; openEdges: number; looseFaces: number; /** Cubic millimetres. */ volume: number | null; /** Of the box around everything. */ diagonal: number };

/** A part before and after its gaps were closed. Whether that is good enough is for the caller to say. */
export type StepRepair = {
  /** The part as an exact STEP file. Empty when there is no solid to write. */
  step: Uint8Array;
  tolerance: number;
  /** New faces over openings. */
  caps: number;
  before: StepMeasures;
  after: StepMeasures & { faces: number; hasSolidWithoutVolume: boolean };
};

type Exports = {
  memory: WebAssembly.Memory;
  cad_alloc(length: number): number;
  cad_read_step(input: number, length: number, chordRatio: number, angle: number, bodies: number, faces: number, vertices: number, triangles: number): number;
  cad_mesh_step(input: number, length: number, size: number, minSize: number, elementsPerCircle: number, maxNodes: number): number;
  cad_mesh_arena(input: number, length: number, size: number, minSize: number, elementsPerCircle: number, maxNodes: number): number;
  /** These two only when it was compiled with the feature `solids`. */
  cad_check_step?(input: number, length: number, bodies: number, faces: number, vertices: number, triangles: number): number;
  cad_repair_step?(input: number, length: number): number;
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
  /** A mesh of the only body of the file, or a `CadRefusal`. */
  meshStep(content: Uint8Array, options: MeshStepOptions): SolidMesh;
  /** The same for a body of Remus as it is, in the bytes of its `serializeSolids`. Lengths, also those of the options, are in its own unit. */
  meshArena(content: Uint8Array, options: MeshStepOptions): SolidMesh;
  /** Whether the bodies of a file are closed solids. A `CadRefusal` says that this reader can not tell, for example because a face got no triangles, and not that the file is bad. Missing when `cad.wasm` was compiled without it. */
  checkStep?(content: Uint8Array, options: { triangles: boolean }): StepCheck;
  /** Joins faces that nearly meet and covers openings. A `CadRefusal` says that this reader can not do it, though another may. Missing like `checkStep`. */
  repairStep?(content: Uint8Array): StepRepair;
};

/** `source` is what `cad.wasm` of this package compiles to, or its bytes. */
export async function createCadReader(source: WebAssembly.Module | BufferSource): Promise<CadReader> {
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  let exports: Exports | null = null;

  /** What `call` answers about the file, copied out of the memory of the module. */
  function answerTo(content: Uint8Array, call: (exports: Exports, input: number) => number): ArrayBuffer {
    exports ??= new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const { memory, cad_alloc, cad_free } = exports;
    try {
      const input = cad_alloc(content.byteLength);
      if (!input) throw new CadRefusal("too-large", "no memory for the file");
      new Uint8Array(memory.buffer, input, content.byteLength).set(content);
      const block = call(exports, input);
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
  }

  const mesh = (call: "cad_mesh_step" | "cad_mesh_arena", content: Uint8Array, { size, minSize = 0, elementsPerCircle = 0, maxNodes = 0 }: MeshStepOptions) =>
    decodeMesh(answerTo(content, (exported, input) => exported[call](input, content.byteLength, size, minSize, elementsPerCircle, maxNodes)));

  const limitsOf = ({ maxBodies = 10_000, maxFaces = 20_000, maxVertices = 1_000_000, maxTriangles = 1_000_000 }: TriangleLimits) =>
    [maxBodies, maxFaces, maxVertices, maxTriangles] as const;

  const checkStep: CadReader["checkStep"] = (content, { triangles }) =>
    decodeCheck(answerTo(content, ({ cad_check_step }, input) => cad_check_step!(input, content.byteLength, ...(triangles ? limitsOf({}) : [0, 0, 0, 0] as const))));
  const repairStep: CadReader["repairStep"] = (content) =>
    decodeRepair(answerTo(content, ({ cad_repair_step }, input) => cad_repair_step!(input, content.byteLength)));
  const calls = new Set(WebAssembly.Module.exports(module).map(({ name }) => name));

  return {
    ...(calls.has("cad_check_step") ? { checkStep } : {}),
    ...(calls.has("cad_repair_step") ? { repairStep } : {}),
    readStep: (content, options) => decode(answerTo(content, ({ cad_read_step }, input) => cad_read_step(input, content.byteLength, options.chordRatio, options.angle, ...limitsOf(options)))),
    meshStep: (content, options) => mesh("cad_mesh_step", content, options),
    meshArena: (content, options) => mesh("cad_mesh_arena", content, options)
  };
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
};

function decodeMesh(answer: ArrayBuffer): SolidMesh {
  const { header, start } = headerOf<MeshHeader>(answer);
  const { nodes, tets, triangles, minSicn, coarsening, stretching, straightened } = header;
  const tetStart = start + 24 * nodes;
  const triangleStart = tetStart + 40 * tets;
  return {
    coordinates: new Float64Array(answer, start, 3 * nodes),
    tets: new Uint32Array(answer, tetStart, 10 * tets),
    triangles: new Uint32Array(answer, triangleStart, 6 * triangles),
    faces: new Uint32Array(answer, triangleStart + 24 * triangles, triangles),
    minSicn, coarsening, stretching, straightened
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
