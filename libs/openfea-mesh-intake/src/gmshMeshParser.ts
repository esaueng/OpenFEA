// Builds the core volume mesh from gmsh's elements, read either from its API
// (our own meshes) or from msh 2.2 text (mesh files).
import type { ElementType, SurfaceFacetJson, SurfaceSetJson } from "@openfea/core";
import type { CoreVolumeMeshArtifact, SourceSelectionMetadata } from "./types";

export type GmshPhysicalName = {
  dimension: 2 | 3;
  tag: number;
  name: string;
};

/** Elements of one type on one entity and physical group. */
export type GmshElementBlock = {
  /** Msh element type: 2 and 9 are Tri3 and Tri6, 4 and 11 Tet4 and Tet10. */
  typeCode: number;
  physicalTag?: number;
  geometricTag?: number;
  /** Only on elements without tags, which are then a block each. */
  elementTag?: number;
  /** Node tags, element after element, in gmsh's node order. */
  nodes: ArrayLike<number>;
};

/** A mesh as gmsh numbers it, read from its API or from msh 2.2 text. */
export type GmshMesh = {
  nodeTags: ArrayLike<number>;
  /** Three per node tag, in the model's length unit. */
  coordinates: ArrayLike<number>;
  physicalNames: GmshPhysicalName[];
  blocks: GmshElementBlock[];
};

type OwnerFace = { element: number; elementFace: number; nodes: number[] };

const MAX_GMSH_TEXT_CHARACTERS = 64 * 1024 * 1024;
const MAX_GMSH_NODES = 500_000;
const MAX_GMSH_ELEMENTS = 2_000_000;

export type ParseOptions = {
  units?: "mm" | "m";
  sourceSelectionRefs?: Record<string, SourceSelectionMetadata>;
  diagnostics?: string[];
  source?: CoreVolumeMeshArtifact["metadata"]["source"];
};

function trimTrailingDots(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2e) end -= 1;
  return value.slice(0, end);
}

export class CoreCloudMeshingError extends Error {
  readonly code: string;
  readonly status: number;
  readonly diagnostics: unknown[];

  constructor(code: string, message: string, options: { status?: number; diagnostics?: unknown[] } = {}) {
    // Trailing dots are trimmed with a linear scan instead of /\.+$/, because
    // CodeQL flags the anchored quantifier as polynomial on untrusted input.
    super(`${trimTrailingDots(message)}. No estimate was used instead.`);
    this.name = "CoreCloudMeshingError";
    this.code = code;
    this.status = options.status ?? 422;
    this.diagnostics = options.diagnostics ?? [];
  }
}

/** Parse msh 2.2 text, such as a mesh file a user uploads. */
export function parseMshText(meshFile: string): GmshMesh {
  if (meshFile.length > MAX_GMSH_TEXT_CHARACTERS) throw new CoreCloudMeshingError("mesh-too-large", "The mesh is larger than the 64 MiB that can be read");
  const sections = gmshSections(meshFile);
  return {
    physicalNames: parsePhysicalNames(sections.get("PhysicalNames") ?? []),
    ...parseNodes(sections.get("Nodes") ?? []),
    blocks: parseElements(sections.get("Elements") ?? [])
  };
}

