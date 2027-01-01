/** Calls the mesher as the app does: the file that the app ships, a document or a STEP file in, a ten-node mesh out. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCadReader, type BodySelection, type MeshStepOptions, type SolidMesh } from "@openfea/cad";

/** Sizes in the unit of the part. Zero stands for the default of the mesher. */
export type MeshSizes = Required<Pick<MeshStepOptions, "size" | "minSize" | "elementsPerCircle">> & Pick<MeshStepOptions, "faceSizes">;

export type BodyMesh = Pick<SolidMesh, "coordinates" | "tets" | "triangles" | "faces" | "sources" | "bodies" | "hiddenFaces" | "tetBodies" | "walls" | "minSicn">;

export const repositoryFile = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

const reader = await createCadReader(readFileSync(repositoryFile("libs/openfea-cad/src/generated/cad.wasm")));

export function meshArena(name: string, sizes: MeshSizes): BodyMesh {
  return ofThatSize(reader.meshArena(readFileSync(repositoryFile(`libs/openfea-mesher/qualification/bodies/${name}.arena.json`)), sizes), sizes);
}

export function meshStep(content: Uint8Array, sizes: MeshSizes, bodies?: BodySelection): BodyMesh {
  return ofThatSize(reader.meshStep(content, { ...sizes, bodies }), sizes);
}

/** Without a node limit the mesh has the size asked for, or there is none. */
export function ofThatSize(mesh: SolidMesh, { size }: MeshSizes): BodyMesh {
  if (mesh.coarsening || mesh.stretching) throw new Error(`The mesher changed the size of the elements at size ${size}.`);
  const unused = mesh.faceSizes.filter((made) => made.unused);
  if (unused.length) throw new Error(`The mesher did not apply ${JSON.stringify(unused)}.`);
  return mesh;
}
