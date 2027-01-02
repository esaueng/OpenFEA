import { CadRefusal, createArenaMesher, type CadReader, type CadRefusalCode, type SolidMesh } from "@openfea/cad";
import { MESH_QUALITY_REJECT_MIN_SICN, MESH_QUALITY_WARN_MIN_SICN } from "@openfea/mesh-intake";
import type { Body, EngineErrorCode, EngineWarning, FaceSizeMade, LengthUnit, Mesh, Mesher, MeshOptions, Stretched } from "./api";
import { checksumOf } from "./checksum";
import { EngineError, messageOf } from "./errors";
import { LEAST_NODES } from "./estimate";
import { engineInfo } from "./info";
import { moduleOf } from "./wasm";

const MM_PER_UNIT: Record<LengthUnit, number> = { mm: 1, cm: 10, m: 1000, inch: 25.4 };

export const DEFAULT_MAX_NODES = 100_000;

/** From here on a part is too stiff to keep quiet about it. */
const TOO_STIFF = 0.05;

export async function createMesher(wasm: BufferSource | WebAssembly.Module): Promise<Mesher> {
  const { meshArena } = await createArenaMesher(await moduleOf(wasm, "mesher"));
  return { mesh: (body, options) => meshBody(meshArena, body, options) };
}

export function meshBody(meshArena: CadReader["meshArena"], { arena, unit }: Body, options: MeshOptions): Mesh {
  if (!Object.hasOwn(MM_PER_UNIT, unit)) throw invalid("unit", "The unit of the body has to be mm, cm, m or inch.");
  if (!(arena instanceof Uint8Array)) throw new EngineError("unreadable-body", "The body has to be the bytes that serializeSolids returns.");
  checkOptions(options);
  const mm = MM_PER_UNIT[unit];
  const { sizeMm, minSizeMm, elementsPerCircle, faceSizes = [], maxNodes = DEFAULT_MAX_NODES } = options;
  let made: SolidMesh;
  try {
    made = meshArena(arena, {
      size: sizeMm / mm,
      ...(minSizeMm === undefined ? {} : { minSize: minSizeMm / mm }),
      ...(elementsPerCircle === undefined ? {} : { elementsPerCircle }),
      maxNodes,
      faceSizes: faceSizes.map((entry) => ({ face: entry.face, size: entry.sizeMm / mm }))
    });
  } catch (error) {
    throw meshError(error);
  }
  return meshOf(made, mm, options);
}

function checkOptions({ sizeMm, minSizeMm, elementsPerCircle, faceSizes, maxNodes }: MeshOptions): void {
  const isLength = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (!isLength(sizeMm)) throw invalid("sizeMm", "The size of the elements has to be above 0 mm.");
  if (minSizeMm !== undefined && !(isLength(minSizeMm) && minSizeMm <= sizeMm)) throw invalid("minSizeMm", "The least size has to be above 0 mm and not above the size of the elements.");
  if (elementsPerCircle !== undefined && !(Number.isFinite(elementsPerCircle) && elementsPerCircle >= 3)) throw invalid("elementsPerCircle", "A circle needs at least 3 elements.");
  if (maxNodes !== undefined && !(Number.isSafeInteger(maxNodes) && maxNodes >= LEAST_NODES && maxNodes < 2 ** 32)) throw invalid("maxNodes", `The most nodes have to be a whole number of at least ${LEAST_NODES}.`);
  if (faceSizes !== undefined && !Array.isArray(faceSizes)) throw invalid("faceSizes", "The sizes on faces have to be a list.");
  faceSizes?.forEach((entry, at) => {
    if (!isFaceNumber(entry?.face)) throw invalid(`faceSizes[${at}].face`, "A face has to be a whole number from 0.");
    if (!isLength(entry.sizeMm)) throw invalid(`faceSizes[${at}].sizeMm`, "The size on a face has to be above 0 mm.");
  });
}

export const isFaceNumber = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < 2 ** 32;

const invalid = (path: string, message: string) => new EngineError("invalid-mesh-options", message, { path });

/** Each takes the words of the mesher. Places and lengths in them are in the unit of the body. */
const REFUSALS: Partial<Record<CadRefusalCode, [EngineErrorCode, (why: string) => string]>> = {
  unreadable: ["unreadable-body", (why) => `The mesher cannot read this body: ${why}.`],
  "too-large": ["mesh-too-large", (why) => `The part needs a larger mesh than is allowed: ${why}. Use larger elements, or take small details off the part.`],
  unmeshed: ["mesh-failed", (why) => `The part could not be meshed: ${why}. Try smaller or larger elements, or take small details off the part.`],
  stopped: ["mesher-fault", () => "The mesher broke down on this part. Try smaller or larger elements."]
};

function meshError(error: unknown): EngineError {
  if (!(error instanceof CadRefusal)) return new EngineError("mesher-fault", "The mesher broke down on this part.", { cause: messageOf(error) });
  const face = /\bface (\d+) has no triangles/.exec(error.message)?.[1];
  if (face !== undefined) return new EngineError("face-not-meshed", notMeshed([Number(face)]), { faces: [Number(face)], cause: error.message });
  const [code, sentence] = REFUSALS[error.code] ?? ["unsupported-body", (why: string) => `This part cannot be meshed here: ${why}.`];
  return new EngineError(code, sentence(readable(error.message)), { cause: `${error.code}: ${error.message}` });
}