export function parseGmshMeshToCoreVolumeMesh(mesh: GmshMesh | string, options: ParseOptions = {}): CoreVolumeMeshArtifact {
  const { nodeTags, coordinates: gmshCoordinates, physicalNames, blocks } = typeof mesh === "string" ? parseMshText(mesh) : mesh;
  if (nodeTags.length > MAX_GMSH_NODES) throw new CoreCloudMeshingError("node-limit-exceeded", "The mesh has more than the 500,000 nodes that can be read");
  const physicalByKey = new Map(physicalNames.map((name) => [`${name.dimension}:${name.tag}`, name.name]));
  const isVolume = (block: GmshElementBlock) => elementType(block.typeCode) !== undefined;
  if (!blocks.some((block) => isVolume(block) && block.nodes.length > 0)) {
    throw new CoreCloudMeshingError("empty-volume-mesh", "The mesh has no elements inside the part");
  }

  const used = blocks.filter((block) => isVolume(block) || surfaceElementType(block.typeCode) !== undefined);
  const { coordinates, connectivities } = contiguousNodes(nodeTags, gmshCoordinates, used, options.units === "mm" ? 0.001 : 1);
  const volumeBlocks = used.flatMap((block, index) => isVolume(block) ? [{ ...block, nodes: connectivities[index]! }] : []);
  const surfaceBlocks = used.flatMap((block, index) => isVolume(block) ? [] : [{ ...block, nodes: connectivities[index]! }]);

  const onSurface = new Uint8Array(coordinates.length / 3);
  for (const { typeCode, nodes } of surfaceBlocks) {
    const stride = nodesPerElement(typeCode)!;
    for (let start = 0; start < nodes.length; start += stride) {
      for (let corner = 0; corner < 3; corner += 1) onSurface[nodes[start + corner]!] = 1;
    }
  }

  // null marks a face shared by two tetrahedra: inside the solid, so not a surface.
  const ownerFaces = new Map<string, OwnerFace | null>();
  const coreElements: Array<CoreVolumeMeshArtifact["elements"][number] & { physicalName: string }> = [];
  for (const { typeCode, physicalTag, nodes } of volumeBlocks) {
    const type = elementType(typeCode)!;
    const stride = nodesPerElement(typeCode)!;
    const physicalName = physicalNameFor(physicalByKey, 3, physicalTag) ?? "solid";
    for (let start = 0; start < nodes.length; start += stride) {
      const connectivity = remapGmshConnectivity(type, Array.from(nodes.subarray(start, start + stride)));
      ELEMENT_FACES[type].forEach((face, elementFace) => {
        // Most faces are deep inside the solid; only those between surface nodes can be on it.
        if (!onSurface[connectivity[face[0]!]!] || !onSurface[connectivity[face[1]!]!] || !onSurface[connectivity[face[2]!]!]) return;
        const faceNodes = face.map((localNode) => connectivity[localNode]!);
        const key = faceKey(faceNodes);
        ownerFaces.set(key, ownerFaces.has(key) ? null : { element: coreElements.length, elementFace, nodes: faceNodes });
      });
      coreElements.push({ type, connectivity, material: physicalName, physicalName });
    }
  }

  const surfaceFacets: SurfaceFacetJson[] = [];
  const surfaceFacetsByPhysicalName = new Map<string, number[]>();
  const facetByFaceKey = new Map<string, SurfaceFacetJson>();
  for (const { typeCode, physicalTag, geometricTag, elementTag, nodes } of surfaceBlocks) {
    const stride = nodesPerElement(typeCode)!;
    const physicalName = physicalNameFor(physicalByKey, 2, physicalTag) ?? `surface_${physicalTag ?? geometricTag ?? elementTag}`;
    const source = options.sourceSelectionRefs?.[physicalName] ?? {};
    for (let start = 0; start < nodes.length; start += stride) {
      const key = faceKey(nodes.subarray(start, start + 3));
      const owner = ownerFaces.get(key);
      if (!owner) continue;
      // A triangle repeats for every physical group it belongs to. The groups
      // share one facet, so a union of sets never counts its area twice.
      let facet = facetByFaceKey.get(key);
      if (!facet) {
        facet = {
          id: surfaceFacets.length,
          element: owner.element,
          elementFace: owner.elementFace,
          // The owner's face winding points out of the solid; the mesh's may not.
          nodes: owner.nodes,
          ...triangleGeometry(coordinates, owner.nodes),
          sourceFaceId: undefined,
          sourceSelectionRef: undefined
        };
        surfaceFacets.push(facet);
        facetByFaceKey.set(key, facet);
      }
      facet.sourceFaceId ??= source.sourceFaceId;
      facet.sourceSelectionRef ??= source.sourceSelectionRef;
      const group = surfaceFacetsByPhysicalName.get(physicalName);
      if (group) group.push(facet.id);
      else surfaceFacetsByPhysicalName.set(physicalName, [facet.id]);
    }
  }

  const surfaceSets: SurfaceSetJson[] = [...surfaceFacetsByPhysicalName.entries()].map(([name, facets]) => ({
    name,
    facets: [...new Set(facets)].sort((left, right) => left - right)
  }));
  const connectedComponentCount = connectedComponentCountForElements(coreElements, coordinates.length / 3);
  const quality = summarizeMeshQuality(coordinates, coreElements);

  return {
    nodes: { coordinates },
    elements: coreElements,
    surfaceFacets,
    surfaceSets,
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
    metadata: {
      source: options.source ?? "gmsh",
      nodeCount: coordinates.length / 3,
      elementCount: coreElements.length,
      surfaceFacetCount: surfaceFacets.length,
      physicalGroups: physicalNames.map((name) => ({
        dimension: name.dimension,
        tag: name.tag,
        name: name.name,
        entityCount: name.dimension === 2
          ? surfaceFacetsByPhysicalName.get(name.name)?.length ?? 0
          : coreElements.filter((element) => element.physicalName === name.name).length
      })),
      connectedComponentCount,
      meshQuality: quality,
      diagnostics: options.diagnostics ?? [],
      units: "m"
    }
  };
}

