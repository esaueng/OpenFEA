/** Calls the mesher as the app will: its WebAssembly build, a document or a STEP file in, a ten-node mesh out. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Sizes in the unit of the part. Zero stands for the default of the mesher. */
export type MeshSizes = { size: number; minSize: number; elementsPerCircle: number; faceSizes?: readonly FaceSize[] };

/** A size for the elements on one face, growing by half the distance from it. */
export type FaceSize = { face: number; size: number };

/** Which bodies of a file to mesh, and which of them to join before that. */
export type Bodies = { only?: readonly number[]; fuse?: "touching" | readonly (readonly number[])[] };

export type BodyMesh = {
  /** Three per node, in the unit of the part. */
  coordinates: Float64Array;
  /** Ten per element, middle nodes in the order of `packages/core`. */
  tets: Uint32Array;
  /** Six per boundary triangle. */
  triangles: Uint32Array;
  /** The face of the part that each boundary triangle lies on. */
  faces: Uint32Array;
  /** With several bodies: the faces of the file that each of these numbers stands for. */
  sources?: number[][];
  minSicn: number;
};

type Exports = {
  memory: WebAssembly.Memory;
  cad_alloc(length: number): number;
  cad_free(block: number): void;
} & Record<"cad_mesh_step" | "cad_mesh_arena", (input: number, length: number, size: number, minSize: number, elementsPerCircle: number, maxNodes: number) => number>
  & Record<"cad_mesh_step_with" | "cad_mesh_arena_with", (input: number, length: number, options: number, optionsLength: number) => number>;

type Header = {
  refusal?: { code: string; message: string };
  nodes: number;
  tets: number;
  triangles: number;
  minSicn: number;
  coarsening: unknown;
  stretching: unknown;
  faceSizes?: { face: number; unused: string | null }[];
  faces?: number[][];
};

export const repositoryFile = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

// Optimised or not makes no difference to a mesh, only to the time it takes.
const file = process.env.MESHER_WASM ?? repositoryFile("libs/openfea-cad/target/mesher.wasm");
if (!existsSync(file)) throw new Error(`There is no ${file}. \`pnpm --filter @openfea/mesher build:wasm\` makes it.`);
const compiled = new WebAssembly.Module(readFileSync(file));

export function meshArena(name: string, sizes: MeshSizes): BodyMesh {
  return mesh("cad_mesh_arena", readFileSync(repositoryFile(`libs/openfea-mesher/qualification/bodies/${name}.arena.json`)), sizes);
}

export function meshStep(content: Uint8Array, sizes: MeshSizes, bodies?: Bodies): BodyMesh {
  return mesh("cad_mesh_step", content, sizes, bodies);
}

function mesh(call: "cad_mesh_step" | "cad_mesh_arena", content: Uint8Array, { size, minSize, elementsPerCircle, faceSizes = [] }: MeshSizes, bodies?: Bodies): BodyMesh {
  const exports = new WebAssembly.Instance(compiled, {}).exports as unknown as Exports;
  const given = (bytes: Uint8Array) => {
    const at = exports.cad_alloc(bytes.length);
    new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
    return at;
  };
  const input = given(content);
  const withOptions = () => {
    const options = new TextEncoder().encode(JSON.stringify({ size, minSize: minSize || undefined, elementsPerCircle: elementsPerCircle || undefined, faceSizes, bodies }));
    return exports[`${call}_with`](input, content.length, given(options), options.length);
  };
  const block = faceSizes.length || bodies ? withOptions() : exports[call](input, content.length, size, minSize, elementsPerCircle, 0);
  const [address, length] = new Uint32Array(exports.memory.buffer, block, 2) as unknown as [number, number];
  const answer = exports.memory.buffer.slice(address, address + length);
  exports.cad_free(block);
  const headerLength = new DataView(answer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(answer, 4, headerLength))) as Header;
  if (header.refusal) throw new Error(`The mesher refused the part at size ${size}: ${header.refusal.message}`);
  // Without a node limit the mesh has the size asked for, or there is none.
  if (header.coarsening || header.stretching) throw new Error(`The mesher changed the size of the elements at size ${size}.`);
  const unused = header.faceSizes?.filter((made) => made.unused);
  if (unused?.length) throw new Error(`The mesher did not apply ${JSON.stringify(unused)}.`);
  const nodes = 4 + headerLength;
  const tets = nodes + 24 * header.nodes;
  const triangles = tets + 40 * header.tets;
  const faces = triangles + 24 * header.triangles;
  return {
    coordinates: new Float64Array(answer, nodes, 3 * header.nodes),
    tets: new Uint32Array(answer, tets, 10 * header.tets),
    triangles: new Uint32Array(answer, triangles, 6 * header.triangles),
    faces: new Uint32Array(answer, faces, header.triangles),
    sources: header.faces,
    minSicn: header.minSicn
  };
}
