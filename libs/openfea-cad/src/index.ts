/**
 * STEP files in, display triangles per B-rep face out. The work is done by
 * Remus, compiled to WebAssembly (see README.md).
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

export type CadRefusalCode = "not-solid" | "unreadable" | "no-solids" | "too-large" | "unmeasurable" | "untriangulated" | "not-closed" | "unsupported" | "stopped";

/** The file was not read; nothing of it is returned. */
export class CadRefusal extends Error {
  constructor(readonly code: CadRefusalCode, message: string) {
    super(message);
    this.name = "CadRefusal";
  }
}

export type CadReadOptions = {
  /** Largest distance between triangle and face, as a share of the mean side of the box around all bodies. */
  chordRatio: number;
  /** Largest turn of the surface normal between neighbours, in radians. */
  angle: number;
  maxBodies?: number;
  maxFaces?: number;
  maxVertices?: number;
  maxTriangles?: number;
};

type Exports = {
  memory: WebAssembly.Memory;
  cad_alloc(length: number): number;
  cad_read_step(input: number, length: number, chordRatio: number, angle: number, bodies: number, faces: number, vertices: number, triangles: number): number;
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
};

/** `source` is what `cad.wasm` of this package compiles to, or its bytes. */
export async function createCadReader(source: WebAssembly.Module | BufferSource): Promise<CadReader> {
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  let exports: Exports | null = null;
  return {
    readStep(content, options) {
      exports ??= new WebAssembly.Instance(module, {}).exports as unknown as Exports;
      const { memory, cad_alloc, cad_read_step, cad_free } = exports;
      try {
        const input = cad_alloc(content.byteLength);
        if (!input) throw new CadRefusal("too-large", "no memory for the file");
        new Uint8Array(memory.buffer, input, content.byteLength).set(content);
        const block = cad_read_step(
          input, content.byteLength, options.chordRatio, options.angle,
          options.maxBodies ?? 10_000, options.maxFaces ?? 20_000, options.maxVertices ?? 1_000_000, options.maxTriangles ?? 1_000_000
        );
        const [address, length] = new Uint32Array(memory.buffer, block, 2) as unknown as [number, number];
        const answer = memory.buffer.slice(address, address + length);
        cad_free(block);
        return decode(answer);
      } catch (error) {
        if (error instanceof CadRefusal) throw error;
        // A panic in Rust stops the module for good, so the next file gets a new one.
        exports = null;
        throw new CadRefusal("stopped", error instanceof Error ? error.message : String(error));
      }
    }
  };
}

function decode(answer: ArrayBuffer): CadBody[] {
  const headerLength = new DataView(answer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(answer, 4, headerLength))) as Header;
  if (header.refusal) throw new CadRefusal(header.refusal.code, header.refusal.message);
  const start = 4 + headerLength;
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