function gmshSections(meshFile: string): Map<string, string[]> {
  const lines = meshFile.split(/\r?\n/);
  const sections = new Map<string, string[]>();
  let current: string | undefined;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const sectionStart = line.match(/^\$([A-Za-z]+)$/);
    if (sectionStart && !line.startsWith("$End")) {
      current = sectionStart[1];
      sections.set(current!, []);
      continue;
    }
    if (line.startsWith("$End")) {
      current = undefined;
      continue;
    }
    if (current) sections.get(current)?.push(line);
  }
  return sections;
}

function parsePhysicalNames(lines: string[]): GmshPhysicalName[] {
  const count = Number.parseInt(lines[0] ?? "0", 10);
  const names: GmshPhysicalName[] = [];
  for (const line of lines.slice(1, count + 1)) {
    const match = line.match(/^(\d+)\s+(\d+)\s+"(.+)"$/);
    if (!match) continue;
    const dimension = Number.parseInt(match[1]!, 10);
    if (dimension !== 2 && dimension !== 3) continue;
    names.push({
      dimension,
      tag: Number.parseInt(match[2]!, 10),
      name: match[3]!
    });
  }
  return names;
}

function parseNodes(lines: string[]): Pick<GmshMesh, "nodeTags" | "coordinates"> {
  const count = Number.parseInt(lines[0] ?? "0", 10);
  if (!Number.isInteger(count) || count < 0 || count > MAX_GMSH_NODES) throw new CoreCloudMeshingError("node-limit-exceeded", "The mesh has more than the 500,000 nodes that can be read");
  const nodeTags: number[] = [];
  const coordinates: number[] = [];
  for (const line of lines.slice(1, count + 1)) {
    const parts = line.split(/\s+/);
    const id = Number.parseInt(parts[0] ?? "", 10);
    const [x, y, z] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    if (!Number.isInteger(id) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new CoreCloudMeshingError("invalid-node", `Invalid Gmsh node line: ${line}`);
    }
    nodeTags.push(id);
    coordinates.push(x, y, z);
  }
  return { nodeTags, coordinates };
}

function parseElements(lines: string[]): GmshElementBlock[] {
  const count = Number.parseInt(lines[0] ?? "0", 10);
  if (!Number.isInteger(count) || count < 0 || count > MAX_GMSH_ELEMENTS) throw new CoreCloudMeshingError("element-limit-exceeded", "The mesh has more than the 2,000,000 elements that can be read");
  const blocks: Array<GmshElementBlock & { nodes: number[] }> = [];
  for (const line of lines.slice(1, count + 1)) {
    const parts = line.split(/\s+/).map((part) => Number.parseInt(part, 10));
    const id = parts[0];
    const typeCode = parts[1];
    const tagCount = parts[2] ?? 0;
    if (!Number.isInteger(id) || !Number.isInteger(typeCode) || !Number.isInteger(tagCount)) {
      throw new CoreCloudMeshingError("invalid-element", `Invalid Gmsh element line: ${line}`);
    }
    const stride = nodesPerElement(typeCode!);
    if (stride === undefined) continue;
    const [physicalTag, geometricTag] = parts.slice(3, 3 + Math.min(tagCount, 2));
    const nodes = parts.slice(3 + tagCount);
    if (nodes.length !== stride) throw new CoreCloudMeshingError("invalid-element", `Invalid Gmsh element line: ${line}`);
    const block = blocks.at(-1);
    if (block && physicalTag !== undefined && block.typeCode === typeCode && block.physicalTag === physicalTag && block.geometricTag === geometricTag) {
      block.nodes.push(...nodes);
    } else {
      blocks.push({ typeCode: typeCode!, physicalTag, geometricTag, elementTag: id, nodes });
    }
  }
  return blocks;
}