const notMeshed = (faces: readonly number[]) => `The mesh has no elements on ${faces.length === 1 ? `face ${faces[0]}` : `faces ${faces.join(", ")}`} of the part. Try smaller elements.`;

/** Places and lengths come with all their digits. */
const readable = (words: string) => words.replace(/\.$/, "").slice(0, 600)
  .replace(/-?\d+\.\d{3,}(?:e[+-]?\d+)?/g, (number) => String(Number(Number(number).toPrecision(3))));

function meshOf(made: SolidMesh, mm: number, { sizeMm, faceSizes: asked = [] }: MeshOptions): Mesh {
  const { faceCount, minSicn, coarsening, stretching } = made;
  if (faceCount === undefined) throw new EngineError("mesher-fault", "The mesher did not say how many faces the part has.");
  const met = new Uint8Array(faceCount);
  for (const face of made.faces) met[face] = 1;
  const bare = Array.from(met.keys()).filter((face) => !met[face]);
  if (bare.length) throw new EngineError("face-not-meshed", notMeshed(bare), { faces: bare });
  if (!(minSicn >= MESH_QUALITY_REJECT_MIN_SICN)) {
    throw new EngineError("mesh-quality", "The worst element of the mesh is almost flat, so the mesh was not used. Try smaller or larger elements, or remove thin slivers from the part.", { minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
  }
  const mesh: Mesh = {
    format: 1,
    engine: engineInfo.id,
    // Copies, because all arrays of the mesher lie in one buffer, which could be handed over only once.
    nodesMm: mm === 1 ? made.coordinates.slice() : made.coordinates.map((value) => value * mm),
    elements: made.tets.slice(),
    triangles: made.triangles.slice(),
    triangleFaces: made.faces.slice(),
    faceCount,
    minSicn,
    coarsened: coarsening && { requestedSizeMm: sizeMm, usedSizeMm: coarsening.usedSize * mm },
    stretched: stretching && { factor: stretching.factor, twist: stretching.twist, walls: stretching.walls, panel: stretching.panel },
    straightEdges: made.straightened.map(({ faces, at, by }) => ({ faces, atMm: [at[0] * mm, at[1] * mm, at[2] * mm], offByMm: by * mm })),
    faceSizes: made.faceSizes.map(({ face, usedSize, unused }, at): FaceSizeMade => ({
      face,
      requestedSizeMm: asked[at]!.sizeMm,
      usedSizeMm: usedSize === null ? null : usedSize * mm,
      // A face without triangles ended this above.
      unused: unused === "not-meshed" ? null : unused
    })),
    warnings: [],
    checksum: ""
  };
  if (!mesh.nodesMm.every(Number.isFinite)) throw new EngineError("mesher-fault", "The mesher broke down on this part.", { cause: "a node without a place" });
  mesh.warnings = meshWarnings(mesh);
  mesh.checksum = checksumOf(mesh);
  return mesh;
}

function meshWarnings({ minSicn, coarsened, stretched, straightEdges, faceSizes }: Mesh): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (minSicn < MESH_QUALITY_WARN_MIN_SICN) {
    warnings.push({ code: "low-quality", message: `The worst element is rather flat (shape ${minSicn.toFixed(2)}, better above ${MESH_QUALITY_WARN_MIN_SICN}). Results near it can be less accurate. Another size may help.` });
  }
  if (coarsened) {
    warnings.push({ code: "coarsened", message: `The elements are ${short(coarsened.usedSizeMm)} mm long instead of ${short(coarsened.requestedSizeMm)} mm, so that the mesh stays within its largest size.` });
  }
  if (stretched) warnings.push(...stiffness(stretched));
  if (straightEdges.length) {
    warnings.push({
      code: "straight-edges",
      message: `${straightEdges.length === 1 ? "One edge" : `${straightEdges.length} edges`} of the mesh on curved faces stayed straight, up to ${short(Math.max(...straightEdges.map(({ offByMm }) => offByMm)))} mm off the face. Stresses there are less accurate.`,
      faces: facesOf(straightEdges.flatMap(({ faces }) => faces))
    });
  }
  const unused = faceSizes.filter(({ usedSizeMm }) => usedSizeMm === null);
  if (unused.length) {
    warnings.push({ code: "face-size-unused", message: `The sizes asked for on ${unused.length === 1 ? "a face" : `${unused.length} faces`} had no effect.`, faces: facesOf(unused.map(({ face }) => face)) });
  }
  return warnings;
}

function stiffness({ twist, walls }: Stretched): EngineWarning[] {
  const percent = (share: number) => `${Math.round(100 * share)}%`;
  return [
    ...(twist >= TOO_STIFF ? [`Long elements make the part up to ${percent(twist)} too stiff in twist. Where a load twists it, it turns further than shown.`] : []),
    ...(walls >= TOO_STIFF ? [`Long elements make thin walls up to ${percent(walls)} too stiff where they bend across the part. Where something presses on such a wall, it bends further than shown and its stress is higher.`] : [])
  ].map((message) => ({ code: "stiff-mesh", message }));
}

const facesOf = (faces: readonly number[]) => [...new Set(faces)].sort((left, right) => left - right);

const short = (length: number) => String(Number(length.toPrecision(3)));