/**
 * Number the nodes the blocks use from zero, in tag order, and rewrite the
 * blocks in those numbers.
 */
function contiguousNodes(nodeTags: ArrayLike<number>, coordinates: ArrayLike<number>, blocks: readonly GmshElementBlock[], scale: number): { coordinates: number[]; connectivities: Uint32Array[] } {
  const positionByTag = new Map<number, number>();
  for (let position = 0; position < nodeTags.length; position += 1) positionByTag.set(nodeTags[position]!, position);
  const isUsed = new Uint8Array(nodeTags.length);
  const connectivities = blocks.map(({ nodes }) => Uint32Array.from(nodes, (tag) => {
    const position = positionByTag.get(tag);
    if (position === undefined) throw new CoreCloudMeshingError("missing-node", `Gmsh element referenced missing node ${tag}`);
    isUsed[position] = 1;
    return position;
  }));
  const order = Array.from(isUsed.keys()).filter((position) => isUsed[position]).sort((left, right) => nodeTags[left]! - nodeTags[right]!);
  const indexByPosition = new Uint32Array(nodeTags.length);
  const contiguous: number[] = [];
  order.forEach((position, index) => {
    indexByPosition[position] = index;
    for (let axis = 0; axis < 3; axis += 1) contiguous.push(coordinates[position * 3 + axis]! * scale);
  });
  for (const nodes of connectivities) {
    for (let entry = 0; entry < nodes.length; entry += 1) nodes[entry] = indexByPosition[nodes[entry]!]!;
  }
  return { coordinates: contiguous, connectivities };
}

function nodesPerElement(typeCode: number): number | undefined {
  const type = elementType(typeCode) ?? surfaceElementType(typeCode);
  return type === undefined ? undefined : NODES_PER_ELEMENT[type];
}

const NODES_PER_ELEMENT = { Tet4: 4, Tet10: 10, Tri3: 3, Tri6: 6 } as const;

function elementType(typeCode: number): ElementType | undefined {
  if (typeCode === 4) return "Tet4";
  if (typeCode === 11) return "Tet10";
  return undefined;
}

// Gmsh orders Tet10 midside nodes as (0,1),(1,2),(0,2),(0,3),(2,3),(1,3); the core
// convention (VTK) expects (0,1),(1,2),(0,2),(0,3),(1,3),(2,3) — swap nodes 8 and 9.
function remapGmshConnectivity(type: ElementType, nodes: number[]): number[] {
  if (type !== "Tet10" || nodes.length !== 10) return nodes;
  const remapped = [...nodes];
  remapped[8] = nodes[9]!;
  remapped[9] = nodes[8]!;
  return remapped;
}

function surfaceElementType(typeCode: number): "Tri3" | "Tri6" | undefined {
  if (typeCode === 2) return "Tri3";
  if (typeCode === 9) return "Tri6";
  return undefined;
}

function physicalNameFor(physicalByKey: Map<string, string>, dimension: 2 | 3, tag: number | undefined): string | undefined {
  return tag === undefined ? undefined : physicalByKey.get(`${dimension}:${tag}`);
}

/** Local nodes of each face, wound so that its normal points out of the element. */
const ELEMENT_FACES: Record<ElementType, readonly (readonly number[])[]> = {
  Tet10: [
    [1, 2, 3, 5, 9, 8],
    [0, 3, 2, 7, 9, 6],
    [0, 1, 3, 4, 8, 7],
    [0, 2, 1, 6, 5, 4]
  ],
  Tet4: [
    [1, 2, 3],
    [0, 3, 2],
    [0, 1, 3],
    [0, 2, 1]
  ]
};

function faceKey(nodes: ArrayLike<number>): string {
  return [nodes[0]!, nodes[1]!, nodes[2]!].sort((left, right) => left - right).join(":");
}

function triangleGeometry(coordinates: number[], nodes: number[]): { area: number; normal: [number, number, number]; center: [number, number, number] } {
  const a = coordinateAt(coordinates, nodes[0]!);
  const b = coordinateAt(coordinates, nodes[1]!);
  const c = coordinateAt(coordinates, nodes[2]!);
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross: [number, number, number] = [
    ab[1]! * ac[2]! - ab[2]! * ac[1]!,
    ab[2]! * ac[0]! - ab[0]! * ac[2]!,
    ab[0]! * ac[1]! - ab[1]! * ac[0]!
  ];
  const length = Math.hypot(...cross);
  return {
    area: length / 2,
    normal: length > 0 ? [cross[0]! / length, cross[1]! / length, cross[2]! / length] : [0, 0, 0],
    center: [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3
    ]
  };
}

function coordinateAt(coordinates: number[], node: number): [number, number, number] {
  return [coordinates[node * 3] ?? 0, coordinates[node * 3 + 1] ?? 0, coordinates[node * 3 + 2] ?? 0];
}

/** Union-find over the nodes: elements that share one are connected. */
function connectedComponentCountForElements(elements: Array<{ connectivity: number[] }>, nodeCount: number): number {
  const parent = new Int32Array(nodeCount).fill(-1);
  const find = (node: number): number => {
    let root = node;
    while (parent[root]! !== root) root = parent[root]!;
    while (parent[node]! !== root) {
      const next = parent[node]!;
      parent[node] = root;
      node = next;
    }
    return root;
  };
  let componentCount = 0;
  for (const { connectivity } of elements) {
    for (const node of connectivity) {
      if (parent[node] === -1) {
        parent[node] = node;
        componentCount += 1;
      }
      const [first, own] = [find(connectivity[0]!), find(node)];
      if (first !== own) {
        parent[own] = first;
        componentCount -= 1;
      }
    }
  }
  return componentCount;
}

function summarizeMeshQuality(coordinates: number[], elements: Array<{ type: ElementType; connectivity: number[] }>): CoreVolumeMeshArtifact["metadata"]["meshQuality"] {
  // Tet10 corner nodes are the leading four entries, so the corner-tet volume works for both types.
  let minTetVolume = Number.POSITIVE_INFINITY;
  let maxTetVolume = Number.NEGATIVE_INFINITY;
  let invertedElementCount = 0;
  for (const element of elements) {
    const volume = tet4Volume(coordinates, element.connectivity);
    // Keep each Math call bounded: spreading a production-sized volume array
    // can exceed the JavaScript engine's argument limit and overflow the stack.
    minTetVolume = Math.min(minTetVolume, volume);
    maxTetVolume = Math.max(maxTetVolume, volume);
    if (!Number.isFinite(volume) || volume <= 0) invertedElementCount += 1;
  }
  return {
    minTetVolume: elements.length ? minTetVolume : 0,
    maxTetVolume: elements.length ? maxTetVolume : 0,
    invertedElementCount
  };
}

function tet4Volume(coordinates: number[], nodes: number[]): number {
  const a = coordinateAt(coordinates, nodes[0]!);
  const b = coordinateAt(coordinates, nodes[1]!);
  const c = coordinateAt(coordinates, nodes[2]!);
  const d = coordinateAt(coordinates, nodes[3]!);
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const cax = c[0] - a[0];
  const cay = c[1] - a[1];
  const caz = c[2] - a[2];
  const dax = d[0] - a[0];
  const day = d[1] - a[1];
  const daz = d[2] - a[2];
  return (bax * (cay * daz - caz * day) - bay * (cax * daz - caz * dax) + baz * (cax * day - cay * dax)) / 6;
}

export function parseCoreVolumeMeshJson(text: string): CoreVolumeMeshArtifact {
  const parsed = JSON.parse(text) as CoreVolumeMeshArtifact;
  if (!parsed.nodes?.coordinates || !Array.isArray(parsed.elements)) {
    throw new CoreCloudMeshingError("invalid-uploaded-mesh", "Uploaded mesh JSON is not a CoreVolumeMeshArtifact");
  }
  return parsed;
}
