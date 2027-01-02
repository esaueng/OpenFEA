// OpenFEA engine, https://github.com/esaueng/OpenFEA. Apache-2.0, see LICENSE and THIRD_PARTY_NOTICES.md.
// Built by libs/openfea-engine/scripts/build.mjs from the files named below. Do not edit.

// libs/openfea-engine/src/errors.ts
var EngineError = class extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
  code;
  details;
  name = "EngineError";
};
var messageOf = (error) => error instanceof Error ? error.message : String(error);

// packages/kernel/dist/host/device.js
function deviceMemoryBytes() {
  return void 0;
}

// packages/kernel/dist/memory.js
var ADDRESSABLE_BYTES = 4 * 2 ** 30;
var allowedBytes = Infinity;
function setKernelMemoryBudget(bytes) {
  allowedBytes = bytes;
}
function kernelMemoryBudget() {
  return Math.min(ADDRESSABLE_BYTES, allowedBytes, (deviceMemoryBytes() ?? Infinity) / 2);
}

// packages/solver-cpu/dist/limits.js
var DEFAULT_LOAD_STEPS = { yielding: 10, contactOnly: 1 };
var SMALLER_MESH = "a coarser mesh, or a fine mesh only where it matters (local sizes)";
var LARGEST_MODEL_DOFS = { multigrid: 1e6, factorization: 5e5 };
var SMALL_DEVICE_DOFS = 15e4;
var FULL_SIZE_DEVICE_BYTES = 8 * 2 ** 30;
var STRUCTURAL_MAX_DOFS = {
  multigrid: structuralDofCeiling("multigrid"),
  factorization: structuralDofCeiling("factorization")
};
var DEFAULT_STRUCTURAL_MAX_DOFS = STRUCTURAL_MAX_DOFS.multigrid;
var DEFAULT_THERMAL_MAX_DOFS = Math.floor(Math.max(DEFAULT_STRUCTURAL_MAX_DOFS, LARGEST_MODEL_DOFS.factorization) / 3);
function structuralDofCeiling(solver) {
  const largest3 = LARGEST_MODEL_DOFS[solver];
  const share = (deviceMemoryBytes() ?? FULL_SIZE_DEVICE_BYTES) / FULL_SIZE_DEVICE_BYTES;
  return Math.min(largest3, Math.max(SMALL_DEVICE_DOFS, share * largest3));
}
function structuralDofCount(model) {
  return Math.floor(model.nodes.coordinates.length / 3) * 3;
}
function boundedStructuralMaxDofs(requested, solver) {
  return Math.min(positiveInteger(requested) ?? Infinity, STRUCTURAL_MAX_DOFS[solver]);
}
function boundedThermalMaxDofs(requested) {
  const requestedLimit = positiveInteger(requested);
  return requestedLimit === void 0 ? DEFAULT_THERMAL_MAX_DOFS : Math.min(requestedLimit, DEFAULT_THERMAL_MAX_DOFS);
}
function structuralDofLimitError(dofs, maxDofs) {
  return dofs > maxDofs ? { code: "max-dofs-exceeded", message: `The mesh has ${count(dofs / 3)} nodes, more than the ${count(Math.floor(maxDofs / 3))} that can be solved here. Use ${SMALLER_MESH}.` } : void 0;
}
function loadCaseLimitError(dofs, maxDofs) {
  return {
    code: "max-dofs-exceeded",
    message: `The mesh has ${count(dofs / 3)} nodes, more than the ${count(Math.floor(maxDofs / 3))} that can be solved with more than ${MULTIGRID_SOLVES} load cases. Switch some off, or use ${SMALLER_MESH}.`
  };
}
var BYTES_PER_ENTRY = 12;
var WORKING_BYTES_PER_UNKNOWN = 256;
function directSolveBytes(factorBytes, unknowns, matrixEntries) {
  return factorBytes + BYTES_PER_ENTRY * matrixEntries + WORKING_BYTES_PER_UNKNOWN * unknowns;
}
function multigridBytes(unknowns, matrixEntries) {
  return 14 * matrixEntries + 1250 * unknowns;
}
var MULTIGRID_UNKNOWNS = 3e4;
var MULTIGRID_SOLVES = 10;
function prefersMultigrid(unknowns, solveCount) {
  return unknowns >= MULTIGRID_UNKNOWNS && staticStudySolver(solveCount) === "multigrid";
}
function staticStudySolver(loadCaseCount) {
  return loadCaseCount <= MULTIGRID_SOLVES ? "multigrid" : "factorization";
}
var MOST_COMPACT = 0.0962;
function estimateFactorCost(dofs, { volume, surfaceArea: surfaceArea2, diagonal }) {
  const compactness = Math.min(volume / (surfaceArea2 * diagonal), MOST_COMPACT);
  const shape = compactness > 0 ? compactness : MOST_COMPACT;
  return {
    factorBytes: 381 * dofs ** (4 / 3) * shape ** 0.353,
    factorFlops: 148 * dofs ** 2 * shape ** 0.885
  };
}
var TET10_ENTRIES_PER_ROW = 80;
var ESTIMATE_MARGIN = 0.8;
function structuralDofBudget(part, solver) {
  const available = ESTIMATE_MARGIN * kernelMemoryBudget();
  const fits = (dofs) => {
    const entries = TET10_ENTRIES_PER_ROW * dofs;
    const factorized = directSolveBytes(estimateFactorCost(dofs, part).factorBytes, dofs, entries);
    return available >= (solver === "multigrid" ? Math.min(multigridBytes(dofs, entries), factorized) : factorized);
  };
  let low = 0;
  let high = STRUCTURAL_MAX_DOFS[solver];
  if (fits(high))
    return high;
  while (high - low > 100) {
    const middle = Math.round((low + high) / 2);
    if (fits(middle))
      low = middle;
    else
      high = middle;
  }
  return low;
}
function count(value) {
  return value.toLocaleString("en-US");
}
function positiveInteger(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : void 0;
}

// libs/openfea-engine/src/estimate.ts
var DEFAULT_MAX_UNKNOWNS = 3e5;
var DEFAULT_MAX_MEMORY_BYTES = 2 * 2 ** 30;
var LEAST_NODES = 10;
var ENTRIES_PER_UNKNOWN = 80;
var BYTES_OUTSIDE_KERNEL = 3500;
var CUBE = { volume: 1, surfaceArea: 6, diagonal: Math.sqrt(3) };
function estimateSolve(mesh, limits = {}) {
  const maxUnknowns = Math.min(positive(limits.maxUnknowns ?? DEFAULT_MAX_UNKNOWNS, "maxUnknowns"), LARGEST_MODEL_DOFS.multigrid);
  const maxMemoryBytes = positive(limits.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES, "maxMemoryBytes");
  const unknowns = mesh.nodesMm.length;
  const memoryBytes = solveBytes(unknowns);
  const mostNodes = Math.floor(mostUnknowns(maxUnknowns, maxMemoryBytes) / 3);
  const maxNodes = mostNodes < LEAST_NODES ? 0 : mostNodes;
  const share = unknowns / 3 / Math.max(maxNodes, 1);
  return {
    unknowns,
    memoryBytes,
    fits: unknowns <= maxUnknowns && memoryBytes <= maxMemoryBytes,
    limit: {
      maxUnknowns,
      maxMemoryBytes,
      maxNodes,
      // The nodes of a compact part go with the third power of the size, those of a thin one with the second.
      // This takes the one that leaves room.
      sizeFactor: share > 1 ? share ** (1 / 2) : share ** (1 / 3)
    }
  };
}
function positive(value, name) {
  if (typeof value !== "number" || !(value > 0)) throw new EngineError("invalid-solve-options", `The limit ${name} has to be above 0.`, { path: name });
  return value;
}
function solveBytes(unknowns) {
  return Math.round(BYTES_OUTSIDE_KERNEL * unknowns + kernelBytes(unknowns));
}
function kernelBytes(unknowns) {
  const factorized = (count2) => directSolveBytes(estimateFactorCost(count2, CUBE).factorBytes, count2, ENTRIES_PER_UNKNOWN * count2);
  return prefersMultigrid(unknowns, 1) ? Math.max(multigridBytes(unknowns, ENTRIES_PER_UNKNOWN * unknowns), factorized(largestFactorized())) : factorized(unknowns);
}
function largestFactorized() {
  let [low, high] = [0, LARGEST_MODEL_DOFS.multigrid];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (prefersMultigrid(middle, 1)) high = middle;
    else low = middle;
  }
  return low;
}
function mostUnknowns(maxUnknowns, maxMemoryBytes) {
  if (solveBytes(maxUnknowns) <= maxMemoryBytes) return Math.floor(maxUnknowns);
  let [low, high] = [0, Math.floor(maxUnknowns)];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (solveBytes(middle) <= maxMemoryBytes) low = middle;
    else high = middle;
  }
  return low;
}

// libs/openfea-engine/src/info.ts
var VERSION = "0.1.0";
var ID = "bc26fdab74beaea3b45c960ebbdbdd1953c8fdecafb1eaf84bdcaa2b06944f7e";
var REMUS_COMMIT = "e7e8fd1b3b451bbe5e2b0f2926d9c6a0356ede74";
var engineInfo = { version: VERSION, id: ID, remusCommit: REMUS_COMMIT };
var WASM_HASHES = { mesher: "14e2577e5ea62089a3d61113976342252cc04d5661491332230ead799cab0832", solver: "25b1c90690665a7607779f5bd2307e004ae78f99d1c22345e09841c0a139368c" };

// libs/openfea-cad/src/index.ts
var CadRefusal = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "CadRefusal";
  }
  code;
};
async function createArenaMesher(source) {
  const answerTo = callsOf(await moduleOf(source));
  return { meshArena: (content, options) => meshWith(answerTo, "cad_mesh_arena", content, options) };
}
async function moduleOf(source) {
  return source instanceof WebAssembly.Module ? source : WebAssembly.compile(source);
}
function callsOf(module) {
  let exports = null;
  return (content, call) => {
    exports ??= new WebAssembly.Instance(module, {}).exports;
    const { memory, cad_free } = exports;
    try {
      const block = call(exports, given(exports, content));
      const [address, length2] = new Uint32Array(memory.buffer, block, 2);
      const answer = memory.buffer.slice(address, address + length2);
      cad_free(block);
      return answer;
    } catch (error) {
      if (error instanceof CadRefusal) throw error;
      exports = null;
      throw new CadRefusal("stopped", error instanceof Error ? error.message : String(error));
    }
  };
}
function meshWith(answerTo, call, content, options) {
  return decodeMesh(answerTo(content, (exported, input) => {
    const { size, minSize = 0, elementsPerCircle = 0, maxNodes = 0, faceSizes, bodies } = options;
    if (!faceSizes?.length && !bodies) return exported[call](input, content.byteLength, size, minSize, elementsPerCircle, maxNodes);
    const document = new TextEncoder().encode(JSON.stringify({ size, minSize: minSize || void 0, elementsPerCircle: elementsPerCircle || void 0, maxNodes: maxNodes || void 0, faceSizes, bodies }));
    return exported[`${call}_with`](input, content.byteLength, given(exported, document), document.byteLength);
  }));
}
function given({ memory, cad_alloc }, bytes) {
  const at = cad_alloc(bytes.byteLength);
  if (!at) throw new CadRefusal("too-large", "no memory for the file");
  new Uint8Array(memory.buffer, at, bytes.byteLength).set(bytes);
  return at;
}
function headerOf(answer) {
  const length2 = new DataView(answer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(answer, 4, length2)));
  if (header.refusal) throw new CadRefusal(header.refusal.code, header.refusal.message);
  return { header, start: 4 + length2 };
}
function decodeMesh(answer) {
  const { header, start } = headerOf(answer);
  const { nodes, tets, triangles, faceCount, minSicn, coarsening, stretching, straightened, faceSizes = [], faces, bodies, hiddenFaces, walls, lines, joined } = header;
  const tetStart = start + 24 * nodes;
  const triangleStart = tetStart + 40 * tets;
  const faceStart = triangleStart + 24 * triangles;
  return {
    coordinates: new Float64Array(answer, start, 3 * nodes),
    tets: new Uint32Array(answer, tetStart, 10 * tets),
    triangles: new Uint32Array(answer, triangleStart, 6 * triangles),
    faces: new Uint32Array(answer, faceStart, triangles),
    ...faceCount !== void 0 && { faceCount },
    ...bodies && { sources: faces, bodies, tetBodies: new Uint32Array(answer, faceStart + 4 * triangles, tets), hiddenFaces },
    ...walls && { walls },
    ...lines && { lines },
    ...joined && { joined },
    minSicn,
    coarsening,
    stretching,
    straightened,
    faceSizes
  };
}

// libs/openfea-mesh-intake/src/gmshMeshParser.ts
var MAX_GMSH_TEXT_CHARACTERS = 64 * 1024 * 1024;
var MAX_GMSH_NODES = 5e5;
var MAX_GMSH_ELEMENTS = 2e6;
function trimTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) end -= 1;
  return value.slice(0, end);
}
var CoreCloudMeshingError = class extends Error {
  code;
  status;
  diagnostics;
  constructor(code, message, options = {}) {
    super(`${trimTrailingDots(message)}. No estimate was used instead.`);
    this.name = "CoreCloudMeshingError";
    this.code = code;
    this.status = options.status ?? 422;
    this.diagnostics = options.diagnostics ?? [];
  }
};
function parseMshText(meshFile) {
  if (meshFile.length > MAX_GMSH_TEXT_CHARACTERS) throw new CoreCloudMeshingError("mesh-too-large", "The mesh is larger than the 64 MiB that can be read");
  const sections = gmshSections(meshFile);
  return {
    physicalNames: parsePhysicalNames(sections.get("PhysicalNames") ?? []),
    ...parseNodes(sections.get("Nodes") ?? []),
    blocks: parseElements(sections.get("Elements") ?? [])
  };
}
function parseGmshMeshToCoreVolumeMesh(mesh, options = {}) {
  const { nodeTags, coordinates: gmshCoordinates, physicalNames, blocks } = typeof mesh === "string" ? parseMshText(mesh) : mesh;
  if (nodeTags.length > MAX_GMSH_NODES) throw new CoreCloudMeshingError("node-limit-exceeded", "The mesh has more than the 500,000 nodes that can be read");
  const physicalByKey = new Map(physicalNames.map((name) => [`${name.dimension}:${name.tag}`, name.name]));
  const isVolume = (block) => elementType(block.typeCode) !== void 0;
  if (!blocks.some((block) => isVolume(block) && block.nodes.length > 0)) {
    throw new CoreCloudMeshingError("empty-volume-mesh", "The mesh has no elements inside the part");
  }
  const used = blocks.filter((block) => isVolume(block) || surfaceElementType(block.typeCode) !== void 0);
  const { coordinates, connectivities } = contiguousNodes(nodeTags, gmshCoordinates, used, options.units === "mm" ? 1e-3 : 1);
  const volumeBlocks = used.flatMap((block, index) => isVolume(block) ? [{ ...block, nodes: connectivities[index] }] : []);
  const surfaceBlocks = used.flatMap((block, index) => isVolume(block) ? [] : [{ ...block, nodes: connectivities[index] }]);
  const onSurface = new Uint8Array(coordinates.length / 3);
  for (const { typeCode, nodes } of surfaceBlocks) {
    const stride = nodesPerElement(typeCode);
    for (let start = 0; start < nodes.length; start += stride) {
      for (let corner = 0; corner < 3; corner += 1) onSurface[nodes[start + corner]] = 1;
    }
  }
  const ownerFaces = /* @__PURE__ */ new Map();
  const coreElements = [];
  for (const { typeCode, physicalTag, nodes } of volumeBlocks) {
    const type = elementType(typeCode);
    const stride = nodesPerElement(typeCode);
    const physicalName = physicalNameFor(physicalByKey, 3, physicalTag) ?? "solid";
    for (let start = 0; start < nodes.length; start += stride) {
      const connectivity = remapGmshConnectivity(type, Array.from(nodes.subarray(start, start + stride)));
      ELEMENT_FACES[type].forEach((face, elementFace) => {
        if (!onSurface[connectivity[face[0]]] || !onSurface[connectivity[face[1]]] || !onSurface[connectivity[face[2]]]) return;
        const faceNodes = face.map((localNode) => connectivity[localNode]);
        const key = faceKey(faceNodes);
        ownerFaces.set(key, ownerFaces.has(key) ? null : { element: coreElements.length, elementFace, nodes: faceNodes });
      });
      coreElements.push({ type, connectivity, material: physicalName, physicalName });
    }
  }
  const surfaceFacets = [];
  const surfaceFacetsByPhysicalName = /* @__PURE__ */ new Map();
  const facetByFaceKey = /* @__PURE__ */ new Map();
  for (const { typeCode, physicalTag, geometricTag, elementTag, nodes } of surfaceBlocks) {
    const stride = nodesPerElement(typeCode);
    const physicalName = physicalNameFor(physicalByKey, 2, physicalTag) ?? `surface_${physicalTag ?? geometricTag ?? elementTag}`;
    const source = options.sourceSelectionRefs?.[physicalName] ?? {};
    for (let start = 0; start < nodes.length; start += stride) {
      const key = faceKey(nodes.subarray(start, start + 3));
      const owner = ownerFaces.get(key);
      if (!owner) continue;
      let facet = facetByFaceKey.get(key);
      if (!facet) {
        facet = {
          id: surfaceFacets.length,
          element: owner.element,
          elementFace: owner.elementFace,
          // The owner's face winding points out of the solid; the mesh's may not.
          nodes: owner.nodes,
          ...triangleGeometry(coordinates, owner.nodes),
          sourceFaceId: void 0,
          sourceSelectionRef: void 0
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
  const surfaceSets = [...surfaceFacetsByPhysicalName.entries()].map(([name, facets]) => ({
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
        entityCount: name.dimension === 2 ? surfaceFacetsByPhysicalName.get(name.name)?.length ?? 0 : coreElements.filter((element) => element.physicalName === name.name).length
      })),
      connectedComponentCount,
      meshQuality: quality,
      diagnostics: options.diagnostics ?? [],
      units: "m"
    }
  };
}
function gmshSections(meshFile) {
  const lines = meshFile.split(/\r?\n/);
  const sections = /* @__PURE__ */ new Map();
  let current;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const sectionStart = line.match(/^\$([A-Za-z]+)$/);
    if (sectionStart && !line.startsWith("$End")) {
      current = sectionStart[1];
      sections.set(current, []);
      continue;
    }
    if (line.startsWith("$End")) {
      current = void 0;
      continue;
    }
    if (current) sections.get(current)?.push(line);
  }
  return sections;
}
function parsePhysicalNames(lines) {
  const count2 = Number.parseInt(lines[0] ?? "0", 10);
  const names = [];
  for (const line of lines.slice(1, count2 + 1)) {
    const match = line.match(/^(\d+)\s+(\d+)\s+"(.+)"$/);
    if (!match) continue;
    const dimension = Number.parseInt(match[1], 10);
    if (dimension !== 2 && dimension !== 3) continue;
    names.push({
      dimension,
      tag: Number.parseInt(match[2], 10),
      name: match[3]
    });
  }
  return names;
}
function parseNodes(lines) {
  const count2 = Number.parseInt(lines[0] ?? "0", 10);
  if (!Number.isInteger(count2) || count2 < 0 || count2 > MAX_GMSH_NODES) throw new CoreCloudMeshingError("node-limit-exceeded", "The mesh has more than the 500,000 nodes that can be read");
  const nodeTags = [];
  const coordinates = [];
  for (const line of lines.slice(1, count2 + 1)) {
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
function parseElements(lines) {
  const count2 = Number.parseInt(lines[0] ?? "0", 10);
  if (!Number.isInteger(count2) || count2 < 0 || count2 > MAX_GMSH_ELEMENTS) throw new CoreCloudMeshingError("element-limit-exceeded", "The mesh has more than the 2,000,000 elements that can be read");
  const blocks = [];
  for (const line of lines.slice(1, count2 + 1)) {
    const parts = line.split(/\s+/).map((part) => Number.parseInt(part, 10));
    const id = parts[0];
    const typeCode = parts[1];
    const tagCount = parts[2] ?? 0;
    if (!Number.isInteger(id) || !Number.isInteger(typeCode) || !Number.isInteger(tagCount)) {
      throw new CoreCloudMeshingError("invalid-element", `Invalid Gmsh element line: ${line}`);
    }
    const stride = nodesPerElement(typeCode);
    if (stride === void 0) continue;
    const [physicalTag, geometricTag] = parts.slice(3, 3 + Math.min(tagCount, 2));
    const nodes = parts.slice(3 + tagCount);
    if (nodes.length !== stride) throw new CoreCloudMeshingError("invalid-element", `Invalid Gmsh element line: ${line}`);
    const block = blocks.at(-1);
    if (block && physicalTag !== void 0 && block.typeCode === typeCode && block.physicalTag === physicalTag && block.geometricTag === geometricTag) {
      block.nodes.push(...nodes);
    } else {
      blocks.push({ typeCode, physicalTag, geometricTag, elementTag: id, nodes });
    }
  }
  return blocks;
}
function contiguousNodes(nodeTags, coordinates, blocks, scale4) {
  const positionByTag = /* @__PURE__ */ new Map();
  for (let position = 0; position < nodeTags.length; position += 1) positionByTag.set(nodeTags[position], position);
  const isUsed = new Uint8Array(nodeTags.length);
  const connectivities = blocks.map(({ nodes }) => Uint32Array.from(nodes, (tag) => {
    const position = positionByTag.get(tag);
    if (position === void 0) throw new CoreCloudMeshingError("missing-node", `Gmsh element referenced missing node ${tag}`);
    isUsed[position] = 1;
    return position;
  }));
  const order = Array.from(isUsed.keys()).filter((position) => isUsed[position]).sort((left, right) => nodeTags[left] - nodeTags[right]);
  const indexByPosition = new Uint32Array(nodeTags.length);
  const contiguous = [];
  order.forEach((position, index) => {
    indexByPosition[position] = index;
    for (let axis = 0; axis < 3; axis += 1) contiguous.push(coordinates[position * 3 + axis] * scale4);
  });
  for (const nodes of connectivities) {
    for (let entry = 0; entry < nodes.length; entry += 1) nodes[entry] = indexByPosition[nodes[entry]];
  }
  return { coordinates: contiguous, connectivities };
}
function nodesPerElement(typeCode) {
  const type = elementType(typeCode) ?? surfaceElementType(typeCode);
  return type === void 0 ? void 0 : NODES_PER_ELEMENT[type];
}
var NODES_PER_ELEMENT = { Tet4: 4, Tet10: 10, Tri3: 3, Tri6: 6 };
function elementType(typeCode) {
  if (typeCode === 4) return "Tet4";
  if (typeCode === 11) return "Tet10";
  return void 0;
}
function remapGmshConnectivity(type, nodes) {
  if (type !== "Tet10" || nodes.length !== 10) return nodes;
  const remapped = [...nodes];
  remapped[8] = nodes[9];
  remapped[9] = nodes[8];
  return remapped;
}
function surfaceElementType(typeCode) {
  if (typeCode === 2) return "Tri3";
  if (typeCode === 9) return "Tri6";
  return void 0;
}
function physicalNameFor(physicalByKey, dimension, tag) {
  return tag === void 0 ? void 0 : physicalByKey.get(`${dimension}:${tag}`);
}
var ELEMENT_FACES = {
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
function faceKey(nodes) {
  return [nodes[0], nodes[1], nodes[2]].sort((left, right) => left - right).join(":");
}
function triangleGeometry(coordinates, nodes) {
  const a = coordinateAt(coordinates, nodes[0]);
  const b = coordinateAt(coordinates, nodes[1]);
  const c = coordinateAt(coordinates, nodes[2]);
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross4 = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0]
  ];
  const length2 = Math.hypot(...cross4);
  return {
    area: length2 / 2,
    normal: length2 > 0 ? [cross4[0] / length2, cross4[1] / length2, cross4[2] / length2] : [0, 0, 0],
    center: [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3
    ]
  };
}
function coordinateAt(coordinates, node) {
  return [coordinates[node * 3] ?? 0, coordinates[node * 3 + 1] ?? 0, coordinates[node * 3 + 2] ?? 0];
}
function connectedComponentCountForElements(elements, nodeCount) {
  const parent = new Int32Array(nodeCount).fill(-1);
  const find = (node) => {
    let root = node;
    while (parent[root] !== root) root = parent[root];
    while (parent[node] !== root) {
      const next = parent[node];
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
      const [first, own] = [find(connectivity[0]), find(node)];
      if (first !== own) {
        parent[own] = first;
        componentCount -= 1;
      }
    }
  }
  return componentCount;
}
function summarizeMeshQuality(coordinates, elements) {
  let minTetVolume = Number.POSITIVE_INFINITY;
  let maxTetVolume = Number.NEGATIVE_INFINITY;
  let invertedElementCount = 0;
  for (const element of elements) {
    const volume = tet4Volume(coordinates, element.connectivity);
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
function tet4Volume(coordinates, nodes) {
  const a = coordinateAt(coordinates, nodes[0]);
  const b = coordinateAt(coordinates, nodes[1]);
  const c = coordinateAt(coordinates, nodes[2]);
  const d = coordinateAt(coordinates, nodes[3]);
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

// libs/openfea-mesh-intake/src/stepBodyMatching.ts
var STEP_BODY_MATCH_POLICY = Object.freeze({
  /** Centroid offset over the body diagonal plus the relative size difference. Covers the chord error of a tessellated thin wall. */
  maximumShapeDifference: 0.02,
  /** Bounding-box centre and size difference over the diagonal, for a body without a volume. */
  maximumBoundsDifference: 0.1,
  /** Two candidates closer than this to each other cannot be told apart. */
  minimumLead: 2e-3
});

// packages/core/dist/model-json.js
var OPENFEA_MODEL_SCHEMA = "opencae.model";
var OPENFEA_MODEL_SCHEMA_VERSION = "0.4.0";
var OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION = "0.3.0";
var OPENFEA_LEGACY_MODEL_SCHEMA_VERSION = "0.2.0";
var OPENFEA_OLDEST_MODEL_SCHEMA_VERSION = "0.1.0";
var MAX_MODE_COUNT = 30;

// packages/core/dist/topology.js
var COMPLEX_GEOMETRY_REQUIRES_VOLUME_MESH = "This part needs a mesh of its real shape before it can be solved.";
var TET4_FACES = [
  [1, 2, 3],
  [0, 3, 2],
  [0, 1, 3],
  [0, 2, 1]
];
var TET10_FACES = [
  [1, 2, 3, 5, 9, 8],
  [0, 3, 2, 7, 9, 6],
  [0, 1, 3, 4, 8, 7],
  [0, 2, 1, 6, 5, 4]
];
function nodesPerElement2(type) {
  return type === "Tet4" ? 4 : 10;
}
function connectedComponents(mesh) {
  const elementNodes = collectElementNodes(mesh.elementBlocks);
  const componentIds = new Int32Array(elementNodes.length);
  componentIds.fill(-1);
  let componentCount = 0;
  const elementsByNode = /* @__PURE__ */ new Map();
  elementNodes.forEach((nodes, elementIndex) => {
    for (const node of nodes) {
      const elements = elementsByNode.get(node);
      if (elements)
        elements.push(elementIndex);
      else
        elementsByNode.set(node, [elementIndex]);
    }
  });
  for (let start = 0; start < elementNodes.length; start += 1) {
    if (componentIds[start] !== -1)
      continue;
    const stack = [start];
    componentIds[start] = componentCount;
    while (stack.length > 0) {
      const element = stack.pop() ?? 0;
      for (const node of elementNodes[element]) {
        for (const neighbor of elementsByNode.get(node) ?? []) {
          if (componentIds[neighbor] === -1) {
            componentIds[neighbor] = componentCount;
            stack.push(neighbor);
          }
        }
      }
    }
    componentCount += 1;
  }
  return {
    componentCount,
    elementComponentIds: componentIds
  };
}
function buildSurfaceFacets(input) {
  const coordinates = input.coordinates;
  const sourceByElementFace = /* @__PURE__ */ new Map();
  for (const source of input.sourceFaces ?? []) {
    sourceByElementFace.set(`${source.element}:${source.elementFace}`, {
      sourceFaceId: source.sourceFaceId,
      sourceSelectionRef: source.sourceSelectionRef
    });
  }
  const faces = /* @__PURE__ */ new Map();
  let globalElement = 0;
  for (const block of input.elementBlocks) {
    const nodesPer = nodesPerElement2(block.type);
    const faceTable = block.type === "Tet10" ? TET10_FACES : TET4_FACES;
    for (let offset = 0; offset + nodesPer <= block.connectivity.length; offset += nodesPer) {
      for (let faceIndex = 0; faceIndex < faceTable.length; faceIndex += 1) {
        const face = faceTable[faceIndex];
        const nodes = face.map((localNode) => block.connectivity[offset + localNode]);
        const key = [...nodes].sort((a, b) => a - b).join(":");
        const existing = faces.get(key);
        if (existing) {
          existing._count += 1;
          continue;
        }
        const geometry = triangleGeometry2(coordinates, nodes);
        const source = sourceByElementFace.get(`${globalElement}:${faceIndex}`) ?? {};
        faces.set(key, {
          id: faces.size,
          element: globalElement,
          elementFace: faceIndex,
          nodes,
          area: geometry.area,
          normal: geometry.normal,
          center: geometry.center,
          sourceFaceId: source.sourceFaceId,
          sourceSelectionRef: source.sourceSelectionRef,
          _count: 1
        });
      }
      globalElement += 1;
    }
  }
  return [...faces.values()].filter((facet) => facet._count === 1).map(({ _count, ...facet }, index) => ({ ...facet, id: index }));
}
function mapSelectionToSurfaceSet(selectionRef, mesh, options = {}) {
  const facets = mesh.surfaceFacets ?? [];
  const matches = facets.filter((facet) => facet.sourceFaceId === selectionRef || facet.sourceSelectionRef === selectionRef);
  const confidence = matches.length > 0 ? 1 : 0;
  if (matches.length === 0 || confidence < (options.minConfidence ?? 0.95)) {
    throw new Error(COMPLEX_GEOMETRY_REQUIRES_VOLUME_MESH);
  }
  return {
    name: selectionRef,
    facets: matches.map((facet) => facet.id)
  };
}
function deriveNodeSetFromSurfaceSet(name, surfaceSet, facets) {
  const facetById = new Map(facets.map((facet) => [facet.id, facet]));
  const nodes = /* @__PURE__ */ new Set();
  for (const facetId of surfaceSet.facets) {
    for (const node of facetById.get(facetId)?.nodes ?? []) {
      nodes.add(node);
    }
  }
  return {
    name,
    nodes: [...nodes].sort((a, b) => a - b)
  };
}
function computeTet4SignedVolume(coordinates, nodes) {
  const ax = coordinateAt2(coordinates, nodes[0], 0);
  const ay = coordinateAt2(coordinates, nodes[0], 1);
  const az = coordinateAt2(coordinates, nodes[0], 2);
  const bx = coordinateAt2(coordinates, nodes[1], 0) - ax;
  const by = coordinateAt2(coordinates, nodes[1], 1) - ay;
  const bz = coordinateAt2(coordinates, nodes[1], 2) - az;
  const cx = coordinateAt2(coordinates, nodes[2], 0) - ax;
  const cy = coordinateAt2(coordinates, nodes[2], 1) - ay;
  const cz = coordinateAt2(coordinates, nodes[2], 2) - az;
  const dx = coordinateAt2(coordinates, nodes[3], 0) - ax;
  const dy = coordinateAt2(coordinates, nodes[3], 1) - ay;
  const dz = coordinateAt2(coordinates, nodes[3], 2) - az;
  return (bx * (cy * dz - cz * dy) - cx * (by * dz - bz * dy) + dx * (by * cz - bz * cy)) / 6;
}
function collectElementNodes(blocks) {
  const elements = [];
  for (const block of blocks) {
    const nodesPer = nodesPerElement2(block.type);
    for (let offset = 0; offset + nodesPer <= block.connectivity.length; offset += nodesPer) {
      elements.push(block.connectivity.slice(offset, offset + nodesPer));
    }
  }
  return elements;
}
function triangleGeometry2(coordinates, nodes) {
  const ax = coordinateAt2(coordinates, nodes[0], 0);
  const ay = coordinateAt2(coordinates, nodes[0], 1);
  const az = coordinateAt2(coordinates, nodes[0], 2);
  const bx = coordinateAt2(coordinates, nodes[1], 0);
  const by = coordinateAt2(coordinates, nodes[1], 1);
  const bz = coordinateAt2(coordinates, nodes[1], 2);
  const cx = coordinateAt2(coordinates, nodes[2], 0);
  const cy = coordinateAt2(coordinates, nodes[2], 1);
  const cz = coordinateAt2(coordinates, nodes[2], 2);
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length2 = Math.hypot(nx, ny, nz);
  const area = 0.5 * length2;
  return {
    area,
    normal: length2 > 0 ? [nx / length2, ny / length2, nz / length2] : [0, 0, 0],
    center: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3]
  };
}
function coordinateAt2(coordinates, node, component) {
  return coordinates[node * 3 + component] ?? 0;
}

// packages/core/dist/mesh-elevate.js
var TET10_EDGE_VERTEX_PAIRS = [
  [0, 1],
  [1, 2],
  [0, 2],
  [0, 3],
  [1, 3],
  [2, 3]
];
function elevateTet4MeshToTet10(input) {
  const coordinates = Array.from(input.coordinates, (value) => Number(value));
  const midNodeByEdge = /* @__PURE__ */ new Map();
  const midNode = (a, b) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const existing = midNodeByEdge.get(key);
    if (existing !== void 0)
      return existing;
    const node = coordinates.length / 3;
    coordinates.push((coordinates[a * 3] + coordinates[b * 3]) / 2, (coordinates[a * 3 + 1] + coordinates[b * 3 + 1]) / 2, (coordinates[a * 3 + 2] + coordinates[b * 3 + 2]) / 2);
    midNodeByEdge.set(key, node);
    return node;
  };
  const elements = input.elements.map((element) => {
    if (element.length !== 4) {
      throw new Error(`elevateTet4MeshToTet10 requires Tet4 connectivity, got ${element.length} nodes.`);
    }
    const corners = [element[0], element[1], element[2], element[3]];
    return [
      ...corners,
      ...TET10_EDGE_VERTEX_PAIRS.map(([m, n]) => midNode(corners[m], corners[n]))
    ];
  });
  const facets = (input.facets ?? []).map((facet) => {
    const corners = [facet[0], facet[1], facet[2]];
    return [
      ...corners,
      midNode(corners[0], corners[1]),
      midNode(corners[1], corners[2]),
      midNode(corners[2], corners[0])
    ];
  });
  return { coordinates, elements, facets };
}

// packages/core/dist/mesh-adapter.js
function volumeMeshToModelJson(input) {
  const surfaceFacets = buildSurfaceFacets({
    coordinates: input.nodes.coordinates,
    elementBlocks: input.elementBlocks,
    sourceFaces: input.sourceFaces
  });
  const surfaceSetInputs = [
    ...(input.surfaceSets ?? []).map((surfaceSet) => ({ ...surfaceSet })),
    ...(input.physicalGroups ?? []).filter((group) => group.dimension === 2).map((group) => ({
      name: group.name,
      facets: group.facets,
      sourceFaceId: group.sourceFaceId,
      sourceSelectionRef: group.sourceSelectionRef
    }))
  ];
  const surfaceSets = surfaceSetInputs.map((surfaceSet) => {
    if ("facets" in surfaceSet && surfaceSet.facets !== void 0) {
      return { name: surfaceSet.name, facets: [...surfaceSet.facets] };
    }
    const selectionRef = surfaceSet.sourceSelectionRef ?? surfaceSet.sourceFaceId;
    if (!selectionRef) {
      return { name: surfaceSet.name, facets: surfaceFacets.map((facet) => facet.id) };
    }
    try {
      const mapped = mapSelectionToSurfaceSet(selectionRef, { surfaceFacets });
      return { name: surfaceSet.name, facets: mapped.facets };
    } catch {
      return { name: surfaceSet.name, facets: surfaceFacets.map((facet) => facet.id) };
    }
  });
  return {
    schema: OPENFEA_MODEL_SCHEMA,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: {
      coordinates: [...input.nodes.coordinates]
    },
    materials: input.materials.map((material) => ({ ...material })),
    elementBlocks: input.elementBlocks.map((block) => ({
      name: block.name,
      type: block.type,
      material: block.material,
      connectivity: [...block.connectivity]
    })),
    nodeSets: input.nodeSets?.map((set) => ({ name: set.name, nodes: [...set.nodes] })) ?? [],
    elementSets: [
      {
        name: "allElements",
        elements: input.elementBlocks.flatMap((block, blockIndex) => {
          const nodesPerElement3 = block.type === "Tet4" ? 4 : 10;
          const count2 = Math.floor(block.connectivity.length / nodesPerElement3);
          const prior = input.elementBlocks.slice(0, blockIndex).reduce((sum, priorBlock) => {
            const priorNodesPerElement = priorBlock.type === "Tet4" ? 4 : 10;
            return sum + Math.floor(priorBlock.connectivity.length / priorNodesPerElement);
          }, 0);
          return Array.from({ length: count2 }, (_, index) => prior + index);
        })
      }
    ].concat((input.physicalGroups ?? []).filter((group) => group.dimension === 3 && group.elements !== void 0).map((group) => ({ name: group.name, elements: [...group.elements ?? []] }))),
    surfaceFacets,
    surfaceSets,
    boundaryConditions: input.boundaryConditions?.map((bc) => ({ ...bc })) ?? [],
    loads: input.loads?.map((load) => ({ ...load })) ?? [],
    steps: input.steps?.map((step) => ({ ...step })) ?? [],
    coordinateSystem: input.coordinateSystem ?? { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
    meshProvenance: input.meshProvenance ?? {
      kind: "opencae_core_fea",
      solver: "opencae-core-sparse-tet",
      resultSource: "computed",
      meshSource: "actual_volume_mesh"
    }
  };
}
function deriveFixedSupportNodeSetFromSurface(name, surfaceSetName, model) {
  const surfaceSet = model.surfaceSets?.find((set) => set.name === surfaceSetName);
  if (!surfaceSet) {
    throw new Error(`Surface set ${surfaceSetName} was not found.`);
  }
  return deriveNodeSetFromSurfaceSet(name, surfaceSet, model.surfaceFacets ?? []);
}

// packages/core/dist/mesh.js
var TET_CORNER_FACES = [
  [1, 2, 3],
  [0, 3, 2],
  [0, 1, 3],
  [0, 2, 1]
];
var TET10_FACES2 = [
  [1, 2, 3, 5, 9, 8],
  [0, 3, 2, 7, 9, 6],
  [0, 1, 3, 4, 8, 7],
  [0, 2, 1, 6, 5, 4]
];
var TET10_HRZ_VERTEX_MASS_FRACTION = 1 / 36;
var TET10_HRZ_EDGE_MASS_FRACTION = 4 / 27;
var TET10_EDGE_VERTICES = [[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]];
var TET10_GAUSS_A = 0.5854101966249685;
var TET10_GAUSS_B = 0.13819660112501053;
var TET10_GAUSS_POINTS = [
  [TET10_GAUSS_A, TET10_GAUSS_B, TET10_GAUSS_B, TET10_GAUSS_B],
  [TET10_GAUSS_B, TET10_GAUSS_A, TET10_GAUSS_B, TET10_GAUSS_B],
  [TET10_GAUSS_B, TET10_GAUSS_B, TET10_GAUSS_A, TET10_GAUSS_B],
  [TET10_GAUSS_B, TET10_GAUSS_B, TET10_GAUSS_B, TET10_GAUSS_A]
];
var BARYCENTRIC_GRADIENTS = [[-1, -1, -1], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
function elementNodeCount(type) {
  return type === "Tet4" ? 4 : 10;
}
function tet4Volume2(coordinates, nodeIds) {
  const ax = coordinateAt3(coordinates, nodeIds[0], 0);
  const ay = coordinateAt3(coordinates, nodeIds[0], 1);
  const az = coordinateAt3(coordinates, nodeIds[0], 2);
  const bx = coordinateAt3(coordinates, nodeIds[1], 0) - ax;
  const by = coordinateAt3(coordinates, nodeIds[1], 1) - ay;
  const bz = coordinateAt3(coordinates, nodeIds[1], 2) - az;
  const cx = coordinateAt3(coordinates, nodeIds[2], 0) - ax;
  const cy = coordinateAt3(coordinates, nodeIds[2], 1) - ay;
  const cz = coordinateAt3(coordinates, nodeIds[2], 2) - az;
  const dx = coordinateAt3(coordinates, nodeIds[3], 0) - ax;
  const dy = coordinateAt3(coordinates, nodeIds[3], 1) - ay;
  const dz = coordinateAt3(coordinates, nodeIds[3], 2) - az;
  return (bx * (cy * dz - cz * dy) - cx * (by * dz - bz * dy) + dx * (by * cz - bz * cy)) / 6;
}
function tet10ShapeVolumes(coordinates, nodeIds) {
  const weights = new Float64Array(10);
  for (const barycentric of TET10_GAUSS_POINTS) {
    const pointVolume = tet10JacobianDeterminant(coordinates, nodeIds, barycentric) / 24;
    for (let vertex = 0; vertex < 4; vertex += 1) {
      weights[vertex] += barycentric[vertex] * (2 * barycentric[vertex] - 1) * pointVolume;
    }
    for (let edge = 0; edge < TET10_EDGE_VERTICES.length; edge += 1) {
      const [left, right] = TET10_EDGE_VERTICES[edge];
      weights[4 + edge] += 4 * barycentric[left] * barycentric[right] * pointVolume;
    }
  }
  return weights;
}
function tet10JacobianDeterminant(coordinates, nodeIds, barycentric) {
  if (nodeIds.length < 10)
    return Number.NaN;
  const derivatives = new Float64Array(30);
  for (let vertex = 0; vertex < 4; vertex += 1) {
    const scale4 = 4 * barycentric[vertex] - 1;
    const gradient = BARYCENTRIC_GRADIENTS[vertex];
    derivatives[vertex * 3] = scale4 * gradient[0];
    derivatives[vertex * 3 + 1] = scale4 * gradient[1];
    derivatives[vertex * 3 + 2] = scale4 * gradient[2];
  }
  for (let edge = 0; edge < TET10_EDGE_VERTICES.length; edge += 1) {
    const [left, right] = TET10_EDGE_VERTICES[edge];
    const leftGradient = BARYCENTRIC_GRADIENTS[left];
    const rightGradient = BARYCENTRIC_GRADIENTS[right];
    const node = 4 + edge;
    for (let component = 0; component < 3; component += 1) {
      derivatives[node * 3 + component] = 4 * (barycentric[left] * rightGradient[component] + barycentric[right] * leftGradient[component]);
    }
  }
  const jacobian = new Float64Array(9);
  for (let localNode = 0; localNode < 10; localNode += 1) {
    const node = nodeIds[localNode];
    if (node === void 0)
      return Number.NaN;
    for (let component = 0; component < 3; component += 1) {
      const derivative = derivatives[localNode * 3 + component];
      jacobian[component] += coordinateAt3(coordinates, node, 0) * derivative;
      jacobian[3 + component] += coordinateAt3(coordinates, node, 1) * derivative;
      jacobian[6 + component] += coordinateAt3(coordinates, node, 2) * derivative;
    }
  }
  return determinant3(jacobian);
}
function elementFaces(type, connectivity) {
  const faces = type === "Tet10" ? TET10_FACES2 : type === "Tet4" ? TET_CORNER_FACES : [];
  return faces.map((face, elementFace) => ({
    elementFace,
    nodes: face.map((localNode) => connectivity[localNode])
  }));
}
function extractBoundarySurfaceFacets(model) {
  const faces = /* @__PURE__ */ new Map();
  let elementIndex = 0;
  for (const block of model.elementBlocks) {
    forEachElement(block, (connectivity) => {
      for (const face of elementFaces(block.type, connectivity)) {
        const key = faceKey2(face.nodes);
        const existing = faces.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          const geometry = triangleGeometry3(model.nodes.coordinates, face.nodes);
          faces.set(key, {
            id: faces.size,
            element: elementIndex,
            elementFace: face.elementFace,
            nodes: [...face.nodes],
            area: geometry.area,
            normal: geometry.normal,
            center: geometry.center,
            count: 1
          });
        }
      }
      elementIndex += 1;
    });
  }
  return [...faces.values()].filter((facet) => facet.count === 1).map(({ count: count2, ...facet }, id) => ({ ...facet, id }));
}
function connectedComponents2(model) {
  const elementNodes = collectElementNodes2(model.elementBlocks);
  const components = [];
  const componentByElement = new Int32Array(elementNodes.length);
  componentByElement.fill(-1);
  const elementsByNode = /* @__PURE__ */ new Map();
  elementNodes.forEach((nodes, element) => {
    for (const node of nodes) {
      const elements = elementsByNode.get(node);
      if (elements)
        elements.push(element);
      else
        elementsByNode.set(node, [element]);
    }
  });
  for (let start = 0; start < elementNodes.length; start += 1) {
    if (componentByElement[start] !== -1)
      continue;
    const componentIndex = components.length;
    const component = [];
    const stack = [start];
    componentByElement[start] = componentIndex;
    while (stack.length > 0) {
      const element = stack.pop() ?? 0;
      component.push(element);
      for (const node of elementNodes[element]) {
        for (const neighbor of elementsByNode.get(node) ?? []) {
          if (componentByElement[neighbor] === -1) {
            componentByElement[neighbor] = componentIndex;
            stack.push(neighbor);
          }
        }
      }
    }
    components.push(component.sort((a, b) => a - b));
  }
  return {
    componentCount: components.length,
    components
  };
}
function forEachElement(block, callback) {
  const nodesPerElement3 = elementNodeCount(block.type);
  for (let offset = 0; offset + nodesPerElement3 <= block.connectivity.length; offset += nodesPerElement3) {
    const connectivity = new Array(nodesPerElement3);
    for (let localNode = 0; localNode < nodesPerElement3; localNode += 1) {
      connectivity[localNode] = block.connectivity[offset + localNode] ?? -1;
    }
    callback(connectivity);
  }
}
function collectElementNodes2(blocks) {
  const elements = [];
  for (const block of blocks) {
    forEachElement(block, (connectivity) => {
      elements.push(connectivity);
    });
  }
  return elements;
}
function faceKey2(nodes) {
  return [...nodes].sort((a, b) => a - b).join(":");
}
function triangleGeometry3(coordinates, nodes) {
  const ax = coordinateAt3(coordinates, nodes[0], 0);
  const ay = coordinateAt3(coordinates, nodes[0], 1);
  const az = coordinateAt3(coordinates, nodes[0], 2);
  const bx = coordinateAt3(coordinates, nodes[1], 0);
  const by = coordinateAt3(coordinates, nodes[1], 1);
  const bz = coordinateAt3(coordinates, nodes[1], 2);
  const cx = coordinateAt3(coordinates, nodes[2], 0);
  const cy = coordinateAt3(coordinates, nodes[2], 1);
  const cz = coordinateAt3(coordinates, nodes[2], 2);
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length2 = Math.hypot(nx, ny, nz);
  return {
    area: length2 / 2,
    normal: length2 > 0 ? [nx / length2, ny / length2, nz / length2] : [0, 0, 0],
    center: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3]
  };
}
function coordinateAt3(coordinates, node, component) {
  return coordinates[node * 3 + component] ?? 0;
}
function determinant3(matrix) {
  return (matrix[0] ?? 0) * ((matrix[4] ?? 0) * (matrix[8] ?? 0) - (matrix[5] ?? 0) * (matrix[7] ?? 0)) - (matrix[1] ?? 0) * ((matrix[3] ?? 0) * (matrix[8] ?? 0) - (matrix[5] ?? 0) * (matrix[6] ?? 0)) + (matrix[2] ?? 0) * ((matrix[3] ?? 0) * (matrix[7] ?? 0) - (matrix[4] ?? 0) * (matrix[6] ?? 0));
}

// packages/core/dist/facet-integration.js
var ROOT_15 = Math.sqrt(15);
var TRIANGLE_QUADRATURE = [
  { barycentric: [1 / 3, 1 / 3, 1 / 3], weight: 9 / 80 },
  ...symmetricPoints((6 - ROOT_15) / 21, (155 - ROOT_15) / 2400),
  ...symmetricPoints((6 + ROOT_15) / 21, (155 + ROOT_15) / 2400)
];
var TRI3_POINTS = [{ shape: [1 / 3, 1 / 3, 1 / 3], dXi: [-1, 1, 0], dEta: [-1, 0, 1], weight: 1 / 2 }];
var TRI3_PRODUCT_POINTS = TRIANGLE_QUADRATURE.map(({ barycentric, weight }) => ({
  shape: [...barycentric],
  dXi: [-1, 1, 0],
  dEta: [-1, 0, 1],
  weight
}));
var TRI6_POINTS = TRIANGLE_QUADRATURE.map(({ barycentric, weight }) => tri6Point(barycentric, weight));
function integrateFacet(coordinates, nodes) {
  const count2 = nodes.length;
  const shapeAreas = new Float64Array(count2);
  const shapeAreaVectors = new Float64Array(count2 * 3);
  const areaVector = [0, 0, 0];
  let area = 0;
  for (const point of pointsFor(count2)) {
    const vector2 = scaledNormal(coordinates, nodes, point);
    const pointArea = Math.hypot(vector2[0], vector2[1], vector2[2]);
    area += pointArea;
    for (let component = 0; component < 3; component += 1)
      areaVector[component] += vector2[component];
    for (let local = 0; local < count2; local += 1) {
      const shape = point.shape[local];
      shapeAreas[local] += shape * pointArea;
      for (let component = 0; component < 3; component += 1) {
        shapeAreaVectors[local * 3 + component] += shape * vector2[component];
      }
    }
  }
  const centroid = [0, 0, 0];
  for (let local = 0; local < count2; local += 1) {
    const weight = area > 0 ? shapeAreas[local] / area : 1 / count2;
    for (let component = 0; component < 3; component += 1) {
      centroid[component] += weight * coordinateAt4(coordinates, nodes[local], component);
    }
  }
  return { area, areaVector, centroid, shapeAreas, shapeAreaVectors };
}
function facetQuadrature(coordinates, nodes) {
  return (nodes.length === 3 ? TRI3_PRODUCT_POINTS : pointsFor(nodes.length)).map((point) => {
    const [x, y, z] = scaledNormal(coordinates, nodes, point);
    const area = Math.hypot(x, y, z);
    return { shape: point.shape, normal: area > 0 ? [x / area, y / area, z / area] : [0, 0, 0], area };
  });
}
function scaledNormal(coordinates, nodes, point) {
  let ux = 0;
  let uy = 0;
  let uz = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  for (let local = 0; local < nodes.length; local += 1) {
    const x = coordinateAt4(coordinates, nodes[local], 0);
    const y = coordinateAt4(coordinates, nodes[local], 1);
    const z = coordinateAt4(coordinates, nodes[local], 2);
    ux += point.dXi[local] * x;
    uy += point.dXi[local] * y;
    uz += point.dXi[local] * z;
    vx += point.dEta[local] * x;
    vy += point.dEta[local] * y;
    vz += point.dEta[local] * z;
  }
  return [
    (uy * vz - uz * vy) * point.weight,
    (uz * vx - ux * vz) * point.weight,
    (ux * vy - uy * vx) * point.weight
  ];
}
function pointsFor(nodeCount) {
  if (nodeCount === 3)
    return TRI3_POINTS;
  if (nodeCount === 6)
    return TRI6_POINTS;
  throw new Error(`Surface facets need three or six nodes; received ${nodeCount}.`);
}
function tri6Point([a, b, c], weight) {
  return {
    shape: [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a],
    dXi: [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c],
    dEta: [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)],
    weight
  };
}
function symmetricPoints(t, weight) {
  const s = 1 - 2 * t;
  return [[s, t, t], [t, s, t], [t, t, s]].map((barycentric) => ({ barycentric, weight }));
}
function coordinateAt4(coordinates, node, component) {
  return coordinates[node * 3 + component] ?? 0;
}

// packages/core/dist/bearing-load.js
var BEARING_LOAD_POLICY = Object.freeze({
  /**
   * Largest distance of a corner node from the fitted cylinder, relative to how
   * far the face bulges: its radius from half a circle on, and less for a
   * narrower face, which could be a piece of a dome or a cone.
   */
  cylinderRelativeTolerance: 0.01,
  /** A face whose normals vary less than this (mean square, 1 for a unit normal) is flat: an arc of about ±5°. */
  minimumNormalVariance: 25e-4,
  /**
   * The load may lean this far out of the plane across the axis, as on a typed
   * direction or a hole with a slight taper. Its small part along the axis is
   * spread over the face like the rest, so the resultant is still the load.
   */
  maximumAxialAngleDegrees: 1,
  /** Mean of cos²θ over the face, counting only the half that takes load. A complete cylinder has 1/4. */
  minimumLoadedShare: 0.01,
  /** Half of a symmetric part may reach this far past the plane through the axis and the load. */
  halfModelAngleDegrees: 1,
  /** And end this far short of it, relative to the radius, when the cut runs along the load, as the halves of a clamp do. */
  halfModelGap: 0.1,
  /** A pressure whose resultant is further from the load than this, relative to it, does not carry the load. */
  forceBalanceRelativeTolerance: 1e-9
});
function bearingPressure(coordinates, facets, force) {
  const magnitude = Math.hypot(...force);
  if (!(magnitude > 0) || !Number.isFinite(magnitude)) {
    return refuse("zero-bearing-load", "needs a force that is not zero");
  }
  const cylinder = fitCylinder(coordinates, facets);
  if (!cylinder) {
    return refuse("bearing-load-not-cylindrical", "must act on one round hole or one round pin. Pick faces of a single cylinder, and add a separate bearing load for each hole");
  }
  const axial = dot(force, cylinder.axis);
  if (Math.abs(axial) > magnitude * Math.sin(BEARING_LOAD_POLICY.maximumAxialAngleDegrees * Math.PI / 180)) {
    return refuse("bearing-load-axial", "must point across the axis of the hole or pin, because its pressure cannot push along the axis. Use a force for the part along the axis");
  }
  const target = [force[0] - axial * cylinder.axis[0], force[1] - axial * cylinder.axis[1], force[2] - axial * cylinder.axis[2]];
  const load = Math.hypot(...target);
  const along2 = scale(target, 1 / load);
  const across = cross(cylinder.axis, along2);
  const lean = axial / load;
  const points = facets.map(({ nodes }) => pressurePoints(coordinates, nodes, cylinder, along2, across));
  const found2 = bearingAmplitude(points.flat(), load, isHalfModel(coordinates, cylinder, along2, across));
  if (found2 === "faces-away") {
    return refuse("bearing-load-faces-away", "points away from the face, so next to nothing presses on it. Reverse the direction, or pick the side of the hole that the load presses on");
  }
  if (found2 === "one-sided") {
    return refuse("bearing-load-faces-away", "presses on one side of its direction only, so it would push the part sideways as well. Select every face of the hole or pin, or turn the load towards the middle of the face");
  }
  const { amplitude, sideways } = found2;
  let peakPressure = 0;
  let loadedArea = 0;
  const facetForces = facets.map(({ nodes }, index) => {
    const forces = new Float64Array(nodes.length * 3);
    for (const point of points[index]) {
      const pressure = pressureAt(point, amplitude);
      if (!(pressure > 0))
        continue;
      loadedArea += point.area;
      peakPressure = Math.max(peakPressure, pressure);
      for (let local = 0; local < nodes.length; local += 1) {
        const nodal = point.shape[local] * pressure * point.area;
        for (let component = 0; component < 3; component += 1)
          forces[local * 3 + component] += nodal * (point.push[component] + lean * point.along * cylinder.axis[component]);
      }
    }
    for (let local = 0; local < nodes.length; local += 1) {
      const push = pushDirection(nodePoint(coordinates, nodes[local]), cylinder);
      peakPressure = Math.max(peakPressure, dot(push, along2) * amplitude[0] + dot(push, across) * amplitude[1]);
    }
    return forces;
  });
  return {
    ok: true,
    bearing: { cylinder, facetForces, peakPressure, loadedArea, ...sideways !== 0 ? { sidewaysForce: scale(across, sideways) } : {} }
  };
}
function bearingAmplitude(wall, load, halfModel) {
  let area = 0;
  let cosineSquare = 0;
  for (const piece of wall) {
    area += piece.area;
    if (piece.along > 0)
      cosineSquare += piece.along * piece.along * piece.area;
  }
  if (!(cosineSquare > BEARING_LOAD_POLICY.minimumLoadedShare * area))
    return "faces-away";
  if (halfModel) {
    const amplitude = [load / cosineSquare, 0];
    return { amplitude, sideways: resultant(wall, amplitude).across };
  }
  const balanced = balancedAmplitude(wall, load);
  return balanced ? { amplitude: balanced, sideways: 0 } : "one-sided";
}
function isHalfModel(coordinates, { center, radius }, along2, across) {
  const slope = Math.sin(BEARING_LOAD_POLICY.halfModelAngleDegrees * Math.PI / 180);
  const farthestGap = BEARING_LOAD_POLICY.halfModelGap * radius;
  return [1, -1].some((side) => {
    let [gap, nearest] = [Infinity, 0];
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      const offset = subtract(nodePoint(coordinates, node), center);
      const past = side * dot(offset, across);
      if (past > slope * Math.max(radius, Math.hypot(...offset)))
        return false;
      if (-past < gap)
        [gap, nearest] = [-past, dot(offset, along2)];
    }
    if (gap > farthestGap)
      return false;
    if (gap <= slope * radius)
      return true;
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      const offset = subtract(nodePoint(coordinates, node), center);
      const apart = Math.abs(dot(offset, along2) - nearest);
      if (apart > farthestGap && -side * dot(offset, across) - gap <= slope * apart)
        return true;
    }
    return false;
  });
}
function refuse(code, message) {
  return { ok: false, problem: { code, message } };
}
function pressurePoints(coordinates, nodes, cylinder, along2, across) {
  return positionedQuadrature(coordinates, nodes).map(({ shape, area, position }) => {
    const push = pushDirection(position, cylinder);
    return { shape, area, push, along: dot(push, along2), across: dot(push, across) };
  });
}
function positionedQuadrature(coordinates, nodes) {
  return facetQuadrature(coordinates, nodes).map((point) => {
    const position = [0, 0, 0];
    for (let local = 0; local < nodes.length; local += 1) {
      const node = nodePoint(coordinates, nodes[local]);
      for (let component = 0; component < 3; component += 1)
        position[component] += point.shape[local] * node[component];
    }
    return { ...point, position };
  });
}
function pushDirection(position, { center, axis, interior }) {
  const radial = radialPart(subtract(position, center), axis);
  const length2 = Math.hypot(...radial);
  return length2 > 0 ? scale(radial, (interior ? 1 : -1) / length2) : [0, 0, 0];
}
function pressureAt(point, amplitude) {
  return Math.max(0, point.along * amplitude[0] + point.across * amplitude[1]);
}
function resultant(wall, amplitude) {
  let along2 = 0;
  let across = 0;
  for (const piece of wall) {
    const force = pressureAt(piece, amplitude) * piece.area;
    along2 += force * piece.along;
    across += force * piece.across;
  }
  return { along: along2, across };
}
function balancedAmplitude(wall, load) {
  let [low, high] = [-Math.PI / 2, Math.PI / 2];
  for (let step = 0; step < 60; step += 1) {
    const angle2 = (low + high) / 2;
    const { along: along3, across: across2 } = resultant(wall, [Math.cos(angle2), Math.sin(angle2)]);
    if (across2 > 0 || across2 === 0 && along3 === 0 && angle2 > 0)
      high = angle2;
    else
      low = angle2;
  }
  const angle = (low + high) / 2;
  const size = load / resultant(wall, [Math.cos(angle), Math.sin(angle)]).along;
  const amplitude = [size * Math.cos(angle), size * Math.sin(angle)];
  const { along: along2, across } = resultant(wall, amplitude);
  return Math.hypot(along2 - load, across) <= BEARING_LOAD_POLICY.forceBalanceRelativeTolerance * load ? amplitude : void 0;
}
function fitCylinder(coordinates, facets) {
  const normals = normalMoments(coordinates, facets);
  if (!(normals.area > 0))
    return void 0;
  const { values, vectors } = symmetricEigen(normals.matrix);
  if (!(values[1] > BEARING_LOAD_POLICY.minimumNormalVariance * normals.area))
    return void 0;
  const corners = /* @__PURE__ */ new Set();
  for (const { nodes } of facets)
    for (let local = 0; local < 3; local += 1)
      corners.add(nodes[local]);
  const points = [...corners].map((node) => nodePoint(coordinates, node));
  if (inOnePlane(points))
    return void 0;
  const cylinders = [vectors[0], vectors[1]].flatMap((start) => {
    const fit = refineCylinder(points, start);
    if (!fit || !(fit.deviation <= BEARING_LOAD_POLICY.cylinderRelativeTolerance * arcDepth(points, fit)))
      return [];
    let outward = 0;
    for (const { nodes, outwardSign } of facets) {
      for (const { position, normal, area } of positionedQuadrature(coordinates, nodes)) {
        const radial = radialPart(subtract(position, fit.center), fit.axis);
        const length2 = Math.hypot(...radial);
        if (length2 > 0)
          outward += outwardSign * dot(normal, radial) / length2 * area;
      }
    }
    return Math.abs(outward) < 0.8 * normals.area ? [] : [{ ...fit, interior: outward < 0 }];
  });
  const best = cylinders.sort((left, right) => left.deviation - right.deviation)[0];
  return best && { center: best.center, axis: best.axis, radius: best.radius, interior: best.interior };
}
function arcDepth(points, { center, axis, radius }) {
  const radials = points.map((point) => radialPart(subtract(point, center), axis));
  const sum = radials.reduce(add, [0, 0, 0]);
  const length2 = Math.hypot(...sum);
  return length2 > 0 ? Math.min(radius, radius + largest(radials, (radial) => -dot(radial, sum) / length2)) : radius;
}
function inOnePlane(points) {
  const middle = scale(points.reduce(add, [0, 0, 0]), 1 / points.length);
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of points) {
    const offset = subtract(point, middle);
    for (let row = 0; row < 3; row += 1)
      for (let column = 0; column < 3; column += 1)
        matrix[row][column] += offset[row] * offset[column];
  }
  const { values } = symmetricEigen(matrix);
  return !(values[0] > 1e-12 * values[2]);
}
function normalMoments(coordinates, facets) {
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let area = 0;
  for (const { nodes } of facets) {
    for (const point of facetQuadrature(coordinates, nodes)) {
      area += point.area;
      for (let row = 0; row < 3; row += 1) {
        for (let column = 0; column < 3; column += 1)
          matrix[row][column] += point.normal[row] * point.normal[column] * point.area;
      }
    }
  }
  return { area, matrix };
}
function refineCylinder(points, startAxis) {
  if (points.length < 3)
    return void 0;
  const middle = [0, 0, 0];
  for (const point of points)
    for (let component = 0; component < 3; component += 1)
      middle[component] += point[component] / points.length;
  const size = largest(points, (point) => Math.hypot(...subtract(point, middle)));
  if (!(size > 0))
    return void 0;
  const scaled3 = points.map((point) => scale(subtract(point, middle), 1 / size));
  let axis = startAxis;
  let [u, v] = planeBasis(axis);
  const circle = fitCircle(scaled3.map((point) => [dot(point, u), dot(point, v)]));
  if (!circle)
    return void 0;
  let center = add(scale(u, circle.x), scale(v, circle.y));
  let radius = circle.radius;
  const squares = (at, along2, r) => scaled3.reduce((sum, point) => sum + (Math.hypot(...radialPart(subtract(point, at), along2)) - r) ** 2, 0);
  let error = squares(center, axis, radius);
  let damping = 1e-6;
  for (let iteration = 0; iteration < 100 && damping < 1e8; iteration += 1) {
    const normal = Array.from({ length: 5 }, () => new Array(5).fill(0));
    const right = new Array(5).fill(0);
    for (const point of scaled3) {
      const offset = subtract(point, center);
      const radial = radialPart(offset, axis);
      const distance4 = Math.hypot(...radial);
      if (!(distance4 > 0))
        continue;
      const alongU = dot(radial, u) / distance4;
      const alongV = dot(radial, v) / distance4;
      const height2 = dot(offset, axis);
      const row = [-alongU, -alongV, -height2 * alongU, -height2 * alongV, -1];
      const residual = distance4 - radius;
      for (let i = 0; i < 5; i += 1) {
        right[i] -= row[i] * residual;
        for (let j = 0; j < 5; j += 1)
          normal[i][j] += row[i] * row[j];
      }
    }
    for (let i = 0; i < 5; i += 1)
      normal[i][i] += damping * (normal[i][i] + 1e-12 * points.length);
    const step = solveLinear(normal, right);
    if (!step)
      return void 0;
    const nextAxis = unit(add(axis, add(scale(u, step[2]), scale(v, step[3]))));
    const nextCenter = add(center, add(scale(u, step[0]), scale(v, step[1])));
    const nextRadius = radius + step[4];
    const nextError = squares(nextCenter, nextAxis, nextRadius);
    if (!(nextError <= error)) {
      damping *= 10;
      continue;
    }
    axis = nextAxis;
    center = nextCenter;
    radius = nextRadius;
    error = nextError;
    [u, v] = planeBasis(axis);
    damping = Math.max(damping / 10, 1e-12);
    if (Math.max(...step.map(Math.abs)) < 1e-14)
      break;
  }
  const height = (point) => dot(subtract(point, center), axis);
  const halfway = (largest(scaled3, height) - largest(scaled3, (point) => -height(point))) / 2;
  const deviation = largest(scaled3, (point) => Math.abs(Math.hypot(...radialPart(subtract(point, center), axis)) - radius));
  if (!(radius > 0) || !Number.isFinite(deviation))
    return void 0;
  return {
    axis,
    center: add(middle, scale(add(center, scale(axis, halfway)), size)),
    radius: radius * size,
    deviation: deviation * size
  };
}
function fitCircle(points) {
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const right = [0, 0, 0];
  for (const [x2, y2] of points) {
    const row = [2 * x2, 2 * y2, 1];
    for (let i = 0; i < 3; i += 1) {
      right[i] += row[i] * (x2 * x2 + y2 * y2);
      for (let j = 0; j < 3; j += 1)
        matrix[i][j] += row[i] * row[j];
    }
  }
  const solution = solveLinear(matrix, right);
  if (!solution)
    return void 0;
  const [x, y, constant] = solution;
  const square = constant + x * x + y * y;
  return square > 0 ? { x, y, radius: Math.sqrt(square) } : void 0;
}
function solveLinear(matrix, right) {
  const size = right.length;
  const rows = matrix.map((row, index) => [...row, right[index]]);
  const largest3 = Math.max(...matrix.flat().map(Math.abs));
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1)
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column]))
        pivot = row;
    if (!(Math.abs(rows[pivot][column]) > 1e-15 * largest3))
      return void 0;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    for (let row = column + 1; row < size; row += 1) {
      const factor = rows[row][column] / rows[column][column];
      for (let entry = column; entry <= size; entry += 1)
        rows[row][entry] -= factor * rows[column][entry];
    }
  }
  const solution = new Array(size).fill(0);
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = rows[row][size];
    for (let column = row + 1; column < size; column += 1)
      value -= rows[row][column] * solution[column];
    solution[row] = value / rows[row][row];
  }
  return solution.every(Number.isFinite) ? solution : void 0;
}
function symmetricEigen(matrix) {
  const a = matrix.map((row) => [...row]);
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const total2 = Math.max(...a.flat().map(Math.abs));
  for (let sweep = 0; sweep < 60; sweep += 1) {
    const [p, q] = [[0, 1], [0, 2], [1, 2]].reduce((largest3, pair) => Math.abs(a[pair[0]][pair[1]]) > Math.abs(a[largest3[0]][largest3[1]]) ? pair : largest3);
    if (!(Math.abs(a[p][q]) > 1e-16 * total2))
      break;
    const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let k = 0; k < 3; k += 1)
      [a[k][p], a[k][q]] = [c * a[k][p] - s * a[k][q], s * a[k][p] + c * a[k][q]];
    for (let k = 0; k < 3; k += 1)
      [a[p][k], a[q][k]] = [c * a[p][k] - s * a[q][k], s * a[p][k] + c * a[q][k]];
    for (const row of vectors)
      [row[p], row[q]] = [c * row[p] - s * row[q], s * row[p] + c * row[q]];
  }
  const order = [0, 1, 2].sort((left, right) => a[left][left] - a[right][right]);
  return {
    values: order.map((index) => a[index][index]),
    vectors: order.map((index) => [vectors[0][index], vectors[1][index], vectors[2][index]])
  };
}
function planeBasis(axis) {
  const smallest = [0, 1, 2].reduce((least, index) => Math.abs(axis[index]) < Math.abs(axis[least]) ? index : least);
  const helper = [0, 0, 0];
  helper[smallest] = 1;
  const u = unit(cross(axis, helper));
  return [u, cross(axis, u)];
}
function radialPart(offset, axis) {
  return subtract(offset, scale(axis, dot(offset, axis)));
}
function largest(points, measure) {
  return points.reduce((most, point) => Math.max(most, measure(point)), -Infinity);
}
function nodePoint(coordinates, node) {
  return [coordinates[node * 3], coordinates[node * 3 + 1], coordinates[node * 3 + 2]];
}
function add(left, right) {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}
function subtract(left, right) {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}
function scale(vector2, factor) {
  return [vector2[0] * factor, vector2[1] * factor, vector2[2] * factor];
}
function unit(vector2) {
  return scale(vector2, 1 / Math.hypot(...vector2));
}
function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
function cross(left, right) {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0]
  ];
}

// packages/core/dist/load-policy.js
var LOAD_EQUILIBRIUM_POLICY = Object.freeze({
  /** Relative resultant-force error permitted after remote/preload distribution. */
  forceBalanceRelativeTolerance: 1e-9,
  /** Relative resultant-moment error permitted for a six-component remote wrench. */
  remoteMomentBalanceRelativeTolerance: 1e-9,
  /** Preload moment cancellation is less well conditioned across two independently integrated faces. */
  preloadMomentBalanceRelativeTolerance: 1e-6,
  /** Relative face-size threshold for treating two preload centroids as coincident. */
  centroidSeparationRelativeTolerance: 1e-12,
  /** Relative pivot threshold for the dimensionless normalized 6x6 remote-wrench Gram matrix. */
  remoteGramPivotRelativeTolerance: 1e-12
});
function relativeBalanceError(errorMagnitude, referenceMagnitude) {
  if (!(referenceMagnitude > 0) || !Number.isFinite(referenceMagnitude))
    return errorMagnitude === 0 ? 0 : Number.POSITIVE_INFINITY;
  return errorMagnitude / referenceMagnitude;
}
function centroidSeparationTolerance(...characteristicLengths) {
  let scale4 = 0;
  for (const length2 of characteristicLengths) {
    if (Number.isFinite(length2) && length2 > scale4)
      scale4 = length2;
  }
  return LOAD_EQUILIBRIUM_POLICY.centroidSeparationRelativeTolerance * scale4;
}
function remoteGramPivotTolerance(matrixScale) {
  return LOAD_EQUILIBRIUM_POLICY.remoteGramPivotRelativeTolerance * Math.max(0, matrixScale);
}

// packages/core/dist/rigid-motion.js
var RigidResistance = class {
  parts;
  size;
  matrix;
  row;
  constructor(parts) {
    this.parts = parts;
    this.size = parts.length * 6;
    this.matrix = new Float64Array(this.size * this.size);
    this.row = new Float64Array(this.size);
  }
  /** Adds the resistance to the displacement along `direction` summed over `terms`. */
  resist(terms, direction, weight) {
    const { matrix, row, size } = this;
    const touched = [...new Set(terms.map(({ part }) => part))];
    for (const part of touched)
      row.fill(0, part * 6, part * 6 + 6);
    for (const { part, point, factor } of terms) {
      const { center, radius } = this.parts[part];
      const arm = [0, 1, 2].map((axis) => (point[axis] - center[axis]) / radius);
      for (let axis = 0; axis < 3; axis += 1) {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        row[part * 6 + axis] += factor * direction[axis];
        row[part * 6 + 3 + axis] += factor * (arm[next] * direction[last] - arm[last] * direction[next]);
      }
    }
    const unknowns = touched.flatMap((part) => Array.from({ length: 6 }, (_, k) => part * 6 + k));
    for (const i of unknowns)
      for (const j of unknowns)
        matrix[i * size + j] += weight * row[i] * row[j];
  }
  /** Motions on which the resistance stays below 1, by Cholesky with diagonal pivoting. */
  freeMotions() {
    const { matrix, size } = this;
    const order = Array.from({ length: size }, (_, index) => index);
    const rows = [];
    const left = Float64Array.from(order, (index) => matrix[index * size + index]);
    let rank = 0;
    for (; rank < size; rank += 1) {
      let best = rank;
      for (let index = rank + 1; index < size; index += 1)
        if (left[order[index]] > left[order[best]])
          best = index;
      if (left[order[best]] <= 1)
        break;
      [order[rank], order[best]] = [order[best], order[rank]];
      const pivot = order[rank];
      const scale4 = Math.sqrt(left[pivot]);
      const factor = new Float64Array(size);
      for (const index of order.slice(rank)) {
        let value = matrix[pivot * size + index];
        for (const earlier of rows)
          value -= earlier[pivot] * earlier[index];
        factor[index] = index === pivot ? scale4 : value / scale4;
        left[index] -= factor[index] ** 2;
      }
      rows.push(factor);
    }
    return order.slice(rank).map((free) => {
      const vector2 = new Float64Array(size);
      vector2[free] = 1;
      for (let step = rank - 1; step >= 0; step -= 1) {
        let value = -rows[step][free];
        for (let later = step + 1; later < rank; later += 1)
          value -= rows[step][order[later]] * vector2[order[later]];
        vector2[order[step]] = value / rows[step][order[step]];
      }
      return vector2;
    });
  }
};

// packages/core/dist/support-policy.js
var SUPPORT_GEOMETRY_POLICY = Object.freeze({
  /**
   * Largest angle, in degrees, between any facet normal of a symmetry/roller
   * face and the global axis it constrains. Angles are dimensionless, so the
   * tolerance is the same for m-N-s-Pa and mm-N-s-MPa models.
   */
  symmetryAxisToleranceDegrees: 1,
  /**
   * Facets whose area is at or below this fraction of the largest facet area
   * in the selection carry no reliable normal and are skipped.
   */
  degenerateFacetRelativeArea: 1e-12
});
var AXES = ["x", "y", "z"];
function nearestGlobalAxis(normal) {
  const x = Number(normal[0]);
  const y = Number(normal[1]);
  const z = Number(normal[2]);
  const length2 = Math.hypot(x, y, z);
  if (!(length2 > 0) || !Number.isFinite(length2))
    return void 0;
  const magnitudes = [Math.abs(x) / length2, Math.abs(y) / length2, Math.abs(z) / length2];
  let index = 0;
  if (magnitudes[1] > magnitudes[index])
    index = 1;
  if (magnitudes[2] > magnitudes[index])
    index = 2;
  const cosine = Math.min(1, magnitudes[index]);
  return { component: AXES[index], deviationDegrees: Math.acos(cosine) * 180 / Math.PI };
}
function symmetrySupportAxisForFacets(coordinates, facets, toleranceDegrees = SUPPORT_GEOMETRY_POLICY.symmetryAxisToleranceDegrees) {
  const normals = [];
  let largestArea = 0;
  for (const facet of facets) {
    if (facet.nodes.length < 3)
      continue;
    const a = facet.nodes[0];
    const b = facet.nodes[1];
    const c = facet.nodes[2];
    const ux = coordinate(coordinates, b, 0) - coordinate(coordinates, a, 0);
    const uy = coordinate(coordinates, b, 1) - coordinate(coordinates, a, 1);
    const uz = coordinate(coordinates, b, 2) - coordinate(coordinates, a, 2);
    const vx = coordinate(coordinates, c, 0) - coordinate(coordinates, a, 0);
    const vy = coordinate(coordinates, c, 1) - coordinate(coordinates, a, 1);
    const vz = coordinate(coordinates, c, 2) - coordinate(coordinates, a, 2);
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const area = Math.hypot(normal[0], normal[1], normal[2]) / 2;
    if (!Number.isFinite(area))
      continue;
    normals.push({ normal, area });
    if (area > largestArea)
      largestArea = area;
  }
  const minimumArea = SUPPORT_GEOMETRY_POLICY.degenerateFacetRelativeArea * largestArea;
  const axisArea = [0, 0, 0];
  let worst;
  let facetCount = 0;
  const alignments = [];
  for (const { normal, area } of normals) {
    if (!(area > minimumArea))
      continue;
    const alignment = nearestGlobalAxis(normal);
    if (!alignment)
      continue;
    facetCount += 1;
    alignments.push(alignment);
    axisArea[AXES.indexOf(alignment.component)] += area;
    if (!worst || alignment.deviationDegrees > worst.deviationDegrees)
      worst = alignment;
  }
  if (!worst || facetCount === 0) {
    return {
      ok: false,
      code: "empty-symmetry-surface",
      message: "A symmetry support has no face in the mesh. Pick the face again, then generate the mesh."
    };
  }
  if (worst.deviationDegrees > toleranceDegrees) {
    return {
      ok: false,
      code: "symmetry-face-not-axis-aligned",
      message: `A symmetry support needs a flat face within ${formatDegrees(toleranceDegrees)}° of a global axis; the selected face is ${formatDegrees(worst.deviationDegrees)}° from the ${worst.component.toUpperCase()} axis. Use a fixed support with chosen components instead.`,
      component: worst.component,
      maxDeviationDegrees: worst.deviationDegrees
    };
  }
  let dominant = 0;
  if (axisArea[1] > axisArea[dominant])
    dominant = 1;
  if (axisArea[2] > axisArea[dominant])
    dominant = 2;
  const component = AXES[dominant];
  if (alignments.some((alignment) => alignment.component !== component)) {
    return {
      ok: false,
      code: "mixed-symmetry-axes",
      message: "A symmetry support needs faces that point along one global axis, but these point along more than one. Add one support for each axis.",
      component
    };
  }
  const maxDeviationDegrees = worst.deviationDegrees;
  return { ok: true, component, maxDeviationDegrees, facetCount };
}
function coordinate(coordinates, node, axis) {
  return Number(coordinates[node * 3 + axis] ?? Number.NaN);
}
function formatDegrees(value) {
  return value >= 10 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
}

// packages/core/dist/loads.js
var MIN_NODE_AREA_FRACTION = 1e-12;
function assembleNodalLoadVectorWithDiagnostics(model, stepLoadNames) {
  const vector2 = new Float64Array(model.nodes.coordinates.length / 3 * 3);
  const perLoad = [];
  const diagnostics = {
    totalAppliedForce: [0, 0, 0],
    totalAppliedForceMagnitude: 0,
    perLoad,
    loads: perLoad,
    errors: []
  };
  const loadByName = new Map(model.loads.map((load) => [load.name, load]));
  for (const loadName of stepLoadNames) {
    const load = loadByName.get(loadName);
    if (!load) {
      diagnostics.errors.push({
        code: "missing-load",
        loadName,
        message: `Load ${loadName} was not found.`
      });
      continue;
    }
    const loadTotal = [0, 0, 0];
    const loadDiagnostics = {
      name: load.name,
      type: load.type,
      totalAppliedForce: loadTotal,
      totalAppliedForceMagnitude: 0
    };
    if (load.type === "nodalForce") {
      assembleNodalForce(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.loadCentroid = nodeSetCentroid(model, load.nodeSet);
    } else if (load.type === "surfaceForce") {
      loadDiagnostics.surfaceArea = assembleSurfaceForce(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
    } else if (load.type === "pressure") {
      loadDiagnostics.surfaceArea = assemblePressure(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
    } else if (load.type === "bodyGravity") {
      loadDiagnostics.mass = assembleBodyGravity(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.loadCentroid = modelCentroid(model);
    } else if (load.type === "surfaceTraction") {
      loadDiagnostics.surfaceArea = assembleSurfaceTraction(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
      loadDiagnostics.distribution = "consistent_surface";
    } else if (load.type === "bodyForceDensity") {
      const assembled = assembleBodyForceDensity(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.volume = assembled.volume;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.distribution = "consistent_volume";
    } else if (load.type === "remoteForce") {
      const assembled = assembleRemoteForce(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.surfaceArea = assembled.area;
      loadDiagnostics.selectedArea = assembled.area;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.targetForce = [...load.totalForce];
      loadDiagnostics.targetMoment = assembled.targetMoment;
      loadDiagnostics.totalAppliedMoment = assembled.appliedMoment;
      loadDiagnostics.forceBalanceError = assembled.forceBalanceError;
      loadDiagnostics.momentBalanceError = assembled.momentBalanceError;
      loadDiagnostics.distribution = "area_weighted_minimum_norm";
      loadDiagnostics.approximation = "Distributed wrench only; no rigid MPC coupling.";
    } else if (load.type === "bearingLoad") {
      Object.assign(loadDiagnostics, assembleBearingLoad(model, vector2, load, loadTotal, diagnostics));
    } else if (load.type === "equivalentBoltPreload") {
      const assembled = assembleEquivalentBoltPreload(model, vector2, load, loadTotal, diagnostics);
      loadDiagnostics.surfaceArea = assembled.area;
      loadDiagnostics.selectedArea = assembled.area;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.totalAppliedMoment = assembled.appliedMoment;
      loadDiagnostics.forceBalanceError = assembled.forceBalanceError;
      loadDiagnostics.momentBalanceError = assembled.momentBalanceError;
      loadDiagnostics.distribution = "bonded_linear_preload";
      loadDiagnostics.approximation = "Bonded-linear approximation without contact, slip, or fastener stiffness.";
    } else if (load.type === "temperature") {
      loadDiagnostics.approximation = "Thermal strain adds no external force; the solver applies it.";
    } else {
      const unsupportedLoad = load;
      diagnostics.errors.push({
        code: "unsupported-load-type",
        loadName: unsupportedLoad.name,
        message: `Load ${unsupportedLoad.name ?? "unknown"} has unsupported type ${unsupportedLoad.type ?? "unknown"}.`
      });
    }
    addVector(diagnostics.totalAppliedForce, loadTotal);
    loadDiagnostics.totalAppliedForceMagnitude = vectorMagnitude(loadTotal);
    diagnostics.perLoad.push(loadDiagnostics);
  }
  diagnostics.totalAppliedForceMagnitude = vectorMagnitude(diagnostics.totalAppliedForce);
  diagnostics.loadCentroid = combinedLoadCentroid(model, diagnostics.perLoad);
  return { force: vector2, vector: vector2, diagnostics };
}
function assembleNodalForce(model, vector2, load, loadTotal, diagnostics) {
  const nodeSet = model.nodeSets.find((set) => set.name === load.nodeSet);
  if (!nodeSet) {
    diagnostics.errors.push({
      code: "missing-node-set",
      loadName: load.name,
      message: `Load ${load.name} references missing node set ${load.nodeSet}.`
    });
    return;
  }
  for (const node of nodeSet.nodes) {
    addToNode(vector2, node, load.vector);
    addVector(loadTotal, load.vector);
  }
}
function assembleSurfaceForce(model, vector2, load, loadTotal, diagnostics) {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection)
    return 0;
  if (selection.area <= 0) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }
  for (const selected of selection.facets)
    distributeTraction(vector2, selected, load.totalForce, loadTotal, selection.area);
  return selection.area;
}
function assemblePressure(model, vector2, load, loadTotal, diagnostics) {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection)
    return 0;
  if (selection.area <= 0) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }
  const explicit = load.direction;
  const direction = explicit ? normalizeVector(explicit) : void 0;
  const elementNodesAt = elementNodesLookup(model);
  for (const selected of selection.facets) {
    const { facet, integral } = selected;
    if (integral.area <= 0) {
      diagnostics.errors.push({
        code: "zero-surface-facet-area",
        loadName: load.name,
        message: `Load ${load.name} references zero area surface facet ${facet.id}.`
      });
      continue;
    }
    if (explicit ? !direction : !(vectorMagnitude(integral.areaVector) > 0)) {
      diagnostics.errors.push({
        code: explicit ? "zero-pressure-direction" : "degenerate-facet-normal",
        loadName: load.name,
        message: explicit ? `Load ${load.name} has a zero pressure direction; provide a nonzero direction vector.` : `Load ${load.name} references facet ${facet.id} with a degenerate normal.`
      });
      continue;
    }
    if (direction) {
      distributeTraction(vector2, selected, scaleVector(direction, load.pressure), loadTotal);
      continue;
    }
    const scale4 = -load.pressure * outwardWindingSign(model, selected, elementNodesAt(facet.element));
    for (let local = 0; local < facet.nodes.length; local += 1) {
      addToNode(vector2, facet.nodes[local], scaleVector([
        integral.shapeAreaVectors[local * 3],
        integral.shapeAreaVectors[local * 3 + 1],
        integral.shapeAreaVectors[local * 3 + 2]
      ], scale4));
    }
    addVector(loadTotal, scaleVector(integral.areaVector, scale4));
  }
  return selection.area;
}
function assembleSurfaceTraction(model, vector2, load, loadTotal, diagnostics) {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection)
    return 0;
  if (!(selection.area > 0)) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }
  for (const selected of selection.facets) {
    if (!(selected.integral.area > 0)) {
      diagnostics.errors.push({
        code: "zero-surface-facet-area",
        loadName: load.name,
        message: `Load ${load.name} references zero area surface facet ${selected.facet.id}.`
      });
      continue;
    }
    distributeTraction(vector2, selected, load.traction, loadTotal);
  }
  return selection.area;
}
function assembleBodyGravity(model, vector2, load, loadTotal, diagnostics) {
  const materialByName = new Map(model.materials.map((material) => [material.name, material]));
  let massTotal = 0;
  for (const block of model.elementBlocks) {
    const material = materialByName.get(block.material);
    if (!material?.density || !Number.isFinite(material.density)) {
      diagnostics.errors.push({
        code: "missing-material-density",
        loadName: load.name,
        message: `Load ${load.name} requires density on material ${block.material}.`
      });
      continue;
    }
    const nodesPerElement3 = elementNodeCount(block.type);
    for (let offset = 0; offset + nodesPerElement3 <= block.connectivity.length; offset += nodesPerElement3) {
      const nodes = block.connectivity.slice(offset, offset + nodesPerElement3);
      const { volume, nodeVolumes } = elementNodeVolumes(model, block.type, nodes);
      if (!Number.isFinite(volume) || volume <= 0) {
        diagnostics.errors.push({
          code: "non-positive-element-volume",
          loadName: load.name,
          message: `Load ${load.name} cannot assemble bodyGravity for non-positive ${block.type} volume.`
        });
        continue;
      }
      massTotal += material.density * volume;
      distributeBodyForce(vector2, nodes, nodeVolumes, scaleVector(load.acceleration, material.density), loadTotal);
    }
  }
  return massTotal;
}
function assembleBodyForceDensity(model, vector2, load, loadTotal, diagnostics) {
  const elementSet = model.elementSets.find((set) => set.name === load.elementSet);
  if (!elementSet) {
    diagnostics.errors.push({
      code: "missing-element-set",
      loadName: load.name,
      message: `Load ${load.name} references missing element set ${load.elementSet}.`
    });
    return { volume: 0 };
  }
  const selected = new Set(elementSet.elements);
  if (!selected.size) {
    diagnostics.errors.push({
      code: "empty-element-set",
      loadName: load.name,
      message: `Load ${load.name} references empty element set ${load.elementSet}.`
    });
    return { volume: 0 };
  }
  let globalElement = 0;
  let volumeTotal = 0;
  const weightedCentroid = [0, 0, 0];
  for (const block of model.elementBlocks) {
    const nodesPerElement3 = elementNodeCount(block.type);
    for (let offset = 0; offset + nodesPerElement3 <= block.connectivity.length; offset += nodesPerElement3, globalElement += 1) {
      if (!selected.has(globalElement))
        continue;
      const nodes = block.connectivity.slice(offset, offset + nodesPerElement3);
      const { volume, nodeVolumes } = elementNodeVolumes(model, block.type, nodes);
      if (!Number.isFinite(volume) || volume <= 0) {
        diagnostics.errors.push({
          code: "non-positive-element-volume",
          loadName: load.name,
          message: `Load ${load.name} cannot assemble body force density for non-positive ${block.type} volume at element ${globalElement}.`
        });
        continue;
      }
      distributeBodyForce(vector2, nodes, nodeVolumes, load.forceDensity, loadTotal);
      for (let localNode = 0; localNode < nodes.length; localNode += 1) {
        addVector(weightedCentroid, scaleVector(nodePoint2(model, nodes[localNode]), nodeVolumes[localNode]));
      }
      volumeTotal += volume;
    }
  }
  return {
    volume: volumeTotal,
    ...volumeTotal > 0 ? {
      centroid: [weightedCentroid[0] / volumeTotal, weightedCentroid[1] / volumeTotal, weightedCentroid[2] / volumeTotal]
    } : {}
  };
}
function elementNodeVolumes(model, type, nodes) {
  if (type === "Tet4") {
    const volume = tet4Volume2(model.nodes.coordinates, nodes);
    return { volume, nodeVolumes: new Float64Array(4).fill(volume / 4) };
  }
  const nodeVolumes = tet10ShapeVolumes(model.nodes.coordinates, nodes);
  return { volume: nodeVolumes.reduce((sum, value) => sum + value, 0), nodeVolumes };
}
function distributeBodyForce(vector2, nodes, nodeVolumes, forceDensity, loadTotal) {
  for (let localNode = 0; localNode < nodes.length; localNode += 1) {
    const nodalForce = scaleVector(forceDensity, nodeVolumes[localNode]);
    addToNode(vector2, nodes[localNode], nodalForce);
    addVector(loadTotal, nodalForce);
  }
}
function assembleRemoteForce(model, vector2, load, loadTotal, diagnostics) {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection)
    return { area: 0 };
  const geometry = surfaceSelectionGeometry(model, selection.facets);
  if (!(geometry.area > 0) || !geometry.centroid || !(geometry.characteristicLength > 0)) {
    diagnostics.errors.push({
      code: "degenerate-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} requires a non-degenerate surface selection with positive area and spatial extent.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }
  const nodeWeights = consistentSurfaceNodeWeights(selection.facets);
  const active = [...nodeWeights].filter((entry) => entry[1] > MIN_NODE_AREA_FRACTION * geometry.area);
  if (active.length < 3) {
    diagnostics.errors.push({
      code: "degenerate-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} requires at least three independently positioned weighted surface nodes.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }
  const columns = active.length * 3;
  const constraint = new Float64Array(6 * columns);
  for (let entry = 0; entry < active.length; entry += 1) {
    const node = active[entry][0];
    const q = [
      (coordinateAt5(model.nodes.coordinates, node, 0) - geometry.centroid[0]) / geometry.characteristicLength,
      (coordinateAt5(model.nodes.coordinates, node, 1) - geometry.centroid[1]) / geometry.characteristicLength,
      (coordinateAt5(model.nodes.coordinates, node, 2) - geometry.centroid[2]) / geometry.characteristicLength
    ];
    const column = entry * 3;
    constraint[column] = 1;
    constraint[columns + column + 1] = 1;
    constraint[2 * columns + column + 2] = 1;
    constraint[3 * columns + column + 1] = -q[2];
    constraint[3 * columns + column + 2] = q[1];
    constraint[4 * columns + column] = q[2];
    constraint[4 * columns + column + 2] = -q[0];
    constraint[5 * columns + column] = -q[1];
    constraint[5 * columns + column + 1] = q[0];
  }
  const targetMomentAtCentroid = crossVector(subtractVector(load.remotePoint, geometry.centroid), load.totalForce);
  const rightHandSide = new Float64Array([
    ...load.totalForce,
    targetMomentAtCentroid[0] / geometry.characteristicLength,
    targetMomentAtCentroid[1] / geometry.characteristicLength,
    targetMomentAtCentroid[2] / geometry.characteristicLength
  ]);
  const gram = new Float64Array(36);
  for (let row = 0; row < 6; row += 1) {
    for (let column = row; column < 6; column += 1) {
      let value = 0;
      for (let entry = 0; entry < active.length; entry += 1) {
        const normalizedWeight = active[entry][1] / geometry.area;
        for (let component = 0; component < 3; component += 1) {
          const dof = entry * 3 + component;
          value += constraint[row * columns + dof] * normalizedWeight * constraint[column * columns + dof];
        }
      }
      gram[row * 6 + column] = value;
      gram[column * 6 + row] = value;
    }
  }
  const multipliers = solveRankChecked6x6(gram, rightHandSide);
  if (!multipliers) {
    diagnostics.errors.push({
      code: "rank-deficient-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} surface selection cannot transmit an independent six-component wrench.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }
  const appliedMoment = [0, 0, 0];
  for (let entry = 0; entry < active.length; entry += 1) {
    const [node, areaWeight] = active[entry];
    const normalizedWeight = areaWeight / geometry.area;
    const nodalForce = [0, 0, 0];
    for (let component = 0; component < 3; component += 1) {
      const dof = entry * 3 + component;
      for (let row = 0; row < 6; row += 1) {
        nodalForce[component] += normalizedWeight * constraint[row * columns + dof] * multipliers[row];
      }
    }
    addToNode(vector2, node, nodalForce);
    addVector(loadTotal, nodalForce);
    addVector(appliedMoment, crossVector(nodePoint2(model, node), nodalForce));
  }
  const targetMoment = crossVector(load.remotePoint, load.totalForce);
  const forceBalanceError = relativeVectorError(loadTotal, load.totalForce, vectorMagnitude(load.totalForce));
  const momentScale = Math.max(vectorMagnitude(load.totalForce) * geometry.characteristicLength, vectorMagnitude(targetMoment));
  const momentBalanceError = relativeVectorError(appliedMoment, targetMoment, momentScale);
  if (forceBalanceError > LOAD_EQUILIBRIUM_POLICY.forceBalanceRelativeTolerance || momentBalanceError > LOAD_EQUILIBRIUM_POLICY.remoteMomentBalanceRelativeTolerance) {
    diagnostics.errors.push({
      code: "remote-wrench-imbalance",
      loadName: load.name,
      message: `Load ${load.name} distributed wrench failed force/moment balance (force ${forceBalanceError.toExponential(3)}, moment ${momentBalanceError.toExponential(3)}).`
    });
  }
  return { area: geometry.area, centroid: geometry.centroid, targetMoment, appliedMoment, forceBalanceError, momentBalanceError };
}
function assembleBearingLoad(model, vector2, load, loadTotal, diagnostics) {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection)
    return {};
  if (!(selection.area > 0)) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return { surfaceArea: selection.area, selectedArea: selection.area };
  }
  const facets = selection.facets.filter(({ integral }) => integral.area > 0);
  const result = bearingPressureOnFacets(model, facets, load.totalForce);
  if (!result.ok) {
    diagnostics.errors.push({
      code: result.problem.code,
      loadName: load.name,
      message: `Bearing load ${load.name} ${result.problem.message}.`
    });
    return { surfaceArea: selection.area, selectedArea: selection.area };
  }
  const { cylinder, facetForces, peakPressure, loadedArea, sidewaysForce } = result.bearing;
  const moment = [0, 0, 0];
  facets.forEach(({ facet }, index) => {
    for (let local = 0; local < facet.nodes.length; local += 1) {
      const node = facet.nodes[local];
      const force = [facetForces[index][local * 3], facetForces[index][local * 3 + 1], facetForces[index][local * 3 + 2]];
      addToNode(vector2, node, force);
      addVector(loadTotal, force);
      addVector(moment, crossVector(subtractVector(nodePoint2(model, node), cylinder.center), force));
    }
  });
  const magnitude = vectorMagnitude(load.totalForce);
  return {
    surfaceArea: selection.area,
    selectedArea: selection.area,
    loadCentroid: surfaceSetCentroid(model, load.surfaceSet),
    targetForce: [...load.totalForce],
    totalAppliedMoment: moment,
    forceBalanceError: relativeVectorError(sidewaysForce ? subtractVector(loadTotal, sidewaysForce) : loadTotal, load.totalForce, magnitude),
    // A pin cannot turn its hole without friction, so the moment about the axis has to vanish.
    momentBalanceError: relativeBalanceError(Math.abs(dotVector(moment, cylinder.axis)), magnitude * cylinder.radius),
    distribution: "bearing_cosine",
    approximation: "Cosine pressure on the loaded half of the cylinder; the pin's stiffness, clearance and friction are not modelled.",
    bearing: { cylinder, peakPressure, loadedArea, ...sidewaysForce ? { sidewaysForce } : {} }
  };
}
function bearingPressureOnFacets(model, facets, force) {
  const elementNodesAt = elementNodesLookup(model);
  return bearingPressure(model.nodes.coordinates, facets.map((selected) => ({
    nodes: selected.facet.nodes,
    outwardSign: outwardWindingSign(model, selected, elementNodesAt(selected.facet.element))
  })), force);
}
function cylinderOnModel(model, facetIds) {
  const elementNodesAt = elementNodesLookup(model);
  return fitCylinder(model.nodes.coordinates, facetsOfModel(model, facetIds).map((selected) => ({
    nodes: selected.facet.nodes,
    outwardSign: outwardWindingSign(model, selected, elementNodesAt(selected.facet.element))
  })));
}
function bearingPressureOnModel(model, facetIds, force) {
  return bearingPressureOnFacets(model, facetsOfModel(model, facetIds), force);
}
function facetsOfModel(model, facetIds) {
  const ids = new Set(facetIds);
  const surfaceFacets = model.surfaceFacets ?? extractBoundarySurfaceFacets(model);
  return surfaceFacets.filter((facet) => ids.has(facet.id)).map((facet) => ({ facet, integral: facetIntegral(model, facet) })).filter(({ integral }) => integral.area > 0);
}
function assembleEquivalentBoltPreload(model, vector2, load, loadTotal, diagnostics) {
  if (connectedComponents2(model).componentCount !== 1) {
    diagnostics.errors.push({
      code: "disconnected-bolt-preload",
      loadName: load.name,
      message: `Load ${load.name} requires one connected structure.`
    });
    return { area: 0 };
  }
  const selectionA = resolveSurfaceSelection(model, load.surfaceSetA, load.name, diagnostics);
  const selectionB = resolveSurfaceSelection(model, load.surfaceSetB, load.name, diagnostics);
  if (!selectionA || !selectionB)
    return { area: (selectionA?.area ?? 0) + (selectionB?.area ?? 0) };
  const geometryA = surfaceSelectionGeometry(model, selectionA.facets);
  const geometryB = surfaceSelectionGeometry(model, selectionB.facets);
  const axis = normalizeVector(load.axis);
  if (!(geometryA.area > 0) || !(geometryB.area > 0) || !geometryA.centroid || !geometryB.centroid || !geometryA.normal || !geometryB.normal || !axis) {
    diagnostics.errors.push({
      code: "degenerate-bolt-preload-selection",
      loadName: load.name,
      message: `Load ${load.name} requires two nonzero-area faces with valid normals and a nonzero axis.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  if (dotVector(geometryA.normal, geometryB.normal) > -0.5) {
    diagnostics.errors.push({
      code: "bolt-preload-normals-not-opposed",
      loadName: load.name,
      message: `Load ${load.name} requires opposed face normals.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  const separation = subtractVector(geometryB.centroid, geometryA.centroid);
  const separationLength = vectorMagnitude(separation);
  const separationDirection = normalizeVector(separation);
  const separationTolerance = centroidSeparationTolerance(geometryA.characteristicLength, geometryB.characteristicLength);
  if (!(separationLength > separationTolerance) || !separationDirection || dotVector(separationDirection, axis) <= 0.5) {
    diagnostics.errors.push({
      code: "invalid-bolt-preload-axis",
      loadName: load.name,
      message: `Load ${load.name} requires separated centroids and an axis pointing from surface A toward surface B.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  const appliedMoment = [0, 0, 0];
  distributeTotalSurfaceForce(model, vector2, selectionA.facets, scaleVector(axis, load.preloadForce), loadTotal, appliedMoment);
  distributeTotalSurfaceForce(model, vector2, selectionB.facets, scaleVector(axis, -load.preloadForce), loadTotal, appliedMoment);
  const forceBalanceError = relativeBalanceError(vectorMagnitude(loadTotal), 2 * load.preloadForce);
  const momentBalanceError = relativeBalanceError(vectorMagnitude(appliedMoment), load.preloadForce * separationLength);
  if (forceBalanceError > LOAD_EQUILIBRIUM_POLICY.forceBalanceRelativeTolerance || momentBalanceError > LOAD_EQUILIBRIUM_POLICY.preloadMomentBalanceRelativeTolerance) {
    diagnostics.errors.push({
      code: "bolt-preload-imbalance",
      loadName: load.name,
      message: `Load ${load.name} preload pair failed force/moment balance.`
    });
  }
  return {
    area: geometryA.area + geometryB.area,
    centroid: scaleVector(addVectors(geometryA.centroid, geometryB.centroid), 0.5),
    appliedMoment,
    forceBalanceError,
    momentBalanceError
  };
}
function resolveSurfaceSelection(model, surfaceSetName, loadName, diagnostics) {
  const surfaceSet = model.surfaceSets?.find((set) => set.name === surfaceSetName);
  if (!surfaceSet) {
    diagnostics.errors.push({
      code: "missing-surface-set",
      loadName,
      message: `Load ${loadName} references missing surface set ${surfaceSetName}.`
    });
    return void 0;
  }
  const surfaceFacets = model.surfaceFacets ?? extractBoundarySurfaceFacets(model);
  const facetById = new Map(surfaceFacets.map((facet) => [facet.id, facet]));
  const facets = [];
  let area = 0;
  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet) {
      diagnostics.errors.push({
        code: "missing-surface-facet",
        loadName,
        message: `Load ${loadName} references missing surface facet ${facetId}.`
      });
      continue;
    }
    const integral = facetIntegral(model, facet);
    facets.push({ facet, integral });
    area += integral.area;
  }
  return { facets, area };
}
function surfaceSelectionGeometry(model, facets) {
  let area = 0;
  const centroidAccumulator = [0, 0, 0];
  const normalAccumulator = [0, 0, 0];
  const nodes = /* @__PURE__ */ new Set();
  for (const { facet, integral } of facets) {
    if (!(integral.area > 0))
      continue;
    area += integral.area;
    addVector(centroidAccumulator, scaleVector(integral.centroid, integral.area));
    addVector(normalAccumulator, facet.normal ? scaleVector(facet.normal, integral.area) : integral.areaVector);
    for (const node of facet.nodes)
      nodes.add(node);
  }
  if (!(area > 0))
    return { area, characteristicLength: 0 };
  const centroid = [
    centroidAccumulator[0] / area,
    centroidAccumulator[1] / area,
    centroidAccumulator[2] / area
  ];
  let characteristicLength = 0;
  for (const node of nodes) {
    characteristicLength = Math.max(characteristicLength, vectorMagnitude(subtractVector(nodePoint2(model, node), centroid)));
  }
  const normal = normalizeVector(normalAccumulator);
  return { area, centroid, ...normal ? { normal } : {}, characteristicLength };
}
function consistentSurfaceNodeWeights(facets) {
  const weights = /* @__PURE__ */ new Map();
  for (const { facet, integral } of facets) {
    for (let local = 0; local < facet.nodes.length; local += 1) {
      const node = facet.nodes[local];
      weights.set(node, (weights.get(node) ?? 0) + integral.shapeAreas[local]);
    }
  }
  return weights;
}
function distributeTotalSurfaceForce(model, vector2, facets, totalForce, loadTotal, appliedMoment) {
  const weights = consistentSurfaceNodeWeights(facets);
  let area = 0;
  for (const weight of weights.values())
    area += weight;
  if (!(area > 0))
    return;
  for (const [node, weight] of weights) {
    const nodalForce = scaleVector(totalForce, weight / area);
    addToNode(vector2, node, nodalForce);
    addVector(loadTotal, nodalForce);
    addVector(appliedMoment, crossVector(nodePoint2(model, node), nodalForce));
  }
}
function solveRankChecked6x6(matrix, rightHandSide) {
  const size = 6;
  const a = new Float64Array(matrix);
  const b = new Float64Array(rightHandSide);
  let matrixScale = 0;
  for (const value of a)
    matrixScale = Math.max(matrixScale, Math.abs(value));
  const pivotTolerance = remoteGramPivotTolerance(matrixScale);
  for (let column = 0; column < size; column += 1) {
    let pivotRow = column;
    let pivotMagnitude = Math.abs(a[column * size + column] ?? 0);
    for (let row = column + 1; row < size; row += 1) {
      const candidate = Math.abs(a[row * size + column] ?? 0);
      if (candidate > pivotMagnitude) {
        pivotMagnitude = candidate;
        pivotRow = row;
      }
    }
    if (!(pivotMagnitude > pivotTolerance))
      return null;
    if (pivotRow !== column) {
      for (let entry = column; entry < size; entry += 1) {
        const current2 = a[column * size + entry] ?? 0;
        a[column * size + entry] = a[pivotRow * size + entry] ?? 0;
        a[pivotRow * size + entry] = current2;
      }
      const current = b[column] ?? 0;
      b[column] = b[pivotRow] ?? 0;
      b[pivotRow] = current;
    }
    const pivot = a[column * size + column] ?? 0;
    for (let row = column + 1; row < size; row += 1) {
      const factor = (a[row * size + column] ?? 0) / pivot;
      a[row * size + column] = 0;
      for (let entry = column + 1; entry < size; entry += 1) {
        a[row * size + entry] = (a[row * size + entry] ?? 0) - factor * (a[column * size + entry] ?? 0);
      }
      b[row] = (b[row] ?? 0) - factor * (b[column] ?? 0);
    }
  }
  const solution = new Float64Array(size);
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = b[row] ?? 0;
    for (let column = row + 1; column < size; column += 1) {
      value -= (a[row * size + column] ?? 0) * (solution[column] ?? 0);
    }
    const pivot = a[row * size + row] ?? 0;
    if (!(Math.abs(pivot) > pivotTolerance))
      return null;
    solution[row] = value / pivot;
  }
  return [...solution].every(Number.isFinite) ? solution : null;
}
function distributeTraction(vector2, { facet, integral }, force, loadTotal, referenceArea = 1) {
  for (let local = 0; local < facet.nodes.length; local += 1) {
    addToNode(vector2, facet.nodes[local], scaleVector(force, integral.shapeAreas[local] / referenceArea));
  }
  addVector(loadTotal, scaleVector(force, integral.area / referenceArea));
}
function facetIntegral(model, facet) {
  const isTriangle = facet.nodes.length === 3 || facet.nodes.length === 6;
  if (!isTriangle || facet.area !== void 0 && !(facet.area > 0)) {
    return {
      area: 0,
      areaVector: [0, 0, 0],
      centroid: centroidForNodes(model, Array.from(facet.nodes)) ?? [0, 0, 0],
      shapeAreas: new Float64Array(facet.nodes.length),
      shapeAreaVectors: new Float64Array(facet.nodes.length * 3)
    };
  }
  return integrateFacet(model.nodes.coordinates, facet.nodes);
}
function outwardWindingSign(model, { facet }, elementNodes) {
  const elementCorners = Array.from(elementNodes ?? []).slice(0, 4);
  const facetCorners = Array.from(facet.nodes).slice(0, 3);
  const elementCentroid = centroidForNodes(model, elementCorners);
  const facetCentroid = centroidForNodes(model, facetCorners);
  const onElement = facetCorners.every((node) => elementCorners.includes(node));
  const outward = elementCentroid && facetCentroid && onElement ? subtractVector(facetCentroid, elementCentroid) : facet.normal;
  if (!outward)
    return 1;
  const [a, b, c] = facetCorners.map((node) => [0, 1, 2].map((component) => coordinateAt5(model.nodes.coordinates, node, component)));
  return dotVector(outward, crossVector(subtractVector(b, a), subtractVector(c, a))) < 0 ? -1 : 1;
}
function elementNodesLookup(model) {
  const blocks = [];
  let first = 0;
  for (const block of model.elementBlocks) {
    const nodesPerElement3 = elementNodeCount(block.type);
    const count2 = Math.floor(block.connectivity.length / nodesPerElement3);
    blocks.push({ first, count: count2, nodesPerElement: nodesPerElement3, connectivity: block.connectivity });
    first += count2;
  }
  return (element) => {
    const block = blocks.find((candidate) => element >= candidate.first && element < candidate.first + candidate.count);
    if (!block)
      return void 0;
    const offset = (element - block.first) * block.nodesPerElement;
    return block.connectivity.slice(offset, offset + block.nodesPerElement);
  };
}
function addToNode(vector2, node, force) {
  vector2[node * 3] += force[0];
  vector2[node * 3 + 1] += force[1];
  vector2[node * 3 + 2] += force[2];
}
function addVector(target, value) {
  target[0] += value[0];
  target[1] += value[1];
  target[2] += value[2];
}
function nodeSetCentroid(model, nodeSetName) {
  const nodeSet = model.nodeSets.find((set) => set.name === nodeSetName);
  return nodeSet ? centroidForNodes(model, Array.from(nodeSet.nodes)) : void 0;
}
function surfaceSetCentroid(model, surfaceSetName) {
  const surfaceSet = model.surfaceSets?.find((set) => set.name === surfaceSetName);
  if (!surfaceSet)
    return void 0;
  const surfaceFacets = model.surfaceFacets ?? extractBoundarySurfaceFacets(model);
  const facetById = new Map(surfaceFacets.map((facet) => [facet.id, facet]));
  const nodes = /* @__PURE__ */ new Set();
  for (const facetId of surfaceSet.facets) {
    for (const node of facetById.get(facetId)?.nodes ?? [])
      nodes.add(node);
  }
  return centroidForNodes(model, [...nodes]);
}
function modelCentroid(model) {
  return centroidForNodes(model, Array.from({ length: model.nodes.coordinates.length / 3 }, (_value, node) => node)) ?? [0, 0, 0];
}
function combinedLoadCentroid(model, perLoad) {
  let totalWeight = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const load of perLoad) {
    if (!load.loadCentroid)
      continue;
    const weight = Math.max(load.totalAppliedForceMagnitude, 1);
    x += load.loadCentroid[0] * weight;
    y += load.loadCentroid[1] * weight;
    z += load.loadCentroid[2] * weight;
    totalWeight += weight;
  }
  if (totalWeight > 0)
    return [x / totalWeight, y / totalWeight, z / totalWeight];
  return model.nodes.coordinates.length > 0 ? modelCentroid(model) : void 0;
}
function centroidForNodes(model, nodes) {
  if (nodes.length === 0)
    return void 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const node of nodes) {
    x += coordinateAt5(model.nodes.coordinates, node, 0);
    y += coordinateAt5(model.nodes.coordinates, node, 1);
    z += coordinateAt5(model.nodes.coordinates, node, 2);
  }
  return [x / nodes.length, y / nodes.length, z / nodes.length];
}
function vectorMagnitude(vector2) {
  return Math.hypot(vector2[0], vector2[1], vector2[2]);
}
function scaleVector(vector2, scale4) {
  return [vector2[0] * scale4, vector2[1] * scale4, vector2[2] * scale4];
}
function addVectors(left, right) {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}
function subtractVector(left, right) {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}
function crossVector(left, right) {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0]
  ];
}
function dotVector(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
function normalizeVector(vector2) {
  const magnitude = vectorMagnitude(vector2);
  return magnitude > 0 && Number.isFinite(magnitude) ? scaleVector(vector2, 1 / magnitude) : void 0;
}
function nodePoint2(model, node) {
  return [
    coordinateAt5(model.nodes.coordinates, node, 0),
    coordinateAt5(model.nodes.coordinates, node, 1),
    coordinateAt5(model.nodes.coordinates, node, 2)
  ];
}
function relativeVectorError(actual, expected, scale4) {
  return relativeBalanceError(vectorMagnitude(subtractVector(actual, expected)), scale4);
}
function coordinateAt5(coordinates, node, component) {
  return coordinates[node * 3 + component] ?? 0;
}

// packages/core/dist/numeric.js
function finiteExtrema(values, select) {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let found2 = false;
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    const value = select ? select(item, index) : item;
    if (!Number.isFinite(value))
      continue;
    found2 = true;
    if (value < min)
      min = value;
    if (value > max)
      max = value;
  }
  return found2 ? { min, max } : null;
}

// packages/core/dist/results.js
var CORE_SOLVERS = [
  "opencae-core-cloud",
  "opencae-core-sparse-tet",
  "opencae-core-nonlinear-tet",
  "opencae-core-mdof-tet",
  "opencae-core-modal-tet",
  "opencae-core-buckling-tet",
  "opencae-core-harmonic-tet",
  // Legacy: the solver was removed in December 2026. Results saved with its id must still open.
  "opencae-core-webgpu-matrix-free-tet4"
];
var CORE_THERMAL_SOLVER = "opencae-core-steady-thermal";
function solverSurfaceMeshFromModel(model, id = "solver-surface") {
  return solverSurfaceWithOwners(model, id).surfaceMesh;
}
function solverSurfaceWithOwners(model, id = "solver-surface") {
  const coordinates = model.nodes.coordinates;
  const volumeNodeCount = Math.floor(coordinates.length / 3);
  const facets = collectSurfaceFacets(model);
  const blockOf = elementBlockLookup(model);
  const surfaceNodesByMaterial = /* @__PURE__ */ new Map();
  const nodes = [];
  const nodeMap = [];
  const nodeBlocks = [];
  const triangles = [];
  for (const facet of facets) {
    if (facet.nodes.length < 3)
      continue;
    const block = blockOf(facet.element);
    const material = model.elementBlocks[block]?.material;
    let surfaceNodeByVolumeNode = surfaceNodesByMaterial.get(material);
    if (!surfaceNodeByVolumeNode) {
      surfaceNodeByVolumeNode = /* @__PURE__ */ new Map();
      surfaceNodesByMaterial.set(material, surfaceNodeByVolumeNode);
    }
    for (const facetTriangle of facetTriangles(facet.nodes)) {
      const triangle = facetTriangle.map((volumeNode) => {
        const existing = surfaceNodeByVolumeNode.get(volumeNode);
        if (existing !== void 0)
          return existing;
        const surfaceNode = nodes.length;
        surfaceNodeByVolumeNode.set(volumeNode, surfaceNode);
        nodeMap.push(volumeNode);
        nodeBlocks.push(block);
        nodes.push(surfaceNodeCoordinates(coordinates, volumeNode, volumeNodeCount));
        return surfaceNode;
      });
      triangles.push(triangle);
    }
  }
  const surfaceMesh = {
    id,
    nodes,
    triangles,
    coordinateSpace: model.coordinateSystem?.renderCoordinateSpace ?? "solver",
    source: "opencae_core_volume_mesh",
    nodeMap,
    volumeNodeCount
  };
  assertValidSurfaceMesh(surfaceMesh);
  return { surfaceMesh, nodeBlocks };
}
function solverVolumeWithOwners(model) {
  const types = new Set(model.elementBlocks.map((block) => block.type));
  const [type] = types;
  if (!type || types.size > 1)
    return void 0;
  const coordinates = model.nodes.coordinates;
  const modelNodeCount = Math.floor(coordinates.length / 3);
  const volumeNodesByMaterial = /* @__PURE__ */ new Map();
  const nodeMap = [];
  const nodeBlocks = [];
  const connectivity = new Uint32Array(model.elementBlocks.reduce((total2, block) => total2 + block.connectivity.length, 0));
  let written = 0;
  model.elementBlocks.forEach((block, blockIndex) => {
    let volumeNodes = volumeNodesByMaterial.get(block.material);
    if (!volumeNodes) {
      volumeNodes = new Int32Array(modelNodeCount).fill(-1);
      volumeNodesByMaterial.set(block.material, volumeNodes);
    }
    for (const modelNode of block.connectivity) {
      if (volumeNodes[modelNode] === -1) {
        volumeNodes[modelNode] = nodeMap.length;
        nodeMap.push(modelNode);
        nodeBlocks.push(blockIndex);
      }
      connectivity[written] = volumeNodes[modelNode];
      written += 1;
    }
  });
  const nodePositions = new Float32Array(nodeMap.length * 3);
  nodeMap.forEach((modelNode, node) => {
    for (let axis = 0; axis < 3; axis += 1)
      nodePositions[node * 3 + axis] = coordinates[modelNode * 3 + axis];
  });
  return { volumeMesh: { nodePositions, connectivity, nodesPerElement: type === "Tet10" ? 10 : 4 }, nodeMap, nodeBlocks };
}
function elementBlockLookup(model) {
  const ends = [];
  let end = 0;
  for (const block of model.elementBlocks) {
    end += Math.floor(block.connectivity.length / elementNodeCount(block.type));
    ends.push(end);
  }
  return (element) => Math.max(0, ends.findIndex((blockEnd) => element < blockEnd));
}
function facetTriangles(nodes) {
  if (nodes.length >= 6) {
    return [
      [nodes[0], nodes[3], nodes[5]],
      [nodes[3], nodes[1], nodes[4]],
      [nodes[5], nodes[4], nodes[2]],
      [nodes[3], nodes[4], nodes[5]]
    ];
  }
  return [[nodes[0], nodes[1], nodes[2]]];
}
function createCoreResultField(field2) {
  const extent = finiteExtrema(field2.values) ?? { min: 0, max: 0 };
  const values = Array.from(field2.values);
  return {
    ...field2,
    values,
    min: extent.min,
    max: extent.max
  };
}
function validateCoreResult(result) {
  if (result.analysisType === "steady_state_thermal")
    return validateThermalCoreResult(result);
  if (result.analysisType === "modal_analysis")
    return validateModalCoreResult(result);
  if (result.analysisType === "linear_buckling")
    return validateBucklingCoreResult(result);
  const errors = [];
  validateSummary(result.summary, errors);
  validateProvenance(result.provenance, errors);
  if (!result.surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Production Core results must include the solver surface mesh.", "surfaceMesh"));
  }
  if (!Array.isArray(result.fields) || result.fields.length === 0) {
    errors.push(issue("empty-fields", "Core result must contain at least one field.", "fields"));
  } else {
    result.fields.forEach((field2, index) => validateField(field2, index, result.surfaceMesh, errors));
    validateRequiredProductionFields(result, errors);
  }
  if (result.surfaceMesh)
    validateSurfaceMesh(result.surfaceMesh, errors);
  if (!result.summary.transient) {
    errors.push(...validateProductionSurfaceFieldInvariant(result).errors);
  } else {
    validateTransientProductionSurfaceFields(result, errors);
  }
  validateRequiredDiagnostics(result, errors);
  validateVolume(result.volume, errors);
  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}
function validateProductionSurfaceFieldInvariant(result, options = {}) {
  const errors = [];
  const stressFieldId = options.stressFieldId ?? "stress-surface";
  const displacementFieldId = options.displacementFieldId ?? "displacement-surface";
  const surfaceMesh = result.surfaceMesh;
  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Production Core results must include the solver surface mesh.", "surfaceMesh"));
  } else {
    if (surfaceMesh.source !== "opencae_core_volume_mesh") {
      errors.push(issue("invalid-surface-mesh-source", "Production rendering must use the solver surface mesh, not display geometry.", "surfaceMesh.source"));
    }
    validateSurfaceMesh(surfaceMesh, errors);
  }
  const stressField = result.fields.find((field2) => field2.id === stressFieldId);
  const displacementField = result.fields.find((field2) => field2.id === displacementFieldId);
  if (!stressField) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${stressFieldId} is required.`, "fields"));
  } else {
    validateProductionSurfaceField(stressField, "stress", stressFieldId, surfaceMesh, "fields.stress", errors);
  }
  if (!displacementField) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${displacementFieldId} is required.`, "fields"));
  } else {
    validateProductionSurfaceField(displacementField, "displacement", displacementFieldId, surfaceMesh, "fields.displacement", errors);
    if (options.requireDisplacementVectors && displacementField.vectors === void 0) {
      errors.push(issue("missing-surface-displacement-vectors", "Solver surface displacement fields must include vectors for deformation rendering.", "fields.displacement.vectors"));
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}
function assertProductionSurfaceFieldInvariant(result, options = {}) {
  const report2 = validateProductionSurfaceFieldInvariant(result, options);
  if (!report2.ok) {
    const details = report2.errors.map((error) => `${error.code}: ${error.message}`).join("; ");
    throw new Error(`Production solver surface invariant failed: ${details}`);
  }
}
function validateRequiredProductionFields(result, errors) {
  const transient = result.summary.transient !== void 0;
  const fields = new Map(result.fields.map((field2) => [field2.id, field2]));
  if (!transient) {
    requireField(fields, "displacement-surface", "displacement", "node", errors);
    requireField(fields, "stress-surface", "stress", "node", errors);
    requireField(fields, "stress-von-mises-element", "stress", "element", errors);
    if (result.fields.some((field2) => field2.type === "safety_factor" && field2.location === "element")) {
      requireField(fields, "safety-factor-surface", "safety_factor", "node", errors);
    }
    return;
  }
  if (!result.fields.some((field2) => field2.type === "displacement" && field2.location === "node" && field2.surfaceMeshRef === result.surfaceMesh?.id)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include node displacement fields on the solver surface mesh.", "fields"));
  }
  if (!result.fields.some((field2) => field2.type === "stress" && field2.location === "node" && field2.surfaceMeshRef === result.surfaceMesh?.id)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include recovered node stress fields on the solver surface mesh.", "fields"));
  }
  if (!result.fields.some((field2) => field2.type === "stress" && field2.location === "element" && field2.surfaceMeshRef === void 0)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include raw element engineering stress fields.", "fields"));
  }
}
function validateTransientProductionSurfaceFields(result, errors) {
  const surfaceMesh = result.surfaceMesh;
  const surfaceNodeFields = result.fields.filter((field2) => field2.location === "node" && (field2.type === "stress" || field2.type === "displacement" || field2.type === "velocity" || field2.type === "acceleration" || field2.type === "safety_factor"));
  for (const field2 of surfaceNodeFields) {
    validateTransientSurfaceNodeField(field2, surfaceMesh, errors);
  }
  const hasSafetyFactorFields = result.fields.some((field2) => field2.type === "safety_factor");
  const displacementSurfaceFields = result.fields.filter((field2) => field2.type === "displacement" && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id);
  for (const displacementField of displacementSurfaceFields) {
    const hasFrameStress = result.fields.some((field2) => field2.type === "stress" && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id && field2.frameIndex === displacementField.frameIndex);
    if (!hasFrameStress) {
      errors.push(issue("missing-required-result-field", `Dynamic Core displacement frame ${displacementField.frameIndex} requires a matching node stress field on the solver surface mesh.`, "fields"));
    }
    if (hasSafetyFactorFields) {
      const hasFrameSafetyFactor = result.fields.some((field2) => field2.type === "safety_factor" && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id && field2.frameIndex === displacementField.frameIndex);
      if (!hasFrameSafetyFactor) {
        errors.push(issue("missing-required-result-field", `Dynamic Core displacement frame ${displacementField.frameIndex} requires a matching node safety_factor field on the solver surface mesh.`, "fields"));
      }
    }
  }
  const stressFields = result.fields.filter((field2) => field2.type === "stress" && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id);
  for (const stressField of stressFields) {
    const displacementField = result.fields.find((field2) => field2.type === "displacement" && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id && field2.frameIndex === stressField.frameIndex && field2.timeSeconds === stressField.timeSeconds);
    if (!displacementField) {
      errors.push(issue("missing-required-result-field", "Dynamic Core stress fields must have a matching displacement field on the same solver surface frame.", "fields"));
      continue;
    }
    errors.push(...validateProductionSurfaceFieldInvariant({
      surfaceMesh,
      fields: [stressField, displacementField]
    }, {
      stressFieldId: stressField.id,
      displacementFieldId: displacementField.id
    }).errors);
  }
}
function validateTransientSurfaceNodeField(field2, surfaceMesh, errors) {
  const path = `fields.${field2.id}`;
  if (!surfaceMesh)
    return;
  if (field2.surfaceMeshRef !== surfaceMesh.id) {
    errors.push(issue("missing-surface-mesh-reference", "Dynamic solver-surface node fields must reference the solver surface mesh.", `${path}.surfaceMeshRef`));
  }
  if (field2.values.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-length-mismatch", "Dynamic solver-surface node field length must match surface node count.", `${path}.values`));
  }
  if (field2.samples !== void 0 && field2.samples.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-sample-length-mismatch", "Dynamic solver-surface node field samples must align one-to-one with surface nodes.", `${path}.samples`));
  }
  if (field2.vectors !== void 0 && field2.vectors.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-vector-length-mismatch", "Dynamic solver-surface node field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
  }
}
function requireField(fields, id, type, location, errors) {
  const field2 = fields.get(id);
  if (!field2) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${id} is required.`, "fields"));
    return;
  }
  if (field2.type !== type || field2.location !== location) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${id} has the wrong type or location.`, `fields.${id}`));
  }
}
function validateProductionSurfaceField(field2, expectedType, expectedId, surfaceMesh, path, errors) {
  if (field2.id !== expectedId) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${expectedId} has the wrong id.`, `${path}.id`));
  }
  if (field2.type !== expectedType) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${expectedId} has the wrong type.`, `${path}.type`));
  }
  if (field2.location !== "node") {
    errors.push(issue("surface-field-location-mismatch", "Surface mesh fields must be node fields.", `${path}.location`));
  }
  if (!surfaceMesh)
    return;
  if (field2.surfaceMeshRef !== surfaceMesh.id) {
    errors.push(issue("missing-surface-mesh-reference", "Core result field surfaceMeshRef must reference the solver surface mesh.", `${path}.surfaceMeshRef`));
  }
  if (field2.values.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-length-mismatch", "Solver surface field length does not match surface node count.", `${path}.values`));
  }
  if (field2.samples !== void 0 && field2.samples.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-sample-length-mismatch", "Surface mesh field samples must align one-to-one with surface nodes.", `${path}.samples`));
  }
  if (field2.vectors !== void 0 && field2.vectors.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-vector-length-mismatch", "Surface mesh field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
  }
}
function validateRequiredDiagnostics(result, errors) {
  const diagnostic = result.diagnostics.find((candidate) => !!candidate && typeof candidate === "object" && candidate.id === "core-solve-diagnostics");
  if (!diagnostic) {
    errors.push(issue("missing-core-solve-diagnostics", "Production Core results must include core-solve-diagnostics.", "diagnostics"));
    return;
  }
  if (diagnostic.fieldSurfaceAlignment !== "ok") {
    errors.push(issue("invalid-field-surface-alignment", "Core solve diagnostics must report ok field surface alignment.", "diagnostics.core-solve-diagnostics.fieldSurfaceAlignment"));
  }
  const surfaceNodeCount = result.surfaceMesh?.nodes.length;
  if (surfaceNodeCount !== void 0 && (diagnostic.surfaceNodeCount !== surfaceNodeCount || diagnostic.stressFieldValueCount !== surfaceNodeCount || diagnostic.displacementFieldValueCount !== surfaceNodeCount)) {
    errors.push(issue("diagnostic-surface-field-count-mismatch", "Core solve diagnostics must match solver surface field counts.", "diagnostics.core-solve-diagnostics"));
  }
}
function validateProvenance(provenance, errors) {
  validateCoreOrigin(provenance, CORE_SOLVERS, errors);
  if (provenance.units !== "mm-N-s-MPa") {
    errors.push(issue("invalid-provenance-units", "Production Core result provenance units must be mm-N-s-MPa.", "provenance.units"));
  }
}
function validateThermalProvenance(provenance, errors) {
  validateCoreOrigin(provenance, [CORE_THERMAL_SOLVER], errors);
  if (provenance.units !== "m-N-s-Pa" && provenance.units !== "mm-N-s-MPa") {
    errors.push(issue("invalid-provenance-units", "Thermal Core result provenance units must be the units of the model.", "provenance.units"));
  }
}
function validateCoreOrigin(provenance, solvers, errors) {
  if (provenance.kind !== "opencae_core_fea") {
    errors.push(issue("invalid-provenance", "Core result provenance kind must be opencae_core_fea.", "provenance.kind"));
  }
  if (provenance.resultSource !== "computed") {
    errors.push(issue("invalid-provenance", "Production Core result provenance must be computed.", "provenance.resultSource"));
  }
  if (!solvers.includes(provenance.solver)) {
    errors.push(issue("invalid-provenance", "Production Core result solver must be an OpenFEA Core solver.", "provenance.solver"));
  }
  if (provenance.meshSource !== "actual_volume_mesh" && provenance.meshSource !== "structured_block_core") {
    errors.push(issue("invalid-provenance", "Production Core result meshSource must be actual Core mesh data.", "provenance.meshSource"));
  }
}
function collectSurfaceFacets(model) {
  const boundary = extractBoundarySurfaceFacets({
    nodes: {
      coordinates: Array.from(model.nodes.coordinates)
    },
    elementBlocks: model.elementBlocks.map((block) => ({
      name: block.name,
      type: block.type,
      material: block.material,
      connectivity: Array.from(block.connectivity)
    }))
  });
  if (boundary.length > 0)
    return boundary;
  return (model.surfaceFacets ?? []).map((facet) => ({
    ...facet,
    nodes: Array.from(facet.nodes)
  }));
}
function validateSummary(summary, errors) {
  if (!Number.isFinite(summary.maxStress)) {
    errors.push(issue("non-finite-summary", "Summary maxStress must be finite.", "summary.maxStress"));
  }
  if (summary.maxStressUnits !== "MPa") {
    errors.push(issue("missing-summary-units", "Summary maxStressUnits must be MPa.", "summary.maxStressUnits"));
  }
  if (!Number.isFinite(summary.maxDisplacement)) {
    errors.push(issue("non-finite-summary", "Summary maxDisplacement must be finite.", "summary.maxDisplacement"));
  }
  if (summary.maxDisplacementUnits !== "mm") {
    errors.push(issue("missing-summary-units", "Summary maxDisplacementUnits must be mm.", "summary.maxDisplacementUnits"));
  }
  if (summary.safetyFactor !== void 0 && !Number.isFinite(summary.safetyFactor)) {
    errors.push(issue("non-finite-summary", "Summary safetyFactor must be finite when present.", "summary.safetyFactor"));
  }
  if (!Number.isFinite(summary.reactionForce)) {
    errors.push(issue("non-finite-summary", "Summary reactionForce must be finite.", "summary.reactionForce"));
  }
  if (summary.reactionForceUnits !== "N") {
    errors.push(issue("missing-summary-units", "Summary reactionForceUnits must be N.", "summary.reactionForceUnits"));
  }
  if (summary.frequencyResponse)
    validateFrequencyResponse(summary.frequencyResponse, errors);
  if (summary.nonlinear && !(summary.nonlinear.loadFraction > 0 && summary.nonlinear.loadFraction <= 1)) {
    errors.push(issue("invalid-load-fraction", "The solved share of the load must be above 0 and at most 1.", "summary.nonlinear.loadFraction"));
  }
  if (!summary.provenance) {
    errors.push(issue("missing-summary-provenance", "Summary provenance must be present.", "summary.provenance"));
  } else {
    validateProvenance(summary.provenance, errors);
  }
}
function validateFrequencyResponse(response, errors) {
  const path = "summary.frequencyResponse";
  const { frequenciesHz, displacementAmplitudes, peakFrequencyHz } = response;
  if (!frequenciesHz.length || displacementAmplitudes.length !== frequenciesHz.length) {
    errors.push(issue("frequency-response-mismatch", "A frequency response needs one amplitude per swept frequency.", path));
  }
  if (!displacementAmplitudes.every((value) => value >= 0 && Number.isFinite(value)) || frequenciesHz.some((value, index) => !(value >= 0) || value <= (frequenciesHz[index - 1] ?? -1))) {
    errors.push(issue("invalid-frequency-response", "Swept frequencies must ascend from 0 or above, with finite amplitudes.", path));
  }
  if (!frequenciesHz.includes(peakFrequencyHz)) {
    errors.push(issue("invalid-frequency-response", "The peak frequency must be one of the swept frequencies.", `${path}.peakFrequencyHz`));
  }
}
function validateModalCoreResult(result) {
  const errors = [];
  validateModes(result, "modal_analysis", "Modal", errors, (field2) => field2.frequencyHz > 0 && field2.eigenvalue > 0);
  if (result.summary.massParticipation)
    validateModalMassParticipation(result.summary, errors);
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}
function validateBucklingCoreResult(result) {
  const errors = [];
  validateModes(result, "linear_buckling", "Buckling", errors, (field2) => field2.loadFactor > 0);
  const { maxStress, maxDisplacement, yieldLoadFactor } = result.summary.reference;
  if (![maxStress, maxDisplacement].every(Number.isFinite) || yieldLoadFactor !== void 0 && !(yieldLoadFactor > 0)) {
    errors.push(issue("non-finite-summary", "The buckling reference solution must be finite.", "summary.reference"));
  }
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}
function validateThermalCoreResult(result) {
  const errors = [];
  const { summary, fields, surfaceMesh, nodalTemperatures } = result;
  validateThermalProvenance(result.provenance, errors);
  validateThermalSummary(summary, errors);
  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Thermal results must include the solver surface mesh.", "surfaceMesh"));
  } else {
    validateSurfaceMesh(surfaceMesh, errors);
  }
  fields.forEach((field2, index) => validateField(field2, index, surfaceMesh, errors));
  for (const type of ["temperature", "heat_flux"]) {
    if (!fields.some((field2) => field2.type === type && field2.location === "node" && field2.surfaceMeshRef === surfaceMesh?.id)) {
      errors.push(issue("missing-required-result-field", `Thermal results must include a node ${type} field on the solver surface mesh.`, "fields"));
    }
  }
  if (surfaceMesh?.volumeNodeCount !== void 0 && nodalTemperatures.length !== surfaceMesh.volumeNodeCount) {
    errors.push(issue("nodal-temperature-length-mismatch", "Thermal results must have one temperature per node of the model.", "nodalTemperatures"));
  }
  if (!Array.prototype.every.call(nodalTemperatures, Number.isFinite)) {
    errors.push(issue("non-finite-nodal-temperature", "Temperatures must be finite at every node of the model.", "nodalTemperatures"));
  }
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}
function validateThermalSummary(summary, errors) {
  const { minTemperature, maxTemperature, maxHeatFlux, appliedHeat, generatedHeat, reactionHeat, energyBalanceRelativeError, convectedHeat } = summary;
  const figures = { minTemperature, maxTemperature, maxHeatFlux, appliedHeat, generatedHeat, reactionHeat, energyBalanceRelativeError, ...convectedHeat };
  for (const [name, value] of Object.entries(figures)) {
    if (!Number.isFinite(value))
      errors.push(issue("non-finite-summary", `Summary ${name} must be finite.`, `summary.${name in summary ? name : `convectedHeat.${name}`}`));
  }
  if (minTemperature > maxTemperature || maxHeatFlux < 0 || energyBalanceRelativeError < 0) {
    errors.push(issue("invalid-thermal-summary", "Summary temperatures must be ordered, and the heat flux and the balance error at least 0.", "summary"));
  }
  if (summary.temperatureUnits !== "°C" || !["W/m^2", "W/mm^2"].includes(summary.heatFluxUnits) || summary.heatRateUnits !== "W") {
    errors.push(issue("missing-summary-units", "Thermal summaries must be in °C, W/m^2 or W/mm^2, and W.", "summary"));
  }
  if (!summary.provenance) {
    errors.push(issue("missing-summary-provenance", "Summary provenance must be present.", "summary.provenance"));
  } else {
    validateThermalProvenance(summary.provenance, errors);
  }
}
function validateModes(result, analysisType, label, errors, hasPositiveEigenvalue) {
  const { summary, fields, surfaceMesh } = result;
  const kind = label.toLowerCase();
  validateProvenance(result.provenance, errors);
  if (summary.analysisType !== analysisType) {
    errors.push(issue(`invalid-${kind}-summary`, `${label} result summary must identify ${analysisType}.`, "summary.analysisType"));
  }
  if (!Number.isInteger(summary.requestedModeCount) || summary.requestedModeCount < 1 || summary.requestedModeCount > MAX_MODE_COUNT) {
    errors.push(issue(`invalid-${kind}-mode-count`, `${label} requestedModeCount must be an integer from 1 through ${MAX_MODE_COUNT}.`, "summary.requestedModeCount"));
  }
  if (summary.convergedModeCount !== summary.modes.length || fields.length !== summary.modes.length) {
    errors.push(issue(`${kind}-mode-count-mismatch`, `${label} fields and mode summaries must match convergedModeCount.`, "summary.convergedModeCount"));
  }
  if (summary.convergedModeCount < summary.requestedModeCount && !summary.warning) {
    errors.push(issue("missing-partial-convergence-warning", `Partially converged ${kind} results require an explicit warning.`, "summary.warning"));
  }
  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", `${label} results must include the solver surface mesh.`, "surfaceMesh"));
  } else {
    validateSurfaceMesh(surfaceMesh, errors);
  }
  fields.forEach((field2, index) => {
    validateField(field2, index, surfaceMesh, errors);
    if (field2.type !== "mode_shape" || field2.location !== "node" || field2.units !== "normalized") {
      errors.push(issue(`invalid-${kind}-field`, `${label} fields must be normalized node-located mode_shape vectors.`, `fields[${index}]`));
    }
    if (!field2.vectors || field2.vectors.length !== surfaceMesh?.nodes.length) {
      errors.push(issue(`missing-${kind}-vectors`, `${label} mode_shape fields require one vector per solver surface node.`, `fields[${index}].vectors`));
    }
    if (!Number.isInteger(field2.modeIndex) || !hasPositiveEigenvalue(field2) || !(field2.scaledResidual >= 0)) {
      errors.push(issue(`invalid-${kind}-metadata`, `${label} fields require a mode number, a positive eigenvalue and a non-negative scaled residual.`, `fields[${index}]`));
    }
  });
  const diagnosticId = `${kind}-solve-diagnostics`;
  if (!result.diagnostics.some((candidate) => candidate && typeof candidate === "object" && candidate.id === diagnosticId)) {
    errors.push(issue(`missing-${kind}-diagnostics`, `${label} results require ${diagnosticId}.`, "diagnostics"));
  }
}
function validateModalMassParticipation(summary, errors) {
  const participation = summary.massParticipation;
  const path = "summary.massParticipation";
  if (participation.massUnits !== "kg" && participation.massUnits !== "t") {
    errors.push(issue("invalid-mass-participation-units", "Mass participation massUnits must be kg or t.", `${path}.massUnits`));
  }
  if (!(participation.totalMass > 0) || !Number.isFinite(participation.totalMass)) {
    errors.push(issue("invalid-mass-participation-total", "Mass participation totalMass must be positive and finite.", `${path}.totalMass`));
  }
  if (!finiteTriple(participation.unconstrainedMass)) {
    errors.push(issue("invalid-mass-participation-total", "Mass participation unconstrainedMass must contain three finite numbers.", `${path}.unconstrainedMass`));
  }
  const modeIndexes = summary.modes.map((mode) => mode.modeIndex);
  if (participation.modes.length !== modeIndexes.length || participation.modes.some((mode, index) => mode.modeIndex !== modeIndexes[index])) {
    errors.push(issue("mass-participation-mode-mismatch", "Mass participation entries must match the converged modes in order.", `${path}.modes`));
  }
  participation.modes.forEach((mode, index) => {
    const values = [mode.participationFactor, mode.effectiveMass, mode.effectiveMassRatio, mode.cumulativeEffectiveMassRatio];
    if (!values.every(finiteTriple) || mode.effectiveMass.some((value) => value < 0)) {
      errors.push(issue("invalid-mass-participation-mode", "Mass participation values must be finite with non-negative effective mass.", `${path}.modes[${index}]`));
    }
  });
}
function finiteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === "number" && Number.isFinite(component));
}
function validateField(field2, index, surfaceMesh, errors) {
  const path = `fields[${index}]`;
  if (!Array.isArray(field2.values) || field2.values.length === 0) {
    errors.push(issue("empty-field-values", "Core result field values must be non-empty.", `${path}.values`));
  }
  field2.values.forEach((value, valueIndex) => {
    if (!Number.isFinite(value)) {
      errors.push(issue("non-finite-field-value", "Core result field values must be finite.", `${path}.values[${valueIndex}]`));
    }
  });
  if (field2.tensorValues !== void 0) {
    if (field2.tensorValues.length !== field2.values.length * 6) {
      errors.push(issue("invalid-field-tensor-length", "Stress tensors must contain six components per scalar value.", `${path}.tensorValues`));
    }
    field2.tensorValues.forEach((value, valueIndex) => {
      if (!Number.isFinite(value)) {
        errors.push(issue("non-finite-field-tensor", "Stress tensor components must be finite.", `${path}.tensorValues[${valueIndex}]`));
      }
    });
  }
  if (field2.vectors !== void 0) {
    field2.vectors.forEach((vector2, vectorIndex) => {
      for (let component = 0; component < 3; component += 1) {
        if (!Number.isFinite(vector2[component])) {
          errors.push(issue("non-finite-field-vector", "Core result field vectors must be finite.", `${path}.vectors[${vectorIndex}]`));
        }
      }
    });
  }
  if (!Number.isFinite(field2.min) || !Number.isFinite(field2.max) || field2.min > field2.max) {
    errors.push(issue("invalid-field-range", "Core result field min/max must be finite and ordered.", path));
  }
  if (typeof field2.units !== "string" || field2.units.length === 0) {
    errors.push(issue("missing-field-units", "Core result field units must be present.", `${path}.units`));
  }
  if (field2.values.length > 0 && field2.values.every(Number.isFinite)) {
    const { min: actualMin, max: actualMax } = finiteExtrema(field2.values);
    if (field2.min > actualMin + 1e-12 || field2.max < actualMax - 1e-12) {
      errors.push(issue("invalid-field-range", "Core result field min/max must enclose field values.", path));
    }
  }
  if (requiresFrameMetadata(field2) && (!Number.isInteger(field2.frameIndex) || !Number.isFinite(field2.timeSeconds))) {
    errors.push(issue("missing-frame-metadata", "Dynamic Core result fields must include frameIndex and timeSeconds.", path));
  }
  if (field2.surfaceMeshRef !== void 0) {
    if (!surfaceMesh || field2.surfaceMeshRef !== surfaceMesh.id) {
      errors.push(issue("missing-surface-mesh-reference", "Core result field surfaceMeshRef must reference the result surface mesh.", `${path}.surfaceMeshRef`));
    } else {
      if (field2.location !== "node") {
        errors.push(issue("surface-field-location-mismatch", "Surface mesh fields must be node fields.", `${path}.location`));
      }
      if (field2.values.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-length-mismatch", "Solver surface field length does not match surface mesh node count.", `${path}.values`));
      }
      if (field2.samples !== void 0 && field2.samples.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-sample-length-mismatch", "Surface mesh field samples must align one-to-one with surface nodes.", `${path}.samples`));
      }
      if (field2.vectors !== void 0 && field2.vectors.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-vector-length-mismatch", "Surface mesh field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
      }
    }
  }
}
function validateSurfaceMesh(surfaceMesh, errors) {
  if (!Array.isArray(surfaceMesh.nodes) || surfaceMesh.nodes.length === 0) {
    errors.push(issue("empty-surface-mesh-nodes", "Surface mesh must include at least one node.", "surfaceMesh.nodes"));
  }
  if (!Array.isArray(surfaceMesh.triangles) || surfaceMesh.triangles.length === 0) {
    errors.push(issue("empty-surface-mesh-triangles", "Surface mesh must include at least one triangle.", "surfaceMesh.triangles"));
  }
  surfaceMesh.nodes.forEach((node, nodeIndex) => {
    for (let component = 0; component < 3; component += 1) {
      if (!Number.isFinite(node[component])) {
        errors.push(issue("non-finite-surface-node", "Surface mesh node coordinates must be finite.", `surfaceMesh.nodes[${nodeIndex}]`));
      }
    }
  });
  surfaceMesh.triangles.forEach((triangle, triangleIndex) => {
    for (const node of triangle) {
      if (!Number.isInteger(node) || node < 0 || node >= surfaceMesh.nodes.length) {
        errors.push(issue("invalid-surface-triangle-node", "Surface mesh triangle references a missing surface node.", `surfaceMesh.triangles[${triangleIndex}]`));
      }
    }
  });
  if (!Array.isArray(surfaceMesh.nodeMap)) {
    errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap must be present.", "surfaceMesh.nodeMap"));
    return;
  }
  if (surfaceMesh.nodeMap.length !== surfaceMesh.nodes.length) {
    errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap must align one-to-one with surface nodes.", "surfaceMesh.nodeMap"));
  }
  surfaceMesh.nodeMap.forEach((volumeNode, index) => {
    if (!Number.isInteger(volumeNode) || volumeNode < 0) {
      errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap entries must be non-negative node ids.", `surfaceMesh.nodeMap[${index}]`));
    } else if (surfaceMesh.volumeNodeCount !== void 0 && volumeNode >= surfaceMesh.volumeNodeCount) {
      errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap entries must reference existing volume nodes.", `surfaceMesh.nodeMap[${index}]`));
    }
  });
}
function validateVolume(volume, errors) {
  if (!volume)
    return;
  const { nodePositions, connectivity, nodesPerElement: nodesPerElement3, yieldStrengths: yieldStrengths2 } = volume.mesh;
  const nodeCount = nodePositions.length / 3;
  const wholeElements = connectivity.length > 0 && connectivity.length % nodesPerElement3 === 0;
  if (!Number.isInteger(nodeCount) || !wholeElements || !connectivity.every((node) => node < nodeCount) || !nodePositions.every(Number.isFinite)) {
    errors.push(issue("invalid-volume-mesh", "The volume mesh must hold finite nodes and whole elements that refer to them.", "volume.mesh"));
  }
  if (yieldStrengths2 && yieldStrengths2.length !== nodeCount) {
    errors.push(issue("misaligned-volume-field", "Yield strengths must have one value per volume node.", "volume.mesh.yieldStrengths"));
  }
  volume.states.forEach(({ fields, displacement: displacement2 }, index) => {
    if (fields.some(({ values }) => values.length !== nodeCount) || displacement2 && displacement2.length !== nodeCount * 3) {
      errors.push(issue("misaligned-volume-field", "Volume fields must have one value per volume node.", `volume.states[${index}]`));
    }
    if (!fields.every(({ values }) => values.every(Number.isFinite)) || displacement2 && !displacement2.every(Number.isFinite)) {
      errors.push(issue("non-finite-volume-field", "Volume field values must be finite.", `volume.states[${index}]`));
    }
  });
}
function surfaceNodeCoordinates(coordinates, volumeNode, volumeNodeCount) {
  if (!Number.isInteger(volumeNode) || volumeNode < 0 || volumeNode >= volumeNodeCount) {
    throw new Error(`Surface mesh facet references invalid volume node ${volumeNode}.`);
  }
  const offset = volumeNode * 3;
  const point = [
    coordinates[offset],
    coordinates[offset + 1],
    coordinates[offset + 2]
  ];
  if (!point.every(Number.isFinite)) {
    throw new Error(`Surface mesh facet references non-finite coordinates for volume node ${volumeNode}.`);
  }
  return point;
}
function assertValidSurfaceMesh(surfaceMesh) {
  if (surfaceMesh.nodeMap.length !== surfaceMesh.nodes.length) {
    throw new Error("Surface mesh nodeMap must align one-to-one with surface nodes.");
  }
  const volumeNodeCount = surfaceMesh.volumeNodeCount ?? Number.POSITIVE_INFINITY;
  for (let index = 0; index < surfaceMesh.nodeMap.length; index += 1) {
    const volumeNode = surfaceMesh.nodeMap[index];
    if (!Number.isInteger(volumeNode) || volumeNode < 0 || volumeNode >= volumeNodeCount) {
      throw new Error(`Surface mesh nodeMap entry ${index} references invalid volume node ${volumeNode}.`);
    }
  }
  for (let triangleIndex = 0; triangleIndex < surfaceMesh.triangles.length; triangleIndex += 1) {
    for (const surfaceNode of surfaceMesh.triangles[triangleIndex]) {
      if (!Number.isInteger(surfaceNode) || surfaceNode < 0 || surfaceNode >= surfaceMesh.nodes.length) {
        throw new Error(`Surface mesh triangle ${triangleIndex} references invalid surface node ${surfaceNode}.`);
      }
    }
  }
}
function requiresFrameMetadata(field2) {
  return field2.type === "velocity" || field2.type === "acceleration" || field2.frameIndex !== void 0 || field2.timeSeconds !== void 0;
}
function issue(code, message, path) {
  return { code, message, path };
}

// packages/core/dist/validation.js
var COMPONENTS = /* @__PURE__ */ new Set(["x", "y", "z"]);
var DYNAMIC_PROFILES = /* @__PURE__ */ new Set(["step", "ramp", "quasi_static", "half_sine", "sinusoidal"]);
var MAX_CORE_MODEL_ELEMENTS = 24e5;
function validateModelJson(input) {
  const errors = [];
  if (!isRecord(input)) {
    return report([
      {
        code: "invalid-model",
        message: "Model must be an object.",
        path: "$"
      }
    ]);
  }
  if (input.schema !== OPENFEA_MODEL_SCHEMA) {
    errors.push(issue2("invalid-schema", "Model schema must be opencae.model.", "$.schema"));
  }
  if (input.schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION && input.schemaVersion !== OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION && input.schemaVersion !== OPENFEA_LEGACY_MODEL_SCHEMA_VERSION && input.schemaVersion !== OPENFEA_OLDEST_MODEL_SCHEMA_VERSION) {
    errors.push(issue2("invalid-schema-version", "Model schemaVersion must be 0.1.0, 0.2.0, 0.3.0, or 0.4.0.", "$.schemaVersion"));
  }
  const coordinates = isRecord(input.nodes) ? input.nodes.coordinates : void 0;
  const nodeCount = validateCoordinates(coordinates, errors);
  const materials = validateMaterials(input.materials, errors);
  const materialNames = new Set(materials.names);
  const elementValidation = validateElementBlocks(input.elementBlocks, coordinates, nodeCount, materialNames, errors);
  const nodeSetNames = validateNodeSets(input.nodeSets, nodeCount, errors);
  const elementSetNames = validateElementSets(input.elementSets, elementValidation.totalElements, errors);
  const surfaceFacetIds = validateSurfaceFacets(input.surfaceFacets, elementValidation.elements, nodeCount, errors);
  const surfaceSetNames = validateSurfaceSets(input.surfaceSets, surfaceFacetIds, errors);
  const boundaryConditionNames = validateBoundaryConditions(input.boundaryConditions, nodeSetNames, surfaceSetNames, errors);
  const loadTypes = validateLoads(input.loads, nodeSetNames, elementSetNames, surfaceSetNames, input.schemaVersion, nodeCount, errors);
  validateSteps(input.steps, boundaryConditionNames, new Set(loadTypes.keys()), loadTypes, errors);
  validateThermalSchemaVersion(input.schemaVersion, input.boundaryConditions, input.loads, input.steps, errors);
  validateConditionSteps(input.boundaryConditions, input.steps, errors);
  validateCoordinateSystem(input.coordinateSystem, errors);
  validateMeshProvenance(input.meshProvenance, errors);
  validateMeshConnections(input.meshConnections, surfaceSetNames, errors);
  validateInertialMaterialDensity(input.steps, input.elementBlocks, materials.densityByName, errors);
  validateThermalMaterialConductivity(input.steps, input.elementBlocks, materials.conductivityByName, errors);
  validateThermalExpansion(input, loadTypes, errors);
  if (elementValidation.connectivityOk && elementValidation.totalElements > 1) {
    const components = connectedComponents({ elementBlocks: elementValidation.blocks });
    validateMeshConnectionCoverage(input.meshConnections, input.surfaceSets, input.surfaceFacets, components, errors);
  }
  return report(errors);
}
function validateCoordinates(coordinates, errors) {
  if (!Array.isArray(coordinates)) {
    errors.push(issue2("invalid-node-coordinates", "nodes.coordinates must be an array.", "$.nodes.coordinates"));
    return 0;
  }
  if (coordinates.length === 0) {
    errors.push(issue2("invalid-node-count", "Model must contain at least one node.", "$.nodes.coordinates"));
  }
  if (coordinates.length % 3 !== 0) {
    errors.push(issue2("invalid-node-coordinate-length", "nodes.coordinates length must be divisible by 3.", "$.nodes.coordinates"));
  }
  coordinates.forEach((coordinate2, index) => {
    if (!isFiniteNumber(coordinate2)) {
      errors.push(issue2("invalid-node-coordinate", "Node coordinates must be finite numbers.", `$.nodes.coordinates[${index}]`));
    }
  });
  return Math.floor(coordinates.length / 3);
}
function validateMaterials(materials, errors) {
  if (!Array.isArray(materials)) {
    errors.push(issue2("invalid-materials", "materials must be an array.", "$.materials"));
    return { names: [], densityByName: /* @__PURE__ */ new Map(), conductivityByName: /* @__PURE__ */ new Map() };
  }
  const names = /* @__PURE__ */ new Set();
  const validNames = [];
  const densityByName = /* @__PURE__ */ new Map();
  const conductivityByName = /* @__PURE__ */ new Map();
  materials.forEach((material, index) => {
    const path = `$.materials[${index}]`;
    if (!isRecord(material)) {
      errors.push(issue2("invalid-material", "Material must be an object.", path));
      return;
    }
    if (!isNonEmptyString(material.name)) {
      errors.push(issue2("invalid-material-name", "Material name must be a non-empty string.", `${path}.name`));
    } else {
      if (names.has(material.name)) {
        errors.push(issue2("duplicate-material-name", "Material names must be unique.", `${path}.name`));
      }
      names.add(material.name);
      validNames.push(material.name);
      densityByName.set(material.name, typeof material.density === "number" ? material.density : void 0);
      conductivityByName.set(material.name, typeof material.thermalConductivity === "number" ? material.thermalConductivity : void 0);
    }
    if (material.type !== "isotropicLinearElastic") {
      errors.push(issue2("invalid-material-type", "Material type must be isotropicLinearElastic.", `${path}.type`));
    }
    if (!isFiniteNumber(material.youngModulus) || material.youngModulus <= 0) {
      errors.push(issue2("invalid-young-modulus", "youngModulus must be a positive finite number.", `${path}.youngModulus`));
    }
    if (!isFiniteNumber(material.poissonRatio) || material.poissonRatio <= -1 || material.poissonRatio >= 0.5) {
      errors.push(issue2("invalid-poisson-ratio", "poissonRatio must be finite and greater than -1 and less than 0.5.", `${path}.poissonRatio`));
    }
    if (material.yieldStrength !== void 0 && (!isFiniteNumber(material.yieldStrength) || material.yieldStrength <= 0)) {
      errors.push(issue2("invalid-yield-strength", "yieldStrength must be a positive finite number.", `${path}.yieldStrength`));
    }
    if (material.density !== void 0 && (!isFiniteNumber(material.density) || material.density <= 0)) {
      errors.push(issue2("invalid-density", "density must be a positive finite number.", `${path}.density`));
    }
    if (material.thermalConductivity !== void 0 && (!isFiniteNumber(material.thermalConductivity) || material.thermalConductivity <= 0)) {
      errors.push(issue2("invalid-thermal-conductivity", "thermalConductivity must be a positive finite number.", `${path}.thermalConductivity`));
    }
    if (material.hardening !== void 0 && !isHardeningCurve(material.hardening)) {
      errors.push(issue2("invalid-hardening", "hardening must be pairs of plastic strain and positive stress that start at zero strain and never decrease.", `${path}.hardening`));
    }
    if (material.thermalExpansion !== void 0 && !isFiniteNumber(material.thermalExpansion)) {
      errors.push(issue2("invalid-thermal-expansion", "thermalExpansion must be a finite number.", `${path}.thermalExpansion`));
    }
  });
  return { names: validNames, densityByName, conductivityByName };
}
function isHardeningCurve(curve) {
  if (!Array.isArray(curve) || !curve.length)
    return false;
  let [strain, stress] = [-1, Number.MIN_VALUE];
  for (const pair of curve) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isFiniteNumber))
      return false;
    if (strain < 0 ? pair[0] !== 0 : pair[0] <= strain)
      return false;
    if (pair[1] < stress)
      return false;
    [strain, stress] = pair;
  }
  return true;
}
function validateElementBlocks(elementBlocks, coordinates, nodeCount, materialNames, errors) {
  if (!Array.isArray(elementBlocks)) {
    errors.push(issue2("invalid-element-blocks", "elementBlocks must be an array.", "$.elementBlocks"));
    return { totalElements: 0, connectivityOk: false, blocks: [], elements: [] };
  }
  const names = /* @__PURE__ */ new Set();
  const blocks = [];
  const elements = [];
  let totalElements = 0;
  let connectivityOk = true;
  elementBlocks.forEach((block, blockIndex) => {
    const path = `$.elementBlocks[${blockIndex}]`;
    if (!isRecord(block)) {
      errors.push(issue2("invalid-element-block", "Element block must be an object.", path));
      connectivityOk = false;
      return;
    }
    validateUniqueName(block.name, names, "element-block", `${path}.name`, errors);
    if (!isNonEmptyString(block.material) || !materialNames.has(block.material)) {
      errors.push(issue2("missing-material-reference", "Element block material must reference an existing material.", `${path}.material`));
    }
    if (block.type !== "Tet4" && block.type !== "Tet10") {
      errors.push(issue2("unsupported-element-type", "Element block type must be Tet4 or Tet10.", `${path}.type`));
      connectivityOk = false;
      return;
    }
    if (!Array.isArray(block.connectivity)) {
      errors.push(issue2("invalid-connectivity", "Element connectivity must be an array.", `${path}.connectivity`));
      connectivityOk = false;
      return;
    }
    const elementType2 = block.type;
    const nodesPer = nodesPerElement2(elementType2);
    const blockElementCount = Math.floor(block.connectivity.length / nodesPer);
    if (totalElements + blockElementCount > MAX_CORE_MODEL_ELEMENTS) {
      errors.push(issue2("element-limit-exceeded", `Model exceeds the ${MAX_CORE_MODEL_ELEMENTS.toLocaleString()}-element solver limit.`, `${path}.connectivity`));
      connectivityOk = false;
      return;
    }
    if (block.connectivity.length % nodesPer !== 0) {
      errors.push(issue2("invalid-connectivity-length", `${elementType2} connectivity length must be divisible by ${nodesPer}.`, `${path}.connectivity`));
      connectivityOk = false;
    }
    for (let i = 0; i < block.connectivity.length; i += nodesPer) {
      const element = block.connectivity.slice(i, i + nodesPer);
      let elementIndicesOk = element.length === nodesPer;
      element.forEach((nodeIndex, localIndex) => {
        const nodePath = `${path}.connectivity[${i + localIndex}]`;
        if (!Number.isInteger(nodeIndex)) {
          errors.push(issue2("node-index-not-integer", `${elementType2} node indices must be integers.`, nodePath));
          elementIndicesOk = false;
          return;
        }
        if (nodeIndex < 0 || nodeIndex >= nodeCount) {
          errors.push(issue2("node-index-out-of-range", `${elementType2} node indices must reference existing nodes.`, nodePath));
          elementIndicesOk = false;
        }
      });
      if (element.length === nodesPer && new Set(element).size !== nodesPer) {
        errors.push(issue2("duplicate-tet-node", `${elementType2} elements cannot repeat a node index.`, `${path}.connectivity[${i}]`));
        elementIndicesOk = false;
      }
      if (elementType2 === "Tet4" && elementIndicesOk && Array.isArray(coordinates)) {
        const volume = computeTet4SignedVolume(coordinates, element);
        if (!Number.isFinite(volume) || volume <= 0) {
          errors.push(issue2("non-positive-element-volume", "Tet4 element volume must be positive.", `${path}.connectivity[${i}]`));
          elementIndicesOk = false;
        }
      }
      connectivityOk = connectivityOk && elementIndicesOk;
      if (element.length === nodesPer) {
        elements.push({ type: elementType2, nodes: element });
      }
    }
    totalElements += blockElementCount;
    blocks.push({
      name: isNonEmptyString(block.name) ? block.name : `block-${blockIndex}`,
      type: elementType2,
      material: isNonEmptyString(block.material) ? block.material : "",
      connectivity: block.connectivity
    });
  });
  return { totalElements, connectivityOk, blocks, elements };
}
function validateNodeSets(nodeSets, nodeCount, errors) {
  if (!Array.isArray(nodeSets)) {
    errors.push(issue2("invalid-node-sets", "nodeSets must be an array.", "$.nodeSets"));
    return /* @__PURE__ */ new Set();
  }
  const names = /* @__PURE__ */ new Set();
  nodeSets.forEach((nodeSet, index) => {
    const path = `$.nodeSets[${index}]`;
    if (!isRecord(nodeSet)) {
      errors.push(issue2("invalid-node-set", "Node set must be an object.", path));
      return;
    }
    validateNamedIndexSet(nodeSet, "nodes", nodeCount, names, "node-set", path, errors);
  });
  return names;
}
function validateElementSets(elementSets, elementCount, errors) {
  if (!Array.isArray(elementSets)) {
    errors.push(issue2("invalid-element-sets", "elementSets must be an array.", "$.elementSets"));
    return /* @__PURE__ */ new Set();
  }
  const names = /* @__PURE__ */ new Set();
  elementSets.forEach((elementSet, index) => {
    const path = `$.elementSets[${index}]`;
    if (!isRecord(elementSet)) {
      errors.push(issue2("invalid-element-set", "Element set must be an object.", path));
      return;
    }
    validateNamedIndexSet(elementSet, "elements", elementCount, names, "element-set", path, errors);
  });
  return names;
}
function validateSurfaceFacets(surfaceFacets, elements, nodeCount, errors) {
  if (surfaceFacets === void 0)
    return /* @__PURE__ */ new Set();
  if (!Array.isArray(surfaceFacets)) {
    errors.push(issue2("invalid-surface-facets", "surfaceFacets must be an array.", "$.surfaceFacets"));
    return /* @__PURE__ */ new Set();
  }
  const ids = /* @__PURE__ */ new Set();
  surfaceFacets.forEach((facet, index) => {
    const path = `$.surfaceFacets[${index}]`;
    if (!isRecord(facet)) {
      errors.push(issue2("invalid-surface-facet", "Surface facet must be an object.", path));
      return;
    }
    const id = facet.id;
    if (!isInteger(id)) {
      errors.push(issue2("invalid-surface-facet-id", "Surface facet id must be an integer.", `${path}.id`));
    } else {
      if (ids.has(id))
        errors.push(issue2("duplicate-surface-facet-id", "Surface facet ids must be unique.", `${path}.id`));
      ids.add(id);
    }
    const element = facet.element;
    const ownerElement = isInteger(element) && element >= 0 && element < elements.length ? elements[element] : void 0;
    if (!ownerElement) {
      errors.push(issue2("surface-facet-element-out-of-range", "Surface facet element must reference an element.", `${path}.element`));
    }
    const elementFace = facet.elementFace;
    if (!isInteger(elementFace) || elementFace < 0) {
      errors.push(issue2("invalid-surface-facet-face", "Surface facet elementFace must be a non-negative integer.", `${path}.elementFace`));
    } else if (ownerElement) {
      const faces = elementFaces(ownerElement.type, ownerElement.nodes);
      const ownerFace = faces[elementFace];
      if (!ownerFace) {
        errors.push(issue2("surface-facet-face-out-of-range", "Surface facet elementFace must reference an element face.", `${path}.elementFace`));
      } else if (Array.isArray(facet.nodes)) {
        validateSurfaceFacetMatchesOwnerFace(facet.nodes, ownerFace.nodes, `${path}.nodes`, errors);
      }
    }
    if (!Array.isArray(facet.nodes) || facet.nodes.length !== 3 && facet.nodes.length !== 6) {
      errors.push(issue2("invalid-surface-facet-nodes", "Surface facet nodes must contain exactly three or six nodes.", `${path}.nodes`));
    } else {
      if (new Set(facet.nodes).size !== facet.nodes.length) {
        errors.push(issue2("duplicate-surface-facet-node", "Surface facet nodes must be unique.", `${path}.nodes`));
      }
      facet.nodes.forEach((node, nodeIndex) => {
        if (!Number.isInteger(node)) {
          errors.push(issue2("surface-facet-node-not-integer", "Surface facet node indices must be integers.", `${path}.nodes[${nodeIndex}]`));
        } else if (node < 0 || node >= nodeCount) {
          errors.push(issue2("surface-facet-node-out-of-range", "Surface facet nodes must reference existing nodes.", `${path}.nodes[${nodeIndex}]`));
        }
      });
    }
    if (facet.area !== void 0 && (!isFiniteNumber(facet.area) || facet.area <= 0)) {
      errors.push(issue2("invalid-surface-facet-area", "Surface facet area must be positive when provided.", `${path}.area`));
    }
    validateOptionalVector3(facet.normal, `${path}.normal`, "invalid-surface-facet-normal", errors);
    validateOptionalVector3(facet.center, `${path}.center`, "invalid-surface-facet-center", errors);
  });
  return ids;
}
function validateSurfaceFacetMatchesOwnerFace(facetNodes, ownerFaceNodes, path, errors) {
  const facetNodeSet = new Set(facetNodes.filter(Number.isInteger));
  const ownerFaceNodeSet = new Set(ownerFaceNodes);
  for (const node of facetNodeSet) {
    if (!ownerFaceNodeSet.has(node)) {
      errors.push(issue2("surface-facet-node-not-on-element-face", "Surface facet nodes must belong to the referenced element face.", path));
      return;
    }
  }
  const requiredCornerNodes = ownerFaceNodes.slice(0, 3);
  if (!requiredCornerNodes.every((node) => facetNodeSet.has(node))) {
    errors.push(issue2("surface-facet-node-mismatch", "Surface facet nodes must include the referenced element face corner nodes.", path));
  }
}
function validateSurfaceSets(surfaceSets, surfaceFacetIds, errors) {
  if (surfaceSets === void 0)
    return /* @__PURE__ */ new Set();
  if (!Array.isArray(surfaceSets)) {
    errors.push(issue2("invalid-surface-sets", "surfaceSets must be an array.", "$.surfaceSets"));
    return /* @__PURE__ */ new Set();
  }
  const names = /* @__PURE__ */ new Set();
  surfaceSets.forEach((surfaceSet, index) => {
    const path = `$.surfaceSets[${index}]`;
    if (!isRecord(surfaceSet)) {
      errors.push(issue2("invalid-surface-set", "Surface set must be an object.", path));
      return;
    }
    validateUniqueName(surfaceSet.name, names, "surface-set", `${path}.name`, errors);
    if (!Array.isArray(surfaceSet.facets)) {
      errors.push(issue2("invalid-surface-set", "facets must be an array.", `${path}.facets`));
      return;
    }
    if (surfaceSet.facets.length === 0) {
      errors.push(issue2("empty-surface-set", "Surface sets must contain at least one facet.", `${path}.facets`));
    }
    const seen = /* @__PURE__ */ new Set();
    surfaceSet.facets.forEach((facet, facetIndex2) => {
      const facetPath = `${path}.facets[${facetIndex2}]`;
      if (!Number.isInteger(facet)) {
        errors.push(issue2("surface-set-facet-not-integer", "Surface set facet ids must be integers.", facetPath));
      } else if (!surfaceFacetIds.has(facet)) {
        errors.push(issue2("surface-set-facet-missing", "Surface set facets must reference existing surface facets.", facetPath));
      }
      if (seen.has(facet))
        errors.push(issue2("duplicate-surface-set-facet", "Surface set facets must be unique.", facetPath));
      seen.add(facet);
    });
  });
  return names;
}
function validateBoundaryConditions(boundaryConditions, nodeSetNames, surfaceSetNames, errors) {
  if (!Array.isArray(boundaryConditions)) {
    errors.push(issue2("invalid-boundary-conditions", "boundaryConditions must be an array.", "$.boundaryConditions"));
    return /* @__PURE__ */ new Set();
  }
  const names = /* @__PURE__ */ new Set();
  boundaryConditions.forEach((bc, index) => {
    const path = `$.boundaryConditions[${index}]`;
    if (!isRecord(bc)) {
      errors.push(issue2("invalid-boundary-condition", "Boundary condition must be an object.", path));
      return;
    }
    validateUniqueName(bc.name, names, "boundary-condition", `${path}.name`, errors);
    if (bc.type === "fixed") {
      validateBoundarySelection(bc, nodeSetNames, surfaceSetNames, path, errors);
      if (!Array.isArray(bc.components) || bc.components.length === 0) {
        errors.push(issue2("invalid-components", "fixed components must be a non-empty array.", `${path}.components`));
      } else {
        validateComponents(bc.components, `${path}.components`, errors);
      }
      return;
    }
    if (bc.type === "prescribedDisplacement") {
      validateNodeSetReference(bc.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
      validateComponent(bc.component, `${path}.component`, errors);
      if (!isFiniteNumber(bc.value)) {
        errors.push(issue2("invalid-prescribed-displacement-value", "prescribed displacement value must be finite.", `${path}.value`));
      }
      return;
    }
    if (bc.type === "elasticSupport") {
      if (typeof bc.surfaceSet !== "string" || !surfaceSetNames.has(bc.surfaceSet)) {
        errors.push(issue2("missing-surface-set-reference", "Elastic supports must reference an existing surfaceSet.", `${path}.surfaceSet`));
      }
      const stiffnesses = [bc.normalStiffness, bc.tangentialStiffness];
      if (!stiffnesses.every((value) => isFiniteNumber(value) && value >= 0) || !stiffnesses.some((value) => isFiniteNumber(value) && value > 0)) {
        errors.push(issue2("invalid-elastic-support-stiffness", "Elastic support stiffnesses must be finite and non-negative, with at least one positive.", path));
      }
      return;
    }
    if (bc.type === "convection") {
      validateSurfaceSetReference(bc.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(bc.coefficient) || bc.coefficient <= 0) {
        errors.push(issue2("invalid-convection-coefficient", "Convection coefficient must be a positive finite number.", `${path}.coefficient`));
      }
      if (!isFiniteNumber(bc.ambientTemperature)) {
        errors.push(issue2("invalid-ambient-temperature", "Convection ambientTemperature must be finite.", `${path}.ambientTemperature`));
      }
      return;
    }
    if (bc.type === "prescribedTemperature") {
      validateBoundarySelection(bc, nodeSetNames, surfaceSetNames, path, errors);
      if (!isFiniteNumber(bc.value)) {
        errors.push(issue2("invalid-prescribed-temperature-value", "prescribed temperature must be finite.", `${path}.value`));
      }
      return;
    }
    errors.push(issue2("invalid-boundary-condition-type", "Boundary condition type must be fixed, prescribedDisplacement, prescribedTemperature, convection, or elasticSupport.", `${path}.type`));
  });
  return names;
}
function validateBoundarySelection(bc, nodeSetNames, surfaceSetNames, path, errors) {
  const hasNodeSet = bc.nodeSet !== void 0;
  const hasSurfaceSet = bc.surfaceSet !== void 0;
  if (hasNodeSet && hasSurfaceSet) {
    errors.push(issue2("exclusive-boundary-selection", "Fixed boundary conditions must reference either nodeSet or surfaceSet, not both.", path));
    return;
  }
  if (!hasNodeSet && !hasSurfaceSet) {
    errors.push(issue2("missing-boundary-selection", "Fixed boundary conditions must reference nodeSet or surfaceSet.", path));
    return;
  }
  if (hasNodeSet) {
    validateNodeSetReference(bc.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
    return;
  }
  validateSurfaceSetReference(bc.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
}
function validateLoads(loads, nodeSetNames, elementSetNames, surfaceSetNames, schemaVersion, nodeCount, errors) {
  if (!Array.isArray(loads)) {
    errors.push(issue2("invalid-loads", "loads must be an array.", "$.loads"));
    return /* @__PURE__ */ new Map();
  }
  const names = /* @__PURE__ */ new Set();
  const types = /* @__PURE__ */ new Map();
  loads.forEach((load, index) => {
    const path = `$.loads[${index}]`;
    if (!isRecord(load)) {
      errors.push(issue2("invalid-load", "Load must be an object.", path));
      return;
    }
    validateUniqueName(load.name, names, "load", `${path}.name`, errors);
    if (isNonEmptyString(load.name) && typeof load.type === "string")
      types.set(load.name, load.type);
    if (schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION && schemaVersion !== OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION && (load.type === "surfaceTraction" || load.type === "bodyForceDensity" || load.type === "remoteForce" || load.type === "equivalentBoltPreload")) {
      errors.push(issue2("advanced-load-requires-schema-0.3.0", "Advanced load primitives require schemaVersion 0.3.0.", `${path}.type`));
    }
    if (schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION && load.type === "bearingLoad") {
      errors.push(issue2("bearing-load-requires-schema-0.4.0", "Bearing loads require schemaVersion 0.4.0.", `${path}.type`));
    }
    if (load.type === "nodalForce") {
      validateNodeSetReference(load.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
      validateVector3(load.vector, `${path}.vector`, "invalid-load-vector", "Nodal force vector must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "surfaceForce") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-load-vector", "Surface force totalForce must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "pressure") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(load.pressure)) {
        errors.push(issue2("invalid-pressure", "Pressure load pressure must be finite.", `${path}.pressure`));
      }
      validateOptionalVector3(load.direction, `${path}.direction`, "invalid-pressure-direction", errors);
      if (Array.isArray(load.direction) && load.direction.length === 3 && load.direction.every(isFiniteNumber) && Math.hypot(load.direction[0], load.direction[1], load.direction[2]) <= 1e-15) {
        errors.push(issue2("zero-pressure-direction", "Pressure load direction must be nonzero.", `${path}.direction`));
      }
      return;
    }
    if (load.type === "bodyGravity") {
      validateVector3(load.acceleration, `${path}.acceleration`, "invalid-gravity-acceleration", "Body gravity acceleration must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "surfaceTraction") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.traction, `${path}.traction`, "invalid-traction-vector", "Surface traction must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "bodyForceDensity") {
      validateElementSetReference(load.elementSet, elementSetNames, `${path}.elementSet`, errors);
      validateVector3(load.forceDensity, `${path}.forceDensity`, "invalid-body-force-density", "Body force density must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "remoteForce") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-remote-force", "Remote force totalForce must contain three finite numbers.", errors);
      validateVector3(load.remotePoint, `${path}.remotePoint`, "invalid-remote-point", "Remote force remotePoint must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "bearingLoad") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-load-vector", "Bearing load totalForce must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "equivalentBoltPreload") {
      validateSurfaceSetReference(load.surfaceSetA, surfaceSetNames, `${path}.surfaceSetA`, errors);
      validateSurfaceSetReference(load.surfaceSetB, surfaceSetNames, `${path}.surfaceSetB`, errors);
      if (load.surfaceSetA === load.surfaceSetB) {
        errors.push(issue2("duplicate-bolt-preload-surfaces", "Bolt preload surfaces A and B must be different.", path));
      }
      validateVector3(load.axis, `${path}.axis`, "invalid-bolt-preload-axis", "Bolt preload axis must contain three finite numbers.", errors);
      if (Array.isArray(load.axis) && load.axis.length === 3 && load.axis.every(isFiniteNumber) && Math.hypot(load.axis[0], load.axis[1], load.axis[2]) <= 1e-15) {
        errors.push(issue2("zero-bolt-preload-axis", "Bolt preload axis must be nonzero.", `${path}.axis`));
      }
      return;
    }
    if (load.type === "temperature") {
      const values = Array.isArray(load.temperature) ? load.temperature : [load.temperature];
      if (!values.every(isFiniteNumber) || Array.isArray(load.temperature) && values.length !== nodeCount) {
        errors.push(issue2("invalid-temperature", "Temperature must be a finite number, or one finite number per node.", `${path}.temperature`));
      }
      if (!isFiniteNumber(load.referenceTemperature)) {
        errors.push(issue2("invalid-reference-temperature", "referenceTemperature must be finite.", `${path}.referenceTemperature`));
      }
      return;
    }
    if (load.type === "surfaceHeatFlux") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(load.flux))
        errors.push(issue2("invalid-surface-heat-flux", "Surface heat flux must be finite.", `${path}.flux`));
      return;
    }
    if (load.type === "volumetricHeatGeneration") {
      validateElementSetReference(load.elementSet, elementSetNames, `${path}.elementSet`, errors);
      if (!isFiniteNumber(load.generation))
        errors.push(issue2("invalid-volumetric-heat-generation", "Volumetric heat generation must be finite.", `${path}.generation`));
      return;
    }
    errors.push(issue2("invalid-load-type", "Load type is not supported by OpenFEA Core.", `${path}.type`));
  });
  return types;
}
function validateSteps(steps2, boundaryConditionNames, loadNames, loadTypes, errors) {
  if (!Array.isArray(steps2)) {
    errors.push(issue2("invalid-steps", "steps must be an array.", "$.steps"));
    return;
  }
  const names = /* @__PURE__ */ new Set();
  steps2.forEach((step, index) => {
    const path = `$.steps[${index}]`;
    if (!isRecord(step)) {
      errors.push(issue2("invalid-step", "Step must be an object.", path));
      return;
    }
    validateUniqueName(step.name, names, "step", `${path}.name`, errors);
    if (step.type !== "staticLinear" && step.type !== "dynamicLinear" && step.type !== "modal" && step.type !== "steadyStateThermal") {
      errors.push(issue2("invalid-step-type", "Step type must be staticLinear, dynamicLinear, modal, or steadyStateThermal.", `${path}.type`));
    }
    validateNameReferenceArray(step.boundaryConditions, boundaryConditionNames, "missing-boundary-condition-reference", `${path}.boundaryConditions`, errors);
    if (step.type !== "modal") {
      validateNameReferenceArray(step.loads, loadNames, "missing-load-reference", `${path}.loads`, errors);
    }
    if ((step.type === "staticLinear" || step.type === "dynamicLinear") && Array.isArray(step.loads) && step.loads.some((name) => typeof name === "string" && (loadTypes.get(name) === "surfaceHeatFlux" || loadTypes.get(name) === "volumetricHeatGeneration"))) {
      errors.push(issue2("thermal-load-structural-step", "Thermal loads require a steadyStateThermal step.", `${path}.loads`));
    }
    if (step.type === "steadyStateThermal") {
      if (Array.isArray(step.loads) && step.loads.some((name) => typeof name === "string" && loadTypes.get(name) !== "surfaceHeatFlux" && loadTypes.get(name) !== "volumetricHeatGeneration")) {
        errors.push(issue2("structural-load-thermal-step", "Steady thermal steps accept heat flux and volumetric generation loads only.", `${path}.loads`));
      }
      if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
        errors.push(issue2("missing-thermal-temperature", "Steady thermal analysis requires a prescribed temperature or convection.", `${path}.boundaryConditions`));
      }
    }
    if (step.type === "dynamicLinear") {
      if (Array.isArray(step.loads) && step.loads.some((loadName) => typeof loadName === "string" && loadTypes.get(loadName) === "temperature")) {
        errors.push(issue2("temperature-static-only", "Temperature loads are supported for staticLinear steps only.", `${path}.loads`));
      }
      if (Array.isArray(step.loads) && step.loads.some((loadName) => typeof loadName === "string" && loadTypes.get(loadName) === "equivalentBoltPreload")) {
        errors.push(issue2("bolt-preload-static-only", "Equivalent bolt preload is supported for staticLinear steps only.", `${path}.loads`));
      }
      validateFinite(step.startTime, `${path}.startTime`, "invalid-dynamic-time", errors);
      validateFinite(step.endTime, `${path}.endTime`, "invalid-dynamic-time", errors);
      validatePositive(step.timeStep, `${path}.timeStep`, "invalid-dynamic-time-step", errors);
      validatePositive(step.outputInterval, `${path}.outputInterval`, "invalid-dynamic-output-interval", errors);
      if (isFiniteNumber(step.startTime) && isFiniteNumber(step.endTime) && step.endTime <= step.startTime) {
        errors.push(issue2("invalid-dynamic-time-range", "Dynamic step endTime must be greater than startTime.", `${path}.endTime`));
      }
      if (typeof step.loadProfile !== "string" || !DYNAMIC_PROFILES.has(step.loadProfile)) {
        errors.push(issue2("invalid-dynamic-load-profile", "Dynamic loadProfile must be step, ramp, quasi_static, or half_sine.", `${path}.loadProfile`));
      }
      validateOptionalNonNegative(step.dampingRatio, `${path}.dampingRatio`, "invalid-damping-ratio", errors);
      validateOptionalNonNegative(step.rayleighAlpha, `${path}.rayleighAlpha`, "invalid-rayleigh-alpha", errors);
      validateOptionalNonNegative(step.rayleighBeta, `${path}.rayleighBeta`, "invalid-rayleigh-beta", errors);
    }
    if (step.type === "modal") {
      if (!isInteger(step.modeCount) || step.modeCount < 1 || step.modeCount > MAX_MODE_COUNT) {
        errors.push(issue2("invalid-modal-mode-count", `Modal modeCount must be an integer from 1 through ${MAX_MODE_COUNT}.`, `${path}.modeCount`));
      }
      if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
        errors.push(issue2("missing-modal-support", "Modal analysis requires at least one support in the supports step.", `${path}.boundaryConditions`));
      }
    }
  });
}
function validateConditionSteps(boundaryConditions, steps2, errors) {
  if (!Array.isArray(boundaryConditions) || !Array.isArray(steps2))
    return;
  const typeOf = new Map(boundaryConditions.flatMap((condition) => isRecord(condition) ? [[condition.name, condition.type]] : []));
  steps2.forEach((step, index) => {
    if (!isRecord(step) || !Array.isArray(step.boundaryConditions))
      return;
    const uses = (type) => step.boundaryConditions.some((name) => typeOf.get(name) === type);
    if (step.type !== "steadyStateThermal") {
      if (uses("convection")) {
        errors.push(issue2("convection-structural-step", "Convection requires a steadyStateThermal step.", `$.steps[${index}].boundaryConditions`));
      }
      return;
    }
    if (uses("elasticSupport")) {
      errors.push(issue2("elastic-support-thermal-step", "Elastic supports are structural and cannot be used in a steadyStateThermal step.", `$.steps[${index}].boundaryConditions`));
    }
  });
}
function validateThermalSchemaVersion(schemaVersion, boundaryConditions, loads, steps2, errors) {
  if (schemaVersion === OPENFEA_MODEL_SCHEMA_VERSION)
    return;
  if (Array.isArray(boundaryConditions)) {
    boundaryConditions.forEach((condition, index) => {
      if (isRecord(condition) && (condition.type === "prescribedTemperature" || condition.type === "convection")) {
        errors.push(issue2("thermal-feature-requires-schema-0.4.0", "Thermal boundary conditions require schemaVersion 0.4.0.", `$.boundaryConditions[${index}].type`));
      }
    });
  }
  if (Array.isArray(loads)) {
    loads.forEach((load, index) => {
      if (isRecord(load) && (load.type === "surfaceHeatFlux" || load.type === "volumetricHeatGeneration" || load.type === "temperature")) {
        errors.push(issue2("thermal-feature-requires-schema-0.4.0", "Thermal loads require schemaVersion 0.4.0.", `$.loads[${index}].type`));
      }
    });
  }
  if (Array.isArray(steps2)) {
    steps2.forEach((step, index) => {
      if (isRecord(step) && step.type === "steadyStateThermal") {
        errors.push(issue2("thermal-feature-requires-schema-0.4.0", "Steady thermal steps require schemaVersion 0.4.0.", `$.steps[${index}].type`));
      }
    });
  }
}
function validateCoordinateSystem(coordinateSystem, errors) {
  if (coordinateSystem === void 0)
    return;
  if (!isRecord(coordinateSystem)) {
    errors.push(issue2("invalid-coordinate-system", "coordinateSystem must be an object.", "$.coordinateSystem"));
    return;
  }
  if (coordinateSystem.solverUnits !== "m-N-s-Pa" && coordinateSystem.solverUnits !== "mm-N-s-MPa") {
    errors.push(issue2("invalid-solver-units", "solverUnits must be m-N-s-Pa or mm-N-s-MPa.", "$.coordinateSystem.solverUnits"));
  }
  if (coordinateSystem.renderCoordinateSpace !== void 0 && coordinateSystem.renderCoordinateSpace !== "solver" && coordinateSystem.renderCoordinateSpace !== "display_model") {
    errors.push(issue2("invalid-render-coordinate-space", "renderCoordinateSpace must be solver or display_model.", "$.coordinateSystem.renderCoordinateSpace"));
  }
}
function validateMeshProvenance(meshProvenance, errors) {
  if (meshProvenance === void 0)
    return;
  if (!isRecord(meshProvenance)) {
    errors.push(issue2("invalid-mesh-provenance", "meshProvenance must be an object.", "$.meshProvenance"));
    return;
  }
  const meshSources = /* @__PURE__ */ new Set([
    "actual_volume_mesh",
    "structured_block_core",
    "uploaded_volume_mesh",
    "gmsh_volume_mesh",
    "display_bounds_proxy"
  ]);
  if (typeof meshProvenance.meshSource !== "string" || !meshSources.has(meshProvenance.meshSource)) {
    errors.push(issue2("invalid-mesh-source", "meshSource must be a supported OpenFEA Core mesh source.", "$.meshProvenance.meshSource"));
  }
  if (meshProvenance.meshSource === "display_bounds_proxy") {
    errors.push(issue2("display-bounds-proxy-not-production", "Production OpenFEA Core solves require an actual volume mesh, not display_bounds_proxy.", "$.meshProvenance.meshSource"));
  }
  if (meshProvenance.kind === "local_estimate" || meshProvenance.resultSource === "computed_preview") {
    errors.push(issue2("preview-provenance-not-allowed", "Production OpenFEA Core models cannot use local_estimate or computed_preview provenance.", "$.meshProvenance"));
  }
  for (const key of ["solver", "resultSource", "kind"]) {
    if (meshProvenance[key] !== void 0 && typeof meshProvenance[key] !== "string") {
      errors.push(issue2("invalid-mesh-provenance-field", `${key} must be a string when provided.`, `$.meshProvenance.${key}`));
    }
  }
}
function validateInertialMaterialDensity(steps2, elementBlocks, densityByName, errors) {
  if (!Array.isArray(steps2))
    return;
  const hasDynamicStep = steps2.some((step) => isRecord(step) && step.type === "dynamicLinear");
  const hasModalStep = steps2.some((step) => isRecord(step) && step.type === "modal");
  if (!hasDynamicStep && !hasModalStep)
    return;
  if (!Array.isArray(elementBlocks))
    return;
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || typeof block.material !== "string")
      return;
    const density = densityByName.get(block.material);
    if (!isFiniteNumber(density) || density <= 0) {
      errors.push(issue2(hasDynamicStep ? "missing-dynamic-material-density" : "missing-inertial-material-density", hasDynamicStep ? "Dynamic steps require positive material density for every solved element block." : "Modal steps require positive material density for every solved element block.", `$.elementBlocks[${index}].material`));
    }
  });
}
function validateThermalMaterialConductivity(steps2, elementBlocks, conductivityByName, errors) {
  if (!Array.isArray(steps2) || !steps2.some((step) => isRecord(step) && step.type === "steadyStateThermal"))
    return;
  if (!Array.isArray(elementBlocks))
    return;
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || typeof block.material !== "string")
      return;
    const conductivity = conductivityByName.get(block.material);
    if (!isFiniteNumber(conductivity) || conductivity <= 0) {
      errors.push(issue2("missing-thermal-conductivity", "Steady thermal steps require positive thermalConductivity for every solved element block.", `$.elementBlocks[${index}].material`));
    }
  });
}
function validateThermalExpansion(input, loadTypes, errors) {
  const { steps: steps2, elementBlocks, materials } = input;
  if (!Array.isArray(steps2) || !Array.isArray(elementBlocks) || !Array.isArray(materials))
    return;
  const active = steps2.some((step) => isRecord(step) && Array.isArray(step.loads) && step.loads.some((name) => typeof name === "string" && loadTypes.get(name) === "temperature"));
  if (!active)
    return;
  const known = new Set(materials.flatMap((material) => isRecord(material) && isFiniteNumber(material.thermalExpansion) ? [material.name] : []));
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || known.has(block.material))
      return;
    errors.push(issue2("missing-thermal-expansion", "Temperature loads require thermalExpansion for every solved element block.", `$.elementBlocks[${index}].material`));
  });
}
function validateMeshConnections(meshConnections, surfaceSetNames, errors) {
  if (meshConnections === void 0)
    return;
  if (!Array.isArray(meshConnections)) {
    errors.push(issue2("invalid-mesh-connections", "meshConnections must be an array.", "$.meshConnections"));
    return;
  }
  meshConnections.forEach((connection, index) => {
    const path = `$.meshConnections[${index}]`;
    if (!isRecord(connection)) {
      errors.push(issue2("invalid-mesh-connection", "Mesh connection must be an object.", path));
      return;
    }
    if (connection.type !== "tie" && connection.type !== "contact" && connection.type !== "fuse") {
      errors.push(issue2("invalid-mesh-connection-type", "Mesh connection type must be tie, contact, or fuse.", `${path}.type`));
    }
    if (connection.type === "fuse") {
      errors.push(issue2("unapplied-fuse-connection", "Boolean fuse must be applied to geometry before meshing and cannot remain in a solver model.", `${path}.type`));
    }
    if (!isNonEmptyString(connection.source))
      errors.push(issue2("invalid-mesh-connection-source", "Mesh connection source must be a string.", `${path}.source`));
    if (!isNonEmptyString(connection.target))
      errors.push(issue2("invalid-mesh-connection-target", "Mesh connection target must be a string.", `${path}.target`));
    if (isNonEmptyString(connection.source) && !surfaceSetNames.has(connection.source)) {
      errors.push(issue2("missing-mesh-connection-surface", "Mesh connection source must reference an existing surface set.", `${path}.source`));
    }
    if (isNonEmptyString(connection.target) && !surfaceSetNames.has(connection.target)) {
      errors.push(issue2("missing-mesh-connection-surface", "Mesh connection target must reference an existing surface set.", `${path}.target`));
    }
    if (connection.source === connection.target)
      errors.push(issue2("duplicate-mesh-connection-surfaces", "Mesh connection source and target must differ.", path));
    if (connection.searchTolerance !== void 0 && (!isFiniteNumber(connection.searchTolerance) || connection.searchTolerance <= 0)) {
      errors.push(issue2("invalid-mesh-connection-tolerance", "Mesh connection searchTolerance must be positive.", `${path}.searchTolerance`));
    }
    if (connection.penaltyScale !== void 0 && (!isFiniteNumber(connection.penaltyScale) || connection.penaltyScale <= 0)) {
      errors.push(issue2("invalid-mesh-connection-penalty", "Mesh connection penaltyScale must be positive.", `${path}.penaltyScale`));
    }
    if (connection.formulation !== void 0 && connection.formulation !== "frictionless")
      errors.push(issue2("invalid-contact-formulation", "Only frictionless contact is supported.", `${path}.formulation`));
    if (connection.separation !== void 0 && typeof connection.separation !== "boolean")
      errors.push(issue2("invalid-contact-separation", "Contact separation must be true or false.", `${path}.separation`));
    if (connection.separation === true && connection.type !== "contact")
      errors.push(issue2("invalid-contact-separation", "Only a contact can separate.", `${path}.separation`));
    if (connection.frictionCoefficient !== void 0) {
      if (!isFiniteNumber(connection.frictionCoefficient) || connection.frictionCoefficient < 0) {
        errors.push(issue2("invalid-friction-coefficient", "The friction coefficient must be zero or positive.", `${path}.frictionCoefficient`));
      } else if (connection.frictionCoefficient > 0 && connection.separation !== true) {
        errors.push(issue2("invalid-friction-coefficient", "Friction needs a contact that can separate.", `${path}.frictionCoefficient`));
      }
    }
    if (connection.kinematics !== void 0 && connection.kinematics !== "small_sliding")
      errors.push(issue2("invalid-contact-kinematics", "Only small_sliding contact is supported.", `${path}.kinematics`));
  });
}
function validateMeshConnectionCoverage(meshConnections, surfaceSets, surfaceFacets, components, errors) {
  if (components.componentCount <= 1)
    return;
  const connections = Array.isArray(meshConnections) ? meshConnections.filter((connection) => isRecord(connection) && (connection.type === "tie" || connection.type === "contact")) : [];
  if (connections.length === 0) {
    errors.push(issue2("disconnected-bodies-without-connections", "Geometry has disconnected bodies without contact/tie definitions.", "$.elementBlocks"));
    return;
  }
  if (!Array.isArray(surfaceSets) || !Array.isArray(surfaceFacets))
    return;
  const elementByFacetId = /* @__PURE__ */ new Map();
  for (const facet of surfaceFacets) {
    if (isRecord(facet) && Number.isInteger(facet.id) && Number.isInteger(facet.element)) {
      elementByFacetId.set(facet.id, facet.element);
    }
  }
  const componentsBySurface = /* @__PURE__ */ new Map();
  for (const surface of surfaceSets) {
    if (!isRecord(surface) || !isNonEmptyString(surface.name) || !Array.isArray(surface.facets))
      continue;
    const componentIds = /* @__PURE__ */ new Set();
    for (const facetId of surface.facets) {
      if (!Number.isInteger(facetId))
        continue;
      const element = elementByFacetId.get(facetId);
      const component = element === void 0 ? void 0 : components.elementComponentIds[element];
      if (component !== void 0 && component >= 0)
        componentIds.add(component);
    }
    componentsBySurface.set(surface.name, componentIds);
  }
  const adjacency = Array.from({ length: components.componentCount }, () => /* @__PURE__ */ new Set());
  let coverageMappingsValid = true;
  connections.forEach((connection, index) => {
    const source = componentsBySurface.get(connection.source) ?? /* @__PURE__ */ new Set();
    const target = componentsBySurface.get(connection.target) ?? /* @__PURE__ */ new Set();
    if (source.size !== 1 || target.size !== 1) {
      coverageMappingsValid = false;
      errors.push(issue2("ambiguous-mesh-connection-component", "Each tie/contact side must resolve to exactly one connected mesh component.", `$.meshConnections[${index}]`));
      return;
    }
    const sourceComponent = [...source][0];
    const targetComponent = [...target][0];
    adjacency[sourceComponent].add(targetComponent);
    adjacency[targetComponent].add(sourceComponent);
  });
  if (!coverageMappingsValid)
    return;
  const reached = /* @__PURE__ */ new Set([0]);
  const pending = [0];
  while (pending.length) {
    const component = pending.pop();
    for (const neighbor of adjacency[component]) {
      if (reached.has(neighbor))
        continue;
      reached.add(neighbor);
      pending.push(neighbor);
    }
  }
  if (reached.size !== components.componentCount) {
    errors.push(issue2("disconnected-bodies-with-incomplete-connections", `Tie/contact definitions connect ${reached.size} of ${components.componentCount} mesh components.`, "$.meshConnections"));
  }
}
function validateNamedIndexSet(set, property, maxExclusive, names, prefix, path, errors) {
  validateUniqueName(set.name, names, prefix, `${path}.name`, errors);
  const values = set[property];
  if (!Array.isArray(values)) {
    errors.push(issue2(`invalid-${prefix}`, `${property} must be an array.`, `${path}.${property}`));
    return;
  }
  if (values.length === 0) {
    errors.push(issue2(`empty-${prefix}`, `${property} must contain at least one index.`, `${path}.${property}`));
  }
  const seen = /* @__PURE__ */ new Set();
  values.forEach((value, valueIndex) => {
    const valuePath = `${path}.${property}[${valueIndex}]`;
    if (!Number.isInteger(value)) {
      errors.push(issue2(`${prefix}-index-not-integer`, "Set indices must be integers.", valuePath));
      return;
    }
    if (value < 0 || value >= maxExclusive) {
      errors.push(issue2(`${prefix}-index-out-of-range`, "Set indices must be in range.", valuePath));
    }
    if (seen.has(value)) {
      errors.push(issue2(`duplicate-${prefix}-index`, "Set indices must be unique.", valuePath));
    }
    seen.add(value);
  });
}
function validateNameReferenceArray(value, names, missingCode, path, errors) {
  if (!Array.isArray(value)) {
    errors.push(issue2("invalid-reference-list", "References must be an array.", path));
    return;
  }
  value.forEach((name, index) => {
    if (!isNonEmptyString(name) || !names.has(name)) {
      errors.push(issue2(missingCode, "Reference must point to an existing name.", `${path}[${index}]`));
    }
  });
}
function validateComponents(components, path, errors) {
  const seen = /* @__PURE__ */ new Set();
  components.forEach((component, index) => {
    validateComponent(component, `${path}[${index}]`, errors);
    if (typeof component === "string") {
      if (seen.has(component)) {
        errors.push(issue2("duplicate-component", "Components must be unique.", `${path}[${index}]`));
      }
      seen.add(component);
    }
  });
}
function validateComponent(component, path, errors) {
  if (typeof component !== "string" || !COMPONENTS.has(component)) {
    errors.push(issue2("invalid-component", "Component must be x, y, or z.", path));
  }
}
function validateNodeSetReference(nodeSet, nodeSetNames, path, errors) {
  if (!isNonEmptyString(nodeSet) || !nodeSetNames.has(nodeSet)) {
    errors.push(issue2("missing-node-set-reference", "Reference must point to an existing node set.", path));
  }
}
function validateElementSetReference(elementSet, elementSetNames, path, errors) {
  if (!isNonEmptyString(elementSet) || !elementSetNames.has(elementSet)) {
    errors.push(issue2("missing-element-set-reference", "Reference must point to an existing element set.", path));
  }
}
function validateSurfaceSetReference(surfaceSet, surfaceSetNames, path, errors) {
  if (!isNonEmptyString(surfaceSet) || !surfaceSetNames.has(surfaceSet)) {
    errors.push(issue2("missing-surface-set-reference", "Reference must point to an existing surface set.", path));
  }
}
function validateUniqueName(name, names, prefix, path, errors) {
  if (!isNonEmptyString(name)) {
    errors.push(issue2(`invalid-${prefix}-name`, "Name must be a non-empty string.", path));
    return;
  }
  if (names.has(name)) {
    errors.push(issue2(`duplicate-${prefix}-name`, "Names must be unique.", path));
  }
  names.add(name);
}
function validateVector3(value, path, code, message, errors) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(isFiniteNumber)) {
    errors.push(issue2(code, message, path));
  }
}
function validateOptionalVector3(value, path, code, errors) {
  if (value !== void 0) {
    validateVector3(value, path, code, "Vector must contain three finite numbers.", errors);
  }
}
function validateFinite(value, path, code, errors) {
  if (!isFiniteNumber(value))
    errors.push(issue2(code, "Value must be finite.", path));
}
function validatePositive(value, path, code, errors) {
  if (!isFiniteNumber(value) || value <= 0)
    errors.push(issue2(code, "Value must be positive.", path));
}
function validateOptionalNonNegative(value, path, code, errors) {
  if (value !== void 0 && (!isFiniteNumber(value) || value < 0)) {
    errors.push(issue2(code, "Value must be non-negative.", path));
  }
}
function report(errors) {
  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}
function issue2(code, message, path) {
  return { code, message, path };
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function isInteger(value) {
  return typeof value === "number" && Number.isInteger(value);
}

// packages/core/dist/normalize.js
function normalizeModelJson(input) {
  const report2 = validateModelJson(input);
  if (!report2.ok) {
    return {
      ok: false,
      report: report2
    };
  }
  const model = input;
  const materialIndexByName = new Map(model.materials.map((material, materialIndex) => [material.name, materialIndex]));
  const coordinateSystem = model.coordinateSystem ?? {
    solverUnits: "m-N-s-Pa",
    renderCoordinateSpace: "solver"
  };
  const normalized = {
    schema: model.schema,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: {
      coordinates: new Float64Array(model.nodes.coordinates)
    },
    materials: model.materials.map((material) => ({ ...material })),
    elementBlocks: model.elementBlocks.map((block) => ({
      name: block.name,
      type: block.type,
      material: block.material,
      materialIndex: materialIndexByName.get(block.material) ?? -1,
      connectivity: new Uint32Array(block.connectivity)
    })),
    nodeSets: model.nodeSets.map((nodeSet) => ({
      name: nodeSet.name,
      nodes: new Uint32Array(nodeSet.nodes)
    })),
    elementSets: model.elementSets.map((elementSet) => ({
      name: elementSet.name,
      elements: new Uint32Array(elementSet.elements)
    })),
    surfaceFacets: (model.surfaceFacets ?? []).map((facet) => ({
      ...facet,
      nodes: new Uint32Array(facet.nodes)
    })),
    surfaceSets: (model.surfaceSets ?? []).map((surfaceSet) => ({
      name: surfaceSet.name,
      facets: new Uint32Array(surfaceSet.facets)
    })),
    boundaryConditions: model.boundaryConditions.map((boundaryCondition) => ({ ...boundaryCondition })),
    loads: model.loads.map((load) => ({ ...load })),
    steps: model.steps.map((step) => step.type === "dynamicLinear" ? { ...step, loadProfile: canonicalDynamicLoadProfile(step.loadProfile) } : { ...step }),
    coordinateSystem,
    meshProvenance: model.meshProvenance ? { ...model.meshProvenance } : void 0,
    meshConnections: (model.meshConnections ?? []).map((connection) => ({ ...connection })),
    counts: {
      nodes: model.nodes.coordinates.length / 3,
      elements: model.elementBlocks.reduce((elementCount, block) => elementCount + block.connectivity.length / nodesPerElement2(block.type), 0),
      materials: model.materials.length,
      nodeSets: model.nodeSets.length,
      elementSets: model.elementSets.length,
      surfaceFacets: model.surfaceFacets?.length ?? 0,
      surfaceSets: model.surfaceSets?.length ?? 0,
      loads: model.loads.length,
      boundaryConditions: model.boundaryConditions.length,
      steps: model.steps.length
    }
  };
  return {
    ok: true,
    report: report2,
    model: normalized
  };
}
function canonicalDynamicLoadProfile(loadProfile) {
  return loadProfile === "sinusoidal" ? "half_sine" : loadProfile;
}

// packages/core/dist/index.js
var OPENFEA_CORE_VERSION = "0.1.5";

// libs/openfea-materials/src/bodyAssignments.ts
var BODY_ELEMENT_BLOCK_PREFIX = "body:";
function bodyElementBlockName(bodyId) {
  return `${BODY_ELEMENT_BLOCK_PREFIX}${bodyId}`;
}
function bodyIdFromElementBlockName(name) {
  return name.startsWith(BODY_ELEMENT_BLOCK_PREFIX) && name.length > BODY_ELEMENT_BLOCK_PREFIX.length ? name.slice(BODY_ELEMENT_BLOCK_PREFIX.length) : void 0;
}
function hasPerBodyMaterialAssignments(assignments) {
  return assignments.some((assignment) => typeof assignment.bodyId === "string" && assignment.bodyId.length > 0);
}
function bodiesDifferInMaterial(assignments) {
  return hasPerBodyMaterialAssignments(assignments) && new Set(assignments.map((assignment) => JSON.stringify([
    assignment.materialId,
    Object.entries(assignment.parameters ?? {}).filter(([, value]) => value !== void 0).sort(([a], [b]) => a.localeCompare(b))
  ]))).size > 1;
}
function materialAssignmentForBody(assignments, bodyId) {
  if (bodyId !== void 0) {
    const own = assignments.find((assignment) => assignment.bodyId === bodyId);
    if (own) return own;
  }
  return assignments.find((assignment) => !assignment.bodyId);
}
function bodyLabelForId(bodyId) {
  const match = /^step-object-(\d+)$/.exec(bodyId);
  return match ? `Body ${match[1]}` : bodyId;
}
function addDistinctMaterial(materials, candidate) {
  const existing = materials.find((material2) => sameMaterialProperties(material2, candidate));
  if (existing) return existing;
  let name = candidate.name;
  for (let suffix = 2; materials.some((material2) => material2.name === name); suffix += 1) name = `${candidate.name}#${suffix}`;
  const material = { ...candidate, name };
  materials.push(material);
  return material;
}
function sameMaterialProperties(left, right) {
  const properties = (value) => JSON.stringify(
    Object.entries(value).filter(([key, item]) => key !== "name" && item !== void 0).sort(([a], [b]) => a.localeCompare(b))
  );
  return left.name.split("#")[0] === right.name.split("#")[0] && properties(left) === properties(right);
}

// libs/openfea-materials/src/index.ts
var starterMaterials = [
  { id: "mat-aluminum-6061", name: "Aluminum 6061", category: "metal", youngsModulus: 689e8, poissonRatio: 0.33, density: 2700, yieldStrength: 276e6, thermalConductivity: 167, thermalExpansionCoefficient: 236e-7 },
  { id: "mat-aluminum-7075", name: "Aluminum 7075", category: "metal", youngsModulus: 717e8, poissonRatio: 0.33, density: 2810, yieldStrength: 503e6, thermalConductivity: 130, thermalExpansionCoefficient: 234e-7 },
  { id: "mat-steel", name: "Steel", category: "metal", youngsModulus: 2e11, poissonRatio: 0.29, density: 7850, yieldStrength: 25e7, thermalConductivity: 50, thermalExpansionCoefficient: 117e-7 },
  { id: "mat-stainless-304", name: "Stainless Steel 304", category: "metal", youngsModulus: 193e9, poissonRatio: 0.29, density: 8e3, yieldStrength: 215e6, thermalConductivity: 16.2, thermalExpansionCoefficient: 172e-7 },
  { id: "mat-titanium-grade-5", name: "Titanium Grade 5", category: "metal", youngsModulus: 114e9, poissonRatio: 0.34, density: 4430, yieldStrength: 88e7, thermalConductivity: 6.7, thermalExpansionCoefficient: 86e-7 },
  { id: "mat-copper", name: "Copper", category: "metal", youngsModulus: 117e9, poissonRatio: 0.34, density: 8960, yieldStrength: 7e7, thermalConductivity: 401, thermalExpansionCoefficient: 17e-6 },
  { id: "mat-brass", name: "Brass", category: "metal", youngsModulus: 1e11, poissonRatio: 0.34, density: 8530, yieldStrength: 2e8, thermalConductivity: 109, thermalExpansionCoefficient: 199e-7 },
  { id: "mat-abs", name: "ABS Plastic", category: "plastic", youngsModulus: 21e8, poissonRatio: 0.35, density: 1040, yieldStrength: 4e7, thermalConductivity: 0.18, thermalExpansionCoefficient: 9e-5, printProfile: fdmProfile(35, 3, 0.7) },
  { id: "mat-pla", name: "PLA Plastic", category: "plastic", youngsModulus: 35e8, poissonRatio: 0.36, density: 1240, yieldStrength: 6e7, thermalConductivity: 0.13, printProfile: fdmProfile(35, 3, 0.68) },
  { id: "mat-pla-plus", name: "PLA+ Plastic", category: "plastic", youngsModulus: 39e8, poissonRatio: 0.36, density: 1240, yieldStrength: 68e6, thermalConductivity: 0.13, printProfile: fdmProfile(35, 3, 0.7) },
  { id: "mat-petg", name: "PETG", category: "plastic", youngsModulus: 21e8, poissonRatio: 0.38, density: 1270, yieldStrength: 5e7, thermalConductivity: 0.2, printProfile: fdmProfile(40, 3, 0.72) },
  { id: "mat-asa", name: "ASA", category: "plastic", youngsModulus: 22e8, poissonRatio: 0.35, density: 1070, yieldStrength: 46e6, thermalConductivity: 0.17, thermalExpansionCoefficient: 95e-6, printProfile: fdmProfile(35, 3, 0.7) },
  { id: "mat-nylon", name: "Nylon", category: "plastic", youngsModulus: 28e8, poissonRatio: 0.39, density: 1150, yieldStrength: 7e7, thermalConductivity: 0.25, thermalExpansionCoefficient: 8e-5, printProfile: fdmProfile(40, 3, 0.74) },
  { id: "mat-nylon-cf", name: "Carbon Fiber Nylon", category: "composite", youngsModulus: 76e8, poissonRatio: 0.34, density: 1180, yieldStrength: 105e6, thermalConductivity: 0.45, printProfile: fdmProfile(40, 4, 0.78) },
  { id: "mat-pa12-sls", name: "PA12 Nylon", category: "plastic", youngsModulus: 17e8, poissonRatio: 0.39, density: 1010, yieldStrength: 48e6, thermalConductivity: 0.25, thermalExpansionCoefficient: 109e-6, printProfile: { process: "SLS", defaultInfillDensity: 100, defaultWallCount: 2, defaultLayerOrientation: "z", layerStrengthFactor: 0.9 } },
  { id: "mat-polycarbonate", name: "Polycarbonate", category: "plastic", youngsModulus: 24e8, poissonRatio: 0.37, density: 1200, yieldStrength: 65e6, thermalConductivity: 0.2, thermalExpansionCoefficient: 65e-6, printProfile: fdmProfile(40, 3, 0.74) },
  { id: "mat-acrylic", name: "Acrylic PMMA", category: "plastic", youngsModulus: 32e8, poissonRatio: 0.35, density: 1180, yieldStrength: 65e6, thermalConductivity: 0.19, thermalExpansionCoefficient: 7e-5 },
  { id: "mat-pc-abs", name: "PC-ABS", category: "plastic", youngsModulus: 23e8, poissonRatio: 0.36, density: 1150, yieldStrength: 56e6, thermalConductivity: 0.2, thermalExpansionCoefficient: 8e-5, printProfile: fdmProfile(40, 3, 0.72) },
  { id: "mat-peek", name: "PEEK", category: "plastic", youngsModulus: 37e8, poissonRatio: 0.4, density: 1300, yieldStrength: 97e6, thermalConductivity: 0.25, thermalExpansionCoefficient: 55e-6, printProfile: fdmProfile(50, 4, 0.78) },
  { id: "mat-sla-tough-resin", name: "Tough Resin", category: "resin", youngsModulus: 28e8, poissonRatio: 0.38, density: 1180, yieldStrength: 55e6, thermalConductivity: 0.2, printProfile: { process: "SLA", defaultInfillDensity: 100, defaultWallCount: 1, defaultLayerOrientation: "z", layerStrengthFactor: 0.86 } },
  { id: "mat-sla-standard-resin", name: "Standard Resin", category: "resin", youngsModulus: 22e8, poissonRatio: 0.38, density: 1120, yieldStrength: 42e6, thermalConductivity: 0.2, printProfile: { process: "SLA", defaultInfillDensity: 100, defaultWallCount: 1, defaultLayerOrientation: "z", layerStrengthFactor: 0.82 } },
  { id: "mat-316l-am", name: "Stainless Steel 316L", category: "metal", youngsModulus: 18e10, poissonRatio: 0.3, density: 7900, yieldStrength: 47e7, thermalConductivity: 14.6, thermalExpansionCoefficient: 16e-6, printProfile: { process: "Metal AM", defaultInfillDensity: 100, defaultWallCount: 1, defaultLayerOrientation: "z", layerStrengthFactor: 0.92 } }
];
function resolveMaterial(materialId, customMaterials = []) {
  const customMaterial = customMaterials.find((candidate) => candidate.id === materialId);
  const material = customMaterial ?? starterMaterials.find((candidate) => candidate.id === materialId);
  if (!material) throw new Error(`Unknown material "${materialId}".`);
  return material;
}
var manufacturingProcesses = [
  { id: "cnc_machining", label: "CNC machining", shortLabel: "CNC", description: "Solid stock · Isotropic", kind: "subtractive", settingsKind: "none" },
  { id: "injection_molding", label: "Injection molding", shortLabel: "Molded", description: "Solid molded part", kind: "molding", settingsKind: "none" },
  { id: "fdm", label: "FDM printing", shortLabel: "FDM", description: "Layered · Process settings required", kind: "additive", settingsKind: "fdm" },
  { id: "sla", label: "SLA printing", shortLabel: "SLA", description: "Photopolymer resin · Isotropic", kind: "additive", settingsKind: "none" },
  { id: "sls", label: "SLS printing", shortLabel: "SLS", description: "Powder bed · Build direction", kind: "additive", settingsKind: "build_direction" },
  { id: "mjf", label: "MJF printing", shortLabel: "MJF", description: "Powder bed fusion", kind: "additive", settingsKind: "none" },
  { id: "metal_am", label: "Metal additive", shortLabel: "Metal AM", description: "Metal powder bed · Build direction", kind: "additive", settingsKind: "build_direction" }
];
var manufacturingProcessById = new Map(manufacturingProcesses.map((process) => [process.id, process]));
var manufacturingProfilesByMaterialId = {
  "mat-aluminum-6061": [bulkProfile("cnc_machining")],
  "mat-aluminum-7075": [bulkProfile("cnc_machining")],
  "mat-steel": [bulkProfile("cnc_machining")],
  "mat-stainless-304": [bulkProfile("cnc_machining")],
  "mat-titanium-grade-5": [bulkProfile("cnc_machining")],
  "mat-copper": [bulkProfile("cnc_machining")],
  "mat-brass": [bulkProfile("cnc_machining")],
  "mat-abs": [bulkProfile("cnc_machining"), bulkProfile("injection_molding"), additiveProfile("fdm", 35, 3, 0.7)],
  "mat-pla": [bulkProfile("injection_molding"), additiveProfile("fdm", 35, 3, 0.68)],
  "mat-pla-plus": [additiveProfile("fdm", 35, 3, 0.7)],
  "mat-petg": [bulkProfile("injection_molding"), additiveProfile("fdm", 40, 3, 0.72)],
  "mat-asa": [bulkProfile("injection_molding"), additiveProfile("fdm", 35, 3, 0.7)],
  "mat-nylon": [bulkProfile("cnc_machining"), bulkProfile("injection_molding"), additiveProfile("fdm", 40, 3, 0.74)],
  "mat-nylon-cf": [additiveProfile("fdm", 40, 4, 0.78)],
  "mat-pa12-sls": [additiveProfile("sls", 100, 1, 0.9)],
  "mat-polycarbonate": [bulkProfile("cnc_machining"), bulkProfile("injection_molding"), additiveProfile("fdm", 40, 3, 0.74)],
  "mat-acrylic": [bulkProfile("cnc_machining")],
  "mat-pc-abs": [bulkProfile("injection_molding"), additiveProfile("fdm", 40, 3, 0.72)],
  "mat-peek": [bulkProfile("cnc_machining"), bulkProfile("injection_molding"), additiveProfile("fdm", 50, 4, 0.78)],
  "mat-sla-tough-resin": [additiveProfile("sla", 100, 1)],
  "mat-sla-standard-resin": [additiveProfile("sla", 100, 1)],
  "mat-316l-am": [additiveProfile("metal_am", 100, 1, 0.92)]
};
function manufacturingProcessForId(processId) {
  return manufacturingProcessById.get(processId);
}
function materialManufacturingProfilesFor(material) {
  const materialId = typeof material === "string" ? material : material.id;
  const configured = manufacturingProfilesByMaterialId[materialId];
  if (configured) return configured.map((profile2) => ({ ...profile2 }));
  if (typeof material === "string") return [];
  if (!material.printProfile) return [bulkProfile("cnc_machining")];
  const processId = legacyManufacturingProcessId(material.printProfile.process);
  if (!processId) return [];
  const profile = material.printProfile;
  const additive = {
    processId,
    defaultInfillDensity: profile.defaultInfillDensity,
    defaultWallCount: profile.defaultWallCount,
    defaultLayerOrientation: profile.defaultLayerOrientation,
    layerStrengthFactor: profile.layerStrengthFactor,
    inPlaneModulusFactor: profile.inPlaneModulusFactor,
    interlayerModulusFactor: profile.interlayerModulusFactor,
    inPlaneStrengthFactor: profile.inPlaneStrengthFactor,
    interlayerStrengthFactor: profile.interlayerStrengthFactor
  };
  return [bulkProfile("cnc_machining"), additive];
}
function isManufacturingProcessCompatible(material, processId) {
  return materialManufacturingProfilesFor(material).some((profile) => profile.processId === processId);
}
function defaultManufacturingProcessIdFor(material, parameters = {}) {
  const profiles = materialManufacturingProfilesFor(material);
  if (profiles.length === 0) return "cnc_machining";
  const explicit = parameters.manufacturingProcessId;
  if (isManufacturingProcessId(explicit) && isManufacturingProcessCompatible(material, explicit)) return explicit;
  if (parameters.printed === false) {
    const nonAdditive = profiles.find((profile) => manufacturingProcessForId(profile.processId)?.kind !== "additive");
    if (nonAdditive) return nonAdditive.processId;
  }
  const legacyProcessId = legacyManufacturingProcessId(material.printProfile?.process);
  if (legacyProcessId && isManufacturingProcessCompatible(material, legacyProcessId)) return legacyProcessId;
  return profiles[0].processId;
}
function defaultManufacturingParametersFor(material, processId) {
  const selectedProcessId = processId && isManufacturingProcessCompatible(material, processId) ? processId : defaultManufacturingProcessIdFor(material);
  const profile = materialManufacturingProfileFor(material, selectedProcessId);
  const process = manufacturingProcessForId(selectedProcessId);
  return {
    manufacturingProcessId: selectedProcessId,
    printed: process?.kind === "additive",
    infillDensity: profile?.defaultInfillDensity ?? 100,
    wallCount: profile?.defaultWallCount ?? 1,
    layerOrientation: profile?.defaultLayerOrientation ?? "z"
  };
}
function effectiveMaterialProperties(material, parameters = {}, context = {}) {
  const settings = normalizeManufacturingParameters(material, parameters);
  const processId = settings.manufacturingProcessId ?? defaultManufacturingProcessIdFor(material, parameters);
  const process = manufacturingProcessForId(processId);
  const profile = materialManufacturingProfileFor(material, processId);
  if (!process || !profile || process.kind !== "additive") return material;
  const fdm = fdmPropertyFactorsFor(material, settings, context);
  const directionSensitive = profile.layerStrengthFactor !== void 0 && process.settingsKind !== "none";
  const unknownOrCriticalDirection = !context.criticalLayerAxis || context.criticalLayerAxis === settings.layerOrientation;
  const nonFdmLayerFactor = directionSensitive && unknownOrCriticalDirection ? context.criticalLayerFactor ?? profile.layerStrengthFactor ?? 1 : 1;
  const stiffnessFactor = fdm ? clamp(fdm.stiffnessFillFactor * fdm.modulusDirectionFactor, 0.05, 1) : 1;
  const strengthFactor = fdm ? clamp(fdm.strengthFillFactor * fdm.strengthDirectionFactor, 0.05, 1) : clamp(nonFdmLayerFactor, 0.1, 1);
  const densityFactor = fdm ? fdm.relativeDensity : 1;
  return {
    ...material,
    youngsModulus: material.youngsModulus * stiffnessFactor,
    density: material.density * densityFactor,
    yieldStrength: material.yieldStrength * strengthFactor,
    // The homogenized knockdown is a strength factor, so it scales the ultimate
    // strength with the yield strength and their ratio is unchanged.
    ...material.ultimateStrength === void 0 ? {} : { ultimateStrength: material.ultimateStrength * strengthFactor }
  };
}
function fdmPropertyFactorsFor(material, parameters = {}, context = {}) {
  const settings = normalizeManufacturingParameters(material, parameters);
  if (settings.manufacturingProcessId !== "fdm") return void 0;
  const profile = materialManufacturingProfileFor(material, "fdm");
  if (!profile) return void 0;
  const infill = clamp((settings.infillDensity ?? 100) / 100, 0.01, 1);
  const wallCount = clamp(settings.wallCount ?? 3, 1, 12);
  const shellShare = clamp(0.12 + wallCount * 0.045, 0.16, 0.5);
  const relativeDensity = clamp(shellShare + (1 - shellShare) * infill, 0.01, 1);
  const stiffnessFillFactor = clamp(shellShare + (1 - shellShare) * infill ** 0.9, 0.01, 1);
  const strengthFillFactor = clamp(shellShare + (1 - shellShare) * infill ** 0.75, 0.01, 1);
  const buildAxis = settings.layerOrientation ?? "z";
  const loadPathRelation = !context.criticalLayerAxis ? "conservative" : context.criticalLayerAxis === buildAxis ? "across_layers" : "within_layers";
  const acrossLayers = loadPathRelation !== "within_layers";
  const inPlaneModulusFactor = profile.inPlaneModulusFactor ?? 0.9;
  const interlayerModulusFactor = Math.min(
    profile.interlayerModulusFactor ?? Math.min(0.65, inPlaneModulusFactor),
    inPlaneModulusFactor
  );
  const inPlaneStrengthFactor = profile.inPlaneStrengthFactor ?? profile.layerStrengthFactor ?? 0.72;
  const interlayerStrengthFactor = Math.min(
    profile.interlayerStrengthFactor ?? Math.min(clamp(inPlaneStrengthFactor * 0.5, 0.35, 0.4), inPlaneStrengthFactor),
    inPlaneStrengthFactor
  );
  const modulusDirectionFactor = acrossLayers ? interlayerModulusFactor : inPlaneModulusFactor;
  const strengthDirectionFactor = acrossLayers ? Math.min(context.criticalLayerFactor ?? interlayerStrengthFactor, inPlaneStrengthFactor) : inPlaneStrengthFactor;
  return {
    buildAxis,
    criticalAxis: context.criticalLayerAxis,
    loadPathRelation,
    shellShare,
    relativeDensity,
    stiffnessFillFactor,
    strengthFillFactor,
    modulusDirectionFactor,
    strengthDirectionFactor
  };
}
function normalizeManufacturingParameters(material, parameters = {}) {
  const processId = defaultManufacturingProcessIdFor(material, parameters);
  const defaults = defaultManufacturingParametersFor(material, processId);
  const process = manufacturingProcessForId(processId);
  return {
    manufacturingProcessId: processId,
    printed: process?.kind === "additive",
    infillDensity: clamp(numberFrom(parameters.infillDensity, defaults.infillDensity ?? 100), 1, 100),
    wallCount: Math.round(clamp(numberFrom(parameters.wallCount, defaults.wallCount ?? 1), 1, 12)),
    layerOrientation: isLayerOrientation(parameters.layerOrientation) ? parameters.layerOrientation : defaults.layerOrientation
  };
}
function materialManufacturingProfileFor(material, processId) {
  return materialManufacturingProfilesFor(material).find((profile) => profile.processId === processId);
}
function legacyManufacturingProcessId(process) {
  if (process === "FDM") return "fdm";
  if (process === "SLA") return "sla";
  if (process === "SLS") return "sls";
  if (process === "MJF") return "mjf";
  if (process === "Metal AM") return "metal_am";
  return void 0;
}
function isManufacturingProcessId(value) {
  return typeof value === "string" && manufacturingProcessById.has(value);
}
function bulkProfile(processId) {
  return { processId };
}
function additiveProfile(processId, defaultInfillDensity, defaultWallCount, layerStrengthFactor) {
  const profile = {
    processId,
    defaultInfillDensity,
    defaultWallCount,
    defaultLayerOrientation: "z",
    ...layerStrengthFactor === void 0 ? {} : { layerStrengthFactor }
  };
  if (processId !== "fdm" || layerStrengthFactor === void 0) return profile;
  return {
    ...profile,
    inPlaneModulusFactor: 0.9,
    interlayerModulusFactor: 0.65,
    inPlaneStrengthFactor: layerStrengthFactor,
    interlayerStrengthFactor: clamp(layerStrengthFactor * 0.5, 0.35, 0.4)
  };
}
function fdmProfile(defaultInfillDensity, defaultWallCount, layerStrengthFactor) {
  return {
    process: "FDM",
    defaultInfillDensity,
    defaultWallCount,
    defaultLayerOrientation: "z",
    layerStrengthFactor,
    inPlaneModulusFactor: 0.9,
    interlayerModulusFactor: 0.65,
    inPlaneStrengthFactor: layerStrengthFactor,
    interlayerStrengthFactor: clamp(layerStrengthFactor * 0.5, 0.35, 0.4)
  };
}
function isLayerOrientation(value) {
  return value === "x" || value === "y" || value === "z";
}
function numberFrom(value, fallback) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// libs/openfea-mesh-intake/src/coreModelFromMesh.ts
var UNASSIGNED_MATERIAL_NAME = "unassigned";
function coreMeshModelFromVolumeMesh(artifact) {
  validateVolumeMeshArtifact(artifact);
  const bodyIds = bodyIdsForVolumeMesh(artifact);
  const volumeMesh = bodyIds.length ? bodyOrderedVolumeMesh(artifact, bodyIds) : artifact;
  return {
    schema: OPENFEA_MODEL_SCHEMA,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: { coordinates: [...volumeMesh.nodes.coordinates] },
    materials: [],
    elementBlocks: bodyIds.length ? bodyIds.map((bodyId) => {
      const name = bodyElementBlockName(bodyId);
      return elementBlock(name, volumeMesh.elements.filter((element) => element.physicalName === name));
    }) : [elementBlock("solid", volumeMesh.elements)],
    nodeSets: [],
    elementSets: elementSetsForVolumeMesh(volumeMesh),
    surfaceFacets: volumeMesh.surfaceFacets.map((facet) => ({ ...facet, nodes: [...facet.nodes] })),
    surfaceSets: volumeMesh.surfaceSets.map((set) => ({ name: set.name, facets: [...set.facets] })),
    boundaryConditions: [],
    loads: [],
    steps: [],
    coordinateSystem: volumeMesh.coordinateSystem,
    meshProvenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-local",
      resultSource: "computed",
      meshSource: volumeMesh.metadata.source === "structured_block" ? "structured_block_core" : "actual_volume_mesh"
    }
  };
}
function validateVolumeMeshArtifact(volumeMesh) {
  if (volumeMesh.elements.length === 0) throw new Error("The mesh has no elements inside the part.");
  if (volumeMesh.surfaceFacets.length === 0) throw new Error("The mesh has no elements on the faces of the part.");
  if (volumeMesh.metadata.meshQuality.invertedElementCount > 0) {
    throw new Error(`${volumeMesh.metadata.meshQuality.invertedElementCount} elements of the mesh are folded over. Try another element size.`);
  }
  const { componentCount } = connectedComponents({ elementBlocks: [elementBlock("solid", volumeMesh.elements)] });
  if (componentCount !== volumeMesh.metadata.connectedComponentCount) {
    throw new Error(`The mesh has ${componentCount} separate pieces, but ${volumeMesh.metadata.connectedComponentCount} were expected. Generate the mesh again.`);
  }
}
function elementBlock(name, elements) {
  return {
    name,
    type: elements[0].type,
    material: UNASSIGNED_MATERIAL_NAME,
    connectivity: elements.flatMap((element) => element.connectivity)
  };
}
function bodyIdsForVolumeMesh(volumeMesh) {
  const bodyIds = /* @__PURE__ */ new Set();
  for (const element of volumeMesh.elements) {
    const bodyId = element.physicalName ? bodyIdFromElementBlockName(element.physicalName) : void 0;
    if (bodyId !== void 0) bodyIds.add(bodyId);
  }
  return [...bodyIds];
}
function bodyOrderedVolumeMesh(volumeMesh, bodyIds) {
  const order = [];
  for (const bodyId of bodyIds) {
    const name = bodyElementBlockName(bodyId);
    volumeMesh.elements.forEach((element, index) => {
      if (element.physicalName === name) order.push(index);
    });
  }
  if (order.length !== volumeMesh.elements.length) {
    throw new Error("The mesh does not say of every element which body it belongs to. Generate the mesh again.");
  }
  if (order.every((oldIndex, newIndex) => oldIndex === newIndex)) return volumeMesh;
  const newIndexByOld = new Int32Array(order.length);
  order.forEach((oldIndex, newIndex) => {
    newIndexByOld[oldIndex] = newIndex;
  });
  return {
    ...volumeMesh,
    elements: order.map((oldIndex) => volumeMesh.elements[oldIndex]),
    surfaceFacets: volumeMesh.surfaceFacets.map((facet) => ({ ...facet, element: newIndexByOld[facet.element] }))
  };
}
function elementSetsForVolumeMesh(volumeMesh) {
  const byPhysicalName = /* @__PURE__ */ new Map();
  volumeMesh.elements.forEach((element, index) => {
    if (!element.physicalName || element.physicalName === ALL_ELEMENTS) return;
    const elements = byPhysicalName.get(element.physicalName);
    if (elements) elements.push(index);
    else byPhysicalName.set(element.physicalName, [index]);
  });
  return [
    { name: ALL_ELEMENTS, elements: Array.from({ length: volumeMesh.elements.length }, (_value, index) => index) },
    ...[...byPhysicalName].map(([name, elements]) => ({ name, elements }))
  ];
}
var ALL_ELEMENTS = "allElements";

// libs/openfea-mesh-intake/src/facetFaceAttribution.ts
var FACET_SAMPLE_WEIGHTS = [
  [1 / 3, 1 / 3, 1 / 3],
  [2 / 3, 1 / 6, 1 / 6],
  [1 / 6, 2 / 3, 1 / 6],
  [1 / 6, 1 / 6, 2 / 3]
];

// libs/openfea-mesh-intake/src/ownMesh.ts
var surfaceSetOf = (face) => `surface_${face + 1}`;
function intakeOwnMesh({ nodeTags, coordinates, nodesPerElement: nodesPerElement3, bodies, faces, diagnostics }) {
  const isLinear = nodesPerElement3 === 4;
  return parseGmshMeshToCoreVolumeMesh({
    nodeTags,
    coordinates,
    physicalNames: [
      ...bodies.flatMap(({ name }, body) => name ? [{ dimension: 3, tag: body + 1, name }] : []),
      ...faces.map(({ number }) => ({ dimension: 2, tag: number + 1, name: surfaceSetOf(number) }))
    ],
    blocks: [
      ...bodies.map(({ name, elements }, body) => ({ typeCode: isLinear ? 4 : 11, ...name ? { physicalTag: body + 1 } : {}, nodes: isLinear ? elements : inGmshOrder(elements) })),
      ...faces.map(({ number, triangles }) => ({ typeCode: isLinear ? 2 : 9, physicalTag: number + 1, nodes: triangles }))
    ]
  }, {
    units: "mm",
    source: "openfea",
    ...diagnostics ? { diagnostics } : {},
    sourceSelectionRefs: Object.fromEntries(faces.map(({ number, id }) => [surfaceSetOf(number), { sourceFaceId: id }]))
  });
}
function inGmshOrder(tets) {
  const turned = tets.slice();
  for (let start = 0; start < tets.length; start += 10) {
    turned[start + 8] = tets[start + 9];
    turned[start + 9] = tets[start + 8];
  }
  return turned;
}

// libs/openfea-mesh-intake/src/meshQualityGate.ts
var MESH_QUALITY_REJECT_MIN_SICN = 0.05;
var MESH_QUALITY_WARN_MIN_SICN = 0.2;
var MeshQualityError = class _MeshQualityError extends Error {
  static NAME = "MeshQualityError";
  constructor(message) {
    super(message);
    this.name = _MeshQualityError.NAME;
  }
};
function enforceWasmMeshQualityGate(artifact, qualityMinSICN) {
  if (qualityMinSICN === void 0 || !Number.isFinite(qualityMinSICN)) {
    throw new MeshQualityError(
      "The shape of the elements could not be checked, so the mesh was not used. Generate the mesh again. If that does not help, change the element size or simplify the part."
    );
  }
  if (qualityMinSICN < MESH_QUALITY_REJECT_MIN_SICN) {
    throw new MeshQualityError(
      `The mesh was not used, because its worst element is almost flat (shape measure ${qualityMinSICN.toFixed(4)}, at least ${MESH_QUALITY_REJECT_MIN_SICN} is needed). Try a finer or coarser mesh, or remove thin slivers from the part.`
    );
  }
  const warnings = [];
  if (qualityMinSICN < MESH_QUALITY_WARN_MIN_SICN) {
    warnings.push(
      `The worst element is rather flat (shape measure ${qualityMinSICN.toFixed(3)}, better above ${MESH_QUALITY_WARN_MIN_SICN}). Results near it can be less accurate. Another mesh preset may help.`
    );
  }
  artifact.metadata.meshQuality = {
    ...artifact.metadata.meshQuality,
    minSICN: qualityMinSICN,
    ...warnings.length ? { warnings } : {}
  };
  return { minSICN: qualityMinSICN, warnings };
}

// libs/openfea-solve-pipeline/src/limits.ts
var CLOUD_SOLVER_LIMITS = {
  maxDofs: 1e5,
  maxIterations: 5e4,
  tolerance: 1e-10,
  maxFrames: 2e3,
  endTimeSeconds: 10,
  minTimeStepSeconds: 1e-4,
  minOutputIntervalSeconds: 5e-4,
  transientFieldBytes: 15e8,
  maxTimeSteps: 1e5
};
var BROWSER_SOLVE_LIMITS = {
  ...CLOUD_SOLVER_LIMITS,
  maxDofs: DEFAULT_STRUCTURAL_MAX_DOFS,
  minTimeStepSeconds: 1e-6,
  minOutputIntervalSeconds: 1e-6,
  transientFieldBytes: 256e6,
  maxTimeSteps: 2e4
};
var TRANSIENT_EXTRA_FRAMES = 5;
function transientFrameBudget({ nodes, elements }, transientFieldBytes) {
  const bytesPerFrame = (nodes * 36 + elements * 17) * 8;
  return Math.max(Math.floor(transientFieldBytes / bytesPerFrame), TRANSIENT_EXTRA_FRAMES + 1);
}
function shortestOutputInterval(maxFrames, { startTime, endTime, timeStep }) {
  const intervals = Math.max(maxFrames - TRANSIENT_EXTRA_FRAMES, 1);
  return Math.ceil((endTime - startTime) / intervals / timeStep - 1e-9) * timeStep;
}

// libs/openfea-mesh-intake/src/meshSizing.ts
var PRESET_RULES = {
  coarse: { elementsAlongDiagonal: 12, elementsThroughSection: 2 / 3, curvatureSegments: 8, budgetShare: 0.1, maxDofs: 15e3, own: { sizeRatio: 0.85, elementsThroughSection: 1.1, maxDofs: 3e4 } },
  medium: { elementsAlongDiagonal: 20, elementsThroughSection: 1, curvatureSegments: 10, budgetShare: 0.25, maxDofs: 37500, own: { sizeRatio: 0.9, elementsThroughSection: 1.35, maxDofs: 75e3 } },
  fine: { elementsAlongDiagonal: 30, elementsThroughSection: 1.5, curvatureSegments: 12, budgetShare: 0.3, own: { sizeRatio: 1, elementsThroughSection: 2.1, maxDofs: 15e4 } },
  ultra: { elementsAlongDiagonal: 45, elementsThroughSection: 2, curvatureSegments: 16, budgetShare: 0.8, own: { sizeRatio: 1, elementsThroughSection: 2.5, maxDofs: 25e4 } }
};
var MINIMUM_BEND = Math.PI / 180;

// libs/openfea-mesh-intake/src/stepGeometry.ts
var MAX_STEP_INPUT_BYTES = 32 * 1024 * 1024;

// libs/openfea-engine/src/checksum.ts
function checksumOf({ format, engine, nodesMm, elements, triangles, triangleFaces, faceCount, minSicn, coarsened, stretched, straightEdges, faceSizes, warnings }) {
  const rest = JSON.stringify({ format, engine, faceCount, minSicn, coarsened, stretched, straightEdges, faceSizes, warnings }, plain);
  let [first, second] = [2166136261, 2654435769];
  const add2 = (word) => {
    first = Math.imul(first ^ word, 16777619);
    first ^= first >>> 15;
    second = Math.imul(second ^ word, 2246822507);
    second ^= second >>> 13;
  };
  for (const list of [Uint32Array.from(rest, (letter) => letter.codePointAt(0)), nodesMm.map((value) => value + 0), elements, triangles, triangleFaces]) {
    const words = new Uint32Array(list.buffer, list.byteOffset, list.byteLength / 4);
    add2(words.length);
    for (let at = 0; at < words.length; at += 1) add2(words[at]);
  }
  return [first, second].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");
}
function plain(_, value) {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : 1));
}

// libs/openfea-engine/src/wasm.ts
var LABEL_SECTION = "openfea-engine";
async function moduleOf2(source, kind) {
  const file = `${kind}.wasm`;
  let compiled;
  try {
    compiled = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  } catch (error) {
    throw new EngineError("wrong-wasm", `The file ${file} could not be loaded. It is damaged, or the page does not allow WebAssembly.`, { cause: messageOf(error) });
  }
  const [label] = WebAssembly.Module.customSections(compiled, LABEL_SECTION);
  const text = label ? new TextDecoder().decode(label) : "no label";
  if (text !== `${kind} ${WASM_HASHES[kind]}`) {
    throw new EngineError("wrong-wasm", `This is not the ${file} of this version of the package. Load the file that comes with it.`, { cause: text });
  }
  return compiled;
}

// libs/openfea-engine/src/mesher.ts
var MM_PER_UNIT = { mm: 1, cm: 10, m: 1e3, inch: 25.4 };
var DEFAULT_MAX_NODES = 1e5;
var TOO_STIFF = 0.05;
async function createMesher(wasm) {
  const { meshArena } = await createArenaMesher(await moduleOf2(wasm, "mesher"));
  return { mesh: (body, options) => meshBody(meshArena, body, options) };
}
function meshBody(meshArena, { arena, unit: unit4 }, options) {
  if (!Object.hasOwn(MM_PER_UNIT, unit4)) throw invalid("unit", "The unit of the body has to be mm, cm, m or inch.");
  if (!(arena instanceof Uint8Array)) throw new EngineError("unreadable-body", "The body has to be the bytes that serializeSolids returns.");
  checkOptions(options);
  const mm = MM_PER_UNIT[unit4];
  const { sizeMm, minSizeMm, elementsPerCircle, faceSizes = [], maxNodes = DEFAULT_MAX_NODES } = options;
  let made;
  try {
    made = meshArena(arena, {
      size: sizeMm / mm,
      ...minSizeMm === void 0 ? {} : { minSize: minSizeMm / mm },
      ...elementsPerCircle === void 0 ? {} : { elementsPerCircle },
      maxNodes,
      faceSizes: faceSizes.map((entry) => ({ face: entry.face, size: entry.sizeMm / mm }))
    });
  } catch (error) {
    throw meshError(error);
  }
  return meshOf(made, mm, options);
}
function checkOptions({ sizeMm, minSizeMm, elementsPerCircle, faceSizes, maxNodes }) {
  const isLength = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (!isLength(sizeMm)) throw invalid("sizeMm", "The size of the elements has to be above 0 mm.");
  if (minSizeMm !== void 0 && !(isLength(minSizeMm) && minSizeMm <= sizeMm)) throw invalid("minSizeMm", "The least size has to be above 0 mm and not above the size of the elements.");
  if (elementsPerCircle !== void 0 && !(Number.isFinite(elementsPerCircle) && elementsPerCircle >= 3)) throw invalid("elementsPerCircle", "A circle needs at least 3 elements.");
  if (maxNodes !== void 0 && !(Number.isSafeInteger(maxNodes) && maxNodes >= LEAST_NODES && maxNodes < 2 ** 32)) throw invalid("maxNodes", `The most nodes have to be a whole number of at least ${LEAST_NODES}.`);
  if (faceSizes !== void 0 && !Array.isArray(faceSizes)) throw invalid("faceSizes", "The sizes on faces have to be a list.");
  faceSizes?.forEach((entry, at) => {
    if (!isFaceNumber(entry?.face)) throw invalid(`faceSizes[${at}].face`, "A face has to be a whole number from 0.");
    if (!isLength(entry.sizeMm)) throw invalid(`faceSizes[${at}].sizeMm`, "The size on a face has to be above 0 mm.");
  });
}
var isFaceNumber = (value) => Number.isInteger(value) && value >= 0 && value < 2 ** 32;
var invalid = (path, message) => new EngineError("invalid-mesh-options", message, { path });
var REFUSALS = {
  unreadable: ["unreadable-body", (why) => `The mesher cannot read this body: ${why}.`],
  "too-large": ["mesh-too-large", (why) => `The part needs a larger mesh than is allowed: ${why}. Use larger elements, or take small details off the part.`],
  unmeshed: ["mesh-failed", (why) => `The part could not be meshed: ${why}. Try smaller or larger elements, or take small details off the part.`],
  stopped: ["mesher-fault", () => "The mesher broke down on this part. Try smaller or larger elements."]
};
function meshError(error) {
  if (!(error instanceof CadRefusal)) return new EngineError("mesher-fault", "The mesher broke down on this part.", { cause: messageOf(error) });
  const face = /\bface (\d+) has no triangles/.exec(error.message)?.[1];
  if (face !== void 0) return new EngineError("face-not-meshed", notMeshed([Number(face)]), { faces: [Number(face)], cause: error.message });
  const [code, sentence] = REFUSALS[error.code] ?? ["unsupported-body", (why) => `This part cannot be meshed here: ${why}.`];
  return new EngineError(code, sentence(readable(error.message)), { cause: `${error.code}: ${error.message}` });
}
var notMeshed = (faces) => `The mesh has no elements on ${faces.length === 1 ? `face ${faces[0]}` : `faces ${faces.join(", ")}`} of the part. Try smaller elements.`;
var readable = (words) => words.replace(/\.$/, "").slice(0, 600).replace(/-?\d+\.\d{3,}(?:e[+-]?\d+)?/g, (number) => String(Number(Number(number).toPrecision(3))));
function meshOf(made, mm, { sizeMm, faceSizes: asked = [] }) {
  const { faceCount, minSicn, coarsening, stretching } = made;
  if (faceCount === void 0) throw new EngineError("mesher-fault", "The mesher did not say how many faces the part has.");
  const met = new Uint8Array(faceCount);
  for (const face of made.faces) met[face] = 1;
  const bare = Array.from(met.keys()).filter((face) => !met[face]);
  if (bare.length) throw new EngineError("face-not-meshed", notMeshed(bare), { faces: bare });
  if (!(minSicn >= MESH_QUALITY_REJECT_MIN_SICN)) {
    throw new EngineError("mesh-quality", "The worst element of the mesh is almost flat, so the mesh was not used. Try smaller or larger elements, or remove thin slivers from the part.", { minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
  }
  const mesh = {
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
    faceSizes: made.faceSizes.map(({ face, usedSize, unused }, at) => ({
      face,
      requestedSizeMm: asked[at].sizeMm,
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
function meshWarnings({ minSicn, coarsened, stretched, straightEdges, faceSizes }) {
  const warnings = [];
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
function stiffness({ twist, walls }) {
  const percent = (share) => `${Math.round(100 * share)}%`;
  return [
    ...twist >= TOO_STIFF ? [`Long elements make the part up to ${percent(twist)} too stiff in twist. Where a load twists it, it turns further than shown.`] : [],
    ...walls >= TOO_STIFF ? [`Long elements make thin walls up to ${percent(walls)} too stiff where they bend across the part. Where something presses on such a wall, it bends further than shown and its stress is higher.`] : []
  ].map((message) => ({ code: "stiff-mesh", message }));
}
var facesOf = (faces) => [...new Set(faces)].sort((left, right) => left - right);
var short = (length2) => String(Number(length2.toPrecision(3)));

// packages/solver-cpu/dist/geometry-policy.js
var ELEMENT_GEOMETRY_POLICY = Object.freeze({
  /** Reject an element when |volume| / characteristicLength^3 is at or below this value. */
  relativeVolumeTolerance: 1e-12
});
function elementCharacteristicLength(coordinates) {
  const nodeCount = Math.floor(coordinates.length / 3);
  let maximumSquared = 0;
  for (let a = 0; a < nodeCount; a += 1) {
    for (let b = a + 1; b < nodeCount; b += 1) {
      const dx = (coordinates[a * 3] ?? 0) - (coordinates[b * 3] ?? 0);
      const dy = (coordinates[a * 3 + 1] ?? 0) - (coordinates[b * 3 + 1] ?? 0);
      const dz = (coordinates[a * 3 + 2] ?? 0) - (coordinates[b * 3 + 2] ?? 0);
      const squared = dx * dx + dy * dy + dz * dz;
      if (squared > maximumSquared)
        maximumSquared = squared;
    }
  }
  return Math.sqrt(maximumSquared);
}
function elementVolumeTolerance(coordinates) {
  const length2 = elementCharacteristicLength(coordinates);
  return ELEMENT_GEOMETRY_POLICY.relativeVolumeTolerance * length2 * length2 * length2;
}

// packages/solver-cpu/dist/geometry.js
function computeTet4Geometry(coordinates) {
  if (coordinates.length !== 12) {
    return {
      ok: false,
      error: {
        code: "invalid-element-coordinates",
        message: "Tet4 geometry requires 12 coordinate values."
      }
    };
  }
  const x1 = coordinates[0];
  const y1 = coordinates[1];
  const z1 = coordinates[2];
  const x2 = coordinates[3];
  const y2 = coordinates[4];
  const z2 = coordinates[5];
  const x3 = coordinates[6];
  const y3 = coordinates[7];
  const z3 = coordinates[8];
  const x4 = coordinates[9];
  const y4 = coordinates[10];
  const z4 = coordinates[11];
  const j = new Float64Array([
    x2 - x1,
    x3 - x1,
    x4 - x1,
    y2 - y1,
    y3 - y1,
    y4 - y1,
    z2 - z1,
    z3 - z1,
    z4 - z1
  ]);
  const determinant = det3(j);
  const signedVolume = determinant / 6;
  const tolerance = elementVolumeTolerance(coordinates);
  if (!Number.isFinite(signedVolume) || Math.abs(signedVolume) <= tolerance) {
    return {
      ok: false,
      error: {
        code: "degenerate-element",
        message: "Tet4 element volume is too close to zero."
      }
    };
  }
  if (signedVolume < 0) {
    return {
      ok: false,
      error: {
        code: "inverted-element",
        message: "Tet4 element has negative signed volume."
      }
    };
  }
  const inverseTranspose = transpose(invert3(j));
  const gradients = new Float64Array(12);
  const referenceGradients = [
    [-1, -1, -1],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  for (let node = 0; node < 4; node += 1) {
    const grad = referenceGradients[node];
    gradients[node * 3] = inverseTranspose[0] * grad[0] + inverseTranspose[1] * grad[1] + inverseTranspose[2] * grad[2];
    gradients[node * 3 + 1] = inverseTranspose[3] * grad[0] + inverseTranspose[4] * grad[1] + inverseTranspose[5] * grad[2];
    gradients[node * 3 + 2] = inverseTranspose[6] * grad[0] + inverseTranspose[7] * grad[1] + inverseTranspose[8] * grad[2];
  }
  return {
    ok: true,
    signedVolume,
    volume: signedVolume,
    gradients
  };
}
function det3(m) {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}
function invert3(m) {
  const determinant = det3(m);
  return new Float64Array([
    (m[4] * m[8] - m[5] * m[7]) / determinant,
    (m[2] * m[7] - m[1] * m[8]) / determinant,
    (m[1] * m[5] - m[2] * m[4]) / determinant,
    (m[5] * m[6] - m[3] * m[8]) / determinant,
    (m[0] * m[8] - m[2] * m[6]) / determinant,
    (m[2] * m[3] - m[0] * m[5]) / determinant,
    (m[3] * m[7] - m[4] * m[6]) / determinant,
    (m[1] * m[6] - m[0] * m[7]) / determinant,
    (m[0] * m[4] - m[1] * m[3]) / determinant
  ]);
}
function transpose(m) {
  return new Float64Array([
    m[0],
    m[3],
    m[6],
    m[1],
    m[4],
    m[7],
    m[2],
    m[5],
    m[8]
  ]);
}

// packages/kernel/dist/host/code.js
var base64 = "";

// packages/kernel/dist/index.js
var ABI_VERSION = 4;
var STATUS_OUT_OF_MEMORY = 1;
var STATUS_STOPPED = 2;
var STATUS_NOT_FINITE = 3;
var STATUS_MALFORMED = 5;
var FAULT_MEMORY = 1;
var HELPER_STACK_BYTES = 1 << 20;
var InvalidElementError = class extends Error {
  elementIndex;
  constructor(elementIndex) {
    super(`Element ${elementIndex} is inverted or has zero volume.`);
    this.elementIndex = elementIndex;
    this.name = "InvalidElementError";
  }
};
var KernelMemoryError = class extends Error {
  requiredBytes;
  constructor(requiredBytes) {
    super(`The numerical kernel could not get ${(requiredBytes / 2 ** 20).toFixed(0)} MB of memory from the browser.`);
    this.requiredBytes = requiredBytes;
    this.name = "KernelMemoryError";
  }
};
var KernelStoppedError = class extends Error {
  constructor() {
    super("The kernel was asked to stop.");
    this.name = "KernelStoppedError";
  }
};
var KernelTrapError = class extends Error {
  constructor(cause) {
    super("The numerical kernel ran out of memory.", { cause });
    this.name = "KernelTrapError";
  }
};
var KernelFaultError = class extends Error {
  detail;
  constructor(detail, cause) {
    super(`The solver stopped because of a fault in OpenFEA, not in your setup. Please report it: ${detail}`, { cause });
    this.detail = detail;
    this.name = "KernelFaultError";
  }
};
var KernelInputError = class extends Error {
  problem;
  constructor(problem, message) {
    super(message);
    this.problem = problem;
    this.name = "KernelInputError";
  }
};
var MultigridUnsuitableError = class extends Error {
  constructor() {
    super("The matrix is not suited to the multigrid solver.");
    this.name = "MultigridUnsuitableError";
  }
};
function hostImports(host) {
  return {
    // An exception must not leave through the compiled code: that would leave
    // its stack where it is, and helper threads at work on it.
    host_progress: (fraction) => {
      if (host.thrown)
        return 1;
      try {
        return host.onProgress?.(fraction) ? 1 : 0;
      } catch (error) {
        host.thrown = { error };
        return 1;
      }
    }
  };
}
function guardExports(exports, onTrap) {
  const guarded = Object.entries(exports).map(([name, value]) => {
    if (typeof value !== "function")
      return [name, value];
    const call = value;
    return [name, (...values) => {
      try {
        return call(...values);
      } catch (error) {
        throw onTrap(error);
      }
    }];
  });
  return Object.fromEntries(guarded);
}
function trapError(exports, memory, cause) {
  let detail = cause instanceof Error ? cause.message : String(cause);
  try {
    if (exports.fault_kind() === FAULT_MEMORY)
      return new KernelTrapError(cause);
    const text = new Uint8Array(memory.buffer, exports.fault_text() >>> 0, exports.fault_text_length()).slice();
    if (text.length)
      detail = new TextDecoder().decode(text);
  } catch {
  }
  return new KernelFaultError(detail, cause);
}
var Kernel = class {
  host;
  exports;
  memory;
  helpers;
  disposed = false;
  /** The kernel should not be asked for more than this in total. The browser may still give less. */
  maxMemoryBytes;
  /** @internal Use `createKernel` or `createKernelSync`. */
  constructor(instance, host, shared2, helpers = []) {
    this.host = host;
    const exports = instance.exports;
    this.memory = shared2?.memory ?? exports.memory;
    this.exports = guardExports(instance.exports, (cause) => {
      this.disposed = true;
      for (const helper of this.helpers)
        helper.terminate();
      return trapError(exports, this.memory, cause);
    });
    this.maxMemoryBytes = shared2?.maximumBytes ?? kernelMemoryBudget();
    this.helpers = helpers;
    const abi = this.exports.kernel_abi_version();
    if (abi !== ABI_VERSION)
      throw new Error(`OpenFEA kernel ABI ${abi} does not match its bindings (${ABI_VERSION}).`);
    this.exports.fault_watch();
  }
  /** Threads used by a solve, this one included. */
  get threadCount() {
    return this.exports.pool_threads();
  }
  get memoryBytes() {
    return this.memory.buffer.byteLength;
  }
  /**
   * Orders and analyses a matrix. `blockOf[i]` groups unknowns that share a
   * mesh node; grouping makes the ordering faster and the factor sparser.
   */
  analyze(matrix, blockOf) {
    return new SparseFactor(this, matrix, blockOf);
  }
  /**
   * Prepares conjugate gradients with a multigrid preconditioner for a
   * positive definite matrix. Throws a `MultigridUnsuitableError` for one it
   * cannot help with.
   */
  createMultigrid(matrix, nodes, onProgress) {
    return new Multigrid(this, matrix, nodes, onProgress);
  }
  /** Copies a tetrahedral solid mesh into the kernel for assembling its operators. */
  createSolid(mesh) {
    return new SolidOperators(this, mesh);
  }
  /** Stops helper threads. The kernel and its factors are unusable afterwards. */
  dispose() {
    if (this.disposed)
      return;
    this.disposed = true;
    this.exports.pool_stop();
    for (const helper of this.helpers)
      helper.terminate();
  }
  /** False after `dispose` or a trap. */
  get usable() {
    return !this.disposed;
  }
  /** @internal Makes one long kernel call, reporting to `onProgress`. */
  run(call, onProgress) {
    this.host.onProgress = onProgress;
    try {
      const result = call();
      if (this.host.thrown)
        throw this.host.thrown.error;
      return result;
    } finally {
      this.host.onProgress = void 0;
      this.host.thrown = void 0;
    }
  }
  /** @internal */
  get raw() {
    if (this.disposed)
      throw new Error("The OpenFEA kernel was disposed.");
    return this.exports;
  }
  // Memory growth detaches buffers, so views are created per use and never kept.
  // WebAssembly hands out addresses as signed integers: those past 2 GiB arrive negative.
  /** @internal */
  f64(pointer, length2) {
    return new Float64Array(this.memory.buffer, pointer >>> 0, length2);
  }
  /** @internal */
  u32(pointer, length2) {
    return new Uint32Array(this.memory.buffer, pointer >>> 0, length2);
  }
  /** @internal Runs `use` with scratch memory of `bytes` that is freed afterwards. */
  withScratch(bytes, use) {
    const pointer = this.raw.kernel_alloc(bytes);
    if (pointer === 0)
      throw new KernelMemoryError(bytes);
    try {
      return use(pointer);
    } finally {
      if (!this.disposed)
        this.exports.kernel_free(pointer, bytes);
    }
  }
  /** @internal */
  uploadMatrix({ rowCount, rowPtr, colInd, values }) {
    const entries = rowPtr[rowCount];
    if (!(rowCount >= 0 && entries >= 0 && entries <= colInd.length && entries <= values.length)) {
      throw new KernelInputError("malformed", `A matrix of ${rowCount} rows has ${rowPtr.length} row pointers, ${colInd.length} columns and ${values.length} values.`);
    }
    const handle = this.raw.matrix_new(rowCount, entries);
    if (handle === 0)
      throw new KernelMemoryError(entries * 12);
    try {
      this.u32(this.exports.matrix_row_offsets(handle), rowCount + 1).set(rowPtr.subarray(0, rowCount + 1));
      this.u32(this.exports.matrix_columns(handle), entries).set(colInd.subarray(0, entries));
      this.f64(this.exports.matrix_values(handle), entries).set(values.subarray(0, entries));
      this.withScratch(8, (pointer) => {
        const problem = this.exports.matrix_check(handle, pointer);
        const [row, column] = this.u32(pointer, 2);
        if (problem === 1)
          throw new KernelInputError("malformed", `The entries of matrix row ${row} are out of order.`);
        if (problem === 2)
          throw new KernelInputError("malformed", `Matrix row ${row} has an entry in column ${column | 0}, outside the ${rowCount} columns.`);
      });
      return handle;
    } catch (error) {
      if (this.usable)
        this.exports.matrix_free(handle);
      throw error;
    }
  }
  /** @internal Copies a kernel matrix out and frees it. */
  downloadMatrix(handle, rowCount) {
    const entries = this.exports.matrix_entries(handle);
    const i32 = (pointer, length2) => new Int32Array(this.memory.buffer, pointer >>> 0, length2).slice();
    const matrix = {
      rowCount,
      rowPtr: i32(this.exports.matrix_row_offsets(handle), rowCount + 1),
      colInd: i32(this.exports.matrix_columns(handle), entries),
      values: this.f64(this.exports.matrix_values(handle), entries).slice()
    };
    this.exports.matrix_free(handle);
    return matrix;
  }
};
var SolidOperators = class {
  kernel;
  unknowns;
  solid = 0;
  yields = false;
  /** @internal Use `Kernel.createSolid`. */
  constructor(kernel, mesh) {
    this.kernel = kernel;
    this.unknowns = mesh.coordinates.length;
    const nodeCount = this.unknowns / 3;
    if (!Number.isInteger(nodeCount))
      throw new Error("Coordinates must hold x, y and z for every node.");
    for (const block of mesh.blocks) {
      if (block.elasticity.length !== 36)
        throw new Error("An elasticity matrix needs 36 entries.");
      if (block.connectivity.length % block.nodesPerElement !== 0)
        throw new Error("Connectivity ends inside an element.");
      if (block.connectivity.some((node) => node >= nodeCount))
        throw new Error("Connectivity refers to a missing node.");
    }
    try {
      this.upload(mesh, nodeCount);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  upload(mesh, nodeCount) {
    const { kernel } = this;
    const { raw } = kernel;
    this.solid = raw.solid_new(nodeCount);
    kernel.f64(raw.solid_coordinates(this.solid), this.unknowns).set(mesh.coordinates);
    for (const block of mesh.blocks) {
      const connectivity = kernel.withScratch(36 * 8, (pointer) => {
        kernel.f64(pointer, 36).set(block.elasticity);
        const elements = block.connectivity.length / block.nodesPerElement;
        return raw.solid_add_block(this.solid, block.nodesPerElement, elements, pointer, block.thermalExpansion ?? 0);
      });
      kernel.u32(connectivity, block.connectivity.length).set(block.connectivity);
    }
    mesh.blocks.forEach(({ hardening }, index) => {
      if (!hardening)
        return;
      checkHardening(hardening);
      const curve = hardening.flat();
      kernel.withScratch(curve.length * 8, (pointer) => {
        kernel.f64(pointer, curve.length).set(curve);
        raw.solid_set_hardening(this.solid, index, pointer, hardening.length);
      });
      this.yields = true;
    });
  }
  /** Elastic stiffness ∫BᵀDB dV. The pattern keeps every coupled pair, zeros included. */
  stiffness() {
    return this.take(this.kernel.raw.solid_stiffness(this.solid));
  }
  /**
   * Geometric stiffness of the stress state caused by `displacement`, less the
   * thermal strain of `temperatureChange` (one value per node) when given.
   */
  geometricStiffness(displacement2, temperatureChange) {
    return this.withFields(displacement2, temperatureChange, (displacementAt, temperatureAt) => this.take(this.kernel.raw.solid_geometric_stiffness(this.solid, displacementAt, temperatureAt)));
  }
  /**
   * Lets the materials yield in a load step that ends at `displacement`, and
   * returns the nodal forces ∫BᵀDεₚ dV that the plastic strain relieves. Every
   * call starts from the last committed step.
   */
  plasticUpdate(displacement2, temperatureChange) {
    this.requireYielding();
    const { kernel, unknowns } = this;
    return this.withFields(displacement2, temperatureChange, (displacementAt, temperatureAt) => kernel.withScratch(unknowns * 8, (forces) => {
      kernel.f64(forces, unknowns).fill(0);
      if (kernel.raw.solid_plastic_update(this.solid, displacementAt, temperatureAt, forces) !== 0) {
        throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      }
      return kernel.f64(forces, unknowns).slice();
    }));
  }
  /** Values of the stiffness for small changes from `displacement`, in the pattern of `stiffness()`. */
  plasticTangent(displacement2, temperatureChange) {
    this.requireYielding();
    const { kernel } = this;
    return this.withFields(displacement2, temperatureChange, (displacementAt, temperatureAt) => {
      const matrix = kernel.raw.solid_plastic_tangent(this.solid, displacementAt, temperatureAt);
      if (matrix === 0)
        throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      const values = kernel.f64(kernel.raw.matrix_values(matrix), kernel.raw.matrix_entries(matrix)).slice();
      kernel.raw.matrix_free(matrix);
      return values;
    });
  }
  /** Ends the load step at the last `plasticUpdate`. */
  plasticCommit() {
    this.requireYielding();
    this.kernel.raw.solid_plastic_commit(this.solid);
  }
  /** Plastic strain at the end of the last committed step. */
  plasticState() {
    this.requireYielding();
    const { kernel } = this;
    const points = kernel.raw.solid_plastic_points(this.solid);
    return kernel.withScratch(points * 7 * 8, (pointer) => {
      kernel.raw.solid_plastic_state(this.solid, pointer);
      const packed = kernel.f64(pointer, points * 7);
      const strain = new Float64Array(points * 6);
      const equivalent = new Float64Array(points);
      for (let point = 0; point < points; point += 1) {
        strain.set(packed.subarray(point * 7, point * 7 + 6), point * 6);
        equivalent[point] = packed[point * 7 + 6];
      }
      return { strain, equivalent };
    });
  }
  /** Nodal load ∫BᵀDαΔT dV equivalent to a nodal temperature change. */
  thermalLoad(temperatureChange) {
    this.requireLength(temperatureChange, this.unknowns / 3);
    const { kernel, unknowns } = this;
    return kernel.withScratch((unknowns + unknowns / 3) * 8, (pointer) => {
      const temperatureAt = pointer + unknowns * 8;
      kernel.f64(pointer, unknowns).fill(0);
      kernel.f64(temperatureAt, unknowns / 3).set(temperatureChange);
      if (kernel.raw.solid_thermal_load(this.solid, temperatureAt, pointer) !== 0) {
        throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      }
      return kernel.f64(pointer, unknowns).slice();
    });
  }
  dispose() {
    if (this.solid && this.kernel.usable)
      this.kernel.raw.solid_free(this.solid);
    this.solid = 0;
  }
  /** Places nodal fields in kernel memory; an absent temperature is passed as null. */
  withFields(displacement2, temperatureChange, use) {
    this.requireLength(displacement2, this.unknowns);
    if (temperatureChange)
      this.requireLength(temperatureChange, this.unknowns / 3);
    const { kernel, unknowns } = this;
    return kernel.withScratch((unknowns + (temperatureChange?.length ?? 0)) * 8, (pointer) => {
      const temperatureAt = pointer + unknowns * 8;
      kernel.f64(pointer, unknowns).set(displacement2);
      if (temperatureChange)
        kernel.f64(temperatureAt, temperatureChange.length).set(temperatureChange);
      return use(pointer, temperatureChange ? temperatureAt : 0);
    });
  }
  requireYielding() {
    if (!this.yields)
      throw new Error("No block of this solid has a hardening curve.");
  }
  take(matrix) {
    if (matrix === 0)
      throw new InvalidElementError(this.kernel.raw.solid_invalid_element(this.solid));
    return this.kernel.downloadMatrix(matrix, this.unknowns);
  }
  requireLength(values, length2) {
    if (values.length !== length2)
      throw new Error(`Expected ${length2} nodal values, received ${values.length}.`);
  }
};
function checkHardening(curve) {
  const valid = curve.length > 0 && curve[0][0] === 0 && curve[0][1] > 0 && curve.every(([strain, stress], index) => Number.isFinite(strain) && Number.isFinite(stress) && (index === 0 || strain > curve[index - 1][0] && stress >= curve[index - 1][1]));
  if (!valid)
    throw new Error("A hardening curve starts at zero plastic strain with a positive stress, and neither may decrease.");
}
var SparseFactor = class {
  kernel;
  plan;
  unknowns;
  entries;
  matrix = 0;
  ldlt = 0;
  factorInfo;
  /** @internal Use `Kernel.analyze`. */
  constructor(kernel, matrix, blockOf) {
    this.kernel = kernel;
    this.unknowns = matrix.rowCount;
    this.entries = matrix.rowPtr[matrix.rowCount];
    if (blockOf)
      requireLength(blockOf, this.unknowns, "node numbers");
    this.matrix = kernel.uploadMatrix(matrix);
    try {
      this.plan = this.analyze(blockOf);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  analyze(blockOf) {
    const { kernel, unknowns } = this;
    const { blocks, count: count2 } = denseBlocks(blockOf, unknowns);
    this.ldlt = kernel.withScratch(unknowns * 4 + 8, (pointer) => {
      kernel.u32(pointer, unknowns).set(blocks);
      const oneSidedAt = pointer + unknowns * 4;
      const ldlt = kernel.raw.ldlt_new(this.matrix, pointer, count2, oneSidedAt);
      if (ldlt === 0) {
        const [row, column] = Array.from(kernel.u32(oneSidedAt, 2), (block) => blocks.indexOf(block));
        throw new KernelInputError("malformed", `The matrix is not symmetric: the node of unknown ${row} is coupled to that of unknown ${column}, but not the other way round.`);
      }
      return ldlt;
    });
    return kernel.withScratch(32, (pointer) => {
      kernel.raw.ldlt_stats(this.ldlt, pointer);
      const [factorBytes, factorEntries, factorFlops, supernodes] = kernel.f64(pointer, 4);
      return { factorBytes, factorEntries, factorFlops, supernodes };
    });
  }
  /** Factors the analysed matrix, or the same pattern with new `values`. */
  factorize(values, onProgress) {
    const kernel = this.kernel;
    if (values) {
      if (values.length < this.entries)
        throw new KernelInputError("malformed", "Factor values do not match the analysed pattern.");
      kernel.f64(kernel.raw.matrix_values(this.matrix), this.entries).set(values.subarray(0, this.entries));
    }
    this.factorInfo = void 0;
    const status = kernel.run(() => kernel.raw.ldlt_factorize(this.ldlt, this.matrix), onProgress);
    if (status === STATUS_OUT_OF_MEMORY)
      throw new KernelMemoryError(this.plan.factorBytes);
    if (status === STATUS_STOPPED)
      throw new KernelStoppedError();
    if (status === STATUS_NOT_FINITE)
      throw new KernelInputError("not-finite", "The matrix holds a value that is not a finite number.");
    this.factorInfo = kernel.withScratch(32, (pointer) => {
      kernel.raw.ldlt_info(this.ldlt, pointer);
      const [negativePivots, perturbedPivots, first, minPivotRatio] = kernel.f64(pointer, 4);
      return {
        negativePivots,
        perturbedPivots,
        ...first >= 0 ? { firstPerturbedUnknown: first } : {},
        minPivotRatio
      };
    });
    return this.factorInfo;
  }
  get info() {
    return this.factorInfo;
  }
  /** Solves with iterative refinement and reports the true residual, NaN when `rhs` is not finite. */
  solveRefined(rhs, maxSteps = 3) {
    this.requireFactor();
    requireLength(rhs, this.unknowns, "loads");
    const { kernel, unknowns } = this;
    return kernel.withScratch(unknowns * 16 + 32, (pointer) => {
      kernel.f64(pointer, unknowns).set(rhs);
      const x = pointer + unknowns * 8;
      const out = x + unknowns * 8;
      kernel.raw.ldlt_solve_refined(this.ldlt, this.matrix, pointer, x, maxSteps, out);
      const [relativeResidual, backwardError, refinementSteps] = kernel.f64(out, 3);
      return { solution: kernel.f64(x, unknowns).slice(), relativeResidual, backwardError, refinementSteps };
    });
  }
  /** Solves one or more right-hand sides without refinement. */
  solve(rightHandSides) {
    this.requireFactor();
    const { kernel, unknowns } = this;
    const count2 = rightHandSides.length;
    if (count2 === 0)
      return [];
    for (const rhs of rightHandSides)
      requireLength(rhs, unknowns, "loads");
    return kernel.withScratch(unknowns * count2 * 8, (pointer) => {
      const view = kernel.f64(pointer, unknowns * count2);
      rightHandSides.forEach((rhs, index) => view.set(rhs, index * unknowns));
      kernel.raw.ldlt_solve(this.ldlt, pointer, count2);
      const solved2 = kernel.f64(pointer, unknowns * count2);
      return rightHandSides.map((_, index) => solved2.slice(index * unknowns, (index + 1) * unknowns));
    });
  }
  /** Largest eigenvalues of A⁻¹B, where A is the factored matrix. */
  eigen(request) {
    this.requireFactor();
    const { kernel, unknowns } = this;
    for (const matrix of [request.operator, request.innerProduct]) {
      if (matrix instanceof Float64Array)
        requireLength(matrix, unknowns, "diagonal entries");
      else if (matrix && matrix.rowCount !== unknowns)
        throw new KernelInputError("malformed", `A matrix of ${matrix.rowCount} rows does not fit the ${unknowns} unknowns.`);
    }
    if (!(Number.isInteger(request.count) && request.count >= 0))
      throw new KernelInputError("malformed", `${request.count} is not a number of eigenvectors.`);
    const count2 = Math.min(request.count, unknowns);
    const maxBasis = Math.min(request.maxBasis ?? Math.max(10 * count2, 240), unknowns);
    const operatorMatrix = request.operator instanceof Float64Array ? 0 : kernel.uploadMatrix(request.operator);
    let innerMatrix = 0;
    try {
      innerMatrix = request.innerProduct ? kernel.uploadMatrix(request.innerProduct) : 0;
      const header = count2 * 2 + 2;
      const diagonalLength = request.operator instanceof Float64Array ? unknowns : 0;
      return kernel.withScratch((header + diagonalLength + count2 * unknowns) * 8, (pointer) => {
        const residualsAt = pointer + count2 * 8;
        const basisAt = pointer + count2 * 16;
        const diagonalAt = pointer + header * 8;
        const vectorsAt = diagonalAt + diagonalLength * 8;
        kernel.f64(pointer, header).fill(0);
        if (request.operator instanceof Float64Array)
          kernel.f64(diagonalAt, unknowns).set(request.operator);
        const convergedCount = kernel.run(() => kernel.raw.eigen_solve(this.ldlt, operatorMatrix, diagonalLength ? diagonalAt : 0, innerMatrix, count2, request.tolerance ?? 1e-8, maxBasis, pointer, residualsAt, vectorsAt, basisAt), request.onProgress);
        if (convergedCount === -1)
          throw new KernelStoppedError();
        if (convergedCount === -2)
          throw new KernelMemoryError(2 * maxBasis * unknowns * 8);
        if (convergedCount < 0)
          throw new KernelInputError("not-finite", "A matrix of the eigenvalue problem holds a value that is not a finite number.");
        const [basisSize, returned] = kernel.f64(basisAt, 2);
        const vectors = kernel.f64(vectorsAt, returned * unknowns);
        return {
          values: kernel.f64(pointer, returned).slice(),
          residuals: kernel.f64(residualsAt, returned).slice(),
          vectors: Array.from({ length: returned }, (_, index) => vectors.slice(index * unknowns, (index + 1) * unknowns)),
          convergedCount,
          basisSize
        };
      });
    } finally {
      if (operatorMatrix && kernel.usable)
        kernel.raw.matrix_free(operatorMatrix);
      if (innerMatrix && kernel.usable)
        kernel.raw.matrix_free(innerMatrix);
    }
  }
  dispose() {
    if (this.ldlt && this.kernel.usable)
      this.kernel.raw.ldlt_free(this.ldlt);
    if (this.matrix && this.kernel.usable)
      this.kernel.raw.matrix_free(this.matrix);
    this.ldlt = 0;
    this.matrix = 0;
    this.factorInfo = void 0;
  }
  requireFactor() {
    if (!this.factorInfo)
      throw new Error("Call factorize() before solving.");
  }
};
var Multigrid = class {
  kernel;
  unknowns;
  /** Levels, the finest and the factorized coarsest one included. */
  levels;
  /**
   * Smallest pivot of the coarsest level relative to its diagonal. Free motion
   * of a whole body leaves one near 1e-13; it is 0 for a matrix that is not
   * positive definite.
   */
  minPivotRatio;
  matrixBytes;
  multigrid = 0;
  /** @internal Use `Kernel.createMultigrid`. */
  constructor(kernel, matrix, nodes, onProgress) {
    this.kernel = kernel;
    this.unknowns = matrix.rowCount;
    this.matrixBytes = matrix.rowPtr[matrix.rowCount] * 12;
    requireLength(nodes.unknowns, this.unknowns, "node numbers");
    const nodeCount = nodes.coordinates.length / 3;
    if (!Number.isInteger(nodeCount))
      throw new KernelInputError("malformed", "Coordinates must hold x, y and z for every node.");
    if (nodes.ends)
      requireLength(nodes.ends, nodeCount * 2, "edge ends");
    this.multigrid = kernel.withScratch(nodeCount * 32 + this.unknowns * 4 + 4, (coordinates) => {
      const ends = coordinates + nodeCount * 24;
      const unknowns = ends + nodeCount * 8;
      const status = unknowns + this.unknowns * 4;
      kernel.f64(coordinates, nodeCount * 3).set(nodes.coordinates);
      if (nodes.ends)
        kernel.u32(ends, nodeCount * 2).set(nodes.ends);
      else
        kernel.u32(ends, nodeCount * 2).fill(-1);
      kernel.u32(unknowns, this.unknowns).set(nodes.unknowns);
      const uploaded = kernel.uploadMatrix(matrix);
      const multigrid = kernel.run(() => kernel.raw.multigrid_new(uploaded, unknowns, nodes.fields, nodeCount, coordinates, ends, status), onProgress);
      if (multigrid === 0)
        this.fail(kernel.u32(status, 1)[0]);
      return multigrid;
    });
    [this.levels, this.minPivotRatio] = kernel.withScratch(16, (pointer) => {
      kernel.raw.multigrid_info(this.multigrid, pointer);
      return kernel.f64(pointer, 2).slice();
    });
  }
  /** Solves from zero. A solution that did not converge is returned as such. */
  solve(rhs, { tolerance = 1e-10, maxIterations = 500, onProgress } = {}) {
    if (!this.multigrid)
      throw new Error("The multigrid solver was disposed.");
    requireLength(rhs, this.unknowns, "loads");
    if (!(tolerance > 0 && tolerance < 1))
      throw new KernelInputError("malformed", `${tolerance} is not a tolerance between 0 and 1.`);
    const { kernel, unknowns } = this;
    return kernel.withScratch(unknowns * 16 + 32, (pointer) => {
      const x = pointer + unknowns * 8;
      const out = x + unknowns * 8;
      kernel.f64(pointer, unknowns).set(rhs);
      const status = kernel.run(() => kernel.raw.multigrid_solve(this.multigrid, pointer, x, tolerance, maxIterations, out), onProgress);
      if (status !== 0)
        this.fail(status);
      const [relativeResidual, backwardError, iterations, converged] = kernel.f64(out, 4);
      return { solution: kernel.f64(x, unknowns).slice(), iterations, relativeResidual, backwardError, converged: converged !== 0 };
    });
  }
  dispose() {
    if (this.multigrid && this.kernel.usable)
      this.kernel.raw.multigrid_free(this.multigrid);
    this.multigrid = 0;
  }
  fail(status) {
    if (status === STATUS_OUT_OF_MEMORY)
      throw new KernelMemoryError(2 * this.matrixBytes);
    if (status === STATUS_STOPPED)
      throw new KernelStoppedError();
    if (status === STATUS_NOT_FINITE)
      throw new KernelInputError("not-finite", "The matrix holds a value that is not a finite number.");
    if (status === STATUS_MALFORMED)
      throw new KernelInputError("malformed", "The nodes do not fit the matrix, or a mid-edge node has no corners.");
    throw new MultigridUnsuitableError();
  }
};
function requireLength(values, length2, what) {
  if (values.length !== length2)
    throw new KernelInputError("malformed", `Expected ${length2} ${what}, received ${values.length}.`);
}
function denseBlocks(blockOf, unknowns) {
  const blocks = new Uint32Array(unknowns);
  if (!blockOf) {
    for (let index = 0; index < unknowns; index += 1)
      blocks[index] = index;
    return { blocks, count: unknowns };
  }
  const renumbered = /* @__PURE__ */ new Map();
  let previousId = -1;
  let previousBlock = -1;
  for (let index = 0; index < unknowns; index += 1) {
    const id = blockOf[index];
    if (id !== previousId) {
      let block = renumbered.get(id);
      if (block === void 0) {
        block = renumbered.size;
        renumbered.set(id, block);
      }
      previousId = id;
      previousBlock = block;
    }
    blocks[index] = previousBlock;
  }
  return { blocks, count: renumbered.size };
}
var singleThreadedModule;
function setKernelModule(module) {
  singleThreadedModule = module;
}
function createKernelSync() {
  if (!singleThreadedModule && !base64)
    throw new Error("The numerical kernel is not loaded. Await loadKernel() or call setKernelModule() first.");
  singleThreadedModule ??= new WebAssembly.Module(decodeBase64(base64));
  const host = {};
  return new Kernel(new WebAssembly.Instance(singleThreadedModule, { env: hostImports(host) }), host);
}
function decodeBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// packages/solver-cpu/dist/sparse-policy.js
var SPARSE_ALGEBRA_POLICY = Object.freeze({
  /** Relative CG stopping criterion, measured against the true RHS norm. */
  defaultRelativeResidualTolerance: 1e-10,
  /** Machine-precision multiplier for the p^T A p curvature check. */
  curvatureEpsilonMultiplier: 16,
  /** Machine-precision multiplier for deciding whether a scaled diagonal is usable. */
  diagonalEpsilonMultiplier: 64,
  /** SSOR relaxation is restricted to the mathematically open interval (0, 2). */
  relaxationEndpointEpsilonMultiplier: 1,
  /**
   * CG's recursively updated residual drifts from the true residual b - Ax in
   * long ill-conditioned runs. When the recursive residual meets tolerance but
   * the recomputed true residual does not, CG restarts from the current x with
   * the true residual at most this many times before reporting partial
   * convergence.
   */
  trueResidualRestartCycles: 2,
  /**
   * A restart cycle may use at most this fraction of the first cycle's
   * iterations (and never more than the remaining maxIterations budget), so
   * drift recovery adds at most half the first cycle's iterations to a long
   * slender solve.
   */
  trueResidualRestartIterationFraction: 0.25,
  /**
   * Dimensionless: a restart cycle must shrink the true residual to at most
   * this fraction of its previous value, otherwise the floating-point floor
   * has been reached and further restarts are skipped.
   */
  trueResidualRestartMinimumReduction: 0.5
});
function retainSparseAssemblyValue(value) {
  return value !== 0;
}
function sparseDiagonalTolerance(diagonal) {
  let scale4 = 0;
  for (let index = 0; index < diagonal.length; index += 1) {
    const magnitude = Math.abs(diagonal[index] ?? 0);
    if (magnitude > scale4)
      scale4 = magnitude;
  }
  return SPARSE_ALGEBRA_POLICY.diagonalEpsilonMultiplier * Number.EPSILON * scale4;
}
function sparseCurvatureTolerance(searchNorm, productNorm) {
  return SPARSE_ALGEBRA_POLICY.curvatureEpsilonMultiplier * Number.EPSILON * searchNorm * productNorm;
}
function usableSparseDiagonal(value, tolerance) {
  return Number.isFinite(value) && Math.abs(value) > tolerance;
}
function validSparseSsorOmega(value) {
  const endpoint = SPARSE_ALGEBRA_POLICY.relaxationEndpointEpsilonMultiplier * Number.EPSILON;
  return value !== void 0 && Number.isFinite(value) && value > endpoint && value < 2 - endpoint ? value : 1;
}
function sparseRoundingGamma(termCount) {
  const product = Math.max(1, Math.ceil(termCount)) * (Number.EPSILON / 2);
  return product < 1 ? product / (1 - product) : Number.POSITIVE_INFINITY;
}

// packages/solver-cpu/dist/sparse.js
var INITIAL_TRIPLET_CAPACITY = 256;
function createSparseMatrixBuilder(rowCount, colCount = rowCount, initialCapacity = INITIAL_TRIPLET_CAPACITY) {
  const capacity = Number.isFinite(initialCapacity) ? Math.max(Math.floor(initialCapacity), INITIAL_TRIPLET_CAPACITY) : INITIAL_TRIPLET_CAPACITY;
  return {
    rowCount,
    colCount,
    entryCount: 0,
    rowIndices: new Int32Array(capacity),
    colIndices: new Int32Array(capacity),
    entryValues: new Float64Array(capacity)
  };
}
function addSparseEntry(builder, row, col, value) {
  if (!retainSparseAssemblyValue(value))
    return;
  if (builder.entryCount === builder.rowIndices.length)
    growTripletBuffers(builder);
  const index = builder.entryCount;
  builder.rowIndices[index] = row;
  builder.colIndices[index] = col;
  builder.entryValues[index] = value;
  builder.entryCount = index + 1;
}
function growTripletBuffers(builder) {
  const capacity = Math.max(builder.rowIndices.length * 2, INITIAL_TRIPLET_CAPACITY);
  const rowIndices = new Int32Array(capacity);
  rowIndices.set(builder.rowIndices);
  const colIndices = new Int32Array(capacity);
  colIndices.set(builder.colIndices);
  const entryValues = new Float64Array(capacity);
  entryValues.set(builder.entryValues);
  builder.rowIndices = rowIndices;
  builder.colIndices = colIndices;
  builder.entryValues = entryValues;
}
function toCsrMatrix(builder) {
  const { rowCount, colCount, entryCount } = builder;
  const rowStart = new Int32Array(rowCount + 1);
  for (let i = 0; i < entryCount; i += 1)
    rowStart[builder.rowIndices[i] + 1] += 1;
  for (let row = 0; row < rowCount; row += 1)
    rowStart[row + 1] += rowStart[row];
  const cursor = rowStart.slice(0, rowCount);
  const bucketedCols = new Int32Array(entryCount);
  const bucketedValues = new Float64Array(entryCount);
  for (let i = 0; i < entryCount; i += 1) {
    const slot = cursor[builder.rowIndices[i]];
    cursor[builder.rowIndices[i]] = slot + 1;
    bucketedCols[slot] = builder.colIndices[i];
    bucketedValues[slot] = builder.entryValues[i];
  }
  const rowPtr = new Int32Array(rowCount + 1);
  let nonZeroCount = 0;
  let keyScratch = new Float64Array(0);
  let valueScratch = new Float64Array(0);
  for (let row = 0; row < rowCount; row += 1) {
    rowPtr[row] = nonZeroCount;
    const start = rowStart[row];
    const length2 = rowStart[row + 1] - start;
    if (length2 === 0)
      continue;
    if (keyScratch.length < length2) {
      keyScratch = new Float64Array(length2);
      valueScratch = new Float64Array(length2);
    }
    for (let local = 0; local < length2; local += 1) {
      keyScratch[local] = bucketedCols[start + local] * length2 + local;
      valueScratch[local] = bucketedValues[start + local];
    }
    const keys = keyScratch.subarray(0, length2);
    keys.sort();
    let currentCol = -1;
    let sum = 0;
    let hasEntry = false;
    for (let k = 0; k < length2; k += 1) {
      const key = keys[k];
      const local = key % length2;
      const col = (key - local) / length2;
      const value = valueScratch[local];
      if (hasEntry && col === currentCol) {
        sum += value;
      } else {
        if (hasEntry && retainSparseAssemblyValue(sum)) {
          bucketedCols[nonZeroCount] = currentCol;
          bucketedValues[nonZeroCount] = sum;
          nonZeroCount += 1;
        }
        currentCol = col;
        sum = value;
        hasEntry = true;
      }
    }
    if (hasEntry && retainSparseAssemblyValue(sum)) {
      bucketedCols[nonZeroCount] = currentCol;
      bucketedValues[nonZeroCount] = sum;
      nonZeroCount += 1;
    }
  }
  rowPtr[rowCount] = nonZeroCount;
  return {
    rowCount,
    colCount,
    rowPtr,
    colInd: bucketedCols.slice(0, nonZeroCount),
    values: bucketedValues.slice(0, nonZeroCount)
  };
}
function csrMatVec(matrix, vector2) {
  const result = new Float64Array(matrix.rowCount);
  csrMatVecInto(matrix, vector2, result);
  return result;
}
function csrMatVecInto(matrix, vector2, result) {
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let sum = 0;
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      sum += matrix.values[entry] * vector2[matrix.colInd[entry]];
    }
    result[row] = sum;
  }
}
function csrDiagonal(matrix) {
  const diagonal = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      if (matrix.colInd[entry] === row) {
        diagonal[row] = matrix.values[entry];
        break;
      }
    }
  }
  return diagonal;
}
function conjugateGradient(matrix, rhs, options = {}) {
  return solveConjugateGradient(matrix, rhs, {
    tolerance: options.tolerance,
    maxIterations: options.maxIterations,
    preconditioner: options.preconditioner ?? (options.jacobi === false ? "none" : "jacobi"),
    ssorOmega: options.ssorOmega,
    initialGuess: options.initialGuess,
    hooks: options.hooks
  });
}
function solveConjugateGradient(matrix, rhs, options = {}) {
  if (!allFinite(matrix.values))
    return { ok: false, error: NON_FINITE_ERROR, iterations: 0, residualNorm: NaN, relativeResidual: NaN };
  const tolerance = options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance;
  const maxIterations = options.maxIterations ?? Math.max(100, matrix.rowCount * 20);
  const onProgress = options.hooks?.onProgress;
  const shouldCancel = options.hooks?.shouldCancel;
  const emitProgress = (iteration, relativeResidual2) => {
    onProgress?.({ phase: "solve", completed: iteration, total: maxIterations, iteration, relativeResidual: relativeResidual2 });
  };
  const hasGuess = options.initialGuess !== void 0 && options.initialGuess.length === rhs.length;
  const x = hasGuess ? Float64Array.from(options.initialGuess) : new Float64Array(rhs.length);
  const r = Float64Array.from(rhs);
  const ax = hasGuess ? csrMatVec(matrix, x) : void 0;
  if (ax) {
    for (let i = 0; i < r.length; i += 1)
      r[i] -= ax[i];
  }
  const z = new Float64Array(rhs.length);
  const p = new Float64Array(rhs.length);
  const preconditioner = options.preconditioner ?? "jacobi";
  const diagonal = preconditioner === "none" ? void 0 : csrDiagonal(matrix);
  const diagonalTolerance = diagonal ? sparseDiagonalTolerance(diagonal) : 0;
  const ssorOmega = validSparseSsorOmega(options.ssorOmega);
  const ssorForward = preconditioner === "ssor" ? new Float64Array(rhs.length) : void 0;
  applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
  p.set(z);
  let rzOld = dot2(r, z);
  const rhsNorm = norm(rhs);
  const initialResidualNorm = norm(r);
  if (![rhsNorm, initialResidualNorm, rzOld].every(Number.isFinite)) {
    return { ok: false, error: NON_FINITE_ERROR, iterations: 0, residualNorm: initialResidualNorm, relativeResidual: NaN };
  }
  const residualReference = rhsNorm > 0 ? rhsNorm : initialResidualNorm;
  const relativeResidualFor = (residualNorm2) => residualReference > 0 ? residualNorm2 / residualReference : 0;
  const initialRelativeResidual = relativeResidualFor(initialResidualNorm);
  if (initialRelativeResidual <= tolerance) {
    emitProgress(0, initialRelativeResidual);
    return {
      ok: true,
      solution: x,
      iterations: 0,
      residualNorm: initialResidualNorm,
      relativeResidual: initialRelativeResidual,
      trueRelativeResidual: initialRelativeResidual,
      recursiveRelativeResidual: initialRelativeResidual,
      converged: true,
      tolerance,
      restartCycles: 0
    };
  }
  const ap = ax ?? new Float64Array(matrix.rowCount);
  let restartCycles = 0;
  let cycleStart = 0;
  let cycleLimit = maxIterations;
  let firstCycleIterations = 0;
  let best;
  const recomputeTrueResidual = () => {
    csrMatVecInto(matrix, x, ap);
    for (let i = 0; i < r.length; i += 1)
      r[i] = rhs[i] - ap[i];
    return norm(r);
  };
  const verifiedResult = (iterations, solution, trueResidualNorm, recursiveRelativeResidual) => {
    const trueRelativeResidual = relativeResidualFor(trueResidualNorm);
    emitProgress(iterations, trueRelativeResidual);
    return {
      ok: true,
      solution,
      iterations,
      residualNorm: trueResidualNorm,
      relativeResidual: trueRelativeResidual,
      trueRelativeResidual,
      recursiveRelativeResidual,
      converged: trueRelativeResidual <= tolerance,
      tolerance,
      restartCycles
    };
  };
  const partialResult = (iterations, trueResidualNorm, recursiveRelativeResidual) => best && best.residualNorm < trueResidualNorm ? verifiedResult(iterations, best.solution, best.residualNorm, best.recursiveRelativeResidual) : verifiedResult(iterations, x, trueResidualNorm, recursiveRelativeResidual);
  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    if (shouldCancel?.()) {
      const residualNorm3 = norm(r);
      const relativeResidual3 = relativeResidualFor(residualNorm3);
      emitProgress(iteration - 1, relativeResidual3);
      return {
        ok: false,
        error: {
          code: "cancelled",
          message: "Solve cancelled."
        },
        iterations: iteration - 1,
        residualNorm: residualNorm3,
        relativeResidual: relativeResidual3
      };
    }
    csrMatVecInto(matrix, p, ap);
    const denominator = dot2(p, ap);
    const denominatorTolerance = sparseCurvatureTolerance(norm(p), norm(ap));
    if (!Number.isFinite(denominator) || denominator <= denominatorTolerance) {
      const residualNorm3 = norm(r);
      const relativeResidual3 = relativeResidualFor(residualNorm3);
      emitProgress(iteration, relativeResidual3);
      return {
        ok: false,
        error: {
          code: "singular-system",
          message: "The equations have no single answer, because something is free to move."
        },
        iterations: iteration,
        residualNorm: residualNorm3,
        relativeResidual: relativeResidual3
      };
    }
    const alpha = rzOld / denominator;
    for (let i = 0; i < x.length; i += 1) {
      x[i] += alpha * p[i];
      r[i] -= alpha * ap[i];
    }
    const residualNorm2 = norm(r);
    const relativeResidual2 = relativeResidualFor(residualNorm2);
    if (relativeResidual2 <= tolerance) {
      const trueResidualNorm = recomputeTrueResidual();
      const trueRelativeResidual = relativeResidualFor(trueResidualNorm);
      if (trueRelativeResidual <= tolerance)
        return verifiedResult(iteration, x, trueResidualNorm, relativeResidual2);
      if (restartCycles === 0)
        firstCycleIterations = iteration;
      const remaining = maxIterations - iteration;
      const stagnated = best !== void 0 && trueResidualNorm > best.residualNorm * SPARSE_ALGEBRA_POLICY.trueResidualRestartMinimumReduction;
      if (restartCycles >= SPARSE_ALGEBRA_POLICY.trueResidualRestartCycles || remaining <= 0 || stagnated) {
        return partialResult(iteration, trueResidualNorm, relativeResidual2);
      }
      if (!best || trueResidualNorm < best.residualNorm) {
        best = { solution: Float64Array.from(x), residualNorm: trueResidualNorm, recursiveRelativeResidual: relativeResidual2 };
      }
      restartCycles += 1;
      cycleStart = iteration;
      cycleLimit = Math.min(remaining, Math.max(1, Math.ceil(SPARSE_ALGEBRA_POLICY.trueResidualRestartIterationFraction * firstCycleIterations)));
      emitProgress(iteration, trueRelativeResidual);
      applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
      p.set(z);
      rzOld = dot2(r, z);
      continue;
    }
    if (restartCycles > 0 && iteration - cycleStart >= cycleLimit) {
      return partialResult(iteration, recomputeTrueResidual(), relativeResidual2);
    }
    if (iteration % 25 === 0) {
      emitProgress(iteration, relativeResidual2);
    }
    applyPreconditioner(matrix, r, z, diagonal, diagonalTolerance, preconditioner, ssorOmega, ssorForward);
    const rzNew = dot2(r, z);
    const beta = rzNew / rzOld;
    for (let i = 0; i < p.length; i += 1) {
      p[i] = z[i] + beta * p[i];
    }
    rzOld = rzNew;
  }
  const residualNorm = norm(r);
  const relativeResidual = relativeResidualFor(residualNorm);
  emitProgress(maxIterations, relativeResidual);
  return {
    ok: false,
    error: {
      code: "cg-not-converged",
      message: "The equations could not be solved closely enough. Look for places that are hardly held, or use a coarser mesh."
    },
    iterations: maxIterations,
    residualNorm,
    relativeResidual
  };
}
function conjugateGradientConvergenceDiagnostics(solves) {
  let trueRelativeResidual = 0;
  let recursiveRelativeResidual = 0;
  let trueResidualRestarts = 0;
  let unconverged = 0;
  let worst;
  for (const solve of solves) {
    trueResidualRestarts += solve.restartCycles;
    recursiveRelativeResidual = Math.max(recursiveRelativeResidual, solve.recursiveRelativeResidual);
    trueRelativeResidual = Math.max(trueRelativeResidual, solve.trueRelativeResidual);
    if (!solve.converged) {
      unconverged += 1;
      if (!worst || solve.trueRelativeResidual > worst.trueRelativeResidual)
        worst = solve;
    }
  }
  const diagnostics = {
    converged: unconverged === 0,
    trueRelativeResidual,
    recursiveRelativeResidual,
    trueResidualRestarts
  };
  if (worst) {
    const where = solves.length > 1 ? ` in ${unconverged} of ${solves.length} solves` : "";
    diagnostics.partialConvergenceWarning = `The equations are solved only partly: an error of ${formatResidual(worst.trueRelativeResidual)} of the load is left${where}, where at most ${formatResidual(worst.tolerance)} was asked for. The results can be used, but are less accurate.`;
  }
  return diagnostics;
}
function formatResidual(value) {
  return Number.isFinite(value) ? value.toExponential(2) : String(value);
}
function reduceCsrSystem(matrix, rhs, free, constraints) {
  const reducedIndex = new Int32Array(matrix.colCount).fill(-1);
  free.forEach((dof, index) => {
    reducedIndex[dof] = index;
  });
  const rowPtr = new Int32Array(free.length + 1);
  for (let row = 0; row < free.length; row += 1) {
    let count2 = 0;
    for (let entry = matrix.rowPtr[free[row]]; entry < matrix.rowPtr[free[row] + 1]; entry += 1) {
      if (reducedIndex[matrix.colInd[entry]] >= 0 && retainSparseAssemblyValue(matrix.values[entry]))
        count2 += 1;
    }
    rowPtr[row + 1] = rowPtr[row] + count2;
  }
  const colInd = new Int32Array(rowPtr[free.length]);
  const values = new Float64Array(rowPtr[free.length]);
  let next = 0;
  for (const fullRow of free) {
    for (let entry = matrix.rowPtr[fullRow]; entry < matrix.rowPtr[fullRow + 1]; entry += 1) {
      const column = reducedIndex[matrix.colInd[entry]];
      if (column < 0 || !retainSparseAssemblyValue(matrix.values[entry]))
        continue;
      colInd[next] = column;
      values[next] = matrix.values[entry];
      next += 1;
    }
  }
  return {
    matrix: { rowCount: free.length, colCount: free.length, rowPtr, colInd, values },
    rhs: reduceCsrRhs(matrix, rhs, free, constraints)
  };
}
function reduceCsrRhs(matrix, rhs, free, constraints) {
  const reducedRhs = Float64Array.from(free, (dof) => rhs[dof]);
  const prescribed = new Float64Array(matrix.colCount);
  let homogeneous = true;
  for (const [dof, value] of constraints) {
    prescribed[dof] = value;
    if (value !== 0)
      homogeneous = false;
  }
  if (homogeneous)
    return reducedRhs;
  for (let reducedRow = 0; reducedRow < free.length; reducedRow += 1) {
    const fullRow = free[reducedRow];
    for (let entry = matrix.rowPtr[fullRow]; entry < matrix.rowPtr[fullRow + 1]; entry += 1) {
      reducedRhs[reducedRow] -= matrix.values[entry] * prescribed[matrix.colInd[entry]];
    }
  }
  return reducedRhs;
}
function applyPreconditioner(matrix, source, target, diagonal, diagonalTolerance, preconditioner, omega, ssorForward) {
  if (preconditioner === "ssor" && diagonal) {
    applySsorPreconditionerInto(matrix, source, target, diagonal, omega, diagonalTolerance, ssorForward);
    return;
  }
  for (let i = 0; i < source.length; i += 1) {
    const d = diagonal?.[i];
    target[i] = d !== void 0 && usableSparseDiagonal(d, diagonalTolerance) ? source[i] / d : source[i];
  }
}
function applySsorPreconditionerInto(matrix, source, target, diagonal, omega, diagonalTolerance, forward = new Float64Array(source.length)) {
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let value = source[row];
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const col = matrix.colInd[entry];
      if (col < row)
        value -= omega * matrix.values[entry] * forward[col];
    }
    const d = diagonal[row];
    forward[row] = usableSparseDiagonal(d, diagonalTolerance) ? value / d : value;
  }
  const factor = omega * (2 - omega);
  for (let row = matrix.rowCount - 1; row >= 0; row -= 1) {
    let value = diagonal[row] * forward[row];
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const col = matrix.colInd[entry];
      if (col > row)
        value -= omega * matrix.values[entry] * target[col];
    }
    const d = diagonal[row];
    target[row] = usableSparseDiagonal(d, diagonalTolerance) ? value / d : value;
  }
  if (factor !== 1) {
    for (let row = 0; row < matrix.rowCount; row += 1)
      target[row] *= factor;
  }
}
var NON_FINITE_ERROR = {
  code: "non-finite-values",
  message: "A value in this run is not a finite number, so there is nothing to solve. Check the loads, supports and materials for missing or extremely large values."
};
function allFinite(values) {
  for (let index = 0; index < values.length; index += 1)
    if (!Number.isFinite(values[index]))
      return false;
  return true;
}
var CANCELLED = 1e-12;
function withMirrorEntries(matrix) {
  const { rowCount, rowPtr, colInd, values } = matrix;
  const diagonal = csrDiagonal(matrix);
  const added = /* @__PURE__ */ new Map();
  const next = rowPtr.slice(0, rowCount);
  let count2 = 0;
  for (let row = 0; row < rowCount; row += 1) {
    for (let entry = rowPtr[row]; entry < rowPtr[row + 1]; entry += 1) {
      const column = colInd[entry];
      while (next[column] < rowPtr[column + 1] && colInd[next[column]] < row)
        next[column] += 1;
      if (next[column] < rowPtr[column + 1] && colInd[next[column]] === row)
        continue;
      if (Math.abs(values[entry]) > CANCELLED * Math.max(Math.abs(diagonal[row]), Math.abs(diagonal[column])))
        continue;
      const columns = added.get(column);
      if (columns)
        columns.push(row);
      else
        added.set(column, [row]);
      count2 += 1;
    }
  }
  if (count2 === 0)
    return matrix;
  const whole = { ...matrix, rowPtr: new Int32Array(rowCount + 1), colInd: new Int32Array(colInd.length + count2), values: new Float64Array(values.length + count2) };
  let used = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const extra = added.get(row) ?? [];
    let taken = 0;
    for (let entry = rowPtr[row]; entry <= rowPtr[row + 1]; entry += 1) {
      const column = entry < rowPtr[row + 1] ? colInd[entry] : rowCount;
      while (taken < extra.length && extra[taken] < column)
        whole.colInd[used++] = extra[taken++];
      if (column === rowCount)
        break;
      whole.colInd[used] = column;
      whole.values[used++] = values[entry];
    }
    whole.rowPtr[row + 1] = used;
  }
  return whole;
}
function estimateCsrMemoryBytes(matrix) {
  return matrix.rowPtr.byteLength + matrix.colInd.byteLength + matrix.values.byteLength;
}
function dot2(a, b) {
  let result = 0;
  for (let i = 0; i < a.length; i += 1)
    result += a[i] * b[i];
  return result;
}
function norm(values) {
  const plain2 = Math.sqrt(dot2(values, values));
  if (plain2 < Infinity)
    return plain2;
  const largest3 = values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  return largest3 < Infinity ? largest3 * Math.sqrt(values.reduce((sum, value) => sum + (value / largest3) ** 2, 0)) : plain2;
}

// packages/solver-cpu/dist/memory.js
function memoryShortage(kernel, plan, matrix, modeCount = 0) {
  const requiredBytes = directSolveBytes(plan.factorBytes, matrix.rowCount, matrix.values.length) + eigensolverBytes(matrix.rowCount, modeCount);
  return requiredBytes > kernel.maxMemoryBytes ? { requiredBytes, availableBytes: kernel.maxMemoryBytes } : void 0;
}
function multigridShortage(kernel, matrix) {
  const requiredBytes = multigridBytes(matrix.rowCount, matrix.values.length);
  return requiredBytes > kernel.maxMemoryBytes ? { requiredBytes, availableBytes: kernel.maxMemoryBytes } : void 0;
}
function eigensolverBytes(unknowns, modeCount) {
  return modeCount > 0 ? 8 * unknowns * (30 + 9 * modeCount) : 0;
}
function shortageError({ requiredBytes, availableBytes }) {
  return {
    code: "factor-exceeds-memory",
    message: `This run needs about ${gigabytes(requiredBytes)} of memory, and this browser can use ${gigabytes(availableBytes)} for it. Use ${SMALLER_MESH}.`
  };
}
function outOfMemoryError(error) {
  if (!(error instanceof KernelMemoryError || error instanceof KernelTrapError || isAllocationFailure(error)))
    return void 0;
  return {
    code: "out-of-memory",
    message: `The browser ran out of memory during the solve. Close other tabs and try again. If that does not help, use ${SMALLER_MESH}.`
  };
}
function isMemoryShortage({ code }) {
  return code === "factor-exceeds-memory" || code === "out-of-memory";
}
function faultError(error) {
  if (error instanceof KernelInputError && error.problem === "not-finite")
    return NON_FINITE_ERROR;
  const fault2 = error instanceof KernelInputError ? new KernelFaultError(error.message) : error;
  return fault2 instanceof KernelFaultError ? { code: "kernel-fault", message: fault2.message } : void 0;
}
function interruptionError(error) {
  return error instanceof KernelStoppedError ? { code: "cancelled", message: "Solve cancelled." } : faultError(error) ?? outOfMemoryError(error);
}
function isAllocationFailure(error) {
  return error instanceof Error && /^(Range|Internal|DataClone)Error$/.test(error.name) && /allocation|out of memory|maximum (memory )?size exceeded|array (buffer )?length(?!: -)/i.test(error.message);
}
function gigabytes(bytes) {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

// packages/solver-cpu/dist/material.js
function computeLinearElasticDMatrix(material) {
  const { youngModulus, poissonRatio } = material;
  const lambda = youngModulus * poissonRatio / ((1 + poissonRatio) * (1 - 2 * poissonRatio));
  const mu = youngModulus / (2 * (1 + poissonRatio));
  const d = new Float64Array(36);
  d[0] = lambda + 2 * mu;
  d[1] = lambda;
  d[2] = lambda;
  d[6] = lambda;
  d[7] = lambda + 2 * mu;
  d[8] = lambda;
  d[12] = lambda;
  d[13] = lambda;
  d[14] = lambda + 2 * mu;
  d[21] = mu;
  d[28] = mu;
  d[35] = mu;
  return d;
}

// packages/solver-cpu/dist/element.js
function computeTet4BMatrix(gradients) {
  const b = new Float64Array(72);
  for (let node = 0; node < 4; node += 1) {
    const gx = gradients[node * 3];
    const gy = gradients[node * 3 + 1];
    const gz = gradients[node * 3 + 2];
    const col = node * 3;
    b[col] = gx;
    b[12 + col + 1] = gy;
    b[24 + col + 2] = gz;
    b[36 + col] = gy;
    b[36 + col + 1] = gx;
    b[48 + col + 1] = gz;
    b[48 + col + 2] = gy;
    b[60 + col] = gz;
    b[60 + col + 2] = gx;
  }
  return b;
}
function computeTet4ElementStiffness(geometry, dMatrix) {
  if (!geometry.ok) {
    return geometry;
  }
  const b = computeTet4BMatrix(geometry.gradients);
  const db = new Float64Array(72);
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      let value = 0;
      for (let k = 0; k < 6; k += 1) {
        value += dMatrix[row * 6 + k] * b[k * 12 + col];
      }
      db[row * 12 + col] = value;
    }
  }
  const stiffness2 = new Float64Array(144);
  for (let row = 0; row < 12; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      let value = 0;
      for (let k = 0; k < 6; k += 1) {
        value += b[k * 12 + row] * db[k * 12 + col];
      }
      stiffness2[row * 12 + col] = value * geometry.volume;
    }
  }
  return {
    ok: true,
    stiffness: stiffness2
  };
}
function recoverTet4Strain(gradients, elementDisplacement) {
  const b = computeTet4BMatrix(gradients);
  const strain = new Float64Array(6);
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      strain[row] += b[row * 12 + col] * elementDisplacement[col];
    }
  }
  return strain;
}
function recoverStress(dMatrix, strain) {
  const stress = new Float64Array(6);
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      stress[row] += dMatrix[row * 6 + col] * strain[col];
    }
  }
  return stress;
}
function computeVonMisesStress(stress) {
  const sxx = stress[0];
  const syy = stress[1];
  const szz = stress[2];
  const sxy = stress[3];
  const syz = stress[4];
  const sxz = stress[5];
  return Math.sqrt(0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) + 3 * (sxy ** 2 + syz ** 2 + sxz ** 2));
}
function computePrincipalStressMeasures(stress) {
  const xx = stress[0] ?? 0;
  const yy = stress[1] ?? 0;
  const zz = stress[2] ?? 0;
  const xy = stress[3] ?? 0;
  const yz = stress[4] ?? 0;
  const xz = stress[5] ?? 0;
  const tensorScale = Math.max(Math.abs(xx), Math.abs(yy), Math.abs(zz), Math.abs(xy), Math.abs(yz), Math.abs(xz), 1);
  const matrix = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
  const tolerance = 64 * Number.EPSILON * tensorScale;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    let p = 0;
    let q = 1;
    let largest3 = Math.abs(matrix[1] ?? 0);
    if (Math.abs(matrix[2] ?? 0) > largest3) {
      p = 0;
      q = 2;
      largest3 = Math.abs(matrix[2] ?? 0);
    }
    if (Math.abs(matrix[5] ?? 0) > largest3) {
      p = 1;
      q = 2;
      largest3 = Math.abs(matrix[5] ?? 0);
    }
    if (largest3 <= tolerance)
      break;
    const pp = p * 3 + p;
    const qq = q * 3 + q;
    const pq = p * 3 + q;
    const app = matrix[pp] ?? 0;
    const aqq = matrix[qq] ?? 0;
    const apq = matrix[pq] ?? 0;
    const tau = (aqq - app) / (2 * apq);
    const tangent = tau === 0 ? 1 : Math.sign(tau) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + tangent * tangent);
    const sine = tangent * cosine;
    matrix[pp] = app - tangent * apq;
    matrix[qq] = aqq + tangent * apq;
    matrix[pq] = 0;
    matrix[q * 3 + p] = 0;
    for (let r = 0; r < 3; r += 1) {
      if (r === p || r === q)
        continue;
      const rp = r * 3 + p;
      const rq = r * 3 + q;
      const arp = matrix[rp] ?? 0;
      const arq = matrix[rq] ?? 0;
      const nextRp = cosine * arp - sine * arq;
      const nextRq = sine * arp + cosine * arq;
      matrix[rp] = nextRp;
      matrix[p * 3 + r] = nextRp;
      matrix[rq] = nextRq;
      matrix[q * 3 + r] = nextRq;
    }
  }
  const eigenvalues = [matrix[0] ?? 0, matrix[4] ?? 0, matrix[8] ?? 0].sort((left, right) => right - left);
  const principalMax = eigenvalues[0] ?? 0;
  const principalMin = eigenvalues[2] ?? 0;
  return {
    principalMax,
    principalMin,
    maxShear: Math.max(0, (principalMax - principalMin) / 2)
  };
}
function collectElementCoordinates(coordinates, connectivity, elementOffset, nodeCount) {
  const elementCoordinates = new Float64Array(nodeCount * 3);
  for (let localNode = 0; localNode < nodeCount; localNode += 1) {
    const node = connectivity[elementOffset + localNode];
    elementCoordinates[localNode * 3] = coordinates[node * 3];
    elementCoordinates[localNode * 3 + 1] = coordinates[node * 3 + 1];
    elementCoordinates[localNode * 3 + 2] = coordinates[node * 3 + 2];
  }
  return elementCoordinates;
}
function collectTetCoordinates(coordinates, connectivity, elementOffset) {
  const tetCoordinates = new Float64Array(12);
  for (let localNode = 0; localNode < 4; localNode += 1) {
    const node = connectivity[elementOffset + localNode];
    tetCoordinates[localNode * 3] = coordinates[node * 3];
    tetCoordinates[localNode * 3 + 1] = coordinates[node * 3 + 1];
    tetCoordinates[localNode * 3 + 2] = coordinates[node * 3 + 2];
  }
  return tetCoordinates;
}

// packages/solver-cpu/dist/element-tet10.js
var TET10_NODE_COUNT = 10;
var TET10_DOFS = TET10_NODE_COUNT * 3;
var TET10_EDGE_VERTICES2 = [
  [0, 1],
  [1, 2],
  [0, 2],
  [0, 3],
  [1, 3],
  [2, 3]
];
var GAUSS_A = 0.5854101966249685;
var GAUSS_B = 0.13819660112501053;
var TET10_GAUSS_POINTS2 = [
  [GAUSS_A, GAUSS_B, GAUSS_B, GAUSS_B],
  [GAUSS_B, GAUSS_A, GAUSS_B, GAUSS_B],
  [GAUSS_B, GAUSS_B, GAUSS_A, GAUSS_B],
  [GAUSS_B, GAUSS_B, GAUSS_B, GAUSS_A]
];
var TET10_GAUSS_WEIGHT = 1 / 24;
var CENTROID = [0.25, 0.25, 0.25, 0.25];
var TET10_NODE_BARYCENTRIC = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
  [0.5, 0.5, 0, 0],
  [0, 0.5, 0.5, 0],
  [0.5, 0, 0.5, 0],
  [0.5, 0, 0, 0.5],
  [0, 0.5, 0, 0.5],
  [0, 0, 0.5, 0.5]
];
var TET10_NODE_FROM_GAUSS = TET10_NODE_BARYCENTRIC.map((barycentric) => barycentric.map((coordinate2) => (coordinate2 - GAUSS_B) / (GAUSS_A - GAUSS_B)));
var TET10_NODE_FROM_NEAREST_GAUSS = TET10_NODE_BARYCENTRIC;
var BARYCENTRIC_GRADIENTS2 = [
  [-1, -1, -1],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1]
];
function shapeDerivativesRef(barycentric) {
  const derivatives = new Float64Array(TET10_NODE_COUNT * 3);
  for (let vertex = 0; vertex < 4; vertex += 1) {
    const scale4 = 4 * barycentric[vertex] - 1;
    const gradient = BARYCENTRIC_GRADIENTS2[vertex];
    derivatives[vertex * 3] = scale4 * gradient[0];
    derivatives[vertex * 3 + 1] = scale4 * gradient[1];
    derivatives[vertex * 3 + 2] = scale4 * gradient[2];
  }
  for (let edge = 0; edge < TET10_EDGE_VERTICES2.length; edge += 1) {
    const [m, n] = TET10_EDGE_VERTICES2[edge];
    const gm = BARYCENTRIC_GRADIENTS2[m];
    const gn = BARYCENTRIC_GRADIENTS2[n];
    const node = 4 + edge;
    derivatives[node * 3] = 4 * (barycentric[m] * gn[0] + barycentric[n] * gm[0]);
    derivatives[node * 3 + 1] = 4 * (barycentric[m] * gn[1] + barycentric[n] * gm[1]);
    derivatives[node * 3 + 2] = 4 * (barycentric[m] * gn[2] + barycentric[n] * gm[2]);
  }
  return derivatives;
}
function computeTet10PhysicalGradients(coordinates, barycentric) {
  const reference = shapeDerivativesRef(barycentric);
  const j = new Float64Array(9);
  for (let node = 0; node < TET10_NODE_COUNT; node += 1) {
    const x = coordinates[node * 3];
    const y = coordinates[node * 3 + 1];
    const z = coordinates[node * 3 + 2];
    for (let c = 0; c < 3; c += 1) {
      const dN = reference[node * 3 + c];
      j[c] += x * dN;
      j[3 + c] += y * dN;
      j[6 + c] += z * dN;
    }
  }
  const detJ = det32(j);
  const tolerance = elementVolumeTolerance(coordinates);
  if (!(detJ > tolerance)) {
    return {
      ok: false,
      error: {
        code: detJ < 0 ? "inverted-element" : "degenerate-element",
        message: detJ < 0 ? "Tet10 element has negative Jacobian determinant." : "Tet10 element Jacobian is too close to singular."
      }
    };
  }
  const inverse = invert32(j, detJ);
  const gradients = new Float64Array(TET10_NODE_COUNT * 3);
  for (let node = 0; node < TET10_NODE_COUNT; node += 1) {
    const dx = reference[node * 3];
    const dy = reference[node * 3 + 1];
    const dz = reference[node * 3 + 2];
    gradients[node * 3] = inverse[0] * dx + inverse[3] * dy + inverse[6] * dz;
    gradients[node * 3 + 1] = inverse[1] * dx + inverse[4] * dy + inverse[7] * dz;
    gradients[node * 3 + 2] = inverse[2] * dx + inverse[5] * dy + inverse[8] * dz;
  }
  return { ok: true, gradients, detJ };
}
function computeTet10BMatrix(gradients) {
  const cols = TET10_DOFS;
  const b = new Float64Array(6 * cols);
  for (let node = 0; node < TET10_NODE_COUNT; node += 1) {
    const gx = gradients[node * 3];
    const gy = gradients[node * 3 + 1];
    const gz = gradients[node * 3 + 2];
    const col = node * 3;
    b[col] = gx;
    b[cols + col + 1] = gy;
    b[2 * cols + col + 2] = gz;
    b[3 * cols + col] = gy;
    b[3 * cols + col + 1] = gx;
    b[4 * cols + col + 1] = gz;
    b[4 * cols + col + 2] = gy;
    b[5 * cols + col] = gz;
    b[5 * cols + col + 2] = gx;
  }
  return b;
}
function computeTet10ElementStiffness(coordinates, dMatrix) {
  if (coordinates.length !== TET10_DOFS) {
    return {
      ok: false,
      error: {
        code: "invalid-element-coordinates",
        message: "Tet10 stiffness requires 30 coordinate values."
      }
    };
  }
  const cols = TET10_DOFS;
  const stiffness2 = new Float64Array(cols * cols);
  let volume = 0;
  for (const point of TET10_GAUSS_POINTS2) {
    const local = computeTet10PhysicalGradients(coordinates, point);
    if (!local.ok)
      return local;
    const weight = TET10_GAUSS_WEIGHT * local.detJ;
    volume += weight;
    const b = computeTet10BMatrix(local.gradients);
    const db = new Float64Array(6 * cols);
    for (let row = 0; row < 6; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        let value = 0;
        for (let k = 0; k < 6; k += 1) {
          value += dMatrix[row * 6 + k] * b[k * cols + col];
        }
        db[row * cols + col] = value;
      }
    }
    for (let row = 0; row < cols; row += 1) {
      for (let col = row; col < cols; col += 1) {
        let value = 0;
        for (let k = 0; k < 6; k += 1) {
          value += b[k * cols + row] * db[k * cols + col];
        }
        stiffness2[row * cols + col] += value * weight;
      }
    }
  }
  for (let row = 1; row < cols; row += 1) {
    for (let col = 0; col < row; col += 1) {
      stiffness2[row * cols + col] = stiffness2[col * cols + row];
    }
  }
  if (!(volume > elementVolumeTolerance(coordinates))) {
    return {
      ok: false,
      error: {
        code: "degenerate-element",
        message: "Tet10 element volume is too close to zero."
      }
    };
  }
  return { ok: true, stiffness: stiffness2, volume };
}
function computeTet10Volume(coordinates) {
  let volume = 0;
  for (const point of TET10_GAUSS_POINTS2) {
    const local = computeTet10PhysicalGradients(coordinates, point);
    if (!local.ok)
      return local;
    volume += TET10_GAUSS_WEIGHT * local.detJ;
  }
  if (!(volume > elementVolumeTolerance(coordinates))) {
    return {
      ok: false,
      error: {
        code: "degenerate-element",
        message: "Tet10 element volume is too close to zero."
      }
    };
  }
  return { ok: true, volume };
}
function recoverTet10GaussStrains(coordinates, elementDisplacement) {
  const strains = [];
  const volumes = [];
  for (const point of TET10_GAUSS_POINTS2) {
    const local = computeTet10PhysicalGradients(coordinates, point);
    if (!local.ok)
      return local;
    strains.push(strainFromGradients(local.gradients, elementDisplacement));
    volumes.push(TET10_GAUSS_WEIGHT * local.detJ);
  }
  return { ok: true, strains, volumes };
}
function recoverTet10CentroidStrain(coordinates, elementDisplacement) {
  const local = computeTet10PhysicalGradients(coordinates, CENTROID);
  if (!local.ok)
    return local;
  return { ok: true, strain: strainFromGradients(local.gradients, elementDisplacement) };
}
function strainFromGradients(gradients, elementDisplacement) {
  const b = computeTet10BMatrix(gradients);
  const strain = new Float64Array(6);
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < TET10_DOFS; col += 1) {
      strain[row] += b[row * TET10_DOFS + col] * elementDisplacement[col];
    }
  }
  return strain;
}
function det32(m) {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}
function invert32(m, determinant) {
  return new Float64Array([
    (m[4] * m[8] - m[5] * m[7]) / determinant,
    (m[2] * m[7] - m[1] * m[8]) / determinant,
    (m[1] * m[5] - m[2] * m[4]) / determinant,
    (m[5] * m[6] - m[3] * m[8]) / determinant,
    (m[0] * m[8] - m[2] * m[6]) / determinant,
    (m[2] * m[3] - m[0] * m[5]) / determinant,
    (m[3] * m[7] - m[4] * m[6]) / determinant,
    (m[1] * m[6] - m[0] * m[7]) / determinant,
    (m[0] * m[4] - m[1] * m[3]) / determinant
  ]);
}

// packages/solver-cpu/dist/cycle.js
function cyclicPeak(p, q) {
  const pp = dot3(p, p);
  const qq = dot3(q, q);
  const pq = dot3(p, q);
  return { length: Math.sqrt(largestSquare(pp, qq, pq)), angle: Math.atan2(2 * pq, pp - qq) / 2 };
}
function atAngle(p, q, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return p.map((value, index) => value * cosine + q[index] * sine);
}
function cyclicVonMises(p, q) {
  return Math.sqrt(largestSquare(vonMisesProduct(p, p), vonMisesProduct(q, q), vonMisesProduct(p, q)));
}
function largestSquare(a, c, b) {
  return Math.max(0, (a + c) / 2 + Math.hypot((a - c) / 2, b));
}
function vonMisesProduct(p, q) {
  return p[0] * q[0] + p[1] * q[1] + p[2] * q[2] - 0.5 * (p[0] * q[1] + p[1] * q[0] + p[1] * q[2] + p[2] * q[1] + p[2] * q[0] + p[0] * q[2]) + 3 * (p[3] * q[3] + p[4] * q[4] + p[5] * q[5]);
}
function dot3(left, right) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1)
    sum += left[index] * right[index];
  return sum;
}

// packages/solver-cpu/dist/elastic-support.js
function activeElasticSupports(model, boundaryConditionNames) {
  if (!boundaryConditionNames?.length)
    return [];
  const active = new Set(boundaryConditionNames);
  return model.boundaryConditions.flatMap((condition) => condition.type === "elasticSupport" && active.has(condition.name) ? [condition] : []);
}
function elasticSupportTripletCount(model, boundaryConditionNames) {
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (!supports.length)
    return 0;
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set]));
  let count2 = 0;
  for (const support of supports) {
    for (const facetId of surfaceSets.get(support.surfaceSet)?.facets ?? []) {
      const nodes = facets.get(facetId)?.nodes.length ?? 0;
      count2 += (3 * nodes) ** 2;
    }
  }
  return count2;
}
function assembleElasticSupportStiffness(model, boundaryConditionNames) {
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (!supports.length)
    return { ok: true, assembly: {} };
  const dofs = model.counts.nodes * 3;
  const builder = createSparseMatrixBuilder(dofs, dofs, elasticSupportTripletCount(model, boundaryConditionNames));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set]));
  const coordinates = model.nodes.coordinates;
  let facetCount = 0;
  let totalArea = 0;
  for (const support of supports) {
    const kn = support.normalStiffness;
    const kt = support.tangentialStiffness;
    if (!(kn >= 0) || !(kt >= 0) || !Number.isFinite(kn) || !Number.isFinite(kt) || !(kn > 0 || kt > 0)) {
      return failure("invalid-elastic-support", `Elastic support ${support.name} needs finite, non-negative stiffnesses with at least one positive.`);
    }
    const surfaceSet = surfaceSets.get(support.surfaceSet);
    if (!surfaceSet?.facets.length) {
      return failure("missing-elastic-support-surface", `Elastic support ${support.name} references an empty or missing surface set ${support.surfaceSet}.`);
    }
    let supportArea = 0;
    for (const facetId of surfaceSet.facets) {
      const facet = facets.get(facetId);
      if (!facet)
        return failure("missing-surface-facet", `Elastic support ${support.name} references missing surface facet ${facetId}.`);
      const nodes = facet.nodes;
      let facetArea = 0;
      const block = new Float64Array((3 * nodes.length) ** 2);
      for (const { shape, normal, area } of facetQuadrature(coordinates, nodes)) {
        facetArea += area;
        for (let row = 0; row < 3 * nodes.length; row += 1) {
          const i = row % 3;
          for (let column = 0; column < 3 * nodes.length; column += 1) {
            const j = column % 3;
            const spring = (kn - kt) * (normal[i] * normal[j]) + (i === j ? kt : 0);
            block[row * 3 * nodes.length + column] += area * (shape[(row - i) / 3] * shape[(column - j) / 3]) * spring;
          }
        }
      }
      if (!(facetArea > 0))
        continue;
      block.forEach((value, entry) => {
        const [row, column] = [Math.floor(entry / (3 * nodes.length)), entry % (3 * nodes.length)];
        if (value !== 0)
          addSparseEntry(builder, nodes[Math.floor(row / 3)] * 3 + row % 3, nodes[Math.floor(column / 3)] * 3 + column % 3, value);
      });
      supportArea += facetArea;
      facetCount += 1;
    }
    if (!(supportArea > 0)) {
      return failure("degenerate-elastic-support-surface", `Elastic support ${support.name} has no facet with positive area.`);
    }
    totalArea += supportArea;
  }
  return {
    ok: true,
    assembly: {
      matrix: toCsrMatrix(builder),
      diagnostics: { supportCount: supports.length, facetCount, area: totalArea, formulation: "consistent-face-winkler-foundation" }
    }
  };
}
function elasticSupportForce(matrix, displacement2) {
  if (!matrix)
    return void 0;
  const force = csrMatVec(matrix, displacement2);
  for (let index = 0; index < force.length; index += 1)
    force[index] = -force[index];
  return force;
}
function failure(code, message) {
  return { ok: false, error: { code, message } };
}

// packages/solver-cpu/dist/vectors.js
function dot4(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross2(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function subtract2(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scaled(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}
function along(start, direction, length2) {
  return [start[0] + length2 * direction[0], start[1] + length2 * direction[1], start[2] + length2 * direction[2]];
}
function mix(a, b, share) {
  return [a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1]), a[2] + share * (b[2] - a[2])];
}
function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function unit2(a) {
  return scaled(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
}
function axisDistance(point, { center, axis }) {
  const arm = subtract2(point, center);
  return Math.hypot(...along(arm, axis, -dot4(arm, axis)));
}
function ontoCylinder(point, cylinder) {
  const { center, axis, radius } = cylinder;
  return along(along(center, axis, dot4(subtract2(point, center), axis)), radialAt(point, cylinder), radius);
}
function radialAt(point, { center, axis }) {
  const arm = subtract2(point, center);
  return unit2(along(arm, axis, -dot4(arm, axis)));
}

// packages/solver-cpu/dist/free-motion.js
var FREE_MOTION_WARNING = "The supports and contacts leave something free to move. The load does not push it that way, so stresses are valid, but displacements are only relative.";
var FREE_MOTION_ERROR = {
  code: "singular-system",
  message: "The supports leave something free to move under this load, so the run has no single answer."
};
var SUPPORT_TOLERANCE = 1e-4;
var AT_REST = 1e-3;
var SAME_AXIS = 1e-3;
var LARGEST_TOLERANCE = 0.01;
var MAX_PARTS = 200;
function findFreeMotions(model, constraints, boundaryConditionNames, joints, faces) {
  const coordinates = model.nodes.coordinates;
  const { partOf, parts } = findParts(model);
  if (parts.length > MAX_PARTS)
    return [];
  const resistance = new RigidResistance(parts);
  const supportWeight = 1 / SUPPORT_TOLERANCE ** 2;
  for (const dof of constraints.keys()) {
    const node = Math.floor(dof / 3);
    if (partOf[node] >= 0)
      resistance.resist([{ part: partOf[node], point: positionOf(coordinates, node), factor: 1 }], AXES2[dof % 3], supportWeight);
  }
  const supports = activeElasticSupports(model, boundaryConditionNames);
  if (supports.length) {
    const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
    const surfaces = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
    for (const support of supports) {
      const slides = !(support.tangentialStiffness > 0);
      for (const id of surfaces.get(support.surfaceSet)?.facets ?? []) {
        const { nodes } = facets.get(id);
        const { cylinder, isRound } = faces.faceOf(id);
        for (const { shape, normal } of facetQuadrature(coordinates, nodes)) {
          const point = [0, 1, 2].map((axis) => shape.reduce((sum, share, local) => sum + share * coordinates[nodes[local] * 3 + axis], 0));
          const terms = [{ part: partOf[nodes[0]], point, factor: 1 }];
          if (slides)
            resistance.resist(terms, cylinder ? isRound ? radialAt(point, cylinder) : acrossAxis(cylinder.axis, normal) : normal, supportWeight);
          else
            for (const axis of AXES2)
              resistance.resist(terms, axis, supportWeight);
        }
      }
    }
  }
  let loosest = SUPPORT_TOLERANCE;
  for (const { points, holdsSliding } of joints) {
    const slideways = points.facets.map((facets) => slidewayOf(facets.map((id) => faces.faceOf(id))));
    const area = [];
    const uneven = [];
    const tilt = [];
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      area[pair] = (area[pair] ?? 0) + points.area[point];
      if (slideways[point]?.isRound)
        continue;
      uneven[pair] = (uneven[pair] ?? 0) + points.area[point];
      tilt[pair] = (tilt[pair] ?? 0) + points.area[point] * points.stray[point] / points.facetSize[point];
    }
    const tolerance = uneven.map((total2, pair) => Math.min(LARGEST_TOLERANCE, Math.max(SUPPORT_TOLERANCE, tilt[pair] / total2)));
    for (const each of tolerance)
      loosest = Math.max(loosest, each ?? 0);
    for (let point = 0; point < points.count; point += 1) {
      const pair = points.pair[point];
      const terms = sidesOf(points, point, partOf, coordinates);
      const slideway = slideways[point];
      const weight = points.area[point] / (area[pair] * (slideway?.isRound ? SUPPORT_TOLERANCE : tolerance[pair]) ** 2);
      const normal = points.normal.subarray(point * 3, point * 3 + 3);
      const touching = (at) => terms.map((term) => ({ ...term, point: at }));
      const between = [0, 1, 2].map((axis) => terms.reduce((sum, term) => sum + term.point[axis] / terms.length, 0));
      if (holdsSliding(pair))
        for (const axis of AXES2)
          resistance.resist(touching(between), axis, weight);
      else if (!slideway)
        resistance.resist(touching(between), normal, weight);
      else if (!slideway.isRound)
        resistance.resist(touching(between), acrossAxis(slideway.cylinder.axis, normal), weight);
      else {
        const at = positionOf(coordinates, points.owner[point]);
        resistance.resist(touching(at), radialAt(at, slideway.cylinder), weight);
      }
    }
  }
  const motions = resistance.freeMotions().map((motion) => {
    const rate = motion.slice();
    const at = (part, point) => {
      const { center, radius } = parts[part];
      const arm = [0, 1, 2].map((axis) => (point[axis] - center[axis]) / radius);
      return [0, 1, 2].map((axis) => {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        return rate[part * 6 + axis] + rate[part * 6 + 3 + next] * arm[last] - rate[part * 6 + 3 + last] * arm[next];
      });
    };
    const displacement2 = new Float64Array(coordinates.length);
    const largest3 = new Float64Array(parts.length);
    for (let node = 0; node < partOf.length; node += 1) {
      const part = partOf[node];
      if (part < 0)
        continue;
      at(part, positionOf(coordinates, node)).forEach((value, axis) => {
        displacement2[node * 3 + axis] = value;
        largest3[part] = Math.max(largest3[part], Math.abs(value));
      });
    }
    const most = largest3.reduce((one, other) => Math.max(one, other), 0);
    const moves = largest3.map((own) => Number(own >= AT_REST * most));
    for (let entry = 0; entry < rate.length; entry += 1)
      rate[entry] *= moves[Math.floor(entry / 6)] / most;
    for (let dof = 0; dof < displacement2.length; dof += 1)
      displacement2[dof] *= (moves[partOf[Math.floor(dof / 3)]] ?? 0) / most;
    const turn = (part) => Math.hypot(...rate.subarray(part * 6 + 3, part * 6 + 6)) / parts[part].radius;
    return { displacement: displacement2, at, turn };
  });
  const left = motions.map(({ displacement: displacement2 }) => displacement2.slice());
  return motions.map((found2, index) => {
    const motion = left[index];
    let heldDof = 0;
    for (let dof = 1; dof < motion.length; dof += 1)
      if (Math.abs(motion[dof]) > Math.abs(motion[heldDof]))
        heldDof = dof;
    for (const other of left.slice(index + 1))
      subtractShare(other, other[heldDof] / motion[heldDof], motion);
    return { ...found2, tolerance: loosest, partOf, heldDof };
  });
}
function slidewayOf(faces) {
  const cylinder = faces.find((face) => face.cylinder)?.cylinder;
  if (!cylinder)
    return void 0;
  const { center, axis, radius } = cylinder;
  const lengthAcross = (vector2) => Math.hypot(...along(vector2, axis, -dot4(vector2, axis)));
  const areAlong = faces.every((face) => face.cylinder ? lengthAcross(face.cylinder.axis) <= SUPPORT_TOLERANCE : face.flat && Math.abs(dot4(face.flat, axis)) <= SUPPORT_TOLERANCE);
  if (!areAlong)
    return void 0;
  return { cylinder, isRound: faces.every((face) => face.isRound && lengthAcross(subtract2(face.cylinder.center, center)) <= SAME_AXIS * radius) };
}
function acrossAxis(axis, vector2) {
  return unit2(along(vector2, axis, -dot4(vector2, axis)));
}
function removeFreeMotions(motions, displacement2) {
  const directions = [];
  for (const { displacement: motion } of motions) {
    const direction = motion.slice();
    for (const earlier of directions)
      subtractShare(direction, dot5(direction, earlier) / dot5(earlier, earlier), earlier);
    directions.push(direction);
  }
  for (const direction of directions)
    subtractShare(displacement2, dot5(displacement2, direction) / dot5(direction, direction), direction);
}
function subtractShare(from, share, values) {
  for (let dof = 0; dof < from.length; dof += 1)
    from[dof] -= share * values[dof];
}
function dot5(a, b) {
  let sum = 0;
  for (let dof = 0; dof < a.length; dof += 1)
    sum += a[dof] * b[dof];
  return sum;
}
var AXES2 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
function findParts(model) {
  const leader = Int32Array.from({ length: model.counts.nodes }, (_, node) => node);
  const leaderOf = (node) => {
    while (leader[node] !== node)
      node = leader[node] = leader[leader[node]];
    return node;
  };
  const partOf = new Int32Array(model.counts.nodes).fill(-1);
  for (const { type, connectivity } of model.elementBlocks) {
    const nodesPerElement3 = type === "Tet10" ? 10 : 4;
    for (let entry = 0; entry < connectivity.length; entry += 1) {
      const node = connectivity[entry];
      partOf[node] = 0;
      if (entry % nodesPerElement3)
        leader[leaderOf(node)] = leaderOf(connectivity[entry - 1]);
    }
  }
  const coordinates = model.nodes.coordinates;
  const partLedBy = /* @__PURE__ */ new Map();
  const parts = [];
  const counts = [];
  for (let node = 0; node < partOf.length; node += 1) {
    if (partOf[node] < 0)
      continue;
    let part = partLedBy.get(leaderOf(node));
    if (part === void 0) {
      part = parts.push({ center: [0, 0, 0], radius: 0 }) - 1;
      partLedBy.set(leaderOf(node), part);
      counts.push(0);
    }
    partOf[node] = part;
    counts[part] += 1;
    for (let axis = 0; axis < 3; axis += 1)
      parts[part].center[axis] += coordinates[node * 3 + axis];
  }
  parts.forEach((part, index) => {
    part.center = part.center.map((sum) => sum / counts[index]);
  });
  partOf.forEach((part, node) => {
    if (part >= 0)
      parts[part].radius += Math.hypot(...positionOf(coordinates, node).map((value, axis) => value - parts[part].center[axis])) / counts[part];
  });
  return { partOf, parts };
}
function positionOf(coordinates, node) {
  return [coordinates[node * 3], coordinates[node * 3 + 1], coordinates[node * 3 + 2]];
}
function sidesOf(points, point, partOf, coordinates) {
  const sides = /* @__PURE__ */ new Map();
  points.nodes[point].forEach((node, local) => {
    const weight = points.weights[point][local];
    let side = sides.get(partOf[node]);
    if (!side)
      sides.set(partOf[node], side = { factor: 0, moment: [0, 0, 0] });
    side.factor += weight;
    for (let axis = 0; axis < 3; axis += 1)
      side.moment[axis] += weight * coordinates[node * 3 + axis];
  });
  if (sides.size < 2)
    return [];
  return [...sides].map(([part, { factor, moment }]) => ({ part, factor, point: moment.map((value) => value / factor) }));
}

// packages/solver-cpu/dist/linear-system.js
function directUnlessIterative(method) {
  return method === "iterative" ? "iterative" : "direct";
}
var SINGULAR_RELATIVE_RESIDUAL = 1e-8;
var SINGULAR_PIVOT_RATIO = 1e-12;
var UNBALANCED_RELATIVE_RESIDUAL = 0.01;
var CONVERGED_BACKWARD_ERROR = 1e-13;
function hasVanishingPivot({ perturbedPivots, minPivotRatio }) {
  return perturbedPivots > 0 || minPivotRatio < SINGULAR_PIVOT_RATIO;
}
var MULTIGRID_ITERATIONS = 300;
var MULTIGRID_SETUP_SHARE = 0.25;
var MAX_COUNT_CHECK_FLOPS = 2e11;
var RETAINED_KERNEL_BYTES = 512 * 2 ** 20;
var shared;
function sharedKernel() {
  if (!shared?.usable)
    shared = createKernelSync();
  return shared;
}
function methodsFor(unknowns, { linearSolver = "auto", solveCount = 1, nodes }) {
  if (linearSolver !== "auto")
    return [linearSolver];
  const byMultigrid = nodes ? ["multigrid"] : [];
  const byKernel = prefersMultigrid(unknowns, solveCount) ? [...byMultigrid, "direct"] : ["direct", ...byMultigrid];
  return solveCount > 1 ? byKernel : [...byKernel, "iterative"];
}
var LinearSystem = class _LinearSystem {
  matrix;
  nodeOfUnknown;
  options;
  factor;
  info;
  multigrid;
  solves = 0;
  worstBackwardError = 0;
  refinementSteps = 0;
  shortage;
  fault;
  /** Progress shown so far, and when the present method began. */
  reached = 0;
  begun = 0;
  /** Methods not tried yet. */
  methods;
  constructor(matrix, nodeOfUnknown, options) {
    this.matrix = matrix;
    this.nodeOfUnknown = nodeOfUnknown;
    this.options = options;
    this.methods = matrix.rowCount === 0 ? ["iterative"] : methodsFor(matrix.rowCount, options);
  }
  /**
   * `nodeOfUnknown` groups unknowns of one mesh node; the ordering works on
   * nodes when it is given.
   */
  static create(matrix, nodeOfUnknown, options = {}) {
    if (!allFinite(matrix.values))
      return { ok: false, error: NON_FINITE_ERROR };
    const system = new _LinearSystem(matrix, nodeOfUnknown, options);
    const error = system.takeNextMethod();
    return error ? { ok: false, error } : { ok: true, system };
  }
  get method() {
    return this.factor ? "direct" : this.multigrid ? "multigrid" : "iterative";
  }
  /** The factorization, for callers that need more than solves, such as the eigensolver. */
  get sparseFactor() {
    return this.factor;
  }
  /**
   * Some motion meets no resistance. Only the direct solver can tell; multigrid
   * hands such a matrix over to it.
   */
  get singular() {
    return this.info !== void 0 && (hasVanishingPivot(this.info) || this.info.negativePivots > 0);
  }
  /** `initialGuess` and `tolerance` do not affect the direct method. */
  solve(rhs, request = {}) {
    if (this.factor)
      return this.solveDirectly(this.factor, rhs);
    if (this.multigrid)
      return this.solveByMultigrid(this.multigrid, rhs, request);
    return conjugateGradient(this.matrix, rhs, {
      tolerance: request.tolerance ?? this.options.tolerance,
      maxIterations: this.options.maxIterations,
      preconditioner: this.options.preconditioner,
      ssorOmega: this.options.ssorOmega,
      initialGuess: request.initialGuess,
      hooks: this.remaining(request.hooks ?? this.options.hooks)
    });
  }
  solveDirectly(factor, rhs) {
    if (!allFinite(rhs))
      return unsolved(NON_FINITE_ERROR);
    let refined;
    try {
      refined = factor.solveRefined(rhs);
    } catch (error) {
      const fault2 = faultError(error);
      if (!fault2)
        throw error;
      return unsolved(fault2);
    }
    if (Number.isNaN(refined.relativeResidual) && !this.singular)
      return unsolved(NON_FINITE_ERROR);
    this.worstBackwardError = Math.max(this.worstBackwardError, refined.backwardError);
    this.refinementSteps += refined.refinementSteps;
    const { solution, relativeResidual } = refined;
    if (!(relativeResidual <= (this.singular ? SINGULAR_RELATIVE_RESIDUAL : UNBALANCED_RELATIVE_RESIDUAL))) {
      return { ok: false, error: FREE_MOTION_ERROR, iterations: 0, residualNorm: relativeResidual * norm(rhs), relativeResidual };
    }
    return solved(refined, norm(rhs), 0, refined.backwardError <= CONVERGED_BACKWARD_ERROR, CONVERGED_BACKWARD_ERROR);
  }
  /** Hands over to the next method when the iteration does not get there. */
  solveByMultigrid(multigrid, rhs, request) {
    if (!allFinite(rhs))
      return unsolved(NON_FINITE_ERROR);
    const tolerance = request.tolerance ?? this.options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance;
    const share = (1 - MULTIGRID_SETUP_SHARE) / (this.options.solveCount ?? 1);
    const from = Math.min(MULTIGRID_SETUP_SHARE + share * this.solves, 1);
    const hooks = stageHooks(this.remaining(request.hooks ?? this.options.hooks), from, Math.min(from + share, 1));
    let guess;
    let failure12 = UNSUITED;
    try {
      const result = multigrid.solve(rhs, { tolerance, maxIterations: MULTIGRID_ITERATIONS, onProgress: kernelProgress(hooks) });
      if (result.converged && result.relativeResidual <= UNBALANCED_RELATIVE_RESIDUAL) {
        hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
        this.solves += 1;
        this.worstBackwardError = Math.max(this.worstBackwardError, result.backwardError);
        return solved(result, norm(rhs), result.iterations, true, tolerance);
      }
      if (allFinite(result.solution))
        guess = result.solution;
    } catch (error2) {
      failure12 = this.failureOf(error2, "multigrid");
      if (failure12.final)
        return unsolved(failure12.error);
    }
    const error = this.takeNextMethod(failure12);
    return error ? unsolved(error) : this.solve(rhs, { ...request, initialGuess: guess });
  }
  /**
   * Approximate lowest eigenvectors of A x = λ diag(mass) x, lowest first, by
   * block Lanczos on the factorization. Undefined for the iterative method.
   */
  lowestModes(mass, count2, onProgress) {
    return this.factor?.eigen({ operator: mass, count: count2, onProgress }).vectors;
  }
  /**
   * Number of eigenvalues of A x = λ diag(mass) x below `shift`, counted from
   * the signs of the pivots of A − shift·diag(mass). It replaces the
   * factorization, so the system cannot solve afterwards. Undefined when it
   * would cost too much or the shift sits on an eigenvalue.
   */
  countModesBelow(shift, mass) {
    const { factor, matrix } = this;
    if (!factor || factor.plan.factorFlops > MAX_COUNT_CHECK_FLOPS)
      return void 0;
    const values = matrix.values.slice();
    for (let row = 0; row < matrix.rowCount; row += 1) {
      for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
        if (matrix.colInd[entry] === row)
          values[entry] -= shift * mass[row];
      }
    }
    const { negativePivots, perturbedPivots } = factor.factorize(values);
    this.dispose();
    return perturbedPivots === 0 ? negativePivots : void 0;
  }
  diagnostics() {
    const fault2 = this.fault === void 0 ? {} : { fallbackReason: "kernel-fault", fallbackDetail: this.fault };
    if (this.multigrid) {
      return { method: "multigrid", threads: this.kernel.threadCount, levels: this.multigrid.levels, backwardError: this.worstBackwardError, ...fault2 };
    }
    if (!this.factor || !this.info) {
      return { method: "iterative", ...this.shortage ? { fallbackReason: "factor-exceeds-memory", ...this.shortage } : {}, ...fault2 };
    }
    const { factorBytes, factorEntries, factorFlops } = this.factor.plan;
    return {
      method: "direct",
      ...fault2,
      threads: this.kernel.threadCount,
      factorEntries,
      factorBytes,
      factorFlops,
      minPivotRatio: this.info.minPivotRatio,
      backwardError: this.worstBackwardError,
      refinementSteps: this.refinementSteps,
      ...this.singular ? { unconstrainedMotionWarning: FREE_MOTION_WARNING } : {}
    };
  }
  /** Convergence fields for result diagnostics. */
  convergence(solves) {
    if (!this.factor)
      return conjugateGradientConvergenceDiagnostics(solves);
    const worst = solves.reduce((maximum, solve) => Math.max(maximum, solve.trueRelativeResidual), 0);
    const converged = solves.every((solve) => solve.converged);
    return {
      converged,
      trueRelativeResidual: worst,
      recursiveRelativeResidual: worst,
      trueResidualRestarts: 0,
      ...converged ? {} : {
        partialConvergenceWarning: `The equations were solved less exactly than they should be: the error is ${this.worstBackwardError.toExponential(2)}, above ${CONVERGED_BACKWARD_ERROR.toExponential(0)}. The part is hardly held, or something very soft sits beside something very stiff.`
      }
    };
  }
  /** Frees the kernel's memory. The system cannot solve afterwards. */
  dispose() {
    this.factor?.dispose();
    this.multigrid?.dispose();
    this.factor = void 0;
    this.info = void 0;
    this.multigrid = void 0;
    if (shared && shared.memoryBytes > RETAINED_KERNEL_BYTES)
      shared = void 0;
  }
  /** Gives a method the progress that the ones before it have left, so that a change of method does not take any back. */
  remaining(hooks) {
    const onProgress = hooks?.onProgress;
    if (!onProgress)
      return hooks;
    const noted = {
      ...hooks,
      onProgress: (event) => {
        if (event.total > 0)
          this.reached = Math.max(this.reached, event.completed / event.total);
        onProgress(event);
      }
    };
    return this.begun > 0 ? stageHooks(noted, this.begun, 1) : noted;
  }
  get kernel() {
    return this.options.kernel?.usable ? this.options.kernel : sharedKernel();
  }
  /** Prepares the next method that works, after one that ended with `failure`. Returns why none does. */
  takeNextMethod(failure12 = UNSUITED) {
    this.dispose();
    for (let method = this.methods.shift(); method; method = this.methods.shift()) {
      this.begun = this.reached;
      if (method === "iterative")
        return void 0;
      const reason = method === "direct" ? this.prepareFactor() : this.prepareMultigrid();
      if (!reason)
        return void 0;
      if (reason.final || method === "direct" || failure12 === UNSUITED)
        failure12 = reason;
      if (reason.final)
        break;
    }
    return failure12.error;
  }
  failureOf(error, method) {
    if (error instanceof MultigridUnsuitableError)
      return UNSUITED;
    if (error instanceof KernelFaultError)
      this.fault ??= error.detail;
    const failure12 = interruptionError(error);
    if (!failure12)
      throw error;
    const unreadable = error instanceof KernelInputError;
    if (unreadable && method === "multigrid")
      this.fault ??= error.message;
    return { error: failure12, final: failure12.code === "cancelled" || unreadable && method === "direct" };
  }
  prepareMultigrid() {
    const { kernel, matrix } = this;
    const { nodes } = this.options;
    if (!nodes)
      return UNSUITED;
    const shortage = multigridShortage(kernel, matrix);
    if (shortage)
      return { error: shortageError(shortage), final: false };
    const setupHooks = stageHooks(this.remaining(this.options.hooks), 0, MULTIGRID_SETUP_SHARE);
    try {
      setupHooks?.onProgress?.({ phase: "solve", completed: 0, total: 1 });
      const multigrid = kernel.createMultigrid(matrix, nodes(), kernelProgress(setupHooks));
      if (multigrid.minPivotRatio < SINGULAR_PIVOT_RATIO) {
        multigrid.dispose();
        return UNSUITED;
      }
      this.multigrid = multigrid;
      return void 0;
    } catch (error) {
      return this.failureOf(error, "multigrid");
    }
  }
  prepareFactor() {
    const { kernel, matrix } = this;
    const hooks = this.remaining(this.options.hooks);
    let factor;
    try {
      ({ factor, matrix: this.matrix } = analyzeSymmetric(kernel, matrix, this.nodeOfUnknown));
      const shortage = memoryShortage(kernel, factor.plan, matrix, this.options.modeCount);
      if (shortage) {
        factor.dispose();
        this.shortage = shortage;
        return { error: shortageError(shortage), final: false };
      }
      hooks?.onProgress?.({ phase: "solve", completed: 0, total: 1 });
      if (hooks?.shouldCancel?.())
        throw new KernelStoppedError();
      const info = factor.factorize(void 0, kernelProgress(hooks));
      hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
      this.factor = factor;
      this.info = info;
      return void 0;
    } catch (error) {
      factor?.dispose();
      const failure12 = this.failureOf(error, "direct");
      if (isMemoryShortage(failure12.error))
        this.shortage = {};
      return failure12;
    }
  }
};
function kernelProgress(hooks) {
  let reached = 0;
  return (fraction) => {
    reached = Math.max(reached, fraction);
    hooks?.onProgress?.({ phase: "solve", completed: reached, total: 1 });
    return hooks?.shouldCancel?.() ?? false;
  };
}
var UNSUITED = {
  error: { code: "solver-unsuitable", message: "The multigrid solver cannot solve these equations." },
  final: false
};
function solved({ solution, relativeResidual }, loadNorm, iterations, converged, tolerance) {
  return {
    ok: true,
    solution,
    iterations,
    residualNorm: relativeResidual * loadNorm,
    relativeResidual,
    trueRelativeResidual: relativeResidual,
    recursiveRelativeResidual: relativeResidual,
    converged,
    tolerance,
    restartCycles: 0
  };
}
function unsolved(error) {
  return { ok: false, error, iterations: 0, residualNorm: NaN, relativeResidual: NaN };
}
function analyzeSymmetric(kernel, matrix, nodeOfUnknown) {
  try {
    return { factor: kernel.analyze(matrix, nodeOfUnknown), matrix };
  } catch (error) {
    const whole = error instanceof KernelInputError ? withMirrorEntries(matrix) : matrix;
    if (whole === matrix)
      throw error;
    return { factor: kernel.analyze(whole, nodeOfUnknown), matrix: whole };
  }
}
function countNegativePivots(matrix, free, options) {
  const kernel = options.kernel?.usable ? options.kernel : sharedKernel();
  let factor;
  try {
    ({ factor } = analyzeSymmetric(kernel, matrix, nodesOfFreeDofs(free)));
    if (factor.plan.factorFlops > MAX_COUNT_CHECK_FLOPS || memoryShortage(kernel, factor.plan, matrix))
      return void 0;
    const { negativePivots, perturbedPivots } = factor.factorize(void 0, () => options.hooks?.shouldCancel?.() ?? false);
    return perturbedPivots === 0 ? negativePivots : void 0;
  } catch (error) {
    if (outOfMemoryError(error))
      return void 0;
    throw error;
  } finally {
    factor?.dispose();
  }
}
function stageHooks(hooks, from, to) {
  if (!hooks)
    return void 0;
  const { onProgress } = hooks;
  return {
    shouldCancel: hooks.shouldCancel,
    onProgress: onProgress && ((event) => {
      const fraction = event.total > 0 ? Math.min(Math.max(event.completed / event.total, 0), 1) : 0;
      onProgress({ ...event, completed: from + (to - from) * fraction, total: 1 });
    })
  };
}
function nodesOfFreeDofs(free) {
  return free.map((dof) => Math.floor(dof / 3));
}

// packages/solver-cpu/dist/stiffness-assembly.js
function solidMeshForKernel(model) {
  const blocks = [];
  for (const block of model.elementBlocks) {
    if (block.type !== "Tet4" && block.type !== "Tet10") {
      return { ok: false, error: { code: "unsupported-element-type", message: "CPU solver supports Tet4 and Tet10 element blocks." } };
    }
    const material = model.materials[block.materialIndex];
    if (!material || material.type !== "isotropicLinearElastic") {
      return { ok: false, error: { code: "unsupported-model", message: "CPU reference solver supports isotropicLinearElastic materials." } };
    }
    blocks.push({
      nodesPerElement: block.type === "Tet10" ? 10 : 4,
      connectivity: block.connectivity,
      elasticity: computeLinearElasticDMatrix(material),
      thermalExpansion: material.thermalExpansion,
      hardening: material.hardening
    });
  }
  return { ok: true, mesh: { coordinates: model.nodes.coordinates, blocks } };
}
function assembleElementStiffness(model, kernel = sharedKernel()) {
  const solidMesh = solidMeshForKernel(model);
  if (!solidMesh.ok)
    return solidMesh;
  let solid;
  try {
    solid = kernel.createSolid(solidMesh.mesh);
    const { rowCount, rowPtr, colInd, values } = solid.stiffness();
    return { ok: true, stiffness: { rowCount, colCount: rowCount, rowPtr, colInd, values } };
  } catch (error) {
    return { ok: false, error: assemblyError(error, solidMesh.mesh) };
  } finally {
    solid?.dispose();
  }
}
function assemblyError(error, mesh) {
  if (error instanceof InvalidElementError)
    return explainInvalidElement(mesh, error.elementIndex);
  const interrupted = interruptionError(error);
  if (!interrupted)
    throw error;
  return interrupted;
}
function explainInvalidElement(mesh, elementIndex) {
  let remaining = elementIndex;
  for (const block of mesh.blocks) {
    const count2 = block.connectivity.length / block.nodesPerElement;
    if (remaining >= count2) {
      remaining -= count2;
      continue;
    }
    const start = remaining * block.nodesPerElement;
    const coordinates = new Float64Array(block.nodesPerElement * 3);
    block.connectivity.subarray(start, start + block.nodesPerElement).forEach((node, local) => {
      coordinates.set(mesh.coordinates.subarray(node * 3, node * 3 + 3), local * 3);
    });
    const checked = block.nodesPerElement === 10 ? computeTet10ElementStiffness(coordinates, Float64Array.from(block.elasticity)) : computeTet4Geometry(coordinates);
    if (!checked.ok)
      return { ...checked.error, message: `${checked.error.message} (element ${elementIndex})` };
    break;
  }
  return { code: "degenerate-element", message: `Element ${elementIndex} is inverted or has no volume.` };
}
function addCsrMatrices(left, right) {
  const rowPtr = new Int32Array(left.rowCount + 1);
  const capacity = left.values.length + right.values.length;
  const colInd = new Int32Array(capacity);
  const values = new Float64Array(capacity);
  let used = 0;
  for (let row = 0; row < left.rowCount; row += 1) {
    let a = left.rowPtr[row];
    let b = right.rowPtr[row];
    const aEnd = left.rowPtr[row + 1];
    const bEnd = right.rowPtr[row + 1];
    while (a < aEnd || b < bEnd) {
      const aColumn = a < aEnd ? left.colInd[a] : left.colCount;
      const bColumn = b < bEnd ? right.colInd[b] : left.colCount;
      colInd[used] = Math.min(aColumn, bColumn);
      if (aColumn <= bColumn)
        values[used] += left.values[a++];
      if (bColumn <= aColumn)
        values[used] += right.values[b++];
      used += 1;
    }
    rowPtr[row + 1] = used;
  }
  return { rowCount: left.rowCount, colCount: left.colCount, rowPtr, colInd: colInd.slice(0, used), values: values.slice(0, used) };
}

// packages/solver-cpu/dist/thermal-strain.js
function nodalTemperatureChange(model, loadNames) {
  let change;
  for (const load of model.loads) {
    if (load.type !== "temperature" || !loadNames.includes(load.name))
      continue;
    change ??= new Float64Array(model.counts.nodes);
    for (let node = 0; node < change.length; node += 1) {
      const temperature2 = typeof load.temperature === "number" ? load.temperature : load.temperature[node];
      change[node] += temperature2 - load.referenceTemperature;
    }
  }
  return change;
}
function thermalStrainForces(model, change, kernel) {
  const solidMesh = solidMeshForKernel(model);
  if (!solidMesh.ok)
    return solidMesh;
  let solid;
  try {
    solid = (kernel?.usable ? kernel : sharedKernel()).createSolid(solidMesh.mesh);
    return { ok: true, forces: solid.thermalLoad(change) };
  } catch (error) {
    return { ok: false, error: assemblyError(error, solidMesh.mesh) };
  } finally {
    solid?.dispose();
  }
}
var quadratic = (l) => [
  ...l.map((value) => value * (2 * value - 1)),
  ...[[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]].map(([a, b]) => 4 * l[a] * l[b])
];
var CENTROID2 = [0.25, 0.25, 0.25, 0.25];
var TET4_SHAPES = [CENTROID2];
var TET10_SHAPES = [CENTROID2, ...TET10_GAUSS_POINTS2].map(quadratic);
function elementThermalStrain(model, block, offset, change) {
  const expansion = model.materials[block.materialIndex].thermalExpansion ?? 0;
  return (block.type === "Tet4" ? TET4_SHAPES : TET10_SHAPES).map((shape) => {
    let interpolated = 0;
    for (let local = 0; local < shape.length; local += 1)
      interpolated += shape[local] * change[block.connectivity[offset + local]];
    return expansion * interpolated;
  });
}

// packages/solver-cpu/dist/recovery.js
var COMPONENTS2 = 6;
function recoverElementResults(model, displacement2, temperatureChange, plasticStrain) {
  const elements = model.counts.elements;
  const strain = new Float64Array(elements * COMPONENTS2);
  const stress = new Float64Array(elements * COMPONENTS2);
  const vonMises = new Float64Array(elements);
  const vonMisesPeak = new Float64Array(elements);
  const vonMisesPeakNode = new Int32Array(elements).fill(-1);
  const materialNodes = indexMaterialNodes(model);
  const averaged = new Float64Array(materialNodes.count * COMPONENTS2);
  const weight = new Float64Array(materialNodes.count);
  const visited = visitElementStress(model, displacement2, { temperatureChange, plasticStrain }, (element) => {
    strain.set(element.strain, element.index * COMPONENTS2);
    stress.set(element.stress, element.index * COMPONENTS2);
    let peak = computeVonMisesStress(element.stress);
    let peakNode = -1;
    vonMises[element.index] = peak;
    for (let local = 0; local < element.nodeCount; local += 1) {
      const node = element.block.connectivity[element.offset + local];
      const nodeStress = element.nodeStress.subarray(local * COMPONENTS2, (local + 1) * COMPONENTS2);
      const nodeVonMises = computeVonMisesStress(nodeStress);
      if (nodeVonMises > peak || peakNode < 0 && nodeVonMises === peak)
        peakNode = node;
      peak = Math.max(peak, nodeVonMises);
      const entry = materialNodes.entry(node, element.block.materialIndex);
      weight[entry] += element.volume;
      for (let component = 0; component < COMPONENTS2; component += 1) {
        averaged[entry * COMPONENTS2 + component] += nodeStress[component] * element.volume;
      }
    }
    vonMisesPeak[element.index] = peak;
    vonMisesPeakNode[element.index] = peakNode;
  });
  if (!visited.ok)
    return visited;
  for (let entry = 0; entry < materialNodes.count; entry += 1) {
    if (!(weight[entry] > 0))
      continue;
    for (let component = 0; component < COMPONENTS2; component += 1)
      averaged[entry * COMPONENTS2 + component] /= weight[entry];
  }
  const nodes = model.counts.nodes;
  const nodalStress = averaged.slice(0, nodes * COMPONENTS2);
  const nodalVonMises = new Float64Array(nodes);
  for (let node = 0; node < nodes; node += 1) {
    nodalVonMises[node] = computeVonMisesStress(nodalStress.subarray(node * COMPONENTS2, (node + 1) * COMPONENTS2));
  }
  return {
    ok: true,
    strain,
    stress,
    vonMises,
    vonMisesPeak,
    vonMisesPeakNode,
    nodalStress,
    ...materialNodes.count > nodes ? {
      interfaceNodalStress: {
        nodes: Int32Array.from(materialNodes.interfaceNodes),
        materialIndices: Int32Array.from(materialNodes.interfaceMaterials),
        stress: averaged.slice(nodes * COMPONENTS2)
      }
    } : {},
    nodalVonMises
  };
}
function recoverCyclicElementStress(model, real, quadrature) {
  const elements = model.counts.elements;
  const samples = TET10_NODE_COUNT + 1;
  const inPhase = new Float64Array(elements * samples * COMPONENTS2);
  const first = visitElementStress(model, real, {}, (element) => {
    const start = element.index * samples * COMPONENTS2;
    inPhase.set(element.stress, start);
    inPhase.set(element.nodeStress, start + COMPONENTS2);
  });
  if (!first.ok)
    return first;
  const vonMises = new Float64Array(elements);
  const vonMisesPeak = new Float64Array(elements);
  const vonMisesPeakNode = new Int32Array(elements).fill(-1);
  const second = visitElementStress(model, quadrature, {}, (element) => {
    const start = element.index * samples * COMPONENTS2;
    const own = (sample) => inPhase.subarray(start + sample * COMPONENTS2, start + (sample + 1) * COMPONENTS2);
    let peak = cyclicVonMises(own(0), element.stress);
    vonMises[element.index] = peak;
    for (let local = 0; local < element.nodeCount; local += 1) {
      const value = cyclicVonMises(own(local + 1), element.nodeStress.subarray(local * COMPONENTS2, (local + 1) * COMPONENTS2));
      if (value < peak || value === peak && vonMisesPeakNode[element.index] >= 0)
        continue;
      peak = value;
      vonMisesPeakNode[element.index] = element.block.connectivity[element.offset + local];
    }
    vonMisesPeak[element.index] = peak;
  });
  return second.ok ? { ok: true, vonMises, vonMisesPeak, vonMisesPeakNode } : second;
}
var TET4_MASS = [
  2,
  1,
  1,
  1,
  1,
  2,
  1,
  1,
  1,
  1,
  2,
  1,
  1,
  1,
  1,
  2
];
var TET10_MASS = [
  6,
  1,
  1,
  1,
  -4,
  -6,
  -4,
  -4,
  -6,
  -6,
  1,
  6,
  1,
  1,
  -4,
  -4,
  -6,
  -6,
  -4,
  -6,
  1,
  1,
  6,
  1,
  -6,
  -4,
  -4,
  -6,
  -6,
  -4,
  1,
  1,
  1,
  6,
  -6,
  -6,
  -6,
  -4,
  -4,
  -4,
  -4,
  -4,
  -6,
  -6,
  32,
  16,
  16,
  16,
  16,
  8,
  -6,
  -4,
  -4,
  -6,
  16,
  32,
  16,
  8,
  16,
  16,
  -4,
  -6,
  -4,
  -6,
  16,
  16,
  32,
  16,
  8,
  16,
  -4,
  -6,
  -6,
  -4,
  16,
  8,
  16,
  32,
  16,
  16,
  -6,
  -4,
  -6,
  -4,
  16,
  16,
  8,
  16,
  32,
  16,
  -6,
  -6,
  -4,
  -4,
  8,
  16,
  16,
  16,
  16,
  32
];
function estimateStressError(model, displacement2, recovery, temperatureChange) {
  const nodal = nodalStressReader(model, recovery);
  const difference = new Float64Array(TET10_NODE_COUNT * COMPONENTS2);
  let errorEnergy = 0;
  let solutionEnergy = 0;
  let thermalEnergy = 0;
  const visited = visitElementStress(model, displacement2, { temperatureChange }, (element) => {
    solutionEnergy += element.energy;
    thermalEnergy += element.thermalEnergy;
    const { nodeCount, block } = element;
    for (let local = 0; local < nodeCount; local += 1) {
      const smooth = nodal(block.connectivity[element.offset + local], block.materialIndex);
      for (let component = 0; component < COMPONENTS2; component += 1) {
        const index = local * COMPONENTS2 + component;
        difference[index] = smooth[component] - element.nodeStress[index];
      }
    }
    const [mass, divisor] = nodeCount === 4 ? [TET4_MASS, 20] : [TET10_MASS, 420];
    const { youngModulus, poissonRatio } = model.materials[block.materialIndex];
    let energy = 0;
    for (let row = 0; row < nodeCount; row += 1) {
      for (let column = 0; column < nodeCount; column += 1) {
        energy += mass[row * nodeCount + column] * complementaryEnergy(difference, row * COMPONENTS2, column * COMPONENTS2, poissonRatio);
      }
    }
    errorEnergy += energy * element.volume / (divisor * youngModulus);
  });
  if (!visited.ok)
    return void 0;
  const total2 = solutionEnergy + errorEnergy;
  return {
    method: "zienkiewicz_zhu_nodal_average",
    // Free expansion leaves only rounding errors, which say nothing about the mesh.
    relativeErrorPercent: total2 > 1e-14 * thermalEnergy ? 100 * Math.sqrt(errorEnergy / total2) : 0,
    errorEnergyNorm: Math.sqrt(errorEnergy),
    solutionEnergyNorm: Math.sqrt(solutionEnergy)
  };
}
function complementaryEnergy(values, a, b, poissonRatio) {
  const normal = values[a] * values[b] + values[a + 1] * values[b + 1] + values[a + 2] * values[b + 2];
  const shear = values[a + 3] * values[b + 3] + values[a + 4] * values[b + 4] + values[a + 5] * values[b + 5];
  const trace = (values[a] + values[a + 1] + values[a + 2]) * (values[b] + values[b + 1] + values[b + 2]);
  return (1 + poissonRatio) * (normal + 2 * shear) - poissonRatio * trace;
}
function nodalStressReader(model, { nodalStress, interfaceNodalStress }) {
  const interfaceEntry = /* @__PURE__ */ new Map();
  const materials = model.materials.length;
  interfaceNodalStress?.nodes.forEach((node, entry) => {
    interfaceEntry.set(node * materials + interfaceNodalStress.materialIndices[entry], entry);
  });
  return (node, materialIndex) => {
    const entry = interfaceEntry.size > 0 ? interfaceEntry.get(node * materials + materialIndex) : void 0;
    return entry !== void 0 ? interfaceNodalStress.stress.subarray(entry * COMPONENTS2, (entry + 1) * COMPONENTS2) : nodalStress.subarray(node * COMPONENTS2, (node + 1) * COMPONENTS2);
  };
}
function smoothNodalStress(model, recovery, smoothing) {
  const iterations = Math.max(0, Math.floor(smoothing?.iterations ?? 0));
  const alpha = Math.max(0, Math.min(1, smoothing?.alpha ?? 0));
  const { nodalStress, interfaceNodalStress } = recovery;
  if (iterations <= 0 || alpha <= 0)
    return { smoothed: false, nodalStress, interfaceNodalStress };
  const materialNodes = indexMaterialNodes(model);
  const neighbors = Array.from({ length: materialNodes.count }, () => /* @__PURE__ */ new Set());
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const entries = Array.from(block.connectivity.subarray(offset, offset + nodeCount), (node) => materialNodes.entry(node, block.materialIndex));
      for (const entry of entries)
        for (const neighbor of entries)
          if (neighbor !== entry)
            neighbors[entry].add(neighbor);
    }
  }
  let current = new Float64Array(materialNodes.count * COMPONENTS2);
  current.set(nodalStress);
  if (interfaceNodalStress)
    current.set(interfaceNodalStress.stress, nodalStress.length);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = new Float64Array(current.length);
    for (let entry = 0; entry < materialNodes.count; entry += 1) {
      for (let component = 0; component < COMPONENTS2; component += 1) {
        const own = current[entry * COMPONENTS2 + component];
        let sum = own;
        for (const neighbor of neighbors[entry])
          sum += current[neighbor * COMPONENTS2 + component];
        next[entry * COMPONENTS2 + component] = (1 - alpha) * own + alpha * sum / (neighbors[entry].size + 1);
      }
    }
    current = next;
  }
  return {
    smoothed: true,
    nodalStress: current.slice(0, nodalStress.length),
    ...interfaceNodalStress ? { interfaceNodalStress: { ...interfaceNodalStress, stress: current.slice(nodalStress.length) } } : {}
  };
}
function indexMaterialNodes(model) {
  const nodes = model.counts.nodes;
  const materials = model.materials.length;
  const firstMaterial = new Int32Array(nodes).fill(-1);
  const extra = /* @__PURE__ */ new Map();
  const interfaceNodes = [];
  const interfaceMaterials = [];
  for (const block of model.elementBlocks) {
    for (const node of block.connectivity) {
      if (firstMaterial[node] === -1)
        firstMaterial[node] = block.materialIndex;
      const key = node * materials + block.materialIndex;
      if (firstMaterial[node] === block.materialIndex || extra.has(key))
        continue;
      extra.set(key, nodes + interfaceNodes.length);
      interfaceNodes.push(node);
      interfaceMaterials.push(block.materialIndex);
    }
  }
  return {
    count: nodes + interfaceNodes.length,
    entry: (node, materialIndex) => firstMaterial[node] === materialIndex ? node : extra.get(node * materials + materialIndex),
    interfaceNodes,
    interfaceMaterials
  };
}
function visitElementStress(model, displacement2, { temperatureChange, plasticStrain }, visit) {
  let index = 0;
  let firstPoint = 0;
  const none = new Float64Array(COMPONENTS2);
  const plasticAt = (point) => plasticStrain?.subarray((firstPoint + point) * COMPONENTS2, (firstPoint + point + 1) * COMPONENTS2) ?? none;
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    const d = computeLinearElasticDMatrix(model.materials[block.materialIndex]);
    const elementDisplacement = new Float64Array(nodeCount * 3);
    const nodeStress = new Float64Array(nodeCount * COMPONENTS2);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      for (let local = 0; local < nodeCount; local += 1) {
        const node = block.connectivity[offset + local];
        for (let axis = 0; axis < 3; axis += 1)
          elementDisplacement[local * 3 + axis] = displacement2[node * 3 + axis];
      }
      const thermal = temperatureChange && elementThermalStrain(model, block, offset, temperatureChange);
      let strain;
      let volume;
      let energy = 0;
      if (block.type === "Tet4") {
        const geometry = computeTet4Geometry(collectTetCoordinates(model.nodes.coordinates, block.connectivity, offset));
        if (!geometry.ok)
          return geometry;
        volume = geometry.volume;
        strain = recoverTet4Strain(geometry.gradients, elementDisplacement);
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
        const centroid = recoverTet10CentroidStrain(coordinates, elementDisplacement);
        if (!centroid.ok)
          return centroid;
        strain = centroid.strain;
        const gauss = recoverTet10GaussStrains(coordinates, elementDisplacement);
        if (!gauss.ok)
          return gauss;
        volume = gauss.volumes.reduce((sum, value) => sum + value, 0);
        const gaussStress = gauss.strains.map((gaussStrain, point) => {
          const mechanical2 = elasticPart(gaussStrain, thermal?.[point + 1] ?? 0, plasticAt(point));
          const stress2 = recoverStress(d, mechanical2);
          energy += gauss.volumes[point] * tensorWork(stress2, mechanical2);
          return stress2;
        });
        stressAtNodes(nodeStress, gaussStress, TET10_NODE_FROM_GAUSS);
        const yieldStress = plasticStrain && model.materials[block.materialIndex].hardening?.[0][1];
        if (yieldStress !== void 0 && (gaussStress.some((_, point) => plasticAt(point).some((value) => value !== 0)) || largestVonMises(nodeStress) > yieldStress)) {
          stressAtNodes(nodeStress, gaussStress, TET10_NODE_FROM_NEAREST_GAUSS);
        }
      }
      const plastic = block.type === "Tet4" ? plasticAt(0) : none.map((_, component) => (plasticAt(0)[component] + plasticAt(1)[component] + plasticAt(2)[component] + plasticAt(3)[component]) / 4);
      const mechanical = elasticPart(strain, thermal?.[0] ?? 0, plastic);
      const stress = recoverStress(d, mechanical);
      if (block.type === "Tet4") {
        energy = volume * tensorWork(stress, mechanical);
        for (let local = 0; local < nodeCount; local += 1)
          nodeStress.set(stress, local * COMPONENTS2);
      }
      const thermalEnergy = thermal ? 3 * volume * (d[0] + d[1] + d[2]) * thermal[0] ** 2 : 0;
      visit({ index, block, offset, nodeCount, volume, strain, stress, nodeStress, energy, thermalEnergy });
      index += 1;
      firstPoint += block.type === "Tet4" ? 1 : 4;
    }
  }
  return { ok: true };
}
function stressAtNodes(nodeStress, gaussStress, weights) {
  nodeStress.fill(0);
  weights.forEach((row, local) => row.forEach((weight, point) => {
    for (let component = 0; component < COMPONENTS2; component += 1)
      nodeStress[local * COMPONENTS2 + component] += weight * gaussStress[point][component];
  }));
}
function largestVonMises(stress) {
  let largest3 = 0;
  for (let start = 0; start < stress.length; start += COMPONENTS2)
    largest3 = Math.max(largest3, computeVonMisesStress(stress.subarray(start, start + COMPONENTS2)));
  return largest3;
}
function elasticPart(strain, thermal, plastic) {
  return strain.map((value, component) => value - (component < 3 ? thermal : 0) - plastic[component]);
}
function averageAtNodes(model, values) {
  const sums = new Float64Array(model.counts.nodes);
  const weights = new Float64Array(model.counts.nodes);
  let point = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = tetNodeCount(block);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const measured = nodeCount === 4 ? computeTet4Geometry(coordinates) : computeTet10Volume(coordinates);
      const volume = measured.ok ? measured.volume : 0;
      for (let local = 0; local < nodeCount; local += 1) {
        const node = block.connectivity[offset + local];
        const value = nodeCount === 4 ? values[point] : TET10_NODE_FROM_NEAREST_GAUSS[local].reduce((sum, weight, gauss) => sum + weight * values[point + gauss], 0);
        sums[node] += volume * value;
        weights[node] += volume;
      }
      point += nodeCount === 4 ? 1 : 4;
    }
  }
  return sums.map((sum, node) => weights[node] > 0 ? sum / weights[node] : 0);
}
function tensorWork(stress, strain) {
  let work = 0;
  for (let component = 0; component < COMPONENTS2; component += 1)
    work += stress[component] * strain[component];
  return work;
}
function tetNodeCount(block) {
  return block.type === "Tet4" ? 4 : TET10_NODE_COUNT;
}

// packages/solver-cpu/dist/linear-solve.js
function solveDenseLinearSystem(matrix, rhs, singularTolerance = 1e-12) {
  const n = rhs.length;
  if (matrix.length !== n * n) {
    return {
      ok: false,
      error: {
        code: "invalid-linear-system",
        message: "Dense matrix dimensions do not match RHS length."
      }
    };
  }
  const a = new Float64Array(matrix);
  const b = new Float64Array(rhs);
  for (let pivot = 0; pivot < n; pivot += 1) {
    let pivotRow = pivot;
    let pivotAbs = Math.abs(a[pivot * n + pivot]);
    for (let row = pivot + 1; row < n; row += 1) {
      const candidateAbs = Math.abs(a[row * n + pivot]);
      if (candidateAbs > pivotAbs) {
        pivotAbs = candidateAbs;
        pivotRow = row;
      }
    }
    if (pivotAbs <= singularTolerance) {
      return {
        ok: false,
        error: {
          code: "singular-system",
          message: "Dense linear system is singular or ill-conditioned."
        }
      };
    }
    if (pivotRow !== pivot) {
      for (let col = pivot; col < n; col += 1) {
        const tmp = a[pivot * n + col];
        a[pivot * n + col] = a[pivotRow * n + col];
        a[pivotRow * n + col] = tmp;
      }
      const tmpRhs = b[pivot];
      b[pivot] = b[pivotRow];
      b[pivotRow] = tmpRhs;
    }
    for (let row = pivot + 1; row < n; row += 1) {
      const factor = a[row * n + pivot] / a[pivot * n + pivot];
      a[row * n + pivot] = 0;
      for (let col = pivot + 1; col < n; col += 1) {
        a[row * n + col] -= factor * a[pivot * n + col];
      }
      b[row] -= factor * b[pivot];
    }
  }
  const solution = new Float64Array(n);
  for (let row = n - 1; row >= 0; row -= 1) {
    let value = b[row];
    for (let col = row + 1; col < n; col += 1) {
      value -= a[row * n + col] * solution[col];
    }
    solution[row] = value / a[row * n + row];
  }
  return {
    ok: true,
    solution
  };
}

// packages/solver-cpu/dist/time-policy.js
var TIME_INTEGRATION_POLICY = Object.freeze({
  /** Absolute product guard: smaller requested steps are clamped to one microsecond. */
  minimumTimeStepSeconds: 1e-6,
  /** Absolute event-comparison band retained for sub-second analysis schedules. */
  eventAbsoluteToleranceSeconds: 1e-12,
  /** Machine-relative band for large absolute time origins where an ulp exceeds the absolute band. */
  eventEpsilonMultiplier: 64
});
function boundedTimeStepSeconds(timeStepSeconds) {
  return Math.max(timeStepSeconds, TIME_INTEGRATION_POLICY.minimumTimeStepSeconds);
}
function timeComparisonToleranceSeconds(...timeValuesSeconds) {
  const finite2 = timeValuesSeconds.filter(Number.isFinite);
  const scaleSeconds = finite2.length > 1 ? Math.max(...finite2) - Math.min(...finite2) : Math.abs(finite2[0] ?? 0);
  return Math.max(TIME_INTEGRATION_POLICY.eventAbsoluteToleranceSeconds, TIME_INTEGRATION_POLICY.eventEpsilonMultiplier * Number.EPSILON * scaleSeconds);
}
function timeValuesMatch(leftSeconds, rightSeconds) {
  return Number.isFinite(leftSeconds) && Number.isFinite(rightSeconds) && Math.abs(leftSeconds - rightSeconds) <= timeComparisonToleranceSeconds(leftSeconds, rightSeconds);
}
function timeIsBeforeTarget(timeSeconds, targetSeconds) {
  return timeSeconds < targetSeconds - timeComparisonToleranceSeconds(timeSeconds, targetSeconds);
}
function timeHasReachedTarget(timeSeconds, targetSeconds) {
  return timeSeconds >= targetSeconds - timeComparisonToleranceSeconds(timeSeconds, targetSeconds);
}

// packages/solver-cpu/dist/node-layout.js
function nodeLayout(model, free, fields) {
  const { coordinates } = model.nodes;
  const quadratic2 = model.elementBlocks.filter(({ type }) => type === "Tet10");
  if (quadratic2.length === 0)
    return { fields, unknowns: free, coordinates };
  const ends = new Int32Array(coordinates.length / 3 * 2).fill(-1);
  for (const { connectivity } of quadratic2) {
    for (let element = 0; element < connectivity.length; element += TET10_NODE_COUNT) {
      TET10_EDGE_VERTICES2.forEach(([from, to], edge) => {
        const middle = connectivity[element + 4 + edge];
        ends[2 * middle] = connectivity[element + from];
        ends[2 * middle + 1] = connectivity[element + to];
      });
    }
  }
  for (const { type, connectivity } of model.elementBlocks) {
    const stride = type === "Tet10" ? TET10_NODE_COUNT : 4;
    for (let element = 0; element < connectivity.length; element += stride) {
      for (let corner = 0; corner < 4; corner += 1)
        ends.fill(-1, 2 * connectivity[element + corner], 2 * connectivity[element + corner] + 2);
    }
  }
  return { fields, unknowns: free, coordinates, ends };
}

// packages/solver-cpu/dist/facet-index.js
function facetIndex(triangles) {
  const bounds = triangles.map(({ a, b, c }) => ({
    min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
    max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])]
  }));
  function build(indices) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const index of indices)
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], bounds[index].min[axis]);
        max[axis] = Math.max(max[axis], bounds[index].max[axis]);
      }
    if (indices.length <= 8)
      return { min, max, indices };
    let splitAxis = 0;
    for (let axis = 1; axis < 3; axis += 1)
      if (max[axis] - min[axis] > max[splitAxis] - min[splitAxis])
        splitAxis = axis;
    const center = (index) => bounds[index].min[splitAxis] / 2 + bounds[index].max[splitAxis] / 2;
    indices.sort((left, right) => center(left) - center(right) || left - right);
    const middle = Math.floor(indices.length / 2);
    return { min, max, children: [build(indices.slice(0, middle)), build(indices.slice(middle))] };
  }
  return triangles.length ? build(triangles.map((_, index) => index)) : void 0;
}
function trianglesNear(spatial, box, reach) {
  const near = [];
  const visit = (node) => {
    for (let axis = 0; axis < 3; axis += 1) {
      if (node.min[axis] > box.max[axis] + reach || node.max[axis] < box.min[axis] - reach)
        return;
    }
    if ("indices" in node)
      near.push(...node.indices);
    else
      node.children.forEach(visit);
  };
  if (spatial)
    visit(spatial);
  return near;
}

// packages/solver-cpu/dist/contact-geometry.js
var LINEAR_RULE = symmetricPoints2(1 / 6, 1 / 3);
var QUADRATIC_RULE = [
  ...symmetricPoints2(0.445948490915965, 0.223381589678011),
  ...symmetricPoints2(0.091576213509771, 0.109951743655322)
];
function findContactPoints(model, pairs, faces) {
  const surfaceSets = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
  const facetsById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const coordinates = model.nodes.coordinates;
  const diagonal = modelDiagonal(coordinates);
  const constraints = [];
  const targetShares = [];
  const midsides = /* @__PURE__ */ new Map();
  const largestAdjustment = new Float64Array(pairs.length);
  let uncoveredNodes = 0;
  const readFacets = (name) => withStray(coordinates, Array.from(surfaceSets.get(name)?.facets ?? [], (id) => readFacet(coordinates, facetsById.get(id))));
  for (const [pairIndex, definition] of pairs.entries()) {
    let source = readFacets(definition.source);
    let target = readFacets(definition.target);
    if (!source.length || !target.length) {
      return failure2("missing-contact-surface", `${definition.source} to ${definition.target}: one of the two is not in the mesh. Pick the faces again.`);
    }
    if (meanSize(source) > meanSize(target))
      [source, target] = [target, source];
    const spatial = facetIndex(target);
    const search = definition.searchDistance ?? diagonal / 10;
    const before = constraints.length;
    const constraintOf = /* @__PURE__ */ new Map();
    const shares = /* @__PURE__ */ new Map();
    targetShares.push(shares);
    const surroundings = /* @__PURE__ */ new Map();
    for (const { nodes, size } of source)
      for (const node of nodes.slice(0, 3))
        addTo(surroundings, node, size ** 2 / 3);
    for (const { nodes } of [...source, ...target]) {
      for (let side = 3; side < nodes.length; side += 1)
        midsides.set(nodes[side], [nodes[side - 3], nodes[(side - 2) % 3]]);
    }
    for (const facet of source) {
      const rule = facet.nodes.length === 6 ? QUADRATIC_RULE : LINEAR_RULE;
      for (const candidate of trianglesNear(spatial, boundsOf(facet), search)) {
        const partner = target[candidate];
        if (dot6(facet.normal, partner.normal) > -0.2)
          continue;
        for (const { barycentric, weight } of overlapPoints(facet, partner, rule)) {
          const own = surfacePoint(coordinates, facet.nodes, barycentric);
          const facing = projectOnto(coordinates, partner.nodes, own.position);
          if (!facing)
            continue;
          const separation = subtract3(own.position, facing.position);
          const gap = dot6(separation, facing.normal);
          const sideways = norm2(subtract3(separation, scale2(facing.normal, gap)));
          if (sideways > 0.02 * facet.size || Math.abs(gap) > search)
            continue;
          const roundGap = faces ? gapBetweenRound(faces, facet.id, partner.id, own.position, facing.normal) : NaN;
          const pointArea = own.area * weight;
          const targetShare = clampBarycentric(facing.barycentric);
          for (let corner = 0; corner < 3; corner += 1) {
            const owner = facet.nodes[corner];
            const share = pointArea * barycentric[corner];
            let index = constraintOf.get(owner);
            if (index === void 0) {
              constraintOf.set(owner, index = constraints.length);
              constraints.push({ pair: pairIndex, owner, facets: /* @__PURE__ */ new Set(), area: 0, surroundings: surroundings.get(owner), gap: 0, roundGap: 0, size: 0, stray: 0, normal: [0, 0, 0], weights: /* @__PURE__ */ new Map() });
            }
            const constraint = constraints[index];
            constraint.area += share;
            constraint.facets.add(facet.id).add(partner.id);
            constraint.gap += share * gap;
            constraint.roundGap += share * roundGap;
            constraint.size += share * facet.size;
            constraint.stray += share * (facet.stray + partner.stray);
            for (let axis = 0; axis < 3; axis += 1)
              constraint.normal[axis] += share * facing.normal[axis];
            facet.nodes.forEach((node, local) => addTo(constraint.weights, node, share * own.shape[local]));
            partner.nodes.forEach((node, local) => addTo(constraint.weights, node, -share * facing.shape[local]));
            for (let targetCorner = 0; targetCorner < 3; targetCorner += 1) {
              const node = partner.nodes[targetCorner];
              let seen = shares.get(node);
              if (!seen)
                shares.set(node, seen = /* @__PURE__ */ new Map());
              addTo(seen, index, share * targetShare[targetCorner]);
            }
          }
        }
      }
    }
    uncoveredNodes += new Set(source.flatMap(({ nodes }) => nodes.slice(0, 3))).size - (constraints.length - before);
    if (constraints.length === before) {
      return failure2("contact-surfaces-apart", `${definition.source} and ${definition.target} are too far apart, or do not face each other.`);
    }
  }
  for (const constraint of constraints) {
    const adjust = pairs[constraint.pair].adjustDistance ?? (1e-4 * constraint.size + constraint.stray) / constraint.area;
    const gap = Math.abs(constraint.gap / constraint.area);
    if (gap === 0)
      continue;
    if (gap > adjust) {
      if (pairs[constraint.pair].adjustDistance !== void 0 || Number.isNaN(constraint.roundGap))
        continue;
      constraint.gap = constraint.roundGap;
      if (Math.abs(constraint.gap) > 1e-4 * constraint.size)
        continue;
    }
    largestAdjustment[constraint.pair] = Math.max(largestAdjustment[constraint.pair], gap);
    constraint.gap = 0;
  }
  const largestArea = constraints.reduce((largest3, constraint) => Math.max(largest3, constraint.area), 0);
  const kept = constraints.map((constraint) => constraint.area > 1e-6 * largestArea);
  const keptIndex = Int32Array.from(kept);
  for (let index = 0, next = 0; index < kept.length; index += 1)
    keptIndex[index] = kept[index] ? next++ : -1;
  const used = constraints.filter((_, index) => kept[index]);
  return {
    ok: true,
    points: {
      count: used.length,
      pair: Int32Array.from(used, (constraint) => constraint.pair),
      owner: Int32Array.from(used, (constraint) => constraint.owner),
      facets: used.map((constraint) => [...constraint.facets]),
      nodes: used.map((constraint) => Int32Array.from(constraint.weights.keys())),
      weights: used.map((constraint) => Float64Array.from(constraint.weights.values(), (weight) => weight / constraint.area)),
      normal: Float64Array.from(used.flatMap((constraint) => unit3(constraint.normal))),
      area: Float64Array.from(used, (constraint) => constraint.area),
      coverage: Float64Array.from(used, (constraint) => Math.min(1, constraint.area / constraint.surroundings)),
      gap: Float64Array.from(used, (constraint) => constraint.gap / constraint.area),
      facetSize: Float64Array.from(used, (constraint) => constraint.size / constraint.area),
      stray: Float64Array.from(used, (constraint) => constraint.stray / constraint.area),
      targetPressure: targetShares.flatMap((shares) => [...shares].flatMap(([node, seen]) => {
        const total2 = [...seen.values()].reduce((sum, share) => sum + share, 0);
        return [...seen].flatMap(([index, share]) => keptIndex[index] >= 0 && total2 > 0 ? [{ node, point: keptIndex[index], share: share / total2 }] : []);
      })),
      midsides: [...midsides].map(([node, ends]) => ({ node, ends })),
      largestAdjustment,
      uncoveredNodes
    }
  };
}
function gapBetweenRound(faces, facet, partner, point, facing) {
  const [own, other] = [faces.faceOf(facet), faces.faceOf(partner)];
  if (!own.cylinder || !other.cylinder || own.isPolygon || other.isPolygon)
    return NaN;
  const at = ontoCylinder(point, own.cylinder);
  const normal = radialAt(at, other.cylinder);
  return dot6(subtract3(at, ontoCylinder(at, other.cylinder)), normal) * (dot6(normal, facing) < 0 ? -1 : 1);
}
function readFacet(coordinates, facet) {
  const nodes = Array.from(facet.nodes);
  const [a, b, c] = nodes.map((node) => pointAt(coordinates, node));
  const scaled3 = cross3(subtract3(b, a), subtract3(c, a));
  if (facet.normal && dot6(facet.normal, scaled3) < 0) {
    const [n0, n1, n2, n01, n12, n20] = nodes;
    nodes.splice(0, nodes.length, ...nodes.length === 6 ? [n0, n2, n1, n20, n12, n01] : [n0, n2, n1]);
    return { id: facet.id, nodes, a, b: c, c: b, normal: unit3(scale2(scaled3, -1)), size: Math.sqrt(norm2(scaled3) / 2), stray: 0 };
  }
  return { id: facet.id, nodes, a, b, c, normal: unit3(scaled3), size: Math.sqrt(norm2(scaled3) / 2), stray: 0 };
}
function facetStrays(model, ids, sameSurface) {
  const wanted = new Set(ids);
  const facets = model.surfaceFacets.filter(({ id }) => wanted.has(id));
  const found2 = withStray(model.nodes.coordinates, facets.map((facet) => readFacet(model.nodes.coordinates, facet)), sameSurface);
  return new Map(facets.map(({ id, nodes }, index) => {
    const { stray, bulge, nodes: turned } = found2[index];
    return [id, { most: stray, mean: nodes[1] === turned[1] ? bulge : -bulge }];
  }));
}
var SAME_SURFACE_COSINE = Math.cos(Math.PI / 6);
function withStray(coordinates, facets, sameSurface = SAME_SURFACE_COSINE) {
  const cornerNormals = /* @__PURE__ */ new Map();
  const ownNormals = facets.map(({ nodes, normal }) => [0, 1, 2].map((corner) => {
    const own = nodes.length === 6 ? surfacePoint(coordinates, nodes, [0, 1, 2].map((other) => other === corner ? 1 : 0)).normal : normal;
    const known = cornerNormals.get(nodes[corner]);
    if (known)
      known.push(own);
    else
      cornerNormals.set(nodes[corner], [own]);
    return own;
  }));
  return facets.map((facet, index) => {
    const corners = facet.nodes.slice(0, 3).map((node) => pointAt(coordinates, node));
    const normals = ownNormals[index].map((own, corner) => {
      const sum = [0, 0, 0];
      for (const other of cornerNormals.get(facet.nodes[corner])) {
        if (dot6(own, other) > sameSurface)
          for (let axis = 0; axis < 3; axis += 1)
            sum[axis] += other[axis];
      }
      return unit3(sum);
    });
    let [stray, mean2] = [0, 0];
    for (let side = 0; side < 3; side += 1) {
      const [start, end] = [side, (side + 1) % 3];
      const chord = subtract3(corners[end], corners[start]);
      const length2 = norm2(chord);
      const turn = Math.asin(Math.min(1, Math.max(-1, dot6(subtract3(normals[end], normals[start]), chord) / (2 * length2))));
      const bulge = length2 / 2 * Math.tan(turn / 2);
      const middle = facet.nodes[side + 3];
      const outward = unit3([0, 1, 2].map((axis) => normals[start][axis] + normals[end][axis]));
      const drawn = middle === void 0 ? 0 : dot6(subtract3(pointAt(coordinates, middle), scale2([0, 1, 2].map((axis) => corners[start][axis] + corners[end][axis]), 0.5)), outward);
      mean2 += (bulge - drawn) / 3;
      stray = Math.max(stray, Math.abs(bulge - drawn) + Math.abs(bulge) ** 3 / length2 ** 2);
    }
    return { ...facet, stray, bulge: mean2 };
  });
}
function addTo(sums, key, value) {
  sums.set(key, (sums.get(key) ?? 0) + value);
}
function modelDiagonal(coordinates) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < coordinates.length; index += 1) {
    low[index % 3] = Math.min(low[index % 3], coordinates[index]);
    high[index % 3] = Math.max(high[index % 3], coordinates[index]);
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}
function surfacePoint(coordinates, nodes, barycentric) {
  const { shape, dXi, dEta } = facetShape(nodes.length, barycentric);
  const position = combine(coordinates, nodes, shape);
  const scaled3 = cross3(combine(coordinates, nodes, dXi), combine(coordinates, nodes, dEta));
  return { position, normal: unit3(scaled3), area: norm2(scaled3) / 2, shape, barycentric };
}
function overlapPoints(facet, partner, rule) {
  const edgeB = subtract3(facet.b, facet.a);
  const edgeC = subtract3(facet.c, facet.a);
  const scaled3 = cross3(edgeB, edgeC);
  const twiceArea = norm2(scaled3);
  const onFacet = (point) => {
    const offset = subtract3(point, facet.a);
    const b = dot6(cross3(offset, edgeC), facet.normal) / twiceArea;
    const c = dot6(cross3(edgeB, offset), facet.normal) / twiceArea;
    return [1 - b - c, b, c];
  };
  let polygon = [partner.a, partner.b, partner.c].map(onFacet);
  for (let corner = 0; corner < 3 && polygon.length > 0; corner += 1) {
    polygon = polygon.flatMap((point, index) => {
      const next = polygon[(index + 1) % polygon.length];
      const kept = point[corner] >= 0 ? [point] : [];
      if (point[corner] >= 0 === next[corner] >= 0)
        return kept;
      const share = point[corner] / (point[corner] - next[corner]);
      return [...kept, point.map((value, axis) => value + share * (next[axis] - value))];
    });
  }
  const points = [];
  for (let index = 1; index + 1 < polygon.length; index += 1) {
    const [p, q, r] = [polygon[0], polygon[index], polygon[index + 1]];
    const share = Math.abs((q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]));
    if (share < 1e-9)
      continue;
    for (const { barycentric: [u, v, w], weight } of rule) {
      points.push({ barycentric: [0, 1, 2].map((axis) => u * p[axis] + v * q[axis] + w * r[axis]), weight: weight * share });
    }
  }
  return points;
}
function boundsOf({ a, b, c }) {
  return {
    min: [0, 1, 2].map((axis) => Math.min(a[axis], b[axis], c[axis])),
    max: [0, 1, 2].map((axis) => Math.max(a[axis], b[axis], c[axis]))
  };
}
function projectOnto(coordinates, nodes, point) {
  let [xi, eta] = [1 / 3, 1 / 3];
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const { shape, dXi, dEta } = facetShape(nodes.length, [1 - xi - eta, xi, eta]);
    const offset = subtract3(point, combine(coordinates, nodes, shape));
    const u = combine(coordinates, nodes, dXi);
    const v = combine(coordinates, nodes, dEta);
    const [uu, uv, vv, ou, ov] = [dot6(u, u), dot6(u, v), dot6(v, v), dot6(offset, u), dot6(offset, v)];
    const determinant = uu * vv - uv * uv;
    if (!(determinant > 0))
      return void 0;
    const nextXi = Math.min(1.1, Math.max(-0.1, xi + (vv * ou - uv * ov) / determinant));
    const nextEta = Math.min(1.1, Math.max(-0.1, eta + (uu * ov - uv * ou) / determinant));
    const moved = Math.abs(nextXi - xi) + Math.abs(nextEta - eta);
    [xi, eta] = [nextXi, nextEta];
    if (moved < 1e-12)
      break;
  }
  const excess = Math.max(-xi, -eta, xi + eta - 1);
  if (excess > 0.05)
    [, xi, eta] = clampBarycentric([1 - xi - eta, xi, eta]);
  return surfacePoint(coordinates, nodes, [1 - xi - eta, xi, eta]);
}
function facetShape(nodeCount, [a, b, c]) {
  if (nodeCount < 6)
    return { shape: [a, b, c], dXi: [-1, 1, 0], dEta: [-1, 0, 1] };
  return {
    shape: [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a],
    dXi: [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c],
    dEta: [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)]
  };
}
function clampBarycentric(barycentric) {
  const clamped = barycentric.map((value) => Math.max(0, value));
  const sum = clamped[0] + clamped[1] + clamped[2];
  return [clamped[0] / sum, clamped[1] / sum, clamped[2] / sum];
}
function symmetricPoints2(t, weight) {
  const s = 1 - 2 * t;
  return [[s, t, t], [t, s, t], [t, t, s]].map((barycentric) => ({ barycentric, weight }));
}
function combine(coordinates, nodes, weights) {
  const sum = [0, 0, 0];
  for (let local = 0; local < nodes.length; local += 1) {
    for (let axis = 0; axis < 3; axis += 1)
      sum[axis] += weights[local] * coordinates[nodes[local] * 3 + axis];
  }
  return sum;
}
function meanSize(facets) {
  return facets.reduce((sum, facet) => sum + facet.size, 0) / facets.length;
}
function pointAt(coordinates, node) {
  return [coordinates[node * 3], coordinates[node * 3 + 1], coordinates[node * 3 + 2]];
}
function subtract3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale2(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}
function dot6(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function norm2(a) {
  return Math.hypot(a[0], a[1], a[2]);
}
function unit3(a) {
  return scale2(a, 1 / (norm2(a) || 1));
}
function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function failure2(code, message) {
  return { ok: false, error: { code, message } };
}

// packages/solver-cpu/dist/connections.js
function separableContacts(model) {
  return model.meshConnections.filter((connection) => connection.type === "contact" && connection.separation === true);
}
function assembleMeshConnectionStiffness(builder, model, omitSeparable = false) {
  const connections = model.meshConnections.filter((connection) => connection.type === "tie" || connection.type === "contact" && !(omitSeparable && connection.separation));
  const diagnostics = {
    connectionCount: connections.length,
    equationCount: 0,
    unmatchedSourceNodes: 0,
    formulation: "mortar-penalty",
    kinematics: "small_sliding"
  };
  if (!connections.length)
    return { ok: true, diagnostics };
  const found2 = connectedPoints(model, connections);
  if (!found2.ok)
    return found2;
  const { points } = found2;
  diagnostics.unmatchedSourceNodes = points.uncoveredNodes;
  const modulus = model.materials.reduce((largest3, material) => Math.max(largest3, material.youngModulus), 0);
  const blocks = new NodeBlocks(model.counts.nodes, 3);
  for (let point = 0; point < points.count; point += 1) {
    const connection = connections[points.pair[point]];
    const tied = connection.type === "tie";
    diagnostics.equationCount += tied ? 3 : 1;
    const stiffness2 = points.area[point] * modulus * (connection.penaltyScale ?? (tied ? 100 : 20)) / points.facetSize[point];
    const [nx, ny, nz] = points.normal.subarray(point * 3, point * 3 + 3);
    const direction = tied ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [nx * nx, nx * ny, nx * nz, ny * nx, ny * ny, ny * nz, nz * nx, nz * ny, nz * nz];
    const nodes = points.nodes[point];
    const weights = points.weights[point];
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = 0; j < nodes.length; j += 1)
        blocks.add(nodes[i], nodes[j], stiffness2 * weights[i] * weights[j], direction);
    }
  }
  blocks.writeTo(builder);
  return { ok: true, diagnostics, joint: { points, holdsSliding: (pair) => connections[pair].type === "tie" } };
}
var THERMAL_TIE_FACTOR = 1e3;
function assembleMeshConnectionConductance(builder, model) {
  const connections = model.meshConnections.filter((connection) => connection.type === "tie" || connection.type === "contact");
  if (!connections.length)
    return { ok: true };
  const found2 = connectedPoints(model, connections);
  if (!found2.ok)
    return found2;
  const { points } = found2;
  const conductivity = model.materials.reduce((largest3, material) => Math.max(largest3, material.thermalConductivity ?? 0), 0);
  const blocks = new NodeBlocks(model.counts.nodes, 1);
  for (let point = 0; point < points.count; point += 1) {
    const conductance = points.area[point] * conductivity * THERMAL_TIE_FACTOR / points.facetSize[point];
    const nodes = points.nodes[point];
    const weights = points.weights[point];
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = 0; j < nodes.length; j += 1)
        blocks.add(nodes[i], nodes[j], conductance * weights[i] * weights[j], [1]);
    }
  }
  blocks.writeTo(builder);
  return { ok: true, diagnostics: { connectionCount: connections.length, unmatchedSourceNodes: points.uncoveredNodes } };
}
function connectedPoints(model, connections) {
  const reach = defaultSearchDistance(model);
  return findContactPoints(model, connections.map((connection) => ({
    source: connection.source,
    target: connection.target,
    searchDistance: connection.searchTolerance ?? reach
  })));
}
var NodeBlocks = class {
  nodeCount;
  size;
  indexOf = /* @__PURE__ */ new Map();
  entries;
  values;
  constructor(nodeCount, size) {
    this.nodeCount = nodeCount;
    this.size = size;
    this.entries = size * size;
    this.values = new Float64Array(this.entries * 1024);
  }
  add(row, column, factor, direction) {
    const key = row * this.nodeCount + column;
    let index = this.indexOf.get(key);
    if (index === void 0) {
      index = this.indexOf.size;
      this.indexOf.set(key, index);
      if ((index + 1) * this.entries > this.values.length) {
        const larger = new Float64Array(this.values.length * 2);
        larger.set(this.values);
        this.values = larger;
      }
    }
    for (let entry = 0; entry < this.entries; entry += 1)
      this.values[index * this.entries + entry] += factor * direction[entry];
  }
  writeTo(builder) {
    for (const [key, index] of this.indexOf) {
      const [row, column] = [Math.floor(key / this.nodeCount), key % this.nodeCount];
      for (let entry = 0; entry < this.entries; entry += 1) {
        const value = this.values[index * this.entries + entry];
        if (value !== 0)
          addSparseEntry(builder, row * this.size + Math.floor(entry / this.size), column * this.size + entry % this.size, value);
      }
    }
  }
};
function defaultSearchDistance(model) {
  return 0.2 * modelDiagonal(model.nodes.coordinates) / Math.cbrt(Math.max(model.counts.elements, 1));
}

// packages/solver-cpu/dist/cad-faces.js
var ON_SURFACE = 1e-4;
var EDGE_STEPS = 16;
var PIECE_TURN = 0.4;
var SMOOTH_COSINE = Math.cos(75 * Math.PI / 180);
var CURVE_DOUBT = 0.25;
var SHOWN_CURVE_DOUBT = 0.05;
var SHOWN = 0.1;
var LAYER_DOUBT = 0.5;
var ALONG_AXIS = 0.05;
var WIDE_SIDE = 1.25;
var CadFaces = class {
  model;
  facets;
  /** The smallest surface set with a facet is the face it is on: a selection can hold several. */
  nameOfFacet = /* @__PURE__ */ new Map();
  facetsOfFace = /* @__PURE__ */ new Map();
  faces = /* @__PURE__ */ new Map();
  strays = /* @__PURE__ */ new Map();
  parts = /* @__PURE__ */ new Map();
  drawnPatches = /* @__PURE__ */ new Map();
  truePatches = /* @__PURE__ */ new Map();
  layers = /* @__PURE__ */ new Map();
  outward;
  facetsAtEdge;
  constructor(model) {
    this.model = model;
    this.facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
    for (const { name, facets } of [...model.surfaceSets].sort((one, other) => other.facets.length - one.facets.length)) {
      for (const id of facets)
        this.nameOfFacet.set(id, name);
    }
    for (const [id, name] of this.nameOfFacet) {
      const known = this.facetsOfFace.get(name);
      if (known)
        known.push(id);
      else
        this.facetsOfFace.set(name, [id]);
    }
  }
  nodesOf(facet) {
    return this.facets.get(facet).nodes;
  }
  position(node) {
    const at = this.model.nodes.coordinates;
    return [at[node * 3], at[node * 3 + 1], at[node * 3 + 2]];
  }
  /** The face that a facet is on. */
  faceOf(facet) {
    return this.face(this.nameOfFacet.get(facet));
  }
  /** The faces in a surface set, each with those of its facets that are in it and the edges around them. */
  facesOfSurface(name) {
    let parts = this.parts.get(name);
    if (!parts) {
      const byFace = /* @__PURE__ */ new Map();
      for (const id of this.model.surfaceSets.find((set) => set.name === name)?.facets ?? []) {
        const face = this.nameOfFacet.get(id);
        const known = byFace.get(face);
        if (known)
          known.push(id);
        else
          byFace.set(face, [id]);
      }
      parts = [...byFace].map(([face, facets]) => ({ ...this.face(face), facets, edges: this.edgesAround(facets) }));
      this.parts.set(name, parts);
    }
    return parts;
  }
  /** Area and middle of a facet as the mesh has it. */
  drawnPatch(facet) {
    let patch = this.drawnPatches.get(facet);
    if (!patch)
      this.drawnPatches.set(facet, patch = integrateFacet(this.model.nodes.coordinates, this.nodesOf(facet)));
    return patch;
  }
  /** The same for the piece of its face that the facet stands for. */
  truePatch(facet) {
    const { cylinder, isPolygon } = this.faceOf(facet);
    return cylinder && !isPolygon ? this.onCylinder(facet, cylinder) : this.drawnPatch(facet);
  }
  /** Undefined where the facet is on its face. */
  layerAt(facet) {
    if (!this.layers.has(facet))
      this.layers.set(facet, this.findLayer(facet));
    return this.layers.get(facet);
  }
  /** 1 for a facet that is wound to face out of the part, -1 for one that faces in. */
  outwardSign(facet) {
    return (this.outward ??= outwardSigns(this.model)).get(facet);
  }
  findLayer(facet) {
    const { cylinder, flat } = this.faceOf(facet);
    if (flat)
      return void 0;
    if (cylinder) {
      const { volume, middle } = this.onCylinder(facet, cylinder).layer;
      return volume === 0 ? void 0 : { volume: this.outwardSign(facet) * volume, middle, doubt: 0 };
    }
    const stray = this.straysAt(facet);
    if (!stray?.most)
      return void 0;
    const { area, centroid } = this.drawnPatch(facet);
    return { volume: this.outwardSign(facet) * area * stray.mean, middle: centroid, doubt: LAYER_DOUBT * area * stray.most };
  }
  onCylinder(facet, cylinder) {
    let patch = this.truePatches.get(facet);
    if (!patch)
      this.truePatches.set(facet, patch = patchOnCylinder(Array.from(this.nodesOf(facet), this.position, this), cylinder));
    return patch;
  }
  /** How far a facet can be from the face it is on, where that is no cylinder. */
  strayOf(facet) {
    return this.straysAt(facet)?.most ?? 0;
  }
  straysAt(facet) {
    const name = this.nameOfFacet.get(facet);
    if (name === void 0)
      return void 0;
    let strays = this.strays.get(name);
    if (!strays)
      this.strays.set(name, strays = facetStrays(this.model, this.face(name).facets, SMOOTH_COSINE));
    return strays.get(facet);
  }
  face(name) {
    if (name === void 0)
      return { facets: [], isRound: false, isPolygon: false };
    let face = this.faces.get(name);
    if (!face) {
      const facets = this.facetsOfFace.get(name) ?? [];
      const cylinder = this.cylinderThrough(facets);
      const flat = this.planeThrough(facets);
      face = { facets, cylinder, flat, isRound: false, isPolygon: false, ...cylinder ? this.sidesOnCylinder(facets, cylinder) : {} };
      this.faces.set(name, face);
    }
    return face;
  }
  planeThrough(facets) {
    if (!facets.length)
      return void 0;
    const [a, b, c] = [0, 1, 2].map((corner) => this.position(this.nodesOf(facets[0])[corner]));
    const normal = unit2(cross2(subtract2(b, a), subtract2(c, a)));
    const size = Math.sqrt(distance(b, a) * distance(c, a));
    const isFlat = facets.every((id) => Array.from(this.nodesOf(id)).every((node) => {
      const arm = subtract2(this.position(node), a);
      return Math.abs(dot4(arm, normal)) <= ON_SURFACE * Math.max(size, Math.hypot(...arm));
    }));
    return isFlat ? normal : void 0;
  }
  cylinderThrough(facets) {
    const cylinder = facets.length ? cylinderOnModel(this.model, facets) : void 0;
    if (!cylinder)
      return void 0;
    let [low, high, deviation] = [Infinity, -Infinity, 0];
    for (const id of facets)
      for (const { start, end, middle } of this.sidesOf(id)) {
        const height = dot4(subtract2(start, cylinder.center), cylinder.axis);
        [low, high] = [Math.min(low, height), Math.max(high, height)];
        const [inner, reach] = [axisDistance(mix(start, end, 0.5), cylinder), axisDistance(middle, cylinder)];
        deviation = Math.max(deviation, Math.abs(axisDistance(start, cylinder) - cylinder.radius), reach - cylinder.radius, inner - reach);
      }
    return deviation <= ON_SURFACE * Math.min(high - low, cylinder.radius) ? cylinder : void 0;
  }
  /** Whether facets on a cylinder are the sides of a bar of flat sides, whose corners lie on one too. That bar cannot turn in its hole. */
  sidesOnCylinder(facets, cylinder) {
    const sides = facets.map((id) => {
      const edges = this.sidesOf(id);
      const widths = edges.map(({ start, end }) => distance(radialAt(start, cylinder), radialAt(end, cylinder)));
      const isFlat = Math.min(...widths) <= ON_SURFACE && edges.every(({ start, end, middle }, index) => {
        const sagitta = cylinder.radius - axisDistance(mix(start, end, 0.5), cylinder);
        return widths[index] <= ON_SURFACE || cylinder.radius - axisDistance(middle, cylinder) > 0.5 * sagitta;
      });
      return { width: Math.max(...widths), isFlat };
    });
    const mean2 = sides.reduce((sum, { width }) => sum + width, 0) / sides.length;
    const isPolygon = sides.every(({ isFlat }) => isFlat);
    return { isPolygon, isRound: !isPolygon && !sides.some(({ isFlat, width }) => isFlat && width > WIDE_SIDE * mean2) };
  }
  /** The three sides of a facet, with their midside nodes or the middle of a straight one. */
  sidesOf(facet) {
    const nodes = this.nodesOf(facet);
    return [0, 1, 2].map((side) => {
      const [start, end] = [this.position(nodes[side]), this.position(nodes[(side + 1) % 3])];
      return { start, end, middle: nodes.length === 6 ? this.position(nodes[side + 3]) : mix(start, end, 0.5) };
    });
  }
  /** The edges around some facets of one face. */
  edgesAround(facets) {
    const own = new Set(facets);
    const chains = /* @__PURE__ */ new Map();
    for (const id of facets) {
      const nodes = this.nodesOf(id);
      for (let side = 0; side < 3; side += 1) {
        const [start, end] = [nodes[side], nodes[(side + 1) % 3]];
        const others = this.edgeFacets().get(edgeKey(start, end)).filter((other) => other !== id);
        if (others.some((other) => own.has(other)))
          continue;
        const [face, neighbour] = [this.nameOfFacet.get(id), others.length === 1 ? this.nameOfFacet.get(others[0]) : void 0];
        const isCurve = face !== void 0 && neighbour !== void 0 && face !== neighbour;
        const key = isCurve ? `${face}
${neighbour}` : edgeKey(start, end);
        let chain = chains.get(key);
        if (!chain)
          chains.set(key, chain = { edges: [], own: this.face(face), neighbour: isCurve ? this.face(neighbour) : void 0 });
        chain.edges.push({ start, end, facet: id, middle: nodes.length === 6 ? nodes[side + 3] : void 0 });
      }
    }
    return [...chains.values()].flatMap(({ edges, own: face, neighbour }) => runsOf(edges).flatMap((run) => this.readRun(run, face, neighbour)));
  }
  /** One curve, from its first edge to its last. */
  readRun(run, own, neighbour) {
    const corners = [...run.map(({ start }) => this.position(start)), this.position(run[run.length - 1].end)];
    const drawnEdges = run.map((edge) => ({ facet: edge.facet, drawn: this.drawnEdge(edge) }));
    const asDrawn = drawnEdges.map((edge) => ({ ...edge, exact: edge.drawn, stray: 0 }));
    if (!neighbour || own.isPolygon || neighbour.isPolygon || own.flat && neighbour.flat)
      return asDrawn;
    const flat = own.flat ?? neighbour.flat;
    const cylinder = own.cylinder ?? neighbour.cylinder;
    if (cylinder && flat && Math.abs(dot4(flat, cylinder.axis)) > ALONG_AXIS) {
      return drawnEdges.map((edge, index) => ({ ...edge, exact: cutThrough(cylinder, flat, corners[index], corners[index + 1]), stray: 0 }));
    }
    if (cylinder && flat)
      return drawnEdges.map((edge, index) => ({ ...edge, exact: straight(corners[index], corners[index + 1]), stray: 0 }));
    const isClosed = run.length > 2 && run[0].start === run[run.length - 1].end;
    const curve = smoothCurve(corners, isClosed);
    const isCircle = areOnOneCircle(isClosed ? corners.slice(0, -1) : corners);
    return drawnEdges.map(({ facet, drawn }, index) => {
      const guess = curve?.[index];
      const middle = mix(corners[index], corners[index + 1], 0.5);
      let exact = guess ?? drawn;
      if (cylinder)
        exact = exact.map((point) => ontoCylinder(point, cylinder));
      const top = exact[EDGE_STEPS / 2];
      const bulge = distance(top, middle);
      const isShown = distance(drawn[EDGE_STEPS / 2], top) < SHOWN * bulge;
      const stray = isCircle && !cylinder ? 0 : (isShown ? SHOWN_CURVE_DOUBT : CURVE_DOUBT) * bulge;
      return { facet, drawn, exact, stray, normal: cylinder ? radialAt(top, cylinder) : flat };
    });
  }
  drawnEdge({ start, end, middle }) {
    const [from, to] = [this.position(start), this.position(end)];
    if (middle === void 0)
      return straight(from, to);
    const between = this.position(middle);
    return steps((at) => [0, 1, 2].map((axis) => (1 - at) * (1 - 2 * at) * from[axis] + 4 * at * (1 - at) * between[axis] + at * (2 * at - 1) * to[axis]));
  }
  edgeFacets() {
    if (this.facetsAtEdge)
      return this.facetsAtEdge;
    const facets = /* @__PURE__ */ new Map();
    for (const { id, nodes } of this.model.surfaceFacets)
      for (let side = 0; side < 3; side += 1) {
        const key = edgeKey(nodes[side], nodes[(side + 1) % 3]);
        const known = facets.get(key);
        if (known)
          known.push(id);
        else
          facets.set(key, [id]);
      }
    return this.facetsAtEdge = facets;
  }
};
function edgeKey(one, other) {
  return one < other ? `${one} ${other}` : `${other} ${one}`;
}
function runsOf(edges) {
  const from = /* @__PURE__ */ new Map();
  for (const edge of edges) {
    const known = from.get(edge.start);
    if (known)
      known.push(edge);
    else
      from.set(edge.start, [edge]);
  }
  const ends = new Set(edges.map(({ end }) => end));
  const left = new Set(edges);
  const runs = [];
  for (const first of [...edges.filter(({ start }) => !ends.has(start)), ...edges]) {
    if (!left.has(first))
      continue;
    const run = [];
    for (let edge = first; edge; edge = from.get(edge.end)?.find((next) => left.has(next))) {
      run.push(edge);
      left.delete(edge);
    }
    runs.push(run);
  }
  return runs;
}
function steps(pointAt2) {
  return Array.from({ length: EDGE_STEPS + 1 }, (_, step) => pointAt2(step / EDGE_STEPS));
}
function straight(from, to) {
  return steps((at) => mix(from, to, at));
}
function cutThrough({ center, axis, radius }, normal, from, to) {
  const start = radialAt(from, { center, axis, radius });
  const side = cross2(axis, start);
  const arm = subtract2(to, center);
  const turn = Math.atan2(dot4(arm, side), dot4(arm, start));
  return steps((at) => {
    const angle = at * turn;
    const point = along(along(center, start, radius * Math.cos(angle)), side, radius * Math.sin(angle));
    return along(point, axis, dot4(subtract2(mix(from, to, at), point), normal) / dot4(axis, normal));
  });
}
function areOnOneCircle(points) {
  if (points.length < 4)
    return false;
  const farthestFrom = (point) => points.reduce((best, other) => distance(other, point) > distance(best, point) ? other : best);
  const first = farthestFrom(points[0]);
  const second = farthestFrom(first);
  const chord = unit2(subtract2(second, first));
  const offChord = (point) => {
    const arm = subtract2(point, first);
    return Math.hypot(...along(arm, chord, -dot4(arm, chord)));
  };
  const third = points.reduce((best, point) => offChord(point) > offChord(best) ? point : best);
  const size = distance(first, second);
  if (offChord(third) <= ON_SURFACE * size)
    return false;
  const [u, v] = [subtract2(second, first), subtract2(third, first)];
  const normal = unit2(cross2(u, v));
  const [uu, vv, uv] = [dot4(u, u), dot4(v, v), dot4(u, v)];
  const determinant = 2 * (uu * vv - uv * uv);
  const center = along(along(first, u, vv * (uu - uv) / determinant), v, uu * (vv - uv) / determinant);
  const radius = distance(first, center);
  return points.every((point) => Math.abs(distance(point, center) - radius) <= ON_SURFACE * size && Math.abs(dot4(subtract2(point, center), normal)) <= ON_SURFACE * size);
}
function smoothCurve(corners, isClosed) {
  const count2 = corners.length - 1;
  if (count2 < 2 || !isClosed && distance(corners[0], corners[count2]) === 0)
    return void 0;
  const chords = Array.from({ length: count2 }, (_, index) => ({ length: distance(corners[index], corners[index + 1]), direction: unit2(subtract2(corners[index + 1], corners[index])) }));
  const tangentBetween = (before, after) => unit2(along(scaled(chords[before].direction, chords[after].length), chords[after].direction, chords[before].length));
  const tangents = corners.map((_, index) => {
    if (isClosed)
      return tangentBetween((index + count2 - 1) % count2, index % count2);
    return index > 0 && index < count2 ? tangentBetween(index - 1, index) : void 0;
  });
  const mirrored = (tangent, { direction }) => along(scaled(tangent, -1), direction, 2 * dot4(tangent, direction));
  tangents[0] ??= mirrored(tangents[1], chords[0]);
  tangents[count2] ??= mirrored(tangents[count2 - 1], chords[count2 - 1]);
  return chords.map(({ length: length2, direction }, index) => {
    const [start, end] = [corners[index], corners[index + 1]];
    const handle = (tangent) => 2 * length2 / (3 * (1 + Math.max(0, dot4(tangent, direction))));
    const [leaving, arriving] = [tangents[index], tangents[index + 1]];
    const [first, second] = [along(start, leaving, handle(leaving)), along(end, arriving, -handle(arriving))];
    return steps((at) => {
      const [a, b, c, d] = [(1 - at) ** 3, 3 * at * (1 - at) ** 2, 3 * at ** 2 * (1 - at), at ** 3];
      return [0, 1, 2].map((axis) => a * start[axis] + b * first[axis] + c * second[axis] + d * end[axis]);
    });
  });
}
var TRIANGLE_RULE = [[0.445948490915965, 0.223381589678011], [0.091576213509771, 0.109951743655322]];
var facetPoints = /* @__PURE__ */ new Map();
function pointsOnFacet(nodes, pieces) {
  const key = `${nodes} ${pieces}`;
  let points = facetPoints.get(key);
  if (points)
    return points;
  points = [];
  const addPiece = (row, column, side) => {
    for (const [share, weight] of TRIANGLE_RULE)
      for (const [p, q] of [[share, share], [share, 1 - 2 * share], [1 - 2 * share, share]]) {
        const [b, c] = [(row + side * p) / pieces, (column + side * q) / pieces];
        const a = 1 - b - c;
        points.push({
          weight: weight / (2 * pieces ** 2),
          shape: nodes === 6 ? [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a] : [a, b, c],
          alongB: nodes === 6 ? [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c] : [-1, 1, 0],
          alongC: nodes === 6 ? [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)] : [-1, 0, 1]
        });
      }
  };
  for (let row = 0; row < pieces; row += 1)
    for (let column = 0; column + row < pieces; column += 1) {
      addPiece(row, column, 1);
      if (row + column + 1 < pieces)
        addPiece(row + 1, column + 1, -1);
    }
  facetPoints.set(key, points);
  return points;
}
function patchOnCylinder(nodes, cylinder) {
  const { center, axis, radius } = cylinder;
  const directions = nodes.slice(0, 3).map((node) => radialAt(node, cylinder));
  const turn = Math.acos(Math.max(-1, Math.min(1, ...directions.map((direction, index) => dot4(direction, directions[(index + 1) % 3])))));
  let [area, volume] = [0, 0];
  const moment = [0, 0, 0];
  const layerMoment = [0, 0, 0];
  const combine2 = (shares) => [0, 1, 2].map((component) => shares.reduce((sum, share, local) => sum + share * nodes[local][component], 0));
  for (const { weight, shape, alongB, alongC } of pointsOnFacet(nodes.length, Math.max(1, Math.ceil(turn / PIECE_TURN)))) {
    const point = combine2(shape);
    const height = dot4(subtract2(point, center), axis);
    const reach = axisDistance(point, cylinder);
    const radial = radialAt(point, cylinder);
    const facing = weight * dot4(cross2(combine2(alongB), combine2(alongC)), radial);
    const size = facing * radius / reach;
    const passed = facing * (radius ** 2 - reach ** 2) / (2 * reach);
    const depth = 2 / 3 * (radius ** 2 + radius * reach + reach ** 2) / (radius + reach);
    area += size;
    volume += passed;
    for (let component = 0; component < 3; component += 1) {
      const foot = center[component] + height * axis[component];
      moment[component] += size * (foot + radius * radial[component]);
      layerMoment[component] += passed * (foot + depth * radial[component]);
    }
  }
  const centroid = area ? scaled(moment, 1 / area) : nodes[0];
  return { area: Math.abs(area), centroid, layer: { volume, middle: volume ? scaled(layerMoment, 1 / volume) : centroid } };
}
function outwardSigns(model) {
  const at = model.nodes.coordinates;
  const position = (node) => [at[node * 3], at[node * 3 + 1], at[node * 3 + 2]];
  const ends = [];
  for (const { type, connectivity } of model.elementBlocks) {
    const [size, first] = [type === "Tet10" ? 10 : 4, ends[ends.length - 1]?.end ?? 0];
    ends.push({ end: first + connectivity.length / size, first, size, connectivity });
  }
  return new Map(model.surfaceFacets.map(({ id, element, nodes }) => {
    const block = ends.find(({ end }) => element < end);
    if (!block)
      return [id, 1];
    const corners = [0, 1, 2, 3].map((corner) => position(block.connectivity[(element - block.first) * block.size + corner]));
    const middle = [0, 1, 2].map((axis) => corners.reduce((sum, corner) => sum + corner[axis] / 4, 0));
    const [a, b, c] = [0, 1, 2].map((corner) => position(nodes[corner]));
    return [id, dot4(cross2(subtract2(b, a), subtract2(c, a)), subtract2(a, middle)) < 0 ? -1 : 1];
  }));
}
function stripBeside({ drawn, exact }) {
  if (drawn === exact)
    return [];
  return drawn.slice(1).map((_, step) => {
    const [a, b, c, d] = [exact[step], exact[step + 1], drawn[step + 1], drawn[step]];
    return { area: scaled(cross2(subtract2(c, a), subtract2(d, b)), 0.5), middle: mix(mix(a, b, 0.5), mix(c, d, 0.5), 0.5) };
  });
}

// packages/solver-cpu/dist/load-push.js
var NOTHING = { power: 0, doubt: 0 };
var LOAD_TOLERANCE = 1e-3;
var ROUNDING = 1e-9;
function drivesFreeMotion(model, faces, motions, terms) {
  if (!motions.length)
    return false;
  const forces = new Float64Array(model.nodes.coordinates.length);
  const loads = [];
  let applied = 0;
  for (const { name, factor } of terms) {
    const load = model.loads.find((candidate) => candidate.name === name);
    if (!load || load.type === "temperature" || factor === 0)
      continue;
    const { vector: vector2 } = assembleNodalLoadVectorWithDiagnostics(model, [name]);
    loads.push({ load, factor, vector: vector2 });
    for (let dof = 0; dof < forces.length; dof += 1)
      forces[dof] += factor * vector2[dof];
    for (let dof = 0; dof < forces.length; dof += 3)
      applied += Math.abs(factor) * Math.hypot(vector2[dof], vector2[dof + 1], vector2[dof + 2]);
  }
  return motions.some((motion) => {
    const { displacement: displacement2 } = motion;
    let [power, most, doubt] = [0, 0, 0];
    for (let dof = 0; dof < forces.length; dof += 3) {
      power += forces[dof] * displacement2[dof] + forces[dof + 1] * displacement2[dof + 1] + forces[dof + 2] * displacement2[dof + 2];
      most += Math.hypot(forces[dof], forces[dof + 1], forces[dof + 2]) * Math.hypot(displacement2[dof], displacement2[dof + 1], displacement2[dof + 2]);
    }
    for (const { load, factor, vector: vector2 } of loads) {
      const beyond = beyondForces(model, faces, motion, load, vector2);
      power += factor * beyond.power;
      doubt += Math.abs(factor) * beyond.doubt;
    }
    return Math.abs(power) > Math.max(LOAD_TOLERANCE, motion.tolerance) * most + doubt + ROUNDING * applied;
  });
}
function beyondForces(model, faces, motion, load, forces) {
  switch (load.type) {
    case "pressure":
      return load.direction ? beyondTraction(faces, motion, load.surfaceSet, scaled(unit2(load.direction), load.pressure)) : beyondPressure(faces, motion, load.surfaceSet, load.pressure);
    case "surfaceTraction":
      return beyondTraction(faces, motion, load.surfaceSet, load.traction);
    case "surfaceForce":
      return beyondForce(faces, motion, load.surfaceSet, load.totalForce);
    case "equivalentBoltPreload": {
      const force = scaled(unit2(load.axis), load.preloadForce);
      const [one, other] = [beyondForce(faces, motion, load.surfaceSetA, force), beyondForce(faces, motion, load.surfaceSetB, scaled(force, -1))];
      return { power: one.power + other.power, doubt: one.doubt + other.doubt };
    }
    case "bodyGravity":
    case "bodyForceDensity":
      return beyondWeight(model, faces, motion, load, forces);
    // These have their resultant whatever the mesh is.
    default:
      return NOTHING;
  }
}
function beyondPressure(faces, motion, surface, pressure) {
  const parts = faces.facesOfSurface(surface);
  let [power, doubt] = [0, 0];
  for (const { edges } of parts)
    for (const edge of edges) {
      const part = motion.partOf[faces.nodesOf(edge.facet)[0]];
      for (const { area, middle } of stripBeside(edge))
        power -= pressure * faces.outwardSign(edge.facet) * dot4(area, motion.at(part, middle));
      if (!edge.stray)
        continue;
      const moved = motion.at(part, middleOf(edge));
      doubt += Math.abs(pressure) * areaBeside(edge) * (edge.normal ? Math.abs(dot4(edge.normal, moved)) : Math.hypot(...moved));
    }
  return { power, doubt };
}
function tractionOn(faces, motion, surface, direction) {
  const total2 = { exact: 0, exactArea: 0, drawn: 0, drawnArea: 0, doubt: 0 };
  const parts = faces.facesOfSurface(surface);
  const alongForce = (part, point) => dot4(direction, motion.at(part, point));
  for (const { facets } of parts)
    for (const facet of facets) {
      const part = motion.partOf[faces.nodesOf(facet)[0]];
      const [drawn, exact] = [faces.drawnPatch(facet), faces.truePatch(facet)];
      total2.drawnArea += drawn.area;
      total2.drawn += drawn.area * alongForce(part, drawn.centroid);
      total2.exactArea += exact.area;
      total2.exact += exact.area * alongForce(part, exact.centroid);
    }
  const mean2 = total2.drawnArea > 0 ? total2.drawn / total2.drawnArea : 0;
  for (const { flat, cylinder, facets, edges } of parts) {
    if (!flat && !cylinder)
      for (const facet of facets)
        total2.doubt += faces.drawnPatch(facet).area * faces.strayOf(facet) * motion.turn(motion.partOf[faces.nodesOf(facet)[0]]);
    for (const edge of edges) {
      const nodes = faces.nodesOf(edge.facet);
      const part = motion.partOf[nodes[0]];
      const [a, b, c] = [0, 1, 2].map((corner) => faces.position(nodes[corner]));
      const normal = unit2(cross2(subtract2(b, a), subtract2(c, a)));
      const strip = stripBeside(cylinder && edge.drawn !== edge.exact ? { ...edge, drawn: edge.drawn.map((point) => ontoCylinder(point, cylinder)) } : edge);
      for (const { area, middle } of strip) {
        const radial = cylinder && radialAt(middle, cylinder);
        const size = dot4(area, radial ? scaled(radial, Math.sign(dot4(radial, normal))) : normal);
        if (flat || cylinder) {
          total2.exactArea += size;
          total2.exact += size * alongForce(part, middle);
        } else {
          total2.doubt += Math.abs(size * (alongForce(part, middle) - mean2));
        }
      }
      if (edge.stray)
        total2.doubt += areaBeside(edge) * Math.abs(alongForce(part, middleOf(edge)) - mean2);
    }
  }
  return total2;
}
function beyondTraction(faces, motion, surface, traction) {
  const size = Math.hypot(...traction);
  if (!(size > 0))
    return NOTHING;
  const { exact, drawn, doubt } = tractionOn(faces, motion, surface, unit2(traction));
  return { power: size * (exact - drawn), doubt: size * doubt };
}
function beyondForce(faces, motion, surface, force) {
  const size = Math.hypot(...force);
  if (!(size > 0))
    return NOTHING;
  const { exact, exactArea, drawn, drawnArea, doubt } = tractionOn(faces, motion, surface, unit2(force));
  return exactArea > 0 && drawnArea > 0 ? { power: size * (exact / exactArea - drawn / drawnArea), doubt: size * doubt / exactArea } : NOTHING;
}
function beyondWeight(model, faces, motion, load, forces) {
  const { elementBlocks, materials, elementSets } = model;
  const pull = load.type === "bodyForceDensity" ? load.forceDensity : load.acceleration;
  const direction = unit2(pull);
  const weight = /* @__PURE__ */ new Map();
  const moved = /* @__PURE__ */ new Map();
  for (let dof = 0; dof < forces.length; dof += 3) {
    const share = forces[dof] * direction[0] + forces[dof + 1] * direction[1] + forces[dof + 2] * direction[2];
    if (!share)
      continue;
    const part = motion.partOf[dof / 3];
    weight.set(part, (weight.get(part) ?? 0) + share);
    moved.set(part, (moved.get(part) ?? 0) + share * dot4(direction, motion.at(part, faces.position(dof / 3))));
  }
  const ends = elementBlocks.reduce((sums, block) => [...sums, (sums[sums.length - 1] ?? 0) + block.connectivity.length / (block.type === "Tet10" ? 10 : 4)], []);
  const loaded = load.type === "bodyForceDensity" ? new Set(elementSets.find(({ name }) => name === load.elementSet)?.elements) : void 0;
  const missing = /* @__PURE__ */ new Map();
  for (const { id, element, nodes } of model.surfaceFacets) {
    const part = motion.partOf[nodes[0]];
    if (loaded && !loaded.has(element) || !weight.get(part) || !motion.turn(part))
      continue;
    const layer = faces.layerAt(id);
    if (!layer)
      continue;
    const density = load.type === "bodyForceDensity" ? 1 : materials[elementBlocks[ends.findIndex((end) => element < end)]?.materialIndex]?.density ?? 0;
    const heaviness = density * Math.hypot(...pull);
    const lever = dot4(direction, motion.at(part, layer.middle)) - moved.get(part) / weight.get(part);
    const sum = missing.get(part) ?? { weight: 0, power: 0, doubt: 0 };
    missing.set(part, { weight: sum.weight + heaviness * layer.volume, power: sum.power + heaviness * layer.volume * lever, doubt: sum.doubt + heaviness * layer.doubt * Math.abs(lever) });
  }
  const total2 = { power: 0, doubt: 0 };
  for (const [part, { weight: more, power, doubt }] of missing) {
    const share = weight.get(part) / (weight.get(part) + more);
    total2.power += share * power;
    total2.doubt += share * doubt;
  }
  return total2;
}
var middleOf = ({ exact }) => exact[exact.length >> 1];
function areaBeside({ exact, stray }) {
  return 2 / 3 * stray * distance(exact[0], exact[exact.length - 1]);
}

// packages/solver-cpu/dist/units.js
function stressToMpaScale(model) {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 : 1 / 1e6;
}
function stressToPaScale(model) {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1e6 : 1;
}
function lengthToMmScale(model) {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 : 1e3;
}
function lengthToMScale(model) {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 / 1e3 : 1;
}

// packages/solver-cpu/dist/volume.js
var solidMeshes = /* @__PURE__ */ new WeakMap();
function solidMeshOf(model) {
  const known = solidMeshes.get(model);
  if (known !== void 0)
    return known;
  const solid = buildSolidMesh(model);
  solidMeshes.set(model, solid);
  return solid;
}
function buildSolidMesh(model) {
  const owned = solverVolumeWithOwners(model);
  if (!owned)
    return null;
  const { volumeMesh, nodeMap, nodeBlocks } = owned;
  const materials = nodeBlocks.map((block) => model.elementBlocks[block].materialIndex);
  const scale4 = stressToMpaScale(model);
  const yieldStrengths2 = Float32Array.from(materials, (material) => (model.materials[material].yieldStrength ?? 0) * scale4);
  return {
    mesh: yieldStrengths2.some((value) => value > 0) ? { ...volumeMesh, yieldStrengths: yieldStrengths2 } : volumeMesh,
    nodeMap,
    materials
  };
}
function volumeScalar({ nodeMap }, field2, values, scale4 = 1) {
  return { ...field2, values: Float32Array.from(nodeMap, (modelNode) => values[modelNode] * scale4) };
}
function volumeVectors({ nodeMap }, field2, vectors, scale4, magnitudes) {
  const values = new Float32Array(nodeMap.length);
  const displacement2 = new Float32Array(nodeMap.length * 3);
  nodeMap.forEach((modelNode, node) => {
    const from = modelNode * 3;
    values[node] = (magnitudes ? magnitudes[modelNode] : Math.hypot(vectors[from], vectors[from + 1], vectors[from + 2])) * scale4;
    for (let axis = 0; axis < 3; axis += 1)
      displacement2[node * 3 + axis] = vectors[from + axis] * scale4;
  });
  return { field: { ...field2, values }, displacement: displacement2 };
}
function volumeVonMises(model, { nodeMap, materials }, at) {
  const scale4 = stressToMpaScale(model);
  return {
    type: "stress",
    component: "von_mises",
    units: "MPa",
    values: Float32Array.from(nodeMap, (modelNode, node) => at(modelNode, materials[node]) * scale4)
  };
}
function volumeStressMeasures(model, solid, stressAt) {
  const scale4 = stressToMpaScale(model);
  const measure = (component) => ({ type: "stress", component, units: "MPa", values: new Float32Array(solid.nodeMap.length) });
  const max = measure("principal_max");
  const min = measure("principal_min");
  const shear = measure("max_shear");
  solid.nodeMap.forEach((modelNode, node) => {
    const principal = computePrincipalStressMeasures(stressAt(modelNode, solid.materials[node]));
    max.values[node] = principal.principalMax * scale4;
    min.values[node] = principal.principalMin * scale4;
    shear.values[node] = principal.maxShear * scale4;
  });
  return [volumeVonMises(model, solid, (node, material) => computeVonMisesStress(stressAt(node, material))), max, min, shear];
}
function modesVolume(model, modes) {
  const solid = solidMeshOf(model);
  if (!solid)
    return {};
  const states = modes.map(({ modeIndex, shape }) => {
    const { field: field2, displacement: displacement2 } = volumeVectors(solid, { type: "mode_shape", units: "normalized" }, shape, 1);
    return { modeIndex, fields: [field2], displacement: displacement2 };
  });
  return { volume: { mesh: solid.mesh, states } };
}

// packages/solver-cpu/dist/results.js
var SOLVER_CPU_VERSION = "0.1.5";
var TRANSIENT_VOLUME_BYTES = 64e6;
function staticCoreResultFromSolve(model, result, diagnostics) {
  const surface = surfaceByMaterial(model);
  const surfaceStress = recoverSurfaceStress(model, surface.surfaceMesh, surface.surfaceMaterials, result, diagnostics.visualizationSmoothing);
  return structuralCoreResult(model, surface, {
    solver: "opencae-core-sparse-tet",
    displacement: result.displacement,
    reactionForce: result.reactionForce,
    elementStress: result,
    surfaceStress,
    volumeStress: (solid) => volumeStressMeasures(model, solid, surfaceStress.stressAt),
    diagnostics
  });
}
function harmonicCoreResultFromSolve(model, { points, fields: [field2], diagnostics }) {
  const { surfaceMesh, surfaceMaterials } = surfaceByMaterial(model);
  const inPhase = nodalStressReader(model, field2.stress.real);
  const behind = nodalStressReader(model, field2.stress.quadrature);
  const amplitudeAt = (node, material) => cyclicVonMises(inPhase(node, material), behind(node, material));
  const lengthScale = lengthToMmScale(model);
  const result = structuralCoreResult(model, { surfaceMesh, surfaceMaterials }, {
    solver: "opencae-core-harmonic-tet",
    displacement: field2.shape,
    displacementMagnitude: field2.displacementAmplitude,
    reactionForce: field2.reactionForce,
    elementStress: field2.elementStress,
    surfaceStress: {
      vonMises: Float64Array.from(surfaceMesh.nodeMap, (node, index) => amplitudeAt(node, surfaceMaterials[index])),
      source: "volume_weighted_nodal_recovery"
    },
    volumeStress: (solid) => [volumeVonMises(model, solid, amplitudeAt)],
    diagnostics: { id: "harmonic-solve-diagnostics", ...diagnostics }
  });
  result.analysisType = "harmonic_response";
  result.summary.frequencyResponse = {
    analysisType: "harmonic_response",
    method: "mode_superposition",
    dampingRatio: diagnostics.dampingRatio,
    minimumHz: points[0].frequencyHz,
    maximumHz: points[points.length - 1].frequencyHz,
    frequenciesHz: points.map((point) => point.frequencyHz),
    displacementAmplitudes: points.map((point) => point.peakDisplacement * lengthScale),
    displacementUnits: "mm",
    peakFrequencyHz: field2.frequencyHz,
    modeFrequenciesHz: diagnostics.modeFrequenciesHz,
    ...diagnostics.warning ? { warning: diagnostics.warning } : {}
  };
  return result;
}
function nonlinearCoreResultFromSolve(model, result, { nonlinear }) {
  const base = staticResult(result);
  const surfaceMesh = base.surfaceMesh;
  const provenance = coreProvenance(model, "opencae-core-nonlinear-tet");
  const onSurface = (values, scale4) => surfaceMesh.nodeMap.map((node) => values[node] * scale4);
  const fields = [...base.fields];
  let { volume } = base;
  if (result.contactPressure) {
    fields.push(createCoreResultField({
      id: "contact-pressure-surface",
      type: "contact_pressure",
      location: "node",
      values: onSurface(result.contactPressure, stressToMpaScale(model)),
      units: "MPa",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "mortar_contact_pressure"
    }));
  }
  if (result.plasticStrain) {
    fields.push(createCoreResultField({
      id: "plastic-strain-surface",
      type: "plastic_strain",
      location: "node",
      values: onSurface(result.plasticStrain, 1),
      units: "ratio",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "volume_weighted_equivalent_plastic_strain"
    }));
    const solid = solidMeshOf(model);
    if (volume && solid) {
      const strain = volumeScalar(solid, { type: "plastic_strain", units: "ratio" }, result.plasticStrain);
      volume = { ...volume, states: volume.states.map((state) => ({ ...state, fields: [...state.fields, strain] })) };
    }
  }
  const length2 = lengthToMmScale(model);
  return {
    ...base,
    fields,
    ...volume ? { volume } : {},
    ...result.elementPlasticStrain ? { elementPeaks: { plasticStrain: result.elementPlasticStrain } } : {},
    provenance,
    diagnostics: [
      ...base.diagnostics.map((entry) => isCoreSolveDiagnostics(entry) ? { ...entry, solverMethod: provenance.solver } : entry),
      { id: "nonlinear-solve-diagnostics", ...nonlinear }
    ],
    summary: {
      ...base.summary,
      provenance,
      nonlinear: {
        loadSteps: nonlinear.loadSteps.length,
        loadFraction: nonlinear.loadFraction,
        ...nonlinear.contact ? {
          contacts: nonlinear.contact.pairs.map((pair) => ({
            source: pair.source,
            target: pair.target,
            force: pair.force,
            normalForce: pair.normalForce,
            ...pair.frictionForce ? { frictionForce: pair.frictionForce } : {},
            areaInContact: pair.areaInContact * length2 ** 2,
            totalArea: pair.totalArea * length2 ** 2,
            maximumPressure: pair.maximumPressure * stressToMpaScale(model),
            maximumGap: pair.maximumGap * length2,
            ...pair.slidingFraction !== void 0 ? { slidingFraction: pair.slidingFraction } : {}
          }))
        } : {},
        ...nonlinear.plasticity ? {
          plasticity: {
            maxPlasticStrain: nonlinear.plasticity.maxPlasticStrain,
            yieldedElements: nonlinear.plasticity.yieldedElements,
            elementCount: model.counts.elements
          }
        } : {},
        loadStepHistory: nonlinear.loadSteps.map(({ loadFraction, maxDisplacement, maxPlasticStrain }) => ({
          loadFraction,
          maxDisplacement: maxDisplacement * length2,
          ...maxPlasticStrain !== void 0 ? { maxPlasticStrain } : {}
        })),
        ...nonlinear.warning ? { warning: nonlinear.warning } : {}
      }
    }
  };
}
function staticResult(result) {
  if (!result.coreResult)
    throw new Error("A static solution must carry its core result.");
  return result.coreResult;
}
function isCoreSolveDiagnostics(entry) {
  return typeof entry === "object" && entry !== null && entry.id === "core-solve-diagnostics";
}
var ELEMENT_PEAK_SOURCE = "element_peak_von_mises";
function structuralCoreResult(model, { surfaceMesh, surfaceMaterials }, solution) {
  const { displacement: displacement2, elementStress, surfaceStress } = solution;
  const peakStress = elementStress.vonMisesPeak ?? elementStress.vonMises;
  const rawMaxStress = maxAbs(peakStress);
  const safetyFactor = computeSafetyFactor(model, peakStress);
  const provenance = coreProvenance(model, solution.solver);
  const rawMaxDisplacement = solution.displacementMagnitude ? maxAbs(solution.displacementMagnitude) : maxNodeVectorNorm(displacement2);
  const reactionForce = vectorSumMagnitude(solution.reactionForce);
  const displacementScale = lengthToMmScale(model);
  const stressScale = stressToMpaScale(model);
  const displayMaxStress = rawMaxStress * stressScale;
  const displayMaxDisplacement = rawMaxDisplacement * displacementScale;
  const magnitude = solution.displacementMagnitude;
  const displacementSurfaceField = createCoreResultField({
    id: "displacement-surface",
    type: "displacement",
    location: "node",
    values: magnitude ? surfaceMesh.nodeMap.map((node) => magnitude[node] * displacementScale) : surfaceVectorMagnitudes(surfaceMesh, displacement2, displacementScale),
    vectors: surfaceNodeVectors(surfaceMesh, displacement2, displacementScale),
    units: "mm",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: "surface_displacement_vector"
  });
  const stressSurfaceField = createCoreResultField({
    id: "stress-surface",
    type: "stress",
    component: "von_mises",
    location: "node",
    values: scaleValues(surfaceStress.vonMises, stressScale),
    ...surfaceStress.tensors ? { tensorValues: scaleValues(surfaceStress.tensors, stressScale) } : {},
    units: "MPa",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: surfaceStress.source,
    engineeringSource: "raw_element_von_mises"
  });
  const fields = [
    displacementSurfaceField,
    stressSurfaceField,
    ...surfaceStress.tensors ? principalStressSurfaceFields(surfaceMesh, surfaceStress.tensors, stressScale) : [],
    createCoreResultField({
      id: "stress-von-mises-element",
      type: "stress",
      component: "von_mises",
      location: "element",
      values: scaleValues(peakStress, stressScale),
      units: "MPa",
      meshRef: "solver-volume",
      engineeringSource: ELEMENT_PEAK_SOURCE
    })
  ];
  if (hasYieldStrength(model)) {
    fields.push(createCoreResultField({
      id: "safety-factor",
      type: "safety_factor",
      location: "element",
      values: safetyFactor,
      units: "ratio",
      meshRef: "solver-volume",
      engineeringSource: ELEMENT_PEAK_SOURCE
    }), createCoreResultField({
      id: "safety-factor-surface",
      type: "safety_factor",
      location: "node",
      values: nodalSafetyFactorValues(yieldStrengths(model, surfaceMaterials), surfaceStress.vonMises),
      units: "ratio",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "nodal_yield_over_recovered_von_mises",
      engineeringSource: "raw_element_von_mises"
    }));
  }
  const stressDiagnostic = stressVisualizationDiagnostic(model, surfaceMesh, stressSurfaceField, displacementSurfaceField, solution.reactionForce, displayMaxStress);
  const coreDiagnostics = coreSolveDiagnostics(model, provenance, surfaceMesh, stressDiagnostic, solution.reactionForce, rawMaxStress, rawMaxDisplacement);
  const resultDiagnostics = [{ ...solution.diagnostics }, coreDiagnostics, stressDiagnostic];
  if (rawMaxDisplacement === 0 && reactionForce > 1e-12) {
    resultDiagnostics.push({
      id: "zero-displacement-nonzero-load",
      severity: "warning",
      source: "solver",
      message: "Displacement is exactly zero even though the solved reaction force is nonzero."
    });
  }
  const coreResult = {
    summary: {
      maxStress: displayMaxStress,
      maxStressUnits: "MPa",
      maxDisplacement: displayMaxDisplacement,
      maxDisplacementUnits: "mm",
      safetyFactor: positiveMin(safetyFactor),
      reactionForce,
      reactionForceUnits: "N",
      provenance,
      ...peakLocationsEntry(staticPeakSurfaceLocations(model, surfaceMesh, { displacement: displacement2, ...elementStress }, surfaceMaterials))
    },
    fields,
    surfaceMesh,
    ...structuralVolume(model, solution),
    diagnostics: resultDiagnostics,
    provenance,
    artifacts: {
      rawUnits: model.coordinateSystem.solverUnits,
      rawMaxStress,
      rawMaxDisplacement,
      rawElementVonMises: Array.from(elementStress.vonMises)
    }
  };
  assertProductionSurfaceFieldInvariant(coreResult, { requireDisplacementVectors: true });
  return coreResult;
}
function structuralVolume(model, solution) {
  const solid = solidMeshOf(model);
  if (!solid)
    return {};
  const { field: field2, displacement: displacement2 } = volumeVectors(solid, { type: "displacement", units: "mm" }, solution.displacement, lengthToMmScale(model), solution.displacementMagnitude);
  return { volume: { mesh: solid.mesh, states: [{ fields: [...solution.volumeStress(solid), field2], displacement: displacement2 }] } };
}
function dynamicCoreResultFromSolve(model, result, diagnostics) {
  const { surfaceMesh, surfaceMaterials } = surfaceByMaterial(model);
  const provenance = coreProvenance(model, "opencae-core-mdof-tet");
  const fields = [];
  let latestSurfaceVonMises = [];
  let latestSurfaceDisplacement = [];
  let latestStressSurfaceField;
  let latestDisplacementSurfaceField;
  const displacementScale = lengthToMmScale(model);
  const stressScale = stressToMpaScale(model);
  const surfaceYield = hasYieldStrength(model) ? yieldStrengths(model, surfaceMaterials) : void 0;
  let peakFrame;
  for (const frame of result.frames) {
    const surfaceDisplacement = surfaceVectorMagnitudes(surfaceMesh, frame.displacement.values, displacementScale);
    const surfaceDisplacementVectors = surfaceNodeVectors(surfaceMesh, frame.displacement.values, displacementScale);
    const surfaceVelocity = surfaceVectorMagnitudes(surfaceMesh, frame.velocity.values, displacementScale);
    const surfaceAcceleration = surfaceVectorMagnitudes(surfaceMesh, frame.acceleration.values, displacementScale);
    const surfaceStress = recoverSurfaceStress(model, surfaceMesh, surfaceMaterials, { nodalStress: frame.nodalStress.values, interfaceNodalStress: frame.interfaceNodalStress }, diagnostics.visualizationSmoothing);
    const surfaceVonMises = scaleValues(surfaceStress.vonMises, stressScale);
    const peakSurfaceStress = maxAbs(surfaceStress.vonMises);
    if (!peakFrame || peakSurfaceStress > peakFrame.surfaceStress)
      peakFrame = { frame, surfaceStress: peakSurfaceStress };
    latestSurfaceVonMises = surfaceVonMises;
    latestSurfaceDisplacement = surfaceDisplacement;
    const displacementSurfaceField = createCoreResultField({
      id: `frame-${frame.frameIndex}-displacement-surface`,
      type: "displacement",
      location: "node",
      values: surfaceDisplacement,
      vectors: surfaceDisplacementVectors,
      units: "mm",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: "surface_displacement_vector"
    });
    const stressSurfaceField = createCoreResultField({
      id: `frame-${frame.frameIndex}-stress-surface`,
      type: "stress",
      component: "von_mises",
      location: "node",
      values: surfaceVonMises,
      tensorValues: scaleValues(surfaceStress.tensors, stressScale),
      units: "MPa",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: surfaceStress.source,
      engineeringSource: "raw_element_von_mises"
    });
    latestDisplacementSurfaceField = displacementSurfaceField;
    latestStressSurfaceField = stressSurfaceField;
    fields.push(displacementSurfaceField, createCoreResultField({
      id: `frame-${frame.frameIndex}-velocity`,
      type: "velocity",
      location: "node",
      values: surfaceVelocity,
      units: "mm/s",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: "surface_velocity_magnitude"
    }), createCoreResultField({
      id: `frame-${frame.frameIndex}-acceleration`,
      type: "acceleration",
      location: "node",
      values: surfaceAcceleration,
      units: "mm/s^2",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: "surface_acceleration_magnitude"
    }), stressSurfaceField, ...principalStressSurfaceFields(surfaceMesh, surfaceStress.tensors, stressScale, {
      idPrefix: `frame-${frame.frameIndex}-`,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds
    }), createCoreResultField({
      id: `frame-${frame.frameIndex}-stress-von-mises-element`,
      type: "stress",
      component: "von_mises",
      location: "element",
      values: scaleValues((frame.vonMisesPeak ?? frame.vonMises).values, stressScale),
      units: "MPa",
      meshRef: "solver-volume",
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      engineeringSource: ELEMENT_PEAK_SOURCE
    }));
    if (surfaceYield !== void 0) {
      fields.push(createCoreResultField({
        id: `frame-${frame.frameIndex}-safety-factor`,
        type: "safety_factor",
        location: "element",
        values: frame.safety_factor.values,
        units: "ratio",
        meshRef: "solver-volume",
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds,
        engineeringSource: ELEMENT_PEAK_SOURCE
      }), createCoreResultField({
        id: `frame-${frame.frameIndex}-safety-factor-surface`,
        type: "safety_factor",
        location: "node",
        values: nodalSafetyFactorValues(surfaceYield, surfaceStress.vonMises),
        units: "ratio",
        surfaceMeshRef: surfaceMesh.id,
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds,
        visualizationSource: "nodal_yield_over_recovered_von_mises",
        engineeringSource: "raw_element_von_mises"
      }));
    }
  }
  const latestReactionForce = result.frames.at(-1)?.reactionForce;
  const rawMaxDisplacement = diagnostics.peakDisplacement;
  const rawMaxStress = diagnostics.maxVonMisesStress;
  const displayMaxStress = rawMaxStress * stressScale;
  const displayMaxDisplacement = rawMaxDisplacement * displacementScale;
  const stressDiagnostic = stressVisualizationDiagnostic(model, surfaceMesh, latestStressSurfaceField ?? createCoreResultField({
    id: "stress-surface-empty",
    type: "stress",
    component: "von_mises",
    location: "node",
    values: latestSurfaceVonMises,
    units: "MPa",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: diagnostics.visualizationSmoothing && (diagnostics.visualizationSmoothing.iterations ?? 0) > 0 && (diagnostics.visualizationSmoothing.alpha ?? 0) > 0 ? "volume_weighted_nodal_recovery_laplacian_smoothed" : "volume_weighted_nodal_recovery",
    engineeringSource: "raw_element_von_mises"
  }), latestDisplacementSurfaceField ?? createCoreResultField({
    id: "displacement-surface-empty",
    type: "displacement",
    location: "node",
    values: latestSurfaceDisplacement,
    units: "mm",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: "surface_displacement_vector"
  }), latestReactionForce, displayMaxStress);
  const coreResult = {
    summary: {
      maxStress: displayMaxStress,
      maxStressUnits: "MPa",
      maxDisplacement: displayMaxDisplacement,
      maxDisplacementUnits: "mm",
      safetyFactor: diagnostics.minSafetyFactor,
      reactionForce: result.frames.length > 0 ? vectorSumMagnitude(latestReactionForce) : 0,
      reactionForceUnits: "N",
      provenance,
      transient: {
        frameCount: diagnostics.frameCount,
        analysisType: "dynamic_structural",
        integrationMethod: "newmark_average_acceleration",
        dampingRatio: diagnostics.dampingRatio,
        startTime: diagnostics.startTime,
        endTime: diagnostics.endTime,
        timeStep: diagnostics.timeStep,
        outputInterval: diagnostics.outputInterval,
        loadProfile: diagnostics.loadProfile,
        peakDisplacement: displayMaxDisplacement,
        peakDisplacementTimeSeconds: peakDisplacementTime(result),
        peakVelocity: diagnostics.peakVelocity * displacementScale,
        peakAcceleration: diagnostics.peakAcceleration * displacementScale,
        ...diagnostics.peakStressTimeSeconds !== void 0 ? { peakStressTimeSeconds: diagnostics.peakStressTimeSeconds } : {},
        ...diagnostics.peakSupportForce !== void 0 ? { peakReactionForce: diagnostics.peakSupportForce, peakReactionTimeSeconds: diagnostics.peakSupportForceTimeSeconds } : {}
      }
    },
    fields,
    ...result.elementPeaks ? {
      elementPeaks: {
        vonMises: scaleValues(result.elementPeaks.vonMises, stressScale),
        ...surfaceYield ? { safetyFactor: Array.from(result.elementPeaks.safetyFactor) } : {},
        timeSeconds: Array.from(result.elementPeaks.timeSeconds)
      }
    } : {},
    surfaceMesh,
    ...transientVolume(model, result.frames, peakFrame?.frame, diagnostics.visualizationSmoothing),
    diagnostics: [
      { ...diagnostics },
      coreSolveDiagnostics(model, provenance, surfaceMesh, stressDiagnostic, latestReactionForce, rawMaxStress, rawMaxDisplacement),
      stressDiagnostic
    ],
    provenance,
    artifacts: {
      rawUnits: model.coordinateSystem.solverUnits,
      rawMaxStress,
      rawMaxDisplacement
    }
  };
  if (latestStressSurfaceField && latestDisplacementSurfaceField) {
    assertProductionSurfaceFieldInvariant(coreResult, {
      stressFieldId: latestStressSurfaceField.id,
      displacementFieldId: latestDisplacementSurfaceField.id,
      requireDisplacementVectors: true
    });
  }
  return coreResult;
}
function transientVolume(model, frames, peakFrame, smoothing) {
  const solid = solidMeshOf(model);
  if (!solid || !peakFrame)
    return {};
  const floatsPerNode = 5;
  const bytes = frames.length * solid.nodeMap.length * floatsPerNode * Float32Array.BYTES_PER_ELEMENT;
  const kept = bytes <= TRANSIENT_VOLUME_BYTES ? frames : [peakFrame];
  const states = kept.map((frame) => {
    const stressAt = nodalStressReader(model, smoothNodalStress(model, { nodalStress: frame.nodalStress.values, interfaceNodalStress: frame.interfaceNodalStress }, smoothing));
    const { field: field2, displacement: displacement2 } = volumeVectors(solid, { type: "displacement", units: "mm" }, frame.displacement.values, lengthToMmScale(model));
    return {
      frameIndex: frame.frameIndex,
      fields: [volumeVonMises(model, solid, (node, material) => computeVonMisesStress(stressAt(node, material))), field2],
      displacement: displacement2
    };
  });
  return { volume: { mesh: solid.mesh, states } };
}
function surfaceByMaterial(model) {
  const { surfaceMesh, nodeBlocks } = solverSurfaceWithOwners(model);
  return { surfaceMesh, surfaceMaterials: nodeBlocks.map((block) => model.elementBlocks[block].materialIndex) };
}
function recoverSurfaceStress(model, surfaceMesh, surfaceMaterials, nodal, smoothing) {
  const displayed = smoothNodalStress(model, nodal, smoothing);
  const stressAt = nodalStressReader(model, displayed);
  const tensors = new Float64Array(surfaceMesh.nodeMap.length * 6);
  const vonMises = new Float64Array(surfaceMesh.nodeMap.length);
  surfaceMesh.nodeMap.forEach((volumeNode, surfaceNode) => {
    assertValidSurfaceVolumeNode(surfaceMesh, volumeNode, surfaceNode);
    const stress = stressAt(volumeNode, surfaceMaterials[surfaceNode]);
    if (stress.length !== 6 || !stress.every(Number.isFinite)) {
      throw new Error(`Surface stress cannot read volume node ${volumeNode} for surface node ${surfaceNode}.`);
    }
    tensors.set(stress, surfaceNode * 6);
    vonMises[surfaceNode] = computeVonMisesStress(stress);
  });
  return {
    tensors,
    vonMises,
    stressAt,
    source: displayed.smoothed ? "volume_weighted_nodal_recovery_laplacian_smoothed" : "volume_weighted_nodal_recovery"
  };
}
function principalStressSurfaceFields(surfaceMesh, surfaceTensors, stressScale, metadata = {}) {
  const measures = surfaceMesh.nodeMap.map((_volumeNode, surfaceNode) => computePrincipalStressMeasures(surfaceTensors.subarray(surfaceNode * 6, surfaceNode * 6 + 6)));
  const shared2 = {
    type: "stress",
    location: "node",
    units: "MPa",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: "volume_weighted_recovered_stress_tensor",
    engineeringSource: "combined_or_recovered_stress_tensor",
    ...metadata.frameIndex !== void 0 ? { frameIndex: metadata.frameIndex } : {},
    ...metadata.timeSeconds !== void 0 ? { timeSeconds: metadata.timeSeconds } : {}
  };
  const idPrefix = metadata.idPrefix ?? "";
  return [
    createCoreResultField({ ...shared2, id: `${idPrefix}stress-principal-max-surface`, component: "principal_max", values: measures.map((measure) => measure.principalMax * stressScale) }),
    createCoreResultField({ ...shared2, id: `${idPrefix}stress-principal-min-surface`, component: "principal_min", values: measures.map((measure) => measure.principalMin * stressScale) }),
    createCoreResultField({ ...shared2, id: `${idPrefix}stress-max-shear-surface`, component: "max_shear", values: measures.map((measure) => measure.maxShear * stressScale) })
  ];
}
function modalCoreResultFromSolve(model, result, diagnostics) {
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const provenance = coreProvenance(model, "opencae-core-modal-tet");
  const fields = result.modes.map((mode) => modeShapeField(surfaceMesh, mode, { frequencyHz: mode.frequencyHz, eigenvalue: mode.eigenvalue }, "normalized_modal_eigenvector"));
  const warning = [diagnostics.partialConvergenceWarning, diagnostics.precisionLimitWarning].filter((message) => Boolean(message)).join(" ");
  return {
    analysisType: "modal_analysis",
    summary: {
      analysisType: "modal_analysis",
      requestedModeCount: diagnostics.requestedModeCount,
      convergedModeCount: result.modes.length,
      modes: result.modes.map((mode) => ({
        modeIndex: mode.modeIndex,
        frequencyHz: mode.frequencyHz,
        eigenvalue: mode.eigenvalue,
        scaledResidual: mode.scaledResidual,
        fieldId: `mode-${mode.modeIndex}-shape`
      })),
      ...result.massParticipation ? { massParticipation: result.massParticipation } : {},
      ...warning ? { warning } : {},
      provenance
    },
    fields,
    surfaceMesh,
    ...modesVolume(model, result.modes),
    diagnostics: [{ id: "modal-solve-diagnostics", ...diagnostics }],
    provenance,
    artifacts: { rawUnits: model.coordinateSystem.solverUnits }
  };
}
function bucklingCoreResultFromSolve(model, { modes, reference, diagnostics }) {
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const provenance = coreProvenance(model, "opencae-core-buckling-tet");
  const peakStress = reference.vonMisesPeak ?? reference.vonMises;
  const yieldLoadFactor = positiveMin(computeSafetyFactor(model, peakStress));
  return {
    analysisType: "linear_buckling",
    summary: {
      analysisType: "linear_buckling",
      requestedModeCount: diagnostics.requestedModeCount,
      convergedModeCount: modes.length,
      modes: modes.map(({ modeIndex, loadFactor, scaledResidual }) => ({ modeIndex, loadFactor, scaledResidual, fieldId: `mode-${modeIndex}-shape` })),
      reference: {
        maxStress: maxAbs(peakStress) * stressToMpaScale(model),
        maxStressUnits: "MPa",
        maxDisplacement: maxNodeVectorNorm(reference.displacement) * lengthToMmScale(model),
        maxDisplacementUnits: "mm",
        ...yieldLoadFactor !== void 0 ? { yieldLoadFactor } : {}
      },
      ...diagnostics.warning ? { warning: diagnostics.warning } : {},
      provenance
    },
    fields: modes.map((mode) => modeShapeField(surfaceMesh, mode, { loadFactor: mode.loadFactor }, "normalized_buckling_eigenvector")),
    surfaceMesh,
    ...modesVolume(model, modes),
    diagnostics: [{ id: "buckling-solve-diagnostics", ...diagnostics }],
    provenance,
    artifacts: { rawUnits: model.coordinateSystem.solverUnits }
  };
}
function modeShapeField(surfaceMesh, { modeIndex, shape, scaledResidual }, eigenvalue, visualizationSource) {
  return createCoreResultField({
    id: `mode-${modeIndex}-shape`,
    type: "mode_shape",
    location: "node",
    values: surfaceVectorMagnitudes(surfaceMesh, shape, 1),
    vectors: surfaceNodeVectors(surfaceMesh, shape, 1),
    units: "normalized",
    surfaceMeshRef: surfaceMesh.id,
    modeIndex,
    ...eigenvalue,
    scaledResidual,
    visualizationSource
  });
}
function computeSafetyFactor(model, vonMises) {
  const values = new Float64Array(vonMises.length);
  let element = 0;
  for (const block of model.elementBlocks) {
    const yieldStrength = model.materials[block.materialIndex]?.yieldStrength ?? 0;
    const elementNodeCount2 = block.type === "Tet10" ? 10 : 4;
    const elementCount = Math.floor(block.connectivity.length / elementNodeCount2);
    for (let index = 0; index < elementCount; index += 1) {
      values[element] = yieldStrength > 0 && vonMises[element] > 0 ? yieldStrength / vonMises[element] : 0;
      element += 1;
    }
  }
  return values;
}
function hasYieldStrength(model) {
  return model.materials.some((material) => (material.yieldStrength ?? 0) > 0);
}
function yieldStrengths(model, materialIndices) {
  return Float64Array.from(materialIndices, (material) => model.materials[material].yieldStrength ?? 0);
}
var SAFETY_FACTOR_DISPLAY_CAP = 1e4;
var SAFETY_FACTOR_DISPLAY_FLOOR = 0.01;
function nodalSafetyFactorValues(nodalYield, nodalVonMises) {
  const values = new Float64Array(nodalVonMises.length);
  for (let node = 0; node < values.length; node += 1) {
    const yieldStrength = nodalYield[node];
    const vonMises = nodalVonMises[node];
    if (!(yieldStrength > 0) || !(vonMises > 0)) {
      values[node] = SAFETY_FACTOR_DISPLAY_CAP;
      continue;
    }
    const ratio = yieldStrength / vonMises;
    values[node] = Math.min(SAFETY_FACTOR_DISPLAY_CAP, Math.max(SAFETY_FACTOR_DISPLAY_FLOOR, ratio));
  }
  return values;
}
function coreProvenance(model, solver) {
  const meshSource = model.meshProvenance?.meshSource;
  return {
    kind: "opencae_core_fea",
    solver,
    resultSource: "computed",
    meshSource: meshSource === "structured_block_core" ? "structured_block_core" : "actual_volume_mesh",
    units: "mm-N-s-MPa",
    coreVersion: OPENFEA_CORE_VERSION,
    solverCpuVersion: SOLVER_CPU_VERSION
  };
}
function peakDisplacementTime(result) {
  let peak = -1;
  let time = 0;
  for (const frame of result.frames) {
    const value = maxNodeVectorNorm(frame.displacement.values);
    if (value > peak) {
      peak = value;
      time = frame.timeSeconds;
    }
  }
  return time;
}
function staticPeakSurfaceLocations(model, surfaceMesh, result, surfaceMaterials) {
  const surfaceIndicesByVolumeNode = /* @__PURE__ */ new Map();
  surfaceMesh.nodeMap.forEach((volumeNode, surfaceIndex) => {
    const indices = surfaceIndicesByVolumeNode.get(volumeNode);
    if (indices)
      indices.push(surfaceIndex);
    else
      surfaceIndicesByVolumeNode.set(volumeNode, [surfaceIndex]);
  });
  const locations = {};
  const elementPeaks = result.vonMisesPeak ?? result.vonMises;
  const peakStress = maxAbs(elementPeaks);
  if (peakStress > 0) {
    const elementNodes = elementNodeLookup(model);
    for (let element = 0; element < elementPeaks.length && !locations.stress; element += 1) {
      if (Math.abs(elementPeaks[element]) !== peakStress)
        continue;
      const entry = elementNodes(element);
      if (!entry)
        continue;
      const peakNode = result.vonMisesPeak ? result.vonMisesPeakNode?.[element] ?? -1 : -1;
      const candidates = entry.type === "Tet4" || peakNode < 0 ? entry.nodes : [peakNode];
      for (const node of candidates) {
        const surfaceIndices = surfaceIndicesByVolumeNode.get(node);
        if (!surfaceIndices)
          continue;
        const surfaceNodeIndex = surfaceIndices.find((index) => surfaceMaterials?.[index] === entry.materialIndex) ?? surfaceIndices[0];
        locations.stress = { surfaceMeshId: surfaceMesh.id, surfaceNodeIndex, elementIndex: element };
        break;
      }
    }
  }
  const peakDisplacement = maxNodeVectorNorm(result.displacement);
  if (peakDisplacement > 0) {
    for (let node = 0; node < result.displacement.length / 3; node += 1) {
      const magnitude = Math.hypot(result.displacement[node * 3], result.displacement[node * 3 + 1], result.displacement[node * 3 + 2]);
      if (magnitude !== peakDisplacement)
        continue;
      const surfaceNodeIndex = surfaceIndicesByVolumeNode.get(node)?.[0];
      if (surfaceNodeIndex === void 0)
        continue;
      locations.displacement = { surfaceMeshId: surfaceMesh.id, surfaceNodeIndex };
      break;
    }
  }
  return locations;
}
function peakLocationsEntry(locations) {
  return locations.stress || locations.displacement ? { peakLocations: locations } : {};
}
function elementNodeLookup(model) {
  const blocks = [];
  let start = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = nodesPerElement2(block.type);
    const count2 = Math.floor(block.connectivity.length / nodeCount);
    blocks.push({ start, count: count2, nodeCount, type: block.type, materialIndex: block.materialIndex, connectivity: block.connectivity });
    start += count2;
  }
  return (element) => {
    const block = blocks.find((candidate) => element >= candidate.start && element < candidate.start + candidate.count);
    if (!block)
      return void 0;
    const offset = (element - block.start) * block.nodeCount;
    return { type: block.type, materialIndex: block.materialIndex, nodes: Array.from({ length: block.nodeCount }, (_, local) => block.connectivity[offset + local]) };
  };
}
function maxNodeVectorNorm(values) {
  let max = 0;
  for (let node = 0; node < values.length / 3; node += 1) {
    max = Math.max(max, Math.hypot(values[node * 3], values[node * 3 + 1], values[node * 3 + 2]));
  }
  return max;
}
function scaleValues(values, scale4) {
  return Array.from(values, (value) => value * scale4);
}
function surfaceVectorMagnitudes(surfaceMesh, vector2, scale4) {
  return surfaceMesh.nodeMap.map((volumeNode, surfaceNode) => {
    const [x, y, z] = vectorComponentsForVolumeNode(vector2, volumeNode, surfaceNode, "vector");
    return Math.hypot(x, y, z) * scale4;
  });
}
function surfaceNodeVectors(surfaceMesh, vector2, scale4) {
  return surfaceMesh.nodeMap.map((volumeNode, surfaceNode) => {
    const [x, y, z] = vectorComponentsForVolumeNode(vector2, volumeNode, surfaceNode, "vector");
    return [
      x * scale4,
      y * scale4,
      z * scale4
    ];
  });
}
function vectorComponentsForVolumeNode(vector2, volumeNode, surfaceNode, fieldName) {
  if (!Number.isInteger(volumeNode) || volumeNode < 0) {
    throw new Error(`Surface ${fieldName} field references invalid volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
  const offset = volumeNode * 3;
  if (offset + 2 >= vector2.length) {
    throw new Error(`Surface ${fieldName} field cannot read volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
  const components = [vector2[offset], vector2[offset + 1], vector2[offset + 2]];
  if (!components.every(Number.isFinite)) {
    throw new Error(`Surface ${fieldName} field read non-finite vector components for volume node ${volumeNode}.`);
  }
  return components;
}
function assertValidSurfaceVolumeNode(surfaceMesh, volumeNode, surfaceNode) {
  const volumeNodeCount = surfaceMesh.volumeNodeCount;
  if (!Number.isInteger(volumeNode) || volumeNode < 0 || volumeNodeCount !== void 0 && volumeNode >= volumeNodeCount) {
    throw new Error(`Surface field references invalid volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
}
function stressVisualizationDiagnostic(model, surfaceMesh, stressField, displacementField, reactionForce, engineeringStressMaxMpa) {
  const activeStep = firstStructuralStep(model);
  const fixedSelection = nodeSelectionForBoundaryConditions(model, activeStep?.boundaryConditions ?? []);
  const loadSelection = nodeSelectionForLoads(model, activeStep?.loads ?? []);
  const stressByBeamAxisBin = stressBinsByBeamAxis(model, surfaceMesh, stressField.values, 20);
  const warnings = stressVisualizationWarnings(model, stressByBeamAxisBin, fixedSelection, loadSelection);
  const alignment = validateProductionSurfaceFieldInvariant({
    surfaceMesh,
    fields: [stressField, displacementField]
  }, {
    stressFieldId: stressField.id,
    displacementFieldId: displacementField.id
  }).ok ? "ok" : "invalid";
  const plotStressExtent = finiteExtrema(stressField.values) ?? { min: 0, max: 0 };
  return {
    id: "stress-visualization",
    engineeringStressMaxMpa,
    plotStressMinMpa: plotStressExtent.min,
    plotStressMaxMpa: plotStressExtent.max,
    stressFieldLocation: stressField.location,
    surfaceMeshRef: stressField.surfaceMeshRef,
    visualizationSource: stressField.visualizationSource,
    stressRecoveryMethod: stressField.visualizationSource === "volume_weighted_nodal_recovery_laplacian_smoothed" ? "volume_weighted_nodal_recovery_laplacian_smoothed" : "volume_weighted_nodal_recovery",
    surfaceNodeCount: surfaceMesh.nodes.length,
    surfaceTriangleCount: surfaceMesh.triangles.length,
    stressFieldValueCount: stressField.values.length,
    displacementFieldValueCount: displacementField.values.length,
    fieldSurfaceAlignment: alignment,
    fixedNodeCount: fixedSelection.count,
    loadNodeCount: loadSelection.count,
    appliedLoadVector: activeStep ? appliedLoadVectorForStep(model, activeStep.loads) : [0, 0, 0],
    reactionVector: vectorSum(reactionForce),
    fixedCentroid: fixedSelection.centroid,
    loadCentroid: loadSelection.centroid,
    effectiveLeverArmMm: distance2(fixedSelection.centroid, loadSelection.centroid) * lengthToMmScale(model),
    stressByBeamAxisBin,
    warnings
  };
}
function coreSolveDiagnostics(model, provenance, surfaceMesh, stressDiagnostic, reactionForce, rawMaxStress, rawMaxDisplacement) {
  const reactionVector = vectorSum(reactionForce);
  const displayMaxStressMpa = rawMaxStress * stressToMpaScale(model);
  const displayMaxDisplacementMm = rawMaxDisplacement * lengthToMmScale(model);
  return {
    id: "core-solve-diagnostics",
    coreModelSchemaVersion: model.schemaVersion,
    coreVersion: provenance.coreVersion,
    solverCpuVersion: provenance.solverCpuVersion,
    solverMethod: provenance.solver,
    meshSource: provenance.meshSource,
    nodeCount: model.counts.nodes,
    elementCount: model.counts.elements,
    surfaceNodeCount: surfaceMesh.nodes.length,
    surfaceTriangleCount: surfaceMesh.triangles.length,
    connectedComponentCount: connectedComponents({
      elementBlocks: model.elementBlocks.map((block) => ({
        name: block.name,
        type: block.type,
        material: block.material,
        connectivity: Array.from(block.connectivity)
      }))
    }).componentCount,
    fixedNodeCount: stressDiagnostic.fixedNodeCount,
    loadNodeCount: stressDiagnostic.loadNodeCount,
    fixedCentroid: stressDiagnostic.fixedCentroid,
    loadCentroid: stressDiagnostic.loadCentroid,
    effectiveLeverArmMm: stressDiagnostic.effectiveLeverArmMm,
    totalLoadVectorN: stressDiagnostic.appliedLoadVector,
    reactionVectorN: reactionVector,
    reactionMagnitudeN: Math.hypot(reactionVector[0], reactionVector[1], reactionVector[2]),
    rawMaxStressPa: rawMaxStress * stressToPaScale(model),
    displayMaxStressMpa,
    rawMaxDisplacementM: rawMaxDisplacement * lengthToMScale(model),
    displayMaxDisplacementMm,
    engineeringStressMaxMpa: displayMaxStressMpa,
    plotStressMinMpa: stressDiagnostic.plotStressMinMpa,
    plotStressMaxMpa: stressDiagnostic.plotStressMaxMpa,
    stressRecoveryMethod: stressDiagnostic.stressRecoveryMethod,
    fieldSurfaceAlignment: stressDiagnostic.fieldSurfaceAlignment,
    stressFieldValueCount: stressDiagnostic.stressFieldValueCount,
    displacementFieldValueCount: stressDiagnostic.displacementFieldValueCount,
    warnings: stressDiagnostic.warnings,
    stressByBeamAxisBin: stressDiagnostic.stressByBeamAxisBin
  };
}
function firstStructuralStep(model) {
  return model.steps.find((step) => step.type === "staticLinear" || step.type === "dynamicLinear");
}
function nodeSelectionForBoundaryConditions(model, boundaryConditionNames) {
  const active = new Set(boundaryConditionNames);
  const nodeIds = /* @__PURE__ */ new Set();
  const facetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSetByName = new Map(model.surfaceSets.map((set) => [set.name, set]));
  for (const boundaryCondition of model.boundaryConditions) {
    if (active.has(boundaryCondition.name) && isFixedBoundaryCondition(boundaryCondition)) {
      if ("surfaceSet" in boundaryCondition && boundaryCondition.surfaceSet) {
        const surfaceSet = surfaceSetByName.get(boundaryCondition.surfaceSet);
        for (const facetId of surfaceSet?.facets ?? []) {
          for (const node of facetById.get(facetId)?.nodes ?? [])
            nodeIds.add(node);
        }
      } else if ("nodeSet" in boundaryCondition && boundaryCondition.nodeSet) {
        addNodeSetNodes(model, boundaryCondition.nodeSet, nodeIds);
      }
    }
  }
  return nodeSelectionSummary(model, nodeIds);
}
function nodeSelectionForLoads(model, loadNames) {
  const active = new Set(loadNames);
  const nodeIds = /* @__PURE__ */ new Set();
  for (const load of model.loads) {
    if (!active.has(load.name))
      continue;
    addLoadNodes(model, load, nodeIds);
  }
  return nodeSelectionSummary(model, nodeIds);
}
function addLoadNodes(model, load, nodeIds) {
  if (load.type === "nodalForce") {
    addNodeSetNodes(model, load.nodeSet, nodeIds);
    return;
  }
  if (load.type === "surfaceForce" || load.type === "pressure" || load.type === "surfaceTraction" || load.type === "remoteForce" || load.type === "bearingLoad") {
    addSurfaceSetNodes(model, load.surfaceSet, nodeIds);
    return;
  }
  if (load.type === "equivalentBoltPreload") {
    addSurfaceSetNodes(model, load.surfaceSetA, nodeIds);
    addSurfaceSetNodes(model, load.surfaceSetB, nodeIds);
    return;
  }
  if (load.type === "bodyForceDensity") {
    const selected = new Set(model.elementSets.find((set) => set.name === load.elementSet)?.elements ?? []);
    let globalElement = 0;
    for (const block of model.elementBlocks) {
      const count2 = nodesPerElement2(block.type);
      for (let offset = 0; offset + count2 <= block.connectivity.length; offset += count2, globalElement += 1) {
        if (!selected.has(globalElement))
          continue;
        for (let local = 0; local < count2; local += 1)
          nodeIds.add(block.connectivity[offset + local]);
      }
    }
    return;
  }
  if (load.type === "bodyGravity") {
    for (let node = 0; node < model.counts.nodes; node += 1)
      nodeIds.add(node);
  }
}
function addSurfaceSetNodes(model, surfaceSetName, nodeIds) {
  const surfaceSet = model.surfaceSets.find((set) => set.name === surfaceSetName);
  if (!surfaceSet)
    return;
  const facetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet)
      continue;
    for (const node of facet.nodes)
      nodeIds.add(node);
  }
}
function addNodeSetNodes(model, nodeSetName, nodeIds) {
  const nodeSet = model.nodeSets.find((candidate) => candidate.name === nodeSetName);
  if (!nodeSet)
    return;
  for (const node of nodeSet.nodes)
    nodeIds.add(node);
}
function nodeSelectionSummary(model, nodeIds) {
  if (nodeIds.size === 0) {
    return { count: 0, centroid: [0, 0, 0] };
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const node of nodeIds) {
    x += modelCoordinateAt(model, node, 0);
    y += modelCoordinateAt(model, node, 1);
    z += modelCoordinateAt(model, node, 2);
  }
  return { count: nodeIds.size, centroid: [x / nodeIds.size, y / nodeIds.size, z / nodeIds.size] };
}
function isFixedBoundaryCondition(boundaryCondition) {
  return boundaryCondition.type === "fixed";
}
function appliedLoadVectorForStep(model, loadNames) {
  return assembleNodalLoadVectorWithDiagnostics(model, loadNames).diagnostics.totalAppliedForce;
}
function stressBinsByBeamAxis(model, surfaceMesh, values, binCount) {
  const bounds = modelBounds(model);
  const axis = dominantBoundsAxis(bounds);
  const min = bounds.min[axis];
  const max = bounds.max[axis];
  const span = max - min;
  const count2 = Math.max(1, Math.floor(binCount));
  const bins = Array.from({ length: count2 }, (_value, bin) => ({
    bin,
    axisCenter: span > 0 ? min + (bin + 0.5) / count2 * span : min,
    sum: 0,
    maxStressMpa: Number.NEGATIVE_INFINITY,
    nodeCount: 0
  }));
  for (let index = 0; index < surfaceMesh.nodes.length; index += 1) {
    const node = surfaceMesh.nodes[index];
    const value = values[index];
    if (!node || !Number.isFinite(value))
      continue;
    const station = span > 0 ? (node[axis] - min) / span : 0;
    const bin = Math.max(0, Math.min(count2 - 1, Math.floor(station * count2)));
    const target = bins[bin];
    target.sum += value;
    target.maxStressMpa = Math.max(target.maxStressMpa, value);
    target.nodeCount += 1;
  }
  return bins.map((bin) => ({
    bin: bin.bin,
    axisCenter: bin.axisCenter,
    meanStressMpa: bin.nodeCount > 0 ? bin.sum / bin.nodeCount : 0,
    maxStressMpa: bin.nodeCount > 0 ? bin.maxStressMpa : 0,
    nodeCount: bin.nodeCount
  }));
}
function stressVisualizationWarnings(model, bins, fixedSelection, loadSelection) {
  const warnings = [];
  if (hasAbruptStressDiscontinuity(bins)) {
    warnings.push("Stress field has abrupt spatial discontinuity; verify surface node mapping, load/support mapping, or stress recovery.");
  }
  if (loadSupportMappingLooksSuspicious(model, fixedSelection, loadSelection)) {
    warnings.push("Load/support mapping does not match expected end-face selection.");
  }
  return warnings;
}
function hasAbruptStressDiscontinuity(bins) {
  const populated = bins.filter((bin) => bin.nodeCount > 0);
  if (populated.length < 6)
    return false;
  const means = populated.map((bin) => bin.meanStressMpa);
  const min = Math.min(...means);
  const max = Math.max(...means);
  const range = max - min;
  if (!Number.isFinite(range) || range <= 1e-9)
    return false;
  let largestJump = 0;
  let largestJumpIndex = -1;
  const jumps = [];
  for (let index = 1; index < means.length; index += 1) {
    const jump = Math.abs(means[index] - means[index - 1]);
    jumps.push(jump);
    if (jump > largestJump) {
      largestJump = jump;
      largestJumpIndex = index;
    }
  }
  if (largestJump / range < 0.7 || largestJumpIndex <= 0)
    return false;
  const sortedJumps = [...jumps].sort((left2, right2) => right2 - left2);
  const secondLargestJump = sortedJumps[1] ?? 0;
  const left = means.slice(0, largestJumpIndex);
  const right = means.slice(largestJumpIndex);
  if (left.length < 2 || right.length < 2)
    return false;
  const leftSpread = Math.max(...left) - Math.min(...left);
  const rightSpread = Math.max(...right) - Math.min(...right);
  const mostlyFlatZones = leftSpread <= range * 0.25 && rightSpread <= range * 0.25;
  const dominantSingleJump = secondLargestJump <= largestJump * 0.35;
  return mostlyFlatZones || dominantSingleJump;
}
function loadSupportMappingLooksSuspicious(model, fixedSelection, loadSelection) {
  if (fixedSelection.count === 0 || loadSelection.count === 0)
    return false;
  const bounds = modelBounds(model);
  const axis = dominantBoundsAxis(bounds);
  const min = bounds.min[axis];
  const max = bounds.max[axis];
  const span = max - min;
  if (!Number.isFinite(span) || span <= 1e-12)
    return false;
  const fixedStation = fixedSelection.centroid[axis];
  const loadStation = loadSelection.centroid[axis];
  if (Math.abs(loadStation - fixedStation) < span * 0.4)
    return true;
  const fixedEndDistance = Math.min(Math.abs(fixedStation - min), Math.abs(fixedStation - max));
  const loadEndDistance = Math.min(Math.abs(loadStation - min), Math.abs(loadStation - max));
  return fixedEndDistance > span * 0.25 || loadEndDistance > span * 0.25;
}
function modelBounds(model) {
  const min = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let node = 0; node < model.counts.nodes; node += 1) {
    for (const axis of [0, 1, 2]) {
      const coordinate2 = modelCoordinateAt(model, node, axis);
      min[axis] = Math.min(min[axis], coordinate2);
      max[axis] = Math.max(max[axis], coordinate2);
    }
  }
  return { min, max };
}
function dominantBoundsAxis(bounds) {
  const spans = [
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  ];
  return spans[0] >= spans[1] && spans[0] >= spans[2] ? 0 : spans[1] >= spans[2] ? 1 : 2;
}
function modelCoordinateAt(model, node, axis) {
  const value = model.nodes.coordinates[node * 3 + axis];
  if (!Number.isFinite(value)) {
    throw new Error(`Model node ${node} has non-finite coordinate ${axis}.`);
  }
  return value;
}
function distance2(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function maxAbs(values) {
  let max = 0;
  for (const value of values)
    max = Math.max(max, Math.abs(value));
  return max;
}
function vectorSumMagnitude(values) {
  const sum = vectorSum(values);
  return Math.hypot(sum[0], sum[1], sum[2]);
}
function vectorSum(values) {
  if (!values)
    return [0, 0, 0];
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < values.length; index += 3) {
    x += values[index];
    y += values[index + 1];
    z += values[index + 2];
  }
  return [x, y, z];
}
function positiveMin(values) {
  let min = Number.POSITIVE_INFINITY;
  for (const value of values) {
    if (value > 0 && Number.isFinite(value))
      min = Math.min(min, value);
  }
  return Number.isFinite(min) ? min : void 0;
}

// packages/solver-cpu/dist/solver.js
var COMPONENT_INDEX = {
  x: 0,
  y: 1,
  z: 2
};
function staticMaxDofs({ maxDofs, linearSolver }, loadCaseCount = 1) {
  return boundedStructuralMaxDofs(maxDofs, linearSolver === "direct" ? "factorization" : staticStudySolver(loadCaseCount));
}
function solveStaticLinearTet4Cpu(input, options = {}) {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok) {
    return {
      ok: false,
      error: modelResult.error
    };
  }
  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = staticMaxDofs(options);
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError)
    return failure3(limitError.code, limitError.message, { dofs });
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "staticLinear") {
    return failure3("invalid-step", "Selected step must exist and have type staticLinear.", { dofs });
  }
  const constraints = collectConstraints(model, step.boundaryConditions);
  if (!constraints.ok) {
    return failure3(constraints.error.code, constraints.error.message, { dofs });
  }
  const constrainedDofs = constraints.values.size;
  const freeDofs = dofs - constrainedDofs;
  if (freeDofs <= 0) {
    return failure3("no-free-dofs", "The supports hold the whole part, so nothing in it can move.", {
      dofs,
      constrainedDofs,
      freeDofs
    });
  }
  const free = enumerateFreeDofs(dofs, constraints.values);
  const loadAssembly = assembleNodalForcesWithDiagnostics(model, step.loads, options.kernel);
  if (!loadAssembly.ok) {
    return failure3(loadAssembly.error.code, loadAssembly.error.message, {
      dofs,
      constrainedDofs,
      freeDofs
    });
  }
  const reportedLoadAssembly = hasAdvancedLoadPrimitives(model, step.loads) ? loadAssembly.diagnostics : void 0;
  const refused = refuseSeparableContacts(model);
  if (refused)
    return failure3(refused.code, refused.message, { dofs });
  const solverMode = selectSolverMode(dofs, options, model, step.loads);
  if (solverMode === "dense") {
    const assembly = assembleDenseStiffness(model, options.hooks, step.boundaryConditions);
    if (!assembly.ok)
      return failure3(assembly.error.code, assembly.error.message, { dofs });
    return solveDenseSystem(model, assembly.stiffness, loadAssembly, constraints.values, free, options, reportedLoadAssembly, assembly.elasticSupport);
  }
  const prepared = prepareStaticLinearTetSystem(model, step.boundaryConditions, options);
  if (!prepared.ok)
    return prepared;
  try {
    return solvePreparedStaticLoadCase(prepared.system, step.loads, options);
  } finally {
    prepared.system.linearSystem?.dispose();
  }
}
function hasAdvancedLoadPrimitives(model, loadNames) {
  const selected = new Set(loadNames);
  return model.loads.some((load) => selected.has(load.name) && (load.type === "surfaceTraction" || load.type === "bodyForceDensity" || load.type === "remoteForce" || load.type === "bearingLoad" || load.type === "equivalentBoltPreload"));
}
function solveStaticLinearTet(input, options = {}) {
  const method = options.method ?? options.solverMode ?? "auto";
  return solveStaticLinearTet4Cpu(input, {
    ...options,
    solverMode: method
  });
}
function refuseSeparableContacts(model) {
  return separableContacts(model).length ? { code: "nonlinear-contact", message: "This model has contacts that can come apart. Solve it with solveStaticNonlinear." } : void 0;
}
function prepareStaticLinearTetSystem(input, boundaryConditionNames, options = {}, contacts = "refuse") {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok)
    return modelResult;
  const model = modelResult.model;
  const refused = contacts === "refuse" ? refuseSeparableContacts(model) : void 0;
  if (refused)
    return preparedFailure(refused.code, refused.message);
  const dofs = structuralDofCount(model);
  const maxDofs = staticMaxDofs(options);
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError)
    return preparedFailure(limitError.code, limitError.message, { dofs });
  const constraints = collectConstraints(model, boundaryConditionNames);
  if (!constraints.ok)
    return preparedFailure(constraints.error.code, constraints.error.message, { dofs });
  if (constraints.values.size === dofs) {
    return preparedFailure("no-free-dofs", "The supports hold the whole part, so nothing in it can move.", {
      dofs,
      constrainedDofs: dofs,
      freeDofs: 0
    });
  }
  const solvedApart = typeof contacts === "object";
  const assembled = assembleSparseStiffness(model, options.hooks, boundaryConditionNames, options.kernel, solvedApart);
  if (!assembled.ok)
    return preparedFailure(assembled.error.code, assembled.error.message, { dofs });
  const joints = [assembled.joint, solvedApart ? contacts.solvedApart : void 0].filter((joint) => joint !== void 0);
  const cadFaces = new CadFaces(model);
  const freeMotions = findFreeMotions(model, constraints.values, boundaryConditionNames, joints, cadFaces);
  for (const { heldDof } of freeMotions)
    constraints.values.set(heldDof, 0);
  const free = enumerateFreeDofs(dofs, constraints.values);
  const reduced = reduceCsrSystem(assembled.stiffness, new Float64Array(dofs), free, constraints.values);
  return {
    ok: true,
    system: {
      model,
      stiffness: assembled.stiffness,
      ...assembled.elasticSupport ? { supportStiffness: assembled.elasticSupport.matrix, elasticSupports: assembled.elasticSupport.diagnostics } : {},
      reducedStiffness: reduced.matrix,
      constraints: constraints.values,
      freeMotions,
      cadFaces,
      free,
      dofs,
      ...assembled.connections ? { connections: assembled.connections } : {}
    }
  };
}
function solvePreparedStaticLoadCase(prepared, loads, options = {}, initialGuess, solveCount = 1) {
  const loadAssembly = assembleLoadTerms(prepared.model, loads, options.kernel);
  if (!loadAssembly.ok) {
    return failure3(loadAssembly.error.code, loadAssembly.error.message, {
      dofs: prepared.dofs,
      constrainedDofs: prepared.constraints.size,
      freeDofs: prepared.free.length
    });
  }
  if (pushesFreePart(prepared, loads)) {
    return failure3(FREE_MOTION_ERROR.code, FREE_MOTION_ERROR.message, {
      dofs: prepared.dofs,
      constrainedDofs: prepared.constraints.size,
      freeDofs: prepared.free.length,
      solverMode: "sparse",
      converged: false
    });
  }
  removeFreeMotions(prepared.freeMotions, loadAssembly.forces);
  const reducedRhs = reduceCsrRhs(prepared.stiffness, loadAssembly.forces, prepared.free, prepared.constraints);
  if (!prepared.linearSystem) {
    const created = LinearSystem.create(prepared.reducedStiffness, nodesOfFreeDofs(prepared.free), {
      ...staticLinearSystemOptions(options),
      solveCount,
      nodes: () => nodeLayout(prepared.model, prepared.free, 3)
    });
    if (!created.ok) {
      return failure3(created.error.code, created.error.message, {
        dofs: prepared.dofs,
        constrainedDofs: prepared.constraints.size,
        freeDofs: prepared.free.length,
        solverMode: "sparse",
        converged: false
      });
    }
    prepared.linearSystem = created.system;
  }
  const linearSystem = prepared.linearSystem;
  const solve = linearSystem.solve(reducedRhs, { initialGuess, hooks: options.hooks });
  if (!solve.ok) {
    return failure3(solve.error.code, solve.error.message, {
      dofs: prepared.dofs,
      constrainedDofs: prepared.constraints.size,
      freeDofs: prepared.free.length,
      relativeResidual: solve.relativeResidual,
      solverMode: "sparse",
      iterations: solve.iterations,
      converged: false
    });
  }
  const finished = finishSolve(prepared.model, loadAssembly, prepared.constraints, prepared.free, solve.solution, (displacement2) => csrMatVec(prepared.stiffness, displacement2), {
    ...prepared.elasticSupports ? { elasticSupports: prepared.elasticSupports } : {},
    solverMode: "sparse",
    ...linearSolveDiagnostics(linearSystem, solve, options),
    matrixRows: prepared.dofs,
    matrixNonZeros: prepared.stiffness.values.length,
    estimatedMatrixBytes: estimateCsrMemoryBytes(prepared.stiffness),
    visualizationSmoothing: options.visualizationSmoothing,
    ...loadAssembly.diagnostics && hasAdvancedLoadPrimitives(prepared.model, loads.map(nameOfTerm)) ? { loadAssembly: loadAssembly.diagnostics } : {},
    ...prepared.connections ? { connections: prepared.connections } : {},
    ...freeMotionWarning(prepared)
  }, prepared);
  return finished.ok ? { ...finished, reducedSolution: solve.solution } : finished;
}
function pushesFreePart({ model, cadFaces, freeMotions }, loads) {
  return drivesFreeMotion(model, cadFaces, freeMotions, loads.map((term) => ({ name: nameOfTerm(term), factor: typeof term === "string" ? 1 : term.factor })));
}
function freeMotionWarning({ freeMotions }) {
  return freeMotions.length ? { unconstrainedMotionWarning: FREE_MOTION_WARNING } : {};
}
function solveStaticLinearTetLoadCases(input, boundaryConditionNames, cases, options = {}) {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const dofs = structuralDofCount(normalized.model);
  const maxDofs = staticMaxDofs(options, cases.length);
  if (dofs > maxDofs && dofs <= staticMaxDofs(options))
    return { ok: false, error: loadCaseLimitError(dofs, maxDofs), diagnostics: { dofs } };
  const prepared = prepareStaticLinearTetSystem(normalized.model, boundaryConditionNames, options);
  if (!prepared.ok)
    return prepared;
  const solvedCases = [];
  let initialGuess;
  try {
    for (const loadCase of cases) {
      const solved2 = solvePreparedStaticLoadCase(prepared.system, loadCase.loadNames, options, initialGuess, cases.length);
      if (!solved2.ok)
        return { ...solved2, caseId: loadCase.id };
      initialGuess = solved2.reducedSolution;
      solvedCases.push({
        id: loadCase.id,
        result: solved2.result,
        diagnostics: solved2.diagnostics,
        reducedSolution: solved2.reducedSolution
      });
    }
  } finally {
    prepared.system.linearSystem?.dispose();
    prepared.system.linearSystem = void 0;
  }
  return { ok: true, prepared: prepared.system, cases: solvedCases };
}
function getNormalizedModel(input) {
  if (isNormalizedModel(input)) {
    return { ok: true, model: input };
  }
  const result = normalizeModelJson(input);
  if (!result.ok) {
    const densityError = result.report.errors.find((issue3) => issue3.code === "missing-dynamic-material-density" || issue3.code === "missing-inertial-material-density");
    const hasModalStep = Array.isArray(input.steps) && input.steps.some((step) => step.type === "modal");
    const modalSupportError = hasModalStep ? result.report.errors.find((issue3) => issue3.code === "missing-modal-support") : void 0;
    return {
      ok: false,
      error: {
        code: modalSupportError ? "insufficient-modal-constraints" : "validation-failed",
        message: modalSupportError ? "The part can still move as a whole. A vibration study needs supports that hold it in every direction." : densityError ? "This study needs the density of every material." : "The setup did not pass the checks of the solver.",
        report: result.report
      }
    };
  }
  return { ok: true, model: result.model };
}
function assembleDenseStiffness(model, hooks, boundaryConditionNames) {
  const dofs = model.counts.nodes * 3;
  const stiffness2 = new Float64Array(dofs * dofs);
  const elementAssembly = assembleElementStiffnesses(model, {
    add(block, elementOffset, elementStiffness, nodeCount) {
      scatterDenseElementStiffness(stiffness2, dofs, block, elementOffset, elementStiffness, nodeCount);
    }
  }, hooks);
  if (!elementAssembly.ok)
    return elementAssembly;
  const foundation2 = assembleElasticSupportStiffness(model, boundaryConditionNames);
  if (!foundation2.ok)
    return foundation2;
  const elasticSupport = foundation2.assembly.matrix && foundation2.assembly.diagnostics ? { matrix: foundation2.assembly.matrix, diagnostics: foundation2.assembly.diagnostics } : void 0;
  if (elasticSupport) {
    const matrix = elasticSupport.matrix;
    for (let row = 0; row < matrix.rowCount; row += 1) {
      for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
        stiffness2[row * dofs + matrix.colInd[entry]] += matrix.values[entry];
      }
    }
  }
  return { ok: true, stiffness: stiffness2, ...elasticSupport ? { elasticSupport } : {} };
}
function assembleSparseStiffness(model, hooks, boundaryConditionNames, kernel, omitSeparableContacts = false) {
  const dofs = model.counts.nodes * 3;
  const foundation2 = assembleElasticSupportStiffness(model, boundaryConditionNames);
  if (!foundation2.ok)
    return foundation2;
  const elasticSupport = foundation2.assembly.matrix && foundation2.assembly.diagnostics ? { matrix: foundation2.assembly.matrix, diagnostics: foundation2.assembly.diagnostics } : void 0;
  const elements = assembleElementStiffness(model, kernel);
  if (!elements.ok)
    return elements;
  hooks?.onProgress?.({ phase: "assemble", completed: model.counts.elements, total: model.counts.elements });
  let stiffness2 = elements.stiffness;
  const builder = createSparseMatrixBuilder(dofs, dofs, connectionTripletCapacity(model));
  const connections = assembleMeshConnectionStiffness(builder, model, omitSeparableContacts);
  if (!connections.ok)
    return connections;
  if (builder.entryCount > 0)
    stiffness2 = addCsrMatrices(stiffness2, toCsrMatrix(builder));
  if (elasticSupport)
    stiffness2 = addCsrMatrices(stiffness2, elasticSupport.matrix);
  return { ok: true, stiffness: stiffness2, connections: connections.diagnostics, joint: connections.joint, ...elasticSupport ? { elasticSupport } : {} };
}
function connectionTripletCapacity(model) {
  let capacity = 0;
  if (!model.meshConnections.length)
    return capacity;
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSets = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
  for (const connection of model.meshConnections) {
    if (connection.type !== "tie" && connection.type !== "contact")
      continue;
    const sourceSet = surfaceSets.get(connection.source);
    const targetSet = surfaceSets.get(connection.target);
    if (!sourceSet || !targetSet)
      continue;
    const sourceNodes = /* @__PURE__ */ new Set();
    for (const facetId of sourceSet.facets) {
      for (const node of facets.get(facetId)?.nodes ?? [])
        sourceNodes.add(node);
    }
    let targetNodeCount = 0;
    for (const facetId of targetSet.facets) {
      targetNodeCount = Math.max(targetNodeCount, facets.get(facetId)?.nodes.length ?? 0);
    }
    const scalarTerms = 1 + targetNodeCount;
    const equationEntries = connection.type === "tie" ? 3 * scalarTerms * scalarTerms : (3 * scalarTerms) ** 2;
    capacity += sourceNodes.size * equationEntries;
  }
  return capacity;
}
function assembleNodalForcesWithDiagnostics(model, loadNames, kernel) {
  const result = assembleNodalLoadVectorWithDiagnostics(model, loadNames);
  if (result.diagnostics.errors.length > 0) {
    const firstError = result.diagnostics.errors[0];
    return {
      ok: false,
      error: {
        code: firstError.code,
        message: result.diagnostics.errors.map((error) => error.message).join("; ")
      }
    };
  }
  const temperatureChange = nodalTemperatureChange(model, loadNames);
  let forces = result.vector;
  if (temperatureChange) {
    const thermal = thermalStrainForces(model, temperatureChange, kernel);
    if (!thermal.ok)
      return thermal;
    forces = forces.map((force, dof) => force + thermal.forces[dof]);
  }
  if (!allFinite(forces))
    return { ok: false, error: NON_FINITE_ERROR };
  return { ok: true, forces, diagnostics: result.diagnostics, temperatureChange };
}
var nameOfTerm = (term) => typeof term === "string" ? term : term.name;
function assembleLoadTerms(model, terms, kernel) {
  const namesByFactor = /* @__PURE__ */ new Map();
  for (const term of terms) {
    const factor = typeof term === "string" ? 1 : term.factor;
    if (!Number.isFinite(factor))
      return { ok: false, error: { code: "invalid-load-factor", message: `The factor on load ${nameOfTerm(term)} is not a finite number.` } };
    namesByFactor.set(factor, [...namesByFactor.get(factor) ?? [], nameOfTerm(term)]);
  }
  if ([...namesByFactor.keys()].every((factor) => factor === 1))
    return assembleNodalForcesWithDiagnostics(model, terms.map(nameOfTerm), kernel);
  const forces = new Float64Array(model.counts.nodes * 3);
  let temperatureChange;
  for (const [factor, names] of namesByFactor) {
    const part = assembleNodalForcesWithDiagnostics(model, names, kernel);
    if (!part.ok)
      return part;
    for (let dof = 0; dof < forces.length; dof += 1)
      forces[dof] += factor * part.forces[dof];
    if (!part.temperatureChange)
      continue;
    temperatureChange ??= new Float64Array(model.counts.nodes);
    for (let node = 0; node < temperatureChange.length; node += 1)
      temperatureChange[node] += factor * part.temperatureChange[node];
  }
  if (!allFinite(forces))
    return { ok: false, error: NON_FINITE_ERROR };
  return { ok: true, forces, temperatureChange };
}
function collectConstraints(model, boundaryConditionNames) {
  const values = /* @__PURE__ */ new Map();
  const activeBoundaryConditions = new Set(boundaryConditionNames);
  const nodeSets = new Map(model.nodeSets.map((nodeSet) => [nodeSet.name, nodeSet.nodes]));
  const surfaceSets = new Map(model.surfaceSets.map((surfaceSet) => [surfaceSet.name, surfaceSet]));
  const surfaceFacetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  for (const boundaryCondition of model.boundaryConditions) {
    if (!activeBoundaryConditions.has(boundaryCondition.name)) {
      continue;
    }
    const nodes = nodesForBoundaryCondition(boundaryCondition, nodeSets, surfaceSets, surfaceFacetById);
    if (boundaryCondition.type === "fixed") {
      for (const component of boundaryCondition.components) {
        for (const node of nodes) {
          const conflict = setConstraint(values, node * 3 + COMPONENT_INDEX[component], 0);
          if (conflict)
            return conflict;
        }
      }
    } else if (boundaryCondition.type === "prescribedDisplacement") {
      if (!Number.isFinite(boundaryCondition.value))
        return { ok: false, error: NON_FINITE_ERROR };
      for (const node of nodes) {
        const conflict = setConstraint(values, node * 3 + COMPONENT_INDEX[boundaryCondition.component], boundaryCondition.value);
        if (conflict)
          return conflict;
      }
    }
  }
  return { ok: true, values };
}
function nodesForBoundaryCondition(boundaryCondition, nodeSets, surfaceSets, facetById) {
  if (boundaryCondition.type === "fixed" && "surfaceSet" in boundaryCondition && boundaryCondition.surfaceSet) {
    return nodesFromSurfaceSet(surfaceSets.get(boundaryCondition.surfaceSet), facetById);
  }
  if ("nodeSet" in boundaryCondition && boundaryCondition.nodeSet) {
    return Array.from(nodeSets.get(boundaryCondition.nodeSet) ?? []);
  }
  return [];
}
function nodesFromSurfaceSet(surfaceSet, facetById) {
  const nodes = /* @__PURE__ */ new Set();
  if (!surfaceSet)
    return [];
  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet)
      continue;
    for (const node of facet.nodes)
      nodes.add(node);
  }
  return [...nodes];
}
function enumerateFreeDofs(dofs, constraints) {
  const free = new Int32Array(dofs - constraints.size);
  let freeIndex = 0;
  for (let dof = 0; dof < dofs; dof += 1) {
    if (!constraints.has(dof)) {
      free[freeIndex] = dof;
      freeIndex += 1;
    }
  }
  return free;
}
function solveDenseSystem(model, stiffness2, loads, constraints, free, options, loadAssembly, elasticSupport) {
  const dofs = model.counts.nodes * 3;
  const freeDofs = free.length;
  const singularTolerance = options.singularTolerance ?? 1e-12;
  const kff = new Float64Array(freeDofs * freeDofs);
  const rhs = new Float64Array(freeDofs);
  for (let rowIndex = 0; rowIndex < freeDofs; rowIndex += 1) {
    const rowDof = free[rowIndex];
    rhs[rowIndex] = loads.forces[rowDof];
    for (const [constrainedDof, value] of constraints) {
      rhs[rowIndex] -= stiffness2[rowDof * dofs + constrainedDof] * value;
    }
    for (let colIndex = 0; colIndex < freeDofs; colIndex += 1) {
      kff[rowIndex * freeDofs + colIndex] = stiffness2[rowDof * dofs + free[colIndex]];
    }
  }
  const solve = solveDenseLinearSystem(kff, rhs, singularTolerance);
  if (!solve.ok) {
    return failure3(solve.error.code, solve.error.message, {
      dofs,
      constrainedDofs: constraints.size,
      freeDofs,
      solverMode: "dense"
    });
  }
  return finishSolve(model, loads, constraints, free, solve.solution, multiplyDenseMatrixVector(stiffness2, dofs), {
    solverMode: "dense",
    iterations: freeDofs,
    converged: true,
    matrixRows: dofs,
    matrixNonZeros: dofs * dofs,
    visualizationSmoothing: options.visualizationSmoothing,
    ...loadAssembly ? { loadAssembly } : {},
    ...elasticSupport ? { elasticSupports: elasticSupport.diagnostics } : {}
  }, { supportStiffness: elasticSupport?.matrix });
}
function staticLinearSystemOptions(options) {
  return {
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks,
    tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
    maxIterations: options.maxIterations,
    preconditioner: resolvePreconditioner(options),
    ssorOmega: options.ssorOmega
  };
}
function linearSolveDiagnostics(system, solve, options) {
  return {
    iterations: solve.iterations,
    ...system.convergence([solve]),
    linearSolver: system.diagnostics(),
    ...system.method === "iterative" ? { preconditioner: resolvePreconditioner(options) } : {}
  };
}
function resolvePreconditioner(options) {
  return options.preconditioner === "none" || options.preconditioner === "jacobi" || options.preconditioner === "ssor" ? options.preconditioner : "ssor";
}
function finishStaticSolve(prepared, loads, displacement2, diagnostics, plasticStrain) {
  const held = new Map(Array.from(prepared.constraints.keys(), (dof) => [dof, displacement2[dof]]));
  return finishSolve(prepared.model, loads, held, prepared.free, Float64Array.from(prepared.free, (dof) => displacement2[dof]), (full) => csrMatVec(prepared.stiffness, full), diagnostics, prepared, plasticStrain);
}
function finishSolve(model, { forces: loads, temperatureChange }, constraints, free, freeSolution, multiplyFull, diagnostics, { supportStiffness, freeMotions = [] }, plasticStrain) {
  const dofs = model.counts.nodes * 3;
  const displacement2 = new Float64Array(dofs);
  for (const [dof, value] of constraints)
    displacement2[dof] = value;
  for (let i = 0; i < free.length; i += 1)
    displacement2[free[i]] = freeSolution[i];
  const internalForce = multiplyFull(displacement2);
  const foundationForce = elasticSupportForce(supportStiffness, displacement2);
  const reactionForce = new Float64Array(dofs);
  for (let i = 0; i < dofs; i += 1)
    reactionForce[i] = internalForce[i] - loads[i] + (foundationForce ? foundationForce[i] : 0);
  const residual = computeResidualStats(internalForce, loads, free);
  removeFreeMotions(freeMotions, displacement2);
  const recovery = recoverElementResults(model, displacement2, temperatureChange, plasticStrain);
  if (!recovery.ok) {
    return failure3(recovery.error.code, recovery.error.message, {
      dofs,
      constrainedDofs: constraints.size,
      freeDofs: free.length,
      residualNorm: residual.norm,
      relativeResidual: residual.relative,
      ...diagnostics
    });
  }
  const { ok: _ok, ...recovered } = recovery;
  const result = {
    displacement: displacement2,
    reactionForce,
    ...recovered,
    ...temperatureChange ? { temperatureChange } : {},
    provenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-sparse-tet",
      resultSource: "computed",
      meshSource: model.meshProvenance?.meshSource === "actual_volume_mesh" ? "actual_volume_mesh" : "structured_block_core"
    }
  };
  const fullDiagnostics = {
    dofs,
    freeDofs: free.length,
    constrainedDofs: constraints.size,
    residualNorm: residual.norm,
    relativeResidual: residual.relative,
    maxDisplacement: maxNodeVectorNorm2(displacement2),
    maxVonMisesStress: maxAbs2(recovery.vonMises),
    reactionBalance: computeReactionBalance(loads, reactionForce),
    // The estimate measures elastic energy, which says little once a part yields.
    stressErrorEstimate: plasticStrain ? void 0 : estimateStressError(model, displacement2, recovery, temperatureChange),
    ...diagnostics
  };
  result.coreResult = staticCoreResultFromSolve(model, result, fullDiagnostics);
  return {
    ok: true,
    result,
    diagnostics: fullDiagnostics
  };
}
function elementNodeCountForBlock(block) {
  if (block.type === "Tet4")
    return 4;
  if (block.type === "Tet10")
    return TET10_NODE_COUNT;
  return void 0;
}
function assembleElementStiffnesses(model, scatter, hooks) {
  const onProgress = hooks?.onProgress;
  const totalElements = model.counts.elements;
  const progressInterval = Math.max(1, Math.ceil(totalElements / 20));
  let completedElements = 0;
  const noteElementDone = () => {
    completedElements += 1;
    if (onProgress && (completedElements % progressInterval === 0 || completedElements === totalElements)) {
      onProgress({ phase: "assemble", completed: completedElements, total: totalElements });
    }
  };
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (nodeCount === void 0) {
      return {
        ok: false,
        error: {
          code: "unsupported-element-type",
          message: "CPU solver supports Tet4 and Tet10 element blocks."
        }
      };
    }
    const material = model.materials[block.materialIndex];
    if (!material || material.type !== "isotropicLinearElastic") {
      return {
        ok: false,
        error: {
          code: "unsupported-model",
          message: "CPU reference solver supports isotropicLinearElastic materials."
        }
      };
    }
    const d = computeLinearElasticDMatrix(material);
    for (let elementOffset = 0; elementOffset < block.connectivity.length; elementOffset += nodeCount) {
      if (block.type === "Tet4") {
        const coordinates = collectTetCoordinates(model.nodes.coordinates, block.connectivity, elementOffset);
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok)
          return geometry;
        const elementStiffness = computeTet4ElementStiffness(geometry, d);
        if (!elementStiffness.ok)
          return elementStiffness;
        scatter.add(block, elementOffset, elementStiffness.stiffness, nodeCount);
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, elementOffset, nodeCount);
        const elementStiffness = computeTet10ElementStiffness(coordinates, d);
        if (!elementStiffness.ok)
          return elementStiffness;
        scatter.add(block, elementOffset, elementStiffness.stiffness, nodeCount);
      }
      noteElementDone();
    }
  }
  return { ok: true };
}
function scatterDenseElementStiffness(global, dofs, block, elementOffset, element, nodeCount) {
  const elementDofs = nodeCount * 3;
  for (let localRowNode = 0; localRowNode < nodeCount; localRowNode += 1) {
    const rowNode = block.connectivity[elementOffset + localRowNode];
    for (let rowComponent = 0; rowComponent < 3; rowComponent += 1) {
      const globalRow = rowNode * 3 + rowComponent;
      const localRow = localRowNode * 3 + rowComponent;
      for (let localColNode = 0; localColNode < nodeCount; localColNode += 1) {
        const colNode = block.connectivity[elementOffset + localColNode];
        for (let colComponent = 0; colComponent < 3; colComponent += 1) {
          const globalCol = colNode * 3 + colComponent;
          const localCol = localColNode * 3 + colComponent;
          global[globalRow * dofs + globalCol] += element[localRow * elementDofs + localCol];
        }
      }
    }
  }
}
function setConstraint(values, dof, value) {
  const existing = values.get(dof);
  if (existing !== void 0 && Math.abs(existing - value) > 1e-12) {
    return {
      ok: false,
      error: {
        code: "conflicting-prescribed-displacement",
        message: "Two supports move the same place by different distances."
      }
    };
  }
  values.set(dof, value);
  return void 0;
}
function multiplyDenseMatrixVector(matrix, size) {
  return (vector2) => {
    const result = new Float64Array(size);
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        result[row] += matrix[row * size + col] * vector2[col];
      }
    }
    return result;
  };
}
function computeResidualStats(internalForce, externalForce, free) {
  let residualNormSquared = 0;
  let referenceNormSquared = 0;
  for (let i = 0; i < free.length; i += 1) {
    const residual = internalForce[free[i]] - externalForce[free[i]];
    residualNormSquared += residual * residual;
    referenceNormSquared += externalForce[free[i]] * externalForce[free[i]];
  }
  const residualNorm = Math.sqrt(residualNormSquared);
  const reference = Math.sqrt(referenceNormSquared);
  return {
    norm: residualNorm,
    relative: reference > 0 ? residualNorm / reference : residualNorm === 0 ? 0 : 1
  };
}
function computeReactionBalance(loads, reactionForce) {
  const appliedLoad = sumVectorDofs(loads);
  const reaction = sumVectorDofs(reactionForce);
  const imbalance = [
    appliedLoad[0] + reaction[0],
    appliedLoad[1] + reaction[1],
    appliedLoad[2] + reaction[2]
  ];
  const reference = Math.max(Math.hypot(appliedLoad[0], appliedLoad[1], appliedLoad[2]), 1);
  return {
    appliedLoad,
    reaction,
    imbalance,
    relativeError: Math.hypot(imbalance[0], imbalance[1], imbalance[2]) / reference
  };
}
function sumVectorDofs(values) {
  const sum = [0, 0, 0];
  for (let index = 0; index < values.length; index += 3) {
    sum[0] += values[index];
    sum[1] += values[index + 1];
    sum[2] += values[index + 2];
  }
  return sum;
}
function maxNodeVectorNorm2(displacement2) {
  let max = 0;
  for (let node = 0; node < displacement2.length / 3; node += 1) {
    const ux = displacement2[node * 3];
    const uy = displacement2[node * 3 + 1];
    const uz = displacement2[node * 3 + 2];
    max = Math.max(max, Math.sqrt(ux * ux + uy * uy + uz * uz));
  }
  return max;
}
function maxAbs2(values) {
  let max = 0;
  for (const value of values)
    max = Math.max(max, Math.abs(value));
  return max;
}
function selectSolverMode(dofs, options, model, activeLoadNames) {
  if (model.meshConnections.some((connection) => connection.type === "tie" || connection.type === "contact"))
    return "sparse";
  if (options.solverMode === "dense" || options.solverMode === "sparse")
    return options.solverMode;
  if (activeLoadsRequireSparse(model, activeLoadNames))
    return "sparse";
  return dofs <= 300 ? "dense" : "sparse";
}
function activeLoadsRequireSparse(model, activeLoadNames) {
  const active = new Set(activeLoadNames);
  return model.loads.some((load) => active.has(load.name) && load.type !== "nodalForce" && load.type !== "bodyGravity");
}
function failure3(code, message, diagnostics) {
  return {
    ok: false,
    error: { code, message },
    diagnostics
  };
}
function preparedFailure(code, message, diagnostics) {
  return { ok: false, error: { code, message }, diagnostics };
}
function isNormalizedModel(input) {
  return typeof input === "object" && input !== null && "nodes" in input && input.nodes.coordinates instanceof Float64Array && "counts" in input;
}

// packages/solver-cpu/dist/structural-system.js
function prepareStructuralSystem(model, boundaryConditionNames, loadNames = [], hooks, analysisLabel = "Dynamic", massFloor = analysisLabel === "Dynamic" ? 1e-12 : 0, kernel) {
  const stiffness2 = assembleSparseStiffness(model, hooks, boundaryConditionNames, kernel);
  if (!stiffness2.ok)
    return stiffness2;
  const constraints = collectConstraints(model, boundaryConditionNames);
  if (!constraints.ok)
    return constraints;
  if (analysisLabel === "Modal" && findFreeMotions(model, constraints.values, boundaryConditionNames, stiffness2.joint ? [stiffness2.joint] : [], new CadFaces(model)).length) {
    return {
      ok: false,
      error: {
        code: "insufficient-modal-constraints",
        message: "The supports and contacts leave something free to move. A vibration needs every body held: add a support, or a tie where bodies stick together."
      }
    };
  }
  const free = enumerateFreeDofs(model.counts.nodes * 3, constraints.values);
  const loadAssembly = assembleNodalLoadVectorWithDiagnostics(model, loadNames);
  if (loadAssembly.diagnostics.errors.length > 0) {
    return {
      ok: false,
      error: {
        code: loadAssembly.diagnostics.errors[0].code,
        message: loadAssembly.diagnostics.errors.map((error) => error.message).join("; ")
      }
    };
  }
  const fullLoad = loadAssembly.vector;
  if (!allFinite(fullLoad))
    return { ok: false, error: NON_FINITE_ERROR };
  const reduced = reduceCsrSystem(stiffness2.stiffness, fullLoad, free, constraints.values);
  const lumpedMass = assembleLumpedMass(model, analysisLabel);
  if (!lumpedMass.ok)
    return lumpedMass;
  const reducedMass = new Float64Array(free.length);
  for (let index = 0; index < free.length; index += 1) {
    const mass = lumpedMass.dofMass[free[index]];
    if (!(mass > 0) || !Number.isFinite(mass)) {
      if (massFloor > 0 && Number.isFinite(mass)) {
        reducedMass[index] = massFloor;
        continue;
      }
      return {
        ok: false,
        error: {
          code: "invalid-lumped-mass",
          message: "Structural inertial analysis requires positive finite lumped mass at every free DOF."
        }
      };
    }
    reducedMass[index] = Math.max(mass, massFloor);
  }
  return {
    ok: true,
    system: {
      stiffness: reduced.matrix,
      fullStiffness: stiffness2.stiffness,
      fullLoad,
      load: reduced.rhs,
      mass: reducedMass,
      fullMass: lumpedMass.dofMass,
      totalMass: lumpedMass.totalMass,
      ...hasAdvancedLoadPrimitives(model, loadNames) ? { loadAssembly: loadAssembly.diagnostics } : {},
      ...stiffness2.connections ? { connections: stiffness2.connections } : {},
      ...stiffness2.elasticSupport ? { supportStiffness: stiffness2.elasticSupport.matrix, elasticSupports: stiffness2.elasticSupport.diagnostics } : {},
      free,
      constraints: constraints.values
    }
  };
}
function assembleLumpedMass(model, analysisLabel = "Dynamic") {
  const nodalMass = new Float64Array(model.counts.nodes);
  let totalMass = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (nodeCount === void 0) {
      return {
        ok: false,
        error: {
          code: "unsupported-element-type",
          message: "Structural inertial analysis supports Tet4 and Tet10 element blocks."
        }
      };
    }
    const material = model.materials[block.materialIndex];
    if (!material?.density || !Number.isFinite(material.density)) {
      return {
        ok: false,
        error: {
          code: "missing-material-density",
          message: "This study needs the density of every material."
        }
      };
    }
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      let elementMass;
      if (block.type === "Tet4") {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, 4);
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok)
          return geometry;
        elementMass = geometry.volume * material.density;
        for (let localNode = 0; localNode < 4; localNode += 1) {
          nodalMass[block.connectivity[offset + localNode]] += elementMass / 4;
        }
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
        const volume = computeTet10Volume(coordinates);
        if (!volume.ok)
          return volume;
        elementMass = volume.volume * material.density;
        for (let localNode = 0; localNode < TET10_NODE_COUNT; localNode += 1) {
          const fraction = localNode < 4 ? TET10_HRZ_VERTEX_MASS_FRACTION : TET10_HRZ_EDGE_MASS_FRACTION;
          nodalMass[block.connectivity[offset + localNode]] += elementMass * fraction;
        }
      }
      totalMass += elementMass;
    }
  }
  const dofMass = new Float64Array(model.counts.nodes * 3);
  for (let node = 0; node < nodalMass.length; node += 1) {
    dofMass[node * 3] = nodalMass[node];
    dofMass[node * 3 + 1] = nodalMass[node];
    dofMass[node * 3 + 2] = nodalMass[node];
  }
  return { ok: true, dofMass, totalMass };
}
function expandFreeVector(dofs, free, reduced, constraints, constraintScale = 1) {
  const full = new Float64Array(dofs);
  for (const [dof, value] of constraints ?? [])
    if (value !== 0)
      full[dof] = constraintScale * value;
  for (let index = 0; index < free.length; index += 1)
    full[free[index]] = reduced[index];
  return full;
}

// packages/solver-cpu/dist/modal-participation.js
function modalMassParticipation(input) {
  const { mass, free, totalMass } = input;
  const unconstrainedMass = [0, 0, 0];
  for (let index = 0; index < free.length; index += 1)
    unconstrainedMass[free[index] % 3] += mass[index];
  const cumulative = [0, 0, 0];
  const modes = input.modes.map((mode) => {
    const coupling = [0, 0, 0];
    let generalizedMass = 0;
    for (let index = 0; index < free.length; index += 1) {
      const weighted = mass[index] * mode.vector[index];
      coupling[free[index] % 3] += weighted;
      generalizedMass += weighted * mode.vector[index];
    }
    const modalMassScale = generalizedMass > 0 && Number.isFinite(generalizedMass) ? Math.sqrt(generalizedMass) : 0;
    const participationFactor = coupling.map((value) => modalMassScale > 0 ? value / modalMassScale : 0);
    const effectiveMass = coupling.map((value) => modalMassScale > 0 ? value * value / generalizedMass : 0);
    const effectiveMassRatio = effectiveMass.map((value) => totalMass > 0 ? value / totalMass : 0);
    for (let direction = 0; direction < 3; direction += 1)
      cumulative[direction] += effectiveMassRatio[direction];
    return {
      modeIndex: mode.modeIndex,
      participationFactor,
      effectiveMass,
      effectiveMassRatio,
      cumulativeEffectiveMassRatio: [...cumulative]
    };
  });
  return {
    massUnits: input.massUnits,
    massMatrix: "lumped",
    totalMass,
    unconstrainedMass,
    computedOnProjectedModel: input.computedOnProjectedModel,
    modes
  };
}
function solverMassUnits(model) {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? "t" : "kg";
}

// packages/solver-cpu/dist/modal.js
var DEFAULT_MODE_COUNT = 6;
var DEFAULT_MODAL_TOLERANCE = 1e-6;
var DEFAULT_SUBSPACE_ITERATIONS = 30;
var DEFAULT_INNER_TOLERANCE = 1e-9;
var FREQUENCY_ESTIMATE_INNER_TOLERANCE = 1e-8;
var DEFAULT_FREQUENCY_ESTIMATE_ITERATIONS = 4;
var MODE_GAP = 1e-3;
var FACTORED = 0.6;
var SEEDED = 0.95;
var MODAL_RESIDUAL_EXTRA_TERMS = 2;
var MODAL_FLOOR_STAGNATION_RATIO = 0.5;
var RAYLEIGH_RITZ_RELATIVE_OFF_DIAGONAL = Number.EPSILON;
function solveModalLinearTet(input, options = {}) {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const { model } = normalized;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  const dofLimit = { maximum: maxDofs, appliedTo: "solve_model", sourceDofs: dofs, solveDofs: dofs };
  if (limitError)
    return failure4(limitError.code, limitError.message, { dofs, sourceDofs: dofs, dofLimit });
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "modal") {
    return failure4("invalid-modal-step", "Selected modal solve requires a modal step.");
  }
  if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
    return failure4("insufficient-modal-constraints", "The part can still move as a whole. A vibration study needs supports that hold it in every direction.");
  }
  const requestedModeCount = clampModeCount(options.modeCount ?? step.modeCount);
  const prepared = prepareStructuralSystem(model, step.boundaryConditions, [], options.hooks, "Modal", void 0, options.kernel);
  if (!prepared.ok)
    return prepared;
  const tolerance = finitePositive(options.modalTolerance) ?? DEFAULT_MODAL_TOLERANCE;
  const subspace = solveModalSubspace(prepared.system, requestedModeCount, {
    tolerance,
    maxSubspaceIterations: positiveInteger2(options.maxSubspaceIterations) ?? DEFAULT_SUBSPACE_ITERATIONS,
    maxCgIterations: options.maxIterations,
    preconditioner: modalPreconditioner(options.preconditioner),
    ssorOmega: options.ssorOmega,
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks
  });
  if (!subspace.ok)
    return subspace;
  const modes = subspace.modes.map((mode) => ({
    modeIndex: mode.modeIndex,
    eigenvalue: mode.eigenvalue,
    frequencyHz: mode.frequencyHz,
    scaledResidual: mode.scaledResidual,
    shape: normalizedModeShape(model, prepared.system, mode.vector)
  }));
  const massParticipation = modalMassParticipation({
    mass: prepared.system.mass,
    free: prepared.system.free,
    totalMass: prepared.system.totalMass,
    massUnits: solverMassUnits(model),
    computedOnProjectedModel: false,
    // Report Γ with the same sign as the exported, sign-normalized shape.
    modes: subspace.modes.map((mode) => ({ modeIndex: mode.modeIndex, vector: signAlignedModeVector(mode.vector) }))
  });
  const diagnostics = {
    dofs,
    sourceDofs: dofs,
    dofLimit,
    freeDofs: prepared.system.free.length,
    constrainedDofs: prepared.system.constraints.size,
    requestedModeCount,
    convergedModeCount: modes.length,
    blockSize: subspace.blockSize,
    subspaceIterations: subspace.subspaceIterations,
    tolerance,
    totalMass: prepared.system.totalMass,
    ...subspace.warning ? { partialConvergenceWarning: subspace.warning } : {},
    ...subspace.precisionLimitedModes?.length ? {
      precisionLimitedModes: subspace.precisionLimitedModes,
      precisionLimitWarning: subspace.precisionLimitWarning
    } : {},
    linearSolver: subspace.linearSolver,
    ...subspace.modeCountCheck ? { modeCountCheck: subspace.modeCountCheck } : {},
    solver: "opencae-core-block-shift-invert"
  };
  const result = { modes, massParticipation };
  return {
    ok: true,
    result: { ...result, coreResult: modalCoreResultFromSolve(model, result, diagnostics) },
    diagnostics
  };
}
function solveModalSubspace(system, requestedModeCount, options = {}) {
  const size = system.free.length;
  if (size === 0)
    return insufficientConstraints();
  if (!allFinite(system.stiffness.values) || !allFinite(system.mass))
    return { ok: false, error: NON_FINITE_ERROR };
  if (csrDiagonal(system.stiffness).every((value) => value === 0))
    return insufficientConstraints();
  const target = Math.min(clampModeCount(requestedModeCount), size);
  if (options.frequencyEstimateSeed) {
    if (target !== 1 || options.frequencyEstimateSeed.length !== size)
      return insufficientConstraints();
    return solveFrequencyEstimate(system, options.frequencyEstimateSeed, {
      iterations: positiveInteger2(options.frequencyEstimateIterations) ?? DEFAULT_FREQUENCY_ESTIMATE_ITERATIONS,
      maxCgIterations: options.maxCgIterations,
      linearSolver: options.linearSolver,
      kernel: options.kernel,
      hooks: options.hooks
    });
  }
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: directUnlessIterative(options.linearSolver),
    kernel: options.kernel,
    maxIterations: options.maxCgIterations,
    preconditioner: options.preconditioner ?? "jacobi",
    ssorOmega: options.ssorOmega,
    hooks: stageHooks(options.hooks, 0, FACTORED),
    modeCount: iteratedModes(target, size)
  });
  if (!created.ok)
    return created;
  const linearSystem = created.system;
  try {
    return iterateSubspace(system, linearSystem, target, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted)
      throw error;
    return { ok: false, error: interrupted };
  } finally {
    linearSystem.dispose();
  }
}
function iteratedModes(target, size) {
  return Math.min(target + 2, size);
}
function iterateSubspace(system, linearSystem, target, options) {
  if (linearSystem.singular)
    return insufficientConstraints();
  const direct = linearSystem.method === "direct";
  const size = system.free.length;
  const blockSize = iteratedModes(target, size);
  const tolerance = finitePositive(options.tolerance) ?? DEFAULT_MODAL_TOLERANCE;
  const maxSubspaceIterations = positiveInteger2(options.maxSubspaceIterations) ?? DEFAULT_SUBSPACE_ITERATIONS;
  const seeding = stageHooks(options.hooks, FACTORED, SEEDED);
  const seeds = linearSystem.lowestModes(system.mass, blockSize, (fraction) => {
    seeding?.onProgress?.({ phase: "solve", completed: fraction, total: 1 });
    return seeding?.shouldCancel?.() ?? false;
  }) ?? [];
  let basis = [...seeds, ...deterministicInitialBlock(size, blockSize).slice(seeds.length)];
  if (!massOrthonormalize(basis, system.mass))
    return insufficientConstraints();
  const residualGamma = sparseRoundingGamma(csrMaxRowNonZeros(system.stiffness) + MODAL_RESIDUAL_EXTRA_TERMS);
  let latestModes = [];
  let latestConverged = [];
  let completedIterations = 0;
  let basisEigenvalues;
  let basisInnerFloors;
  for (let iteration = 1; iteration <= maxSubspaceIterations; iteration += 1) {
    if (options.hooks?.shouldCancel?.())
      return failureResult("cancelled", "Solve cancelled.");
    const inverseBlock = [];
    for (let blockIndex = 0; blockIndex < basis.length; blockIndex += 1) {
      const vector2 = basis[blockIndex];
      const rhs = massProduct(system.mass, vector2);
      const solved2 = linearSystem.solve(rhs, {
        // Never ask CG for a relative residual below this vector's own
        // representation floor: past it, more CG iterations shrink only the
        // recursive residual while the true residual stays put.
        tolerance: Math.max(modalInnerTolerance(iteration), basisInnerFloors?.[blockIndex] ?? 0),
        initialGuess: modalInverseInitialGuess(vector2, basisEigenvalues?.[blockIndex]),
        hooks: modalInnerSolveHooks(options.hooks, iteration, blockIndex, blockSize, maxSubspaceIterations)
      });
      if (!solved2.ok)
        return unsolvable(solved2.error);
      inverseBlock.push(solved2.solution);
    }
    if (!massOrthonormalize(inverseBlock, system.mass))
      return insufficientConstraints();
    const projected = projectedStiffness(system, inverseBlock);
    const eigensystem = symmetricEigenDecomposition(projected, blockSize);
    basisEigenvalues = eigensystem.values;
    const ritzVectors = rotateBlock(inverseBlock, eigensystem.vectors);
    if (!massOrthonormalize(ritzVectors, system.mass))
      return insufficientConstraints();
    const blockModes = eigensystem.values.map((eigenvalue, index) => {
      const vector2 = ritzVectors[index];
      const residual = modalResidual(system, vector2, eigenvalue);
      const mode = {
        modeIndex: index + 1,
        eigenvalue,
        frequencyHz: eigenvalue > 0 ? Math.sqrt(eigenvalue) / (2 * Math.PI) : 0,
        scaledResidual: residual.scaledResidual,
        residualFloor: residualGamma * residual.roundingScale,
        vector: vector2
      };
      return { mode, innerFloor: Number.EPSILON * residual.roundingScale };
    });
    basisInnerFloors = blockModes.map((entry) => entry.innerFloor);
    const previousResiduals = latestModes.map((mode) => mode.scaledResidual);
    latestModes = blockModes.slice(0, target).map((entry) => entry.mode);
    completedIterations = iteration;
    const converged2 = latestModes.filter((mode, index) => modalModeConverged(mode, tolerance, previousResiduals[index]));
    latestConverged = converged2;
    options.hooks?.onProgress?.({
      phase: "solve",
      ...direct ? { completed: SEEDED + (1 - SEEDED) * (converged2.length / target), total: 1 } : { completed: iteration, total: maxSubspaceIterations },
      iteration,
      relativeResidual: latestModes.reduce((maximum, mode) => Math.max(maximum, mode.scaledResidual), 0)
    });
    if (converged2.length === target) {
      const linearSolver = linearSystem.diagnostics();
      const modeCountCheck = countModes(system, linearSystem, blockModes.map((entry) => entry.mode), target);
      return {
        ok: true,
        modes: converged2,
        requestedModeCount: target,
        blockSize,
        subspaceIterations: iteration,
        ...precisionLimitReport(converged2, tolerance),
        linearSolver,
        ...modeCountCheck ? { modeCountCheck } : {},
        ...modeCountCheck && modeCountCheck.counted > modeCountCheck.reported ? {
          warning: `The part has ${modeCountCheck.counted} natural frequencies below ${modeCountCheck.belowHz.toPrecision(4)} Hz, but only ${modeCountCheck.reported} were found. Ask for more shapes to see the rest.`
        } : {}
      };
    }
    basis = ritzVectors;
  }
  const converged = latestConverged;
  const residualSummary = latestModes.map((mode) => `shape ${mode.modeIndex}: ${mode.scaledResidual.toExponential(3)}`).join(", ");
  const warning = `Only ${converged.length} of the ${target} shapes asked for were solved closely enough. Ask for fewer shapes, or use a finer mesh.` + (residualSummary ? ` Relative error left, at most ${tolerance} allowed: ${residualSummary}.` : "");
  return {
    ok: true,
    modes: converged,
    requestedModeCount: target,
    blockSize,
    subspaceIterations: completedIterations,
    warning,
    ...precisionLimitReport(converged, tolerance),
    linearSolver: linearSystem.diagnostics()
  };
}
function countModes(system, linearSystem, modes, target) {
  for (let reported = target; reported < modes.length; reported += 1) {
    const below = modes[reported - 1].eigenvalue;
    const above = modes[reported].eigenvalue;
    if (!(above > below * (1 + MODE_GAP)))
      continue;
    const limit = Math.sqrt(below * above);
    const counted = linearSystem.countModesBelow(limit, system.mass);
    return counted === void 0 ? void 0 : { belowHz: Math.sqrt(limit) / (2 * Math.PI), counted, reported };
  }
  return void 0;
}
function modalModeConverged(mode, tolerance, previousResidual) {
  if (!(mode.eigenvalue > 0) || !Number.isFinite(mode.frequencyHz))
    return false;
  if (mode.scaledResidual <= tolerance)
    return true;
  return mode.scaledResidual <= mode.residualFloor && previousResidual !== void 0 && mode.scaledResidual > MODAL_FLOOR_STAGNATION_RATIO * previousResidual;
}
function precisionLimitReport(converged, tolerance) {
  const limited = converged.filter((mode) => mode.scaledResidual > tolerance).map((mode) => ({ modeIndex: mode.modeIndex, scaledResidual: mode.scaledResidual, residualFloor: mode.residualFloor }));
  if (limited.length === 0)
    return {};
  const detail = limited.map((mode) => `shape ${mode.modeIndex}: ${mode.scaledResidual.toExponential(3)} (at best ${mode.residualFloor.toExponential(3)})`).join(", ");
  return {
    precisionLimitedModes: limited,
    precisionLimitWarning: `${limited.length === 1 ? "Shape" : "Shapes"} ${limited.map((mode) => mode.modeIndex).join(", ")} could be solved only as closely as the numbers of a computer allow. Relative error left, where ${tolerance} was asked for: ${detail}.`
  };
}
function modalInnerSolveHooks(hooks, subspaceIteration, blockIndex, blockSize, maxSubspaceIterations) {
  if (!hooks)
    return void 0;
  return {
    shouldCancel: hooks.shouldCancel,
    onProgress: hooks.onProgress ? (event) => {
      const innerFraction = event.total > 0 ? Math.min(Math.max(event.completed / event.total, 0), 1) : 0;
      hooks.onProgress?.({
        ...event,
        completed: subspaceIteration - 1 + (blockIndex + innerFraction) / blockSize,
        total: maxSubspaceIterations
      });
    } : void 0
  };
}
function modalPreconditioner(value) {
  return value === "none" || value === "jacobi" || value === "ssor" ? value : "jacobi";
}
function modalInnerTolerance(subspaceIteration) {
  if (subspaceIteration <= 1)
    return 1e-3;
  if (subspaceIteration === 2)
    return 1e-5;
  if (subspaceIteration === 3)
    return 1e-7;
  return DEFAULT_INNER_TOLERANCE;
}
function modalInverseInitialGuess(vector2, eigenvalue) {
  if (!(eigenvalue && eigenvalue > 0 && Number.isFinite(eigenvalue)))
    return void 0;
  const guess = new Float64Array(vector2.length);
  const inverseEigenvalue = 1 / eigenvalue;
  for (let index = 0; index < vector2.length; index += 1)
    guess[index] = vector2[index] * inverseEigenvalue;
  return guess;
}
function solveFrequencyEstimate(system, seed, options) {
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: directUnlessIterative(options.linearSolver),
    kernel: options.kernel,
    tolerance: FREQUENCY_ESTIMATE_INNER_TOLERANCE,
    maxIterations: options.maxCgIterations,
    preconditioner: "jacobi",
    hooks: options.hooks
  });
  if (!created.ok)
    return created;
  try {
    return created.system.singular ? insufficientConstraints() : iterateFrequencyEstimate(system, created.system, seed, options);
  } finally {
    created.system.dispose();
  }
}
function iterateFrequencyEstimate(system, linearSystem, seed, options) {
  const size = system.free.length;
  let vector2 = Float64Array.from(seed);
  let seeded = false;
  for (const value of vector2) {
    if (value !== 0) {
      seeded = true;
      break;
    }
  }
  if (!seeded)
    vector2.fill(1);
  for (let iteration = 0; iteration < options.iterations; iteration += 1) {
    if (options.hooks?.shouldCancel?.())
      return failureResult("cancelled", "Solve cancelled.");
    const massNorm = Math.sqrt(massDot(system.mass, vector2, vector2));
    if (!(massNorm > 0) || !Number.isFinite(massNorm))
      return insufficientConstraints();
    const rhs = new Float64Array(size);
    for (let index = 0; index < size; index += 1)
      rhs[index] = system.mass[index] * vector2[index] / massNorm;
    const solved2 = linearSystem.solve(rhs, { initialGuess: vector2 });
    if (!solved2.ok)
      return unsolvable(solved2.error);
    vector2 = Float64Array.from(solved2.solution);
  }
  const stiffnessProduct = csrMatVec(system.stiffness, vector2);
  const numerator = dot7(vector2, stiffnessProduct);
  const denominator = massDot(system.mass, vector2, vector2);
  if (!(numerator > 0) || !(denominator > 0))
    return insufficientConstraints();
  const eigenvalue = numerator / denominator;
  const frequencyHz = Math.sqrt(eigenvalue) / (2 * Math.PI);
  if (!Number.isFinite(frequencyHz) || !(frequencyHz > 0))
    return insufficientConstraints();
  const residual = modalResidual(system, vector2, eigenvalue);
  return {
    ok: true,
    modes: [{
      modeIndex: 1,
      eigenvalue,
      frequencyHz,
      scaledResidual: residual.scaledResidual,
      residualFloor: sparseRoundingGamma(csrMaxRowNonZeros(system.stiffness) + MODAL_RESIDUAL_EXTRA_TERMS) * residual.roundingScale,
      vector: vector2
    }],
    requestedModeCount: 1,
    blockSize: 1,
    subspaceIterations: options.iterations,
    linearSolver: linearSystem.diagnostics()
  };
}
function projectedStiffness(system, basis) {
  const size = basis.length;
  const projected = new Float64Array(size * size);
  const stiffnessProducts = basis.map((vector2) => csrMatVec(system.stiffness, vector2));
  for (let row = 0; row < size; row += 1) {
    for (let column = row; column < size; column += 1) {
      const value = dot7(basis[row], stiffnessProducts[column]);
      projected[row * size + column] = value;
      projected[column * size + row] = value;
    }
  }
  return projected;
}
function modalResidual(system, vector2, eigenvalue) {
  const { product: stiffnessProduct, absoluteProduct } = csrMatVecWithAbsolute(system.stiffness, vector2);
  const massProductVector = massProduct(system.mass, vector2);
  const absoluteEigenvalue = Math.abs(eigenvalue);
  const residual = new Float64Array(vector2.length);
  const absoluteTerms = new Float64Array(vector2.length);
  for (let index = 0; index < residual.length; index += 1) {
    residual[index] = stiffnessProduct[index] - eigenvalue * massProductVector[index];
    absoluteTerms[index] = absoluteProduct[index] + absoluteEigenvalue * Math.abs(massProductVector[index]);
  }
  const scale4 = Math.max(norm(stiffnessProduct), absoluteEigenvalue * norm(massProductVector));
  if (!(scale4 > 0) || !Number.isFinite(scale4)) {
    return { scaledResidual: Number.POSITIVE_INFINITY, roundingScale: Number.POSITIVE_INFINITY };
  }
  return { scaledResidual: norm(residual) / scale4, roundingScale: norm(absoluteTerms) / scale4 };
}
function csrMatVecWithAbsolute(matrix, vector2) {
  const product = new Float64Array(matrix.rowCount);
  const absoluteProduct = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    let sum = 0;
    let absoluteSum = 0;
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      const term = matrix.values[entry] * vector2[matrix.colInd[entry]];
      sum += term;
      absoluteSum += Math.abs(term);
    }
    product[row] = sum;
    absoluteProduct[row] = absoluteSum;
  }
  return { product, absoluteProduct };
}
function csrMaxRowNonZeros(matrix) {
  let maximum = 0;
  for (let row = 0; row < matrix.rowCount; row += 1) {
    maximum = Math.max(maximum, matrix.rowPtr[row + 1] - matrix.rowPtr[row]);
  }
  return maximum;
}
function massOrthonormalize(vectors, mass) {
  for (let index = 0; index < vectors.length; index += 1) {
    const vector2 = vectors[index];
    for (let pass = 0; pass < 2; pass += 1) {
      for (let previous = 0; previous < index; previous += 1) {
        const projection = massDot(mass, vectors[previous], vector2);
        for (let component = 0; component < vector2.length; component += 1) {
          vector2[component] -= projection * vectors[previous][component];
        }
      }
    }
    const vectorNorm = Math.sqrt(massDot(mass, vector2, vector2));
    if (!(vectorNorm > 1e-14) || !Number.isFinite(vectorNorm))
      return false;
    for (let component = 0; component < vector2.length; component += 1)
      vector2[component] /= vectorNorm;
  }
  return true;
}
function deterministicInitialBlock(size, blockSize) {
  return Array.from({ length: blockSize }, (_, column) => {
    const vector2 = new Float64Array(size);
    for (let row = 0; row < size; row += 1) {
      vector2[row] = Math.sin((row + 1) * (column + 1) * 0.6180339887498948) + 0.5 * Math.cos((row + 1) * (column + 2) * 0.414213562373095);
    }
    vector2[column % size] += 1;
    return vector2;
  });
}
function rotateBlock(basis, eigenvectors) {
  const size = basis.length;
  return Array.from({ length: size }, (_, outputColumn) => {
    const vector2 = new Float64Array(basis[0].length);
    for (let inputColumn = 0; inputColumn < size; inputColumn += 1) {
      const coefficient = eigenvectors[inputColumn * size + outputColumn];
      for (let row = 0; row < vector2.length; row += 1)
        vector2[row] += coefficient * basis[inputColumn][row];
    }
    return vector2;
  });
}
function symmetricEigenDecomposition(matrix, size) {
  const a = Float64Array.from(matrix);
  const vectors = new Float64Array(size * size);
  for (let index = 0; index < size; index += 1)
    vectors[index * size + index] = 1;
  const limit = Math.max(32, size * size * 100);
  for (let sweep = 0; sweep < limit; sweep += 1) {
    let p = 0;
    let q = 0;
    let maximum = 0;
    let diagonalScale = 0;
    for (let row = 0; row < size; row += 1)
      diagonalScale = Math.max(diagonalScale, Math.abs(a[row * size + row]));
    for (let row = 0; row < size; row += 1) {
      for (let column = row + 1; column < size; column += 1) {
        const pairScale = Math.sqrt(Math.abs(a[row * size + row] * a[column * size + column]));
        const reference = pairScale > 0 ? pairScale : diagonalScale;
        const value = reference > 0 ? Math.abs(a[row * size + column]) / reference : Math.abs(a[row * size + column]);
        if (value > maximum) {
          maximum = value;
          p = row;
          q = column;
        }
      }
    }
    if (maximum <= RAYLEIGH_RITZ_RELATIVE_OFF_DIAGONAL)
      break;
    const app = a[p * size + p];
    const aqq = a[q * size + q];
    const apq = a[p * size + q];
    const angle = 0.5 * Math.atan2(2 * apq, aqq - app);
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    for (let row = 0; row < size; row += 1) {
      if (row === p || row === q)
        continue;
      const arp = a[row * size + p];
      const arq = a[row * size + q];
      const nextP = cosine * arp - sine * arq;
      const nextQ = sine * arp + cosine * arq;
      a[row * size + p] = nextP;
      a[p * size + row] = nextP;
      a[row * size + q] = nextQ;
      a[q * size + row] = nextQ;
    }
    a[p * size + p] = cosine * cosine * app - 2 * sine * cosine * apq + sine * sine * aqq;
    a[q * size + q] = sine * sine * app + 2 * sine * cosine * apq + cosine * cosine * aqq;
    a[p * size + q] = 0;
    a[q * size + p] = 0;
    for (let row = 0; row < size; row += 1) {
      const vrp = vectors[row * size + p];
      const vrq = vectors[row * size + q];
      vectors[row * size + p] = cosine * vrp - sine * vrq;
      vectors[row * size + q] = sine * vrp + cosine * vrq;
    }
  }
  const order = Array.from({ length: size }, (_, index) => index).sort((left, right) => a[left * size + left] - a[right * size + right] || left - right);
  const sortedVectors = new Float64Array(size * size);
  const values = order.map((sourceColumn, outputColumn) => {
    for (let row = 0; row < size; row += 1) {
      sortedVectors[row * size + outputColumn] = vectors[row * size + sourceColumn];
    }
    return a[sourceColumn * size + sourceColumn];
  });
  return { values, vectors: sortedVectors };
}
function normalizedModeShape(model, system, reduced) {
  const full = expandFreeVector(model.counts.nodes * 3, system.free, reduced);
  let maximumVectorMagnitude = 0;
  let signComponent = 0;
  let signMagnitude = 0;
  for (let node = 0; node < model.counts.nodes; node += 1) {
    maximumVectorMagnitude = Math.max(maximumVectorMagnitude, Math.hypot(full[node * 3], full[node * 3 + 1], full[node * 3 + 2]));
  }
  for (const component of full) {
    if (Math.abs(component) > signMagnitude) {
      signMagnitude = Math.abs(component);
      signComponent = component;
    }
  }
  const scale4 = maximumVectorMagnitude > 0 ? (signComponent < 0 ? -1 : 1) / maximumVectorMagnitude : 1;
  for (let index = 0; index < full.length; index += 1)
    full[index] *= scale4;
  return full;
}
function signAlignedModeVector(reduced) {
  let signComponent = 0;
  for (const component of reduced) {
    if (Math.abs(component) > Math.abs(signComponent))
      signComponent = component;
  }
  return signComponent < 0 ? reduced.map((component) => -component) : reduced;
}
function massProduct(mass, vector2) {
  const result = new Float64Array(vector2.length);
  for (let index = 0; index < vector2.length; index += 1)
    result[index] = mass[index] * vector2[index];
  return result;
}
function massDot(mass, left, right) {
  let result = 0;
  for (let index = 0; index < left.length; index += 1)
    result += mass[index] * left[index] * right[index];
  return result;
}
function dot7(left, right) {
  let result = 0;
  for (let index = 0; index < left.length; index += 1)
    result += left[index] * right[index];
  return result;
}
function clampModeCount(value) {
  return Math.min(MAX_MODE_COUNT, Math.max(1, Math.floor(Number.isFinite(value) ? value : DEFAULT_MODE_COUNT)));
}
function positiveInteger2(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : void 0;
}
function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function unsolvable(error) {
  return error.code === "singular-system" || error.code === "cg-not-converged" ? insufficientConstraints() : { ok: false, error };
}
function insufficientConstraints() {
  return failureResult("insufficient-modal-constraints", "The part can still move as a whole. A vibration study needs supports that hold it in every direction.");
}
function failureResult(code, message) {
  return { ok: false, error: { code, message } };
}
function failure4(code, message, diagnostics) {
  return { ok: false, error: { code, message }, ...diagnostics ? { diagnostics } : {} };
}

// packages/solver-cpu/dist/stress-history.js
var BETWEEN = [0, 4, 6, 7, 4, 1, 5, 8, 6, 5, 2, 9, 7, 8, 9, 3];
var [[NEAR, FAR]] = TET10_GAUSS_POINTS2;
var SAME_GRADIENT = 1e-9;
var StressHistory = class _StressHistory {
  model;
  /** Squared until read, which leaves out one root per element and step. */
  squares;
  times;
  /** Physical gradients of the last three barycentric coordinates: once for a straight-sided element, at each Gauss point for a curved one. */
  gradients;
  curved;
  constructor(model, { gradients, curved }) {
    this.model = model;
    this.gradients = gradients;
    this.curved = curved;
    this.squares = new Float64Array(model.counts.elements);
    this.times = new Float64Array(model.counts.elements);
  }
  static create(model) {
    const found2 = elementGradients(model);
    return found2.ok ? { ok: true, history: new _StressHistory(model, found2) } : found2;
  }
  /** Takes in the displacement at one moment and returns what is highest then. */
  follow(displacement2, timeSeconds) {
    const { model, gradients, curved, squares, times } = this;
    const slopes = new Float64Array(36);
    const gradient = new Float64Array(36);
    let element = 0;
    let base = 0;
    let highest2 = 0;
    let utilization = 0;
    for (const { type, connectivity, materialIndex } of model.elementBlocks) {
      const { youngModulus, poissonRatio, yieldStrength } = model.materials[materialIndex];
      const shearSquared = (youngModulus / (2 * (1 + poissonRatio))) ** 2;
      const nodeCount = type === "Tet4" ? 4 : TET10_NODE_COUNT;
      const corners = type === "Tet4" ? 1 : 4;
      let highestHere = 0;
      for (let offset = 0; offset < connectivity.length; offset += nodeCount, element += 1) {
        base = cornerGradients(gradient, slopes, displacement2, connectivity, offset, corners, curved[element] === 1, gradients, base);
        let square = 0;
        for (let at = 0; at < corners * 9; at += 9) {
          const x = gradient[at], y = gradient[at + 4], z = gradient[at + 8];
          const xy = gradient[at + 1] + gradient[at + 3], yz = gradient[at + 5] + gradient[at + 7], xz = gradient[at + 2] + gradient[at + 6];
          const value = 2 * ((x - y) * (x - y) + (y - z) * (y - z) + (z - x) * (z - x)) + 3 * (xy * xy + yz * yz + xz * xz);
          if (value > square)
            square = value;
        }
        square *= shearSquared;
        if (square > highestHere)
          highestHere = square;
        if (square > squares[element]) {
          squares[element] = square;
          times[element] = timeSeconds;
        }
      }
      highest2 = Math.max(highest2, highestHere);
      if (yieldStrength)
        utilization = Math.max(utilization, Math.sqrt(highestHere) / yieldStrength);
    }
    return { stress: Math.sqrt(highest2), utilization };
  }
  /** The highest stress of each element so far, in solver units, and when it was reached. */
  peaks() {
    return { vonMises: this.squares.map(Math.sqrt), timeSeconds: this.times };
  }
};
function elementGradients(model) {
  const curved = new Uint8Array(model.counts.elements);
  const volumes = new Float64Array(model.counts.elements);
  const gradients = [];
  let element = 0;
  for (const { type, connectivity } of model.elementBlocks) {
    const nodeCount = type === "Tet4" ? 4 : TET10_NODE_COUNT;
    for (let offset = 0; offset < connectivity.length; offset += nodeCount, element += 1) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, connectivity, offset, nodeCount);
      if (type === "Tet4") {
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok)
          return geometry;
        volumes[element] = geometry.volume;
        for (let entry = 3; entry < 12; entry += 1)
          gradients.push(geometry.gradients[entry]);
        continue;
      }
      const own = [];
      for (const point of TET10_GAUSS_POINTS2) {
        const geometry = computeTet10PhysicalGradients(coordinates, point);
        if (!geometry.ok)
          return geometry;
        volumes[element] += TET10_GAUSS_WEIGHT * geometry.detJ;
        for (let entry = 3; entry < 12; entry += 1)
          own.push(geometry.gradients[entry] / (4 * point[Math.floor(entry / 3)] - 1));
      }
      const size = Math.max(...own.map(Math.abs));
      curved[element] = own.some((value, entry) => Math.abs(value - own[entry % 9]) > SAME_GRADIENT * size) ? 1 : 0;
      for (const value of curved[element] ? own : own.slice(0, 9))
        gradients.push(value);
    }
  }
  return { ok: true, gradients: Float64Array.from(gradients), curved, volumes };
}
function cornerGradients(out, slopes, displacement2, connectivity, offset, corners, isCurved, gradients, base) {
  if (corners === 1)
    tet4Slopes(slopes, displacement2, connectivity, offset);
  else
    tet10Slopes(slopes, displacement2, connectivity, offset);
  if (isCurved) {
    curvedGradients(out, slopes, gradients, base);
    return base + 36;
  }
  for (let corner = 0; corner < corners; corner += 1)
    multiply(out, corner * 9, slopes, corner * 9, gradients, base);
  return base + 9;
}
function tet4Slopes(out, u, connectivity, offset) {
  const first = connectivity[offset] * 3;
  for (let coordinate2 = 0; coordinate2 < 3; coordinate2 += 1) {
    const node = connectivity[offset + coordinate2 + 1] * 3;
    for (let component = 0; component < 3; component += 1)
      out[component * 3 + coordinate2] = u[node + component] - u[first + component];
  }
}
function tet10Slopes(out, u, connectivity, offset) {
  const first = connectivity[offset] * 3;
  for (let corner = 0; corner < 4; corner += 1) {
    const edge = connectivity[offset + BETWEEN[corner * 4]] * 3;
    const x = 4 * u[edge] - u[first], y = 4 * u[edge + 1] - u[first + 1], z = 4 * u[edge + 2] - u[first + 2];
    for (let coordinate2 = 1; coordinate2 < 4; coordinate2 += 1) {
      const between = connectivity[offset + BETWEEN[corner * 4 + coordinate2]] * 3;
      const node = connectivity[offset + coordinate2] * 3;
      const at = corner * 9 + coordinate2 - 1;
      out[at] = 4 * u[between] - u[node] - x;
      out[at + 3] = 4 * u[between + 1] - u[node + 1] - y;
      out[at + 6] = 4 * u[between + 2] - u[node + 2] - z;
    }
  }
}
function curvedGradients(out, slopes, gradients, base) {
  const atPoint = new Float64Array(9);
  const inPoints = new Float64Array(36);
  for (let point = 0; point < 4; point += 1) {
    for (let entry = 0; entry < 9; entry += 1) {
      atPoint[entry] = FAR * (slopes[entry] + slopes[entry + 9] + slopes[entry + 18] + slopes[entry + 27]) + (NEAR - FAR) * slopes[point * 9 + entry];
    }
    multiply(inPoints, point * 9, atPoint, 0, gradients, base + point * 9);
  }
  for (let entry = 0; entry < 9; entry += 1) {
    const sum = inPoints[entry] + inPoints[entry + 9] + inPoints[entry + 18] + inPoints[entry + 27];
    for (let corner = 0; corner < 36; corner += 9)
      out[corner + entry] = (inPoints[corner + entry] - FAR * sum) / (NEAR - FAR);
  }
}
function multiply(out, to, left, l, right, r) {
  for (let row = 0; row < 9; row += 3) {
    const a = left[l + row], b = left[l + row + 1], c = left[l + row + 2];
    out[to + row] = a * right[r] + b * right[r + 3] + c * right[r + 6];
    out[to + row + 1] = a * right[r + 1] + b * right[r + 4] + c * right[r + 7];
    out[to + row + 2] = a * right[r + 2] + b * right[r + 5] + c * right[r + 8];
  }
}

// packages/solver-cpu/dist/dynamic-mdof.js
var DEFAULT_END_TIME_SECONDS = 0.1;
var DEFAULT_TIME_STEP_SECONDS = 5e-3;
var DEFAULT_OUTPUT_INTERVAL_SECONDS = 5e-3;
var DEFAULT_DAMPING_RATIO = 0.02;
var DEFAULT_MAX_FRAMES = 1e4;
var PEAK_FRAMES = 3;
function solveDynamicLinearTetMDOF(input, options = {}) {
  return solveDynamicMdofTet4Cpu(input, options);
}
function solveDynamicMdofTet4Cpu(input, options = {}) {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok)
    return { ok: false, error: modelResult.error };
  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError)
    return { ok: false, error: limitError, diagnostics: { dofs } };
  const settings = dynamicSettings(model, options);
  if (settings.endTime <= settings.startTime) {
    return failure5("invalid-time-range", "The end time must be after the start time.");
  }
  const expectedFrameCount = estimateFrameCount(settings);
  if (expectedFrameCount > settings.maxFrames) {
    return failure5("too-many-frames", `This run would save ${expectedFrameCount} moments, more than the ${settings.maxFrames} allowed. Use a longer output interval.`);
  }
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "staticLinear" && step.type !== "dynamicLinear") {
    return failure5("invalid-step", "Selected dynamic step must be staticLinear or dynamicLinear.");
  }
  const hooks = options.hooks;
  const prepared = prepareStructuralSystem(model, step.boundaryConditions, step.loads, hooks, "Dynamic", void 0, options.kernel);
  if (!prepared.ok)
    return prepared;
  const effectiveSystems = new EffectiveSystems(prepared.system, options);
  try {
    return solveDynamicPreparedSystem(model, prepared.system, settings, options, effectiveSystems);
  } finally {
    effectiveSystems.dispose();
  }
}
function solveDynamicLinearTetLoadCases(input, cases, options = {}, onCaseComplete, retainCompletedCases = true) {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok)
    return { ok: false, error: modelResult.error };
  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError)
    return { ok: false, error: limitError, diagnostics: { dofs } };
  if (!cases.length)
    return { ok: false, error: { code: "missing-load-cases", message: "At least one enabled dynamic load case is required." } };
  const steps2 = cases.map((loadCase) => ({ loadCase, step: model.steps[loadCase.stepIndex] }));
  if (steps2.some(({ step }) => step?.type !== "dynamicLinear")) {
    return { ok: false, error: { code: "invalid-step", message: "Every dynamic load case must reference a dynamicLinear step." } };
  }
  const dynamicSteps = steps2;
  const firstStep = dynamicSteps[0].step;
  if (dynamicSteps.some(({ step }) => !sameStrings(step.boundaryConditions, firstStep.boundaryConditions))) {
    return { ok: false, error: { code: "case-support-mismatch", message: "Dynamic load cases must share identical supports." } };
  }
  if (dynamicSteps.some(({ step }) => !sameDynamicStepSettings(step, firstStep))) {
    return { ok: false, error: { code: "case-solver-settings-mismatch", message: "Dynamic load cases must share identical time integration and damping settings." } };
  }
  const prepared = prepareStructuralSystem(model, firstStep.boundaryConditions, firstStep.loads, options.hooks, "Dynamic", void 0, options.kernel);
  if (!prepared.ok)
    return prepared;
  const sharedSettings = dynamicSettings(model, { ...options, stepIndex: cases[0].stepIndex });
  const sharedDamping = resolveRayleighDamping(prepared.system, sharedSettings, options);
  const solvedCases = [];
  const effectiveSystems = new EffectiveSystems(prepared.system, options);
  try {
    for (const { loadCase, step } of dynamicSteps) {
      const loadAssembly = assembleNodalForcesWithDiagnostics(model, step.loads);
      if (!loadAssembly.ok)
        return { ok: false, error: loadAssembly.error, caseId: loadCase.id };
      const fullLoad = loadAssembly.forces;
      const system = {
        ...prepared.system,
        fullLoad,
        load: reduceCsrRhs(prepared.system.fullStiffness, fullLoad, prepared.system.free, prepared.system.constraints),
        loadAssembly: hasAdvancedLoadPrimitives(model, step.loads) ? loadAssembly.diagnostics : void 0
      };
      const settings = dynamicSettings(model, { ...options, stepIndex: loadCase.stepIndex });
      const solved2 = solveDynamicPreparedSystem(model, system, settings, { ...options, stepIndex: loadCase.stepIndex }, effectiveSystems, sharedDamping);
      if (!solved2.ok)
        return { ...solved2, caseId: loadCase.id };
      const entry = { id: loadCase.id, result: solved2.result, diagnostics: solved2.diagnostics };
      onCaseComplete?.(entry);
      if (retainCompletedCases)
        solvedCases.push(entry);
    }
  } finally {
    effectiveSystems.dispose();
  }
  return { ok: true, cases: solvedCases };
}
function solveDynamicPreparedSystem(model, system, settings, options, effectiveSystems, sharedDamping) {
  if (settings.endTime <= settings.startTime)
    return failure5("invalid-time-range", "The end time must be after the start time.");
  const expectedFrameCount = estimateFrameCount(settings);
  if (expectedFrameCount > settings.maxFrames) {
    return failure5("too-many-frames", `This run would save ${expectedFrameCount} moments, more than the ${settings.maxFrames} allowed. Use a longer output interval.`);
  }
  const hooks = options.hooks;
  const free = system.free;
  const damping = sharedDamping ?? resolveRayleighDamping(system, settings, options);
  const rayleighAlpha = damping.alpha;
  const rayleighBeta = damping.beta;
  const stored = [];
  const cgConvergence = [];
  const supportCoupling = supportCouplingForce(system);
  let state = {
    time: settings.startTime,
    u: new Float64Array(free.length),
    v: new Float64Array(free.length),
    a: initialAcceleration(system, effectiveLoad(system, supportCoupling, profileAt(settings.startTime, settings), rayleighBeta)),
    solve: { iterations: 0, residualNorm: 0, relativeResidual: 0 },
    stored: false
  };
  let nextOutputTime = settings.startTime + settings.outputInterval;
  const storeFrame = (state2) => {
    const created = createFrame(model, system, free, state2.u, state2.v, state2.a, stored.length, round(state2.time, 9), profileAt(state2.time, settings), rayleighAlpha, rayleighBeta);
    if (!created.ok)
      return created.error;
    state2.stored = true;
    stored.push({ frame: created.frame, relativeImbalance: created.relativeImbalance, solve: state2.solve });
    hooks?.onProgress?.({ phase: "frames", completed: stored.length, total: expectedFrameCount });
    return void 0;
  };
  const initialFrameError = storeFrame(state);
  if (initialFrameError)
    return { ok: false, error: initialFrameError };
  const followed = StressHistory.create(model);
  if (!followed.ok)
    return followed;
  const stressHistory = followed.history;
  const supportForce = movesSuddenly(system, profileAt(settings.startTime, settings)) ? void 0 : supportForceOverTime(system, rayleighAlpha);
  const peaks = {};
  const comparePeaks = (state2) => {
    const profile = profileAt(state2.time, settings);
    const displacement2 = expandFreeVector(model.counts.nodes * 3, free, state2.u, system.constraints, profile.scale);
    const { stress, utilization } = stressHistory.follow(displacement2, round(state2.time, 9));
    peaks.displacement = higherPeak(peaks.displacement, { value: maxNodeVectorNorm3(displacement2), state: state2 });
    peaks.stress = higherPeak(peaks.stress, { value: stress, state: state2 });
    peaks.utilization = higherPeak(peaks.utilization, { value: utilization, state: state2 });
    if (supportForce)
      peaks.supportForce = higherPeak(peaks.supportForce, { value: supportForce(state2, profile), state: state2 });
  };
  comparePeaks(state);
  const maxSteps = Math.ceil((settings.endTime - settings.startTime) / settings.timeStep) + 2;
  for (let stepIndex = 0; stepIndex < maxSteps && timeIsBeforeTarget(state.time, settings.endTime); stepIndex += 1) {
    if (hooks?.shouldCancel?.()) {
      return failure5("cancelled", "Solve cancelled.");
    }
    const time = Math.min(state.time + settings.timeStep, settings.endTime);
    const dt = time - state.time;
    const effective = effectiveSystems.forTimeStep(dt, rayleighAlpha, rayleighBeta);
    if (!effective.ok)
      return effective;
    const load = effectiveLoad(system, supportCoupling, profileAt(time, settings), rayleighBeta);
    const next = newmarkStep(system, effective.system, state.u, state.v, state.a, load, dt, rayleighAlpha, rayleighBeta);
    if (!next.ok)
      return { ok: false, error: next.error };
    cgConvergence.push(next.convergence);
    const { iterations, residualNorm, relativeResidual } = next;
    state = { time, u: next.u, v: next.v, a: next.a, solve: { iterations, residualNorm, relativeResidual }, stored: false };
    comparePeaks(state);
    if (timeHasReachedTarget(time, nextOutputTime) || timeHasReachedTarget(time, settings.endTime)) {
      const frameError = storeFrame(state);
      if (frameError)
        return { ok: false, error: frameError };
      while (timeHasReachedTarget(time, nextOutputTime))
        nextOutputTime += settings.outputInterval;
    }
  }
  for (const peak of [peaks.displacement, peaks.stress, peaks.utilization]) {
    const frameError = peak && !peak.state.stored ? storeFrame(peak.state) : void 0;
    if (frameError)
      return { ok: false, error: frameError };
  }
  const { frames, convergence, reactionBalance } = framesInTimeOrder(stored);
  const peakDisplacement = Math.max(...frames.map((frame) => maxNodeVectorNorm3(frame.displacement.values)), 0);
  const peakVelocity = Math.max(...frames.map((frame) => maxAbs2(frame.velocity.values)), 0);
  const peakAcceleration = Math.max(...frames.map((frame) => maxAbs2(frame.acceleration.values)), 0);
  const peakStress = Math.max(...frames.map((frame) => maxAbs2(frame.stress.values)), 0);
  const minSafetyFactor = minimumPositiveFinite(frames.map((frame) => frame.safety_factor.values));
  const equivalentMass = system.totalMass;
  const equivalentStiffness = estimateEquivalentStiffness(system);
  const diagnostics = {
    dofs: structuralDofCount(model),
    freeDofs: free.length,
    constrainedDofs: system.constraints.size,
    relativeResidual: 0,
    maxDisplacement: peakDisplacement,
    maxVonMisesStress: Math.max(...frames.map((frame) => maxAbs2((frame.vonMisesPeak ?? frame.vonMises).values)), 0),
    solverMode: "sparse",
    ...effectiveSystems.current?.convergence(cgConvergence),
    ...effectiveSystems.current ? { linearSolver: effectiveSystems.current.diagnostics() } : {},
    ...system.loadAssembly ? { loadAssembly: system.loadAssembly } : {},
    ...system.connections ? { connections: system.connections } : {},
    frameCount: frames.length,
    visualizationSmoothing: options.visualizationSmoothing,
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    dampingRatio: settings.dampingRatio,
    rayleighAlpha,
    rayleighBeta,
    rayleighCalibration: damping.calibration,
    newmarkGamma: 0.5,
    newmarkBeta: 0.25,
    loadProfile: settings.loadProfile,
    equivalentMass,
    equivalentStiffness,
    peakDisplacement,
    peakStress,
    peakVelocity,
    peakAcceleration,
    peakStressTimeSeconds: round(peaks.stress.state.time, 9),
    ...peaks.supportForce ? { peakSupportForce: peaks.supportForce.value, peakSupportForceTimeSeconds: round(peaks.supportForce.state.time, 9) } : {},
    minSafetyFactor,
    convergence,
    totalMass: system.totalMass,
    reactionBalance,
    solver: "opencae-core-mdof-newmark"
  };
  const elementPeaks = stressHistory.peaks();
  const dynamicResult = {
    staticResult: {
      displacement: frames.at(-1)?.displacement.values ?? new Float64Array(model.counts.nodes * 3),
      reactionForce: frames.at(-1)?.reactionForce ?? new Float64Array(model.counts.nodes * 3),
      strain: frames.at(-1)?.strain.values ?? new Float64Array(model.counts.elements * 6),
      stress: frames.at(-1)?.stress.values ?? new Float64Array(model.counts.elements * 6),
      vonMises: frames.at(-1)?.vonMises.values ?? new Float64Array(model.counts.elements),
      nodalVonMises: frames.at(-1)?.nodalVonMises.values ?? new Float64Array(model.counts.nodes),
      nodalStress: frames.at(-1)?.nodalStress.values ?? new Float64Array(model.counts.nodes * 6),
      ...frames.at(-1)?.interfaceNodalStress ? { interfaceNodalStress: frames.at(-1).interfaceNodalStress } : {},
      vonMisesPeak: frames.at(-1)?.vonMisesPeak?.values,
      provenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-sparse-tet",
        resultSource: "computed",
        meshSource: model.meshProvenance?.meshSource === "actual_volume_mesh" ? "actual_volume_mesh" : "structured_block_core"
      }
    },
    frames,
    elementPeaks: { ...elementPeaks, safetyFactor: computeSafetyFactor2(model, elementPeaks.vonMises) }
  };
  dynamicResult.coreResult = dynamicCoreResultFromSolve(model, dynamicResult, diagnostics);
  dynamicResult.staticResult.coreResult = dynamicResult.coreResult;
  return {
    ok: true,
    result: dynamicResult,
    diagnostics
  };
}
function sameStrings(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
function sameDynamicStepSettings(left, right) {
  return optionalTimeValuesMatch(left.startTime, right.startTime) && optionalTimeValuesMatch(left.endTime, right.endTime) && optionalTimeValuesMatch(left.timeStep, right.timeStep) && optionalTimeValuesMatch(left.outputInterval, right.outputInterval) && left.loadProfile === right.loadProfile && left.dampingRatio === right.dampingRatio && left.rayleighAlpha === right.rayleighAlpha && left.rayleighBeta === right.rayleighBeta;
}
function optionalTimeValuesMatch(left, right) {
  if (left === void 0 || right === void 0)
    return left === right;
  return timeValuesMatch(left, right);
}
function minimumPositiveFinite(fields) {
  let minimum;
  for (const values of fields) {
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (value > 0 && Number.isFinite(value) && (minimum === void 0 || value < minimum)) {
        minimum = value;
      }
    }
  }
  return minimum;
}
function dynamicSettings(model, options) {
  const selectedStep = model.steps[options.stepIndex ?? 0];
  const dynamicStep = selectedStep?.type === "dynamicLinear" ? selectedStep : void 0;
  const timeStep = boundedTimeStepSeconds(finiteOr(options.timeStep, dynamicStep?.timeStep ?? DEFAULT_TIME_STEP_SECONDS));
  const profile = options.loadProfile ?? dynamicStep?.loadProfile ?? "ramp";
  return {
    startTime: finiteOr(options.startTime, dynamicStep?.startTime ?? 0),
    endTime: finiteOr(options.endTime, dynamicStep?.endTime ?? DEFAULT_END_TIME_SECONDS),
    timeStep,
    outputInterval: Math.max(finiteOr(options.outputInterval, dynamicStep?.outputInterval ?? DEFAULT_OUTPUT_INTERVAL_SECONDS), timeStep),
    dampingRatio: Math.max(finiteOr(options.dampingRatio, dynamicStep?.dampingRatio ?? DEFAULT_DAMPING_RATIO), 0),
    rayleighAlpha: options.rayleighAlpha ?? dynamicStep?.rayleighAlpha,
    rayleighBeta: options.rayleighBeta ?? dynamicStep?.rayleighBeta,
    loadProfile: canonicalDynamicLoadProfile2(profile),
    maxFrames: Math.max(Math.floor(finiteOr(options.maxFrames, DEFAULT_MAX_FRAMES)), 1)
  };
}
var RAYLEIGH_UPPER_FREQUENCY_RATIO = 4;
function resolveRayleighDamping(system, settings, options) {
  if (settings.rayleighAlpha !== void 0 || settings.rayleighBeta !== void 0) {
    return {
      alpha: settings.rayleighAlpha ?? 0,
      beta: settings.rayleighBeta ?? 0,
      calibration: { method: "explicit" }
    };
  }
  if (!(settings.dampingRatio > 0)) {
    return { alpha: 0, beta: 0, calibration: { method: "undamped" } };
  }
  const modal = solveModalSubspace(system, 1, {
    maxCgIterations: options.maxIterations,
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks,
    frequencyEstimateSeed: system.load,
    frequencyEstimateIterations: 4
  });
  const omega1 = modal.ok && modal.modes[0] ? Math.sqrt(modal.modes[0].eigenvalue) : void 0;
  if (omega1 === void 0) {
    const equivalentStiffness = estimateEquivalentStiffness(system);
    const equivalentMass = averageMass(system.mass);
    const fallbackOmega = equivalentMass > 0 ? Math.sqrt(Math.max(equivalentStiffness, 0) / equivalentMass) : 0;
    if (!(fallbackOmega > 0)) {
      return { alpha: 0, beta: 0, calibration: { method: "uncalibrated" } };
    }
    return rayleighFromFrequencies(settings.dampingRatio, fallbackOmega, "static_estimate");
  }
  return rayleighFromFrequencies(settings.dampingRatio, omega1, "modal_estimate");
}
function rayleighFromFrequencies(dampingRatio, omega1, method) {
  const omega2 = omega1 * RAYLEIGH_UPPER_FREQUENCY_RATIO;
  return {
    alpha: 2 * dampingRatio * omega1 * omega2 / (omega1 + omega2),
    beta: 2 * dampingRatio / (omega1 + omega2),
    calibration: {
      method,
      fundamentalFrequencyHz: omega1 / (2 * Math.PI),
      omega1,
      omega2
    }
  };
}
function averageMass(mass) {
  if (mass.length === 0)
    return 0;
  let sum = 0;
  for (let i = 0; i < mass.length; i += 1)
    sum += mass[i];
  return sum / mass.length;
}
function newmarkStep(system, effective, u, v, a, load, dt, rayleighAlpha, rayleighBeta) {
  const beta = 0.25;
  const gamma = 0.5;
  const a0 = 1 / (beta * dt * dt);
  const a1 = gamma / (beta * dt);
  const a2 = 1 / (beta * dt);
  const a3 = 1 / (2 * beta) - 1;
  const a4 = gamma / beta - 1;
  const a5 = dt * (gamma / (2 * beta) - 1);
  const historyMass = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    historyMass[i] = system.mass[i] * (a0 * u[i] + a2 * v[i] + a3 * a[i]);
  }
  const dampingHistoryVector = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    dampingHistoryVector[i] = a1 * u[i] + a4 * v[i] + a5 * a[i];
  }
  const dampingHistory = dampingProduct(system, dampingHistoryVector, rayleighAlpha, rayleighBeta);
  const rhs = new Float64Array(u.length);
  for (let i = 0; i < rhs.length; i += 1) {
    rhs[i] = load[i] + historyMass[i] + dampingHistory[i];
  }
  const solve = effective.solve(rhs, { initialGuess: u });
  if (!solve.ok)
    return { ok: false, error: solve.error };
  const nextU = solve.solution;
  const nextA = new Float64Array(u.length);
  const nextV = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    nextA[i] = a0 * (nextU[i] - u[i]) - a2 * v[i] - a3 * a[i];
    nextV[i] = v[i] + dt * ((1 - gamma) * a[i] + gamma * nextA[i]);
  }
  return {
    ok: true,
    u: nextU,
    v: nextV,
    a: nextA,
    iterations: solve.iterations,
    residualNorm: solve.residualNorm,
    relativeResidual: solve.relativeResidual,
    convergence: {
      trueRelativeResidual: solve.trueRelativeResidual,
      recursiveRelativeResidual: solve.recursiveRelativeResidual,
      converged: solve.converged,
      tolerance: solve.tolerance,
      restartCycles: solve.restartCycles
    }
  };
}
function initialAcceleration(system, load) {
  return load.map((force, index) => force / system.mass[index]);
}
function supportCouplingForce(system) {
  if (![...system.constraints.values()].some((value) => value !== 0))
    return void 0;
  return system.load.map((reduced, index) => system.fullLoad[system.free[index]] - reduced);
}
function effectiveLoad(system, supportCoupling, profile, rayleighBeta) {
  return system.load.map((force, index) => profile.scale * force - (supportCoupling ? rayleighBeta * profile.rate * supportCoupling[index] : 0));
}
var EffectiveSystems = class {
  system;
  options;
  current;
  key;
  constructor(system, options) {
    this.system = system;
    this.options = options;
  }
  forTimeStep(dt, alpha, beta) {
    const { key, options, system } = this;
    if (this.current && key && timeValuesMatch(key.dt, dt) && key.alpha === alpha && key.beta === beta) {
      return { ok: true, system: this.current };
    }
    this.dispose();
    const a0 = 1 / (0.25 * dt * dt);
    const a1 = 0.5 / (0.25 * dt);
    const matrix = effectiveMatrix(system.stiffness, system.mass, a0 + a1 * alpha, 1 + a1 * beta);
    const created = LinearSystem.create(matrix, nodesOfFreeDofs(system.free), {
      linearSolver: directUnlessIterative(options.linearSolver),
      kernel: options.kernel,
      tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
      maxIterations: options.maxIterations,
      preconditioner: options.preconditioner === "none" || options.preconditioner === "ssor" ? options.preconditioner : "jacobi",
      ssorOmega: options.ssorOmega,
      hooks: options.hooks
    });
    if (!created.ok)
      return created;
    this.current = created.system;
    this.key = { dt, alpha, beta };
    return created;
  }
  dispose() {
    this.current?.dispose();
    this.current = void 0;
  }
};
function effectiveMatrix(stiffness2, mass, massScale, stiffnessScale) {
  const values = stiffness2.values.map((value) => value * stiffnessScale);
  for (let row = 0; row < stiffness2.rowCount; row += 1) {
    for (let entry = stiffness2.rowPtr[row]; entry < stiffness2.rowPtr[row + 1]; entry += 1) {
      if (stiffness2.colInd[entry] === row)
        values[entry] += mass[row] * massScale;
    }
  }
  return { ...stiffness2, values };
}
function dampingProduct(system, vector2, alpha, beta) {
  const result = new Float64Array(vector2.length);
  const kv = beta !== 0 ? csrMatVec(system.stiffness, vector2) : new Float64Array(vector2.length);
  for (let i = 0; i < result.length; i += 1) {
    result[i] = alpha * system.mass[i] * vector2[i] + beta * kv[i];
  }
  return result;
}
function createFrame(model, system, free, reducedU, reducedV, reducedA, frameIndex, timeSeconds, profile, rayleighAlpha, rayleighBeta) {
  const loadScale = profile.scale;
  const dofs = model.counts.nodes * 3;
  const displacement2 = expandFreeVector(dofs, free, reducedU, system.constraints, profile.scale);
  const velocity = expandFreeVector(dofs, free, reducedV, system.constraints, profile.rate);
  const acceleration = expandFreeVector(dofs, free, reducedA, system.constraints, profile.curvature);
  const recovery = recoverElementResults(model, displacement2);
  if (!recovery.ok) {
    return {
      ok: false,
      error: {
        code: recovery.error.code,
        message: `Dynamic frame ${frameIndex} (t=${timeSeconds}s) stress recovery failed: ${recovery.error.message}`
      }
    };
  }
  const safetyFactor = computeSafetyFactor2(model, recovery.vonMisesPeak);
  const equilibrium = recoverDynamicEquilibrium(system, displacement2, velocity, acceleration, loadScale, rayleighAlpha, rayleighBeta);
  return {
    ok: true,
    relativeImbalance: equilibrium.relativeImbalance,
    frame: {
      frameIndex,
      timeSeconds,
      loadScale,
      displacement: field(displacement2, frameIndex, timeSeconds),
      velocity: field(velocity, frameIndex, timeSeconds),
      acceleration: field(acceleration, frameIndex, timeSeconds),
      strain: field(recovery.strain, frameIndex, timeSeconds),
      stress: field(recovery.stress, frameIndex, timeSeconds),
      vonMises: field(recovery.vonMises, frameIndex, timeSeconds),
      nodalVonMises: field(recovery.nodalVonMises, frameIndex, timeSeconds),
      nodalStress: field(recovery.nodalStress, frameIndex, timeSeconds),
      ...recovery.interfaceNodalStress ? { interfaceNodalStress: recovery.interfaceNodalStress } : {},
      vonMisesPeak: field(recovery.vonMisesPeak, frameIndex, timeSeconds),
      safety_factor: field(safetyFactor, frameIndex, timeSeconds),
      reactionForce: equilibrium.reactionForce
    }
  };
}
function computeSafetyFactor2(model, vonMises) {
  const values = new Float64Array(vonMises.length);
  let element = 0;
  for (const block of model.elementBlocks) {
    const yieldStrength = model.materials[block.materialIndex]?.yieldStrength ?? 0;
    const count2 = Math.floor(block.connectivity.length / (elementNodeCountForBlock(block) ?? 4));
    for (let i = 0; i < count2; i += 1) {
      values[element] = yieldStrength > 0 && vonMises[element] > 0 ? yieldStrength / vonMises[element] : 0;
      element += 1;
    }
  }
  return values;
}
function recoverDynamicEquilibrium(system, displacement2, velocity, acceleration, loadScale, rayleighAlpha, rayleighBeta) {
  const internalForce = csrMatVec(system.fullStiffness, displacement2);
  const stiffnessDamping = rayleighBeta === 0 ? void 0 : csrMatVec(system.fullStiffness, velocity);
  const foundationForce = system.supportStiffness ? csrMatVec(system.supportStiffness, displacement2) : void 0;
  const foundationDamping = system.supportStiffness && rayleighBeta !== 0 ? csrMatVec(system.supportStiffness, velocity) : void 0;
  const reactionForce = new Float64Array(internalForce.length);
  let freeIndex = 0;
  let residualSquared = 0;
  let referenceSquared = 0;
  for (let i = 0; i < reactionForce.length; i += 1) {
    const constrained = system.constraints.has(i);
    const mass = constrained ? system.fullMass[i] : system.mass[freeIndex++];
    const inertia = mass * acceleration[i];
    const damping = rayleighAlpha * mass * velocity[i] + rayleighBeta * (stiffnessDamping?.[i] ?? 0);
    const applied = loadScale * system.fullLoad[i];
    const residual = internalForce[i] + inertia + damping - applied;
    if (foundationForce)
      reactionForce[i] -= foundationForce[i] + rayleighBeta * (foundationDamping?.[i] ?? 0);
    if (constrained) {
      reactionForce[i] += residual;
    } else {
      residualSquared += residual * residual;
      const reference = Math.max(Math.abs(internalForce[i]), Math.abs(inertia), Math.abs(damping), Math.abs(applied));
      referenceSquared += reference * reference;
    }
  }
  return { reactionForce, relativeImbalance: referenceSquared > 0 ? Math.sqrt(residualSquared / referenceSquared) : 0 };
}
var movesSuddenly = ({ constraints }, start) => (start.scale !== 0 || start.rate !== 0) && [...constraints.values()].some((value) => value !== 0);
function supportForceOverTime(system, rayleighAlpha) {
  const load = [0, 0, 0];
  system.fullLoad.forEach((force, dof) => {
    load[dof % 3] += force;
  });
  const moved = [0, 0, 0];
  for (const [dof, value] of system.constraints)
    moved[dof % 3] += system.fullMass[dof] * value;
  return ({ v, a }, { scale: scale4, rate, curvature }) => {
    const total2 = load.map((force, axis) => moved[axis] * (curvature + rayleighAlpha * rate) - scale4 * force);
    for (let index = 0; index < a.length; index += 1)
      total2[system.free[index] % 3] += system.mass[index] * (a[index] + rayleighAlpha * v[index]);
    return Math.hypot(...total2);
  };
}
function field(values, frameIndex, timeSeconds) {
  return {
    values,
    samples: sampleIndices(values.length),
    frameIndex,
    timeSeconds
  };
}
function sampleIndices(length2) {
  if (length2 === 0)
    return [];
  const result = /* @__PURE__ */ new Set([0, length2 - 1]);
  if (length2 > 2)
    result.add(Math.floor(length2 / 2));
  return [...result].sort((a, b) => a - b);
}
function maxNodeVectorNorm3(values) {
  let max = 0;
  for (let node = 0; node < values.length / 3; node += 1) {
    max = Math.max(max, Math.hypot(values[node * 3] ?? 0, values[node * 3 + 1] ?? 0, values[node * 3 + 2] ?? 0));
  }
  return max;
}
function estimateEquivalentStiffness(system) {
  const ku = csrMatVec(system.stiffness, system.load);
  const numerator = dot8(system.load, ku);
  const denominator = Math.max(dot8(system.load, system.load), 1e-30);
  return Math.max(numerator / denominator, 0);
}
function estimateFrameCount(settings) {
  const duration = settings.endTime - settings.startTime;
  return Math.floor(duration / settings.outputInterval) + 2 + (skipsSteps(settings) ? PEAK_FRAMES : 0);
}
function skipsSteps(settings) {
  return settings.outputInterval > settings.timeStep && !timeValuesMatch(settings.outputInterval, settings.timeStep);
}
function higherPeak(peak, candidate) {
  return peak && peak.value >= candidate.value ? peak : candidate;
}
function framesInTimeOrder(stored) {
  const ordered = [...stored].sort((left, right) => left.frame.timeSeconds - right.frame.timeSeconds);
  const at = ({ frame }, frameIndex) => ({ frameIndex, timeSeconds: frame.timeSeconds });
  return {
    frames: ordered.map(({ frame }, frameIndex) => numberedFrame(frame, frameIndex)),
    convergence: ordered.map((entry, frameIndex) => ({ ...at(entry, frameIndex), ...entry.solve })),
    reactionBalance: ordered.map((entry, frameIndex) => ({ ...at(entry, frameIndex), loadScale: entry.frame.loadScale, relativeImbalance: entry.relativeImbalance }))
  };
}
function numberedFrame(frame, frameIndex) {
  if (frame.frameIndex === frameIndex)
    return frame;
  const numbered = (value) => value && typeof value === "object" && "frameIndex" in value ? { ...value, frameIndex } : value;
  return { ...Object.fromEntries(Object.entries(frame).map(([key, value]) => [key, numbered(value)])), frameIndex };
}
function profileAt(time, settings) {
  const duration = Math.max(settings.endTime - settings.startTime, settings.timeStep);
  const s = clamp2((time - settings.startTime) / duration, 0, 1);
  switch (settings.loadProfile) {
    case "ramp":
      return { scale: s, rate: 1 / duration, curvature: 0 };
    case "quasi_static":
      return { scale: 3 * s * s - 2 * s * s * s, rate: 6 * s * (1 - s) / duration, curvature: 6 * (1 - 2 * s) / duration ** 2 };
    case "half_sine": {
      const omega = Math.PI / duration;
      return { scale: Math.sin(Math.PI * s), rate: omega * Math.cos(Math.PI * s), curvature: -(omega ** 2) * Math.sin(Math.PI * s) };
    }
    case "step":
      return { scale: 1, rate: 0, curvature: 0 };
  }
}
function canonicalDynamicLoadProfile2(value) {
  if (value === "step" || value === "ramp" || value === "quasi_static" || value === "half_sine")
    return value;
  if (value === "quasiStatic")
    return "quasi_static";
  if (value === "sinusoidal")
    return "half_sine";
  return "ramp";
}
function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function clamp2(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function round(value, decimals) {
  const scale4 = 10 ** decimals;
  return Math.round(value * scale4) / scale4;
}
function dot8(a, b) {
  let result = 0;
  for (let i = 0; i < a.length; i += 1)
    result += a[i] * b[i];
  return result;
}
function failure5(code, message) {
  return {
    ok: false,
    error: { code, message }
  };
}

// packages/solver-cpu/dist/thermal.js
function solveSteadyStateThermal(input, options = {}) {
  const normalized = isNormalized(input) ? { ok: true, model: input } : normalizeModelJson(input);
  if (!normalized.ok)
    return { ok: false, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: normalized.report } };
  const model = normalized.model;
  const nodeCount = model.counts.nodes;
  const maxDofs = boundedThermalMaxDofs(options.maxDofs);
  if (nodeCount > maxDofs) {
    return fail("max-dofs-exceeded", `The mesh has ${nodeCount.toLocaleString("en-US")} nodes, more than the ${maxDofs.toLocaleString("en-US")} that can be solved here. Use a coarser mesh.`);
  }
  const step = model.steps[options.stepIndex ?? 0];
  if (!step || step.type !== "steadyStateThermal")
    return fail("invalid-step", "Selected step must have type steadyStateThermal.");
  const assembled = assembleThermalConductivity(model, options);
  if (!assembled.ok)
    return assembled;
  const constraints = collectTemperatureConstraints(model, step.boundaryConditions);
  if (!constraints.ok)
    return constraints;
  if (constraints.values.size === 0 && !convections(model, step.boundaryConditions).length) {
    return fail("missing-thermal-temperature", "A heat study needs a temperature or convection on at least one face.");
  }
  const loads = assembleThermalLoads(model, step.loads);
  if (!loads.ok)
    return loads;
  const film = assembleConvection(model, step.boundaryConditions);
  const matrix = film ? addCsrMatrices(assembled.matrix, film.matrix) : assembled.matrix;
  const heat = film ? loads.vector.map((value, node) => value + film.ambientHeat[node]) : loads.vector;
  if (!allFinite(heat))
    return fail(NON_FINITE_ERROR.code, NON_FINITE_ERROR.message);
  const free = enumerateFreeNodes(nodeCount, constraints.values);
  const reduced = reduceCsrSystem(matrix, heat, free, constraints.values);
  const preconditioner = options.preconditioner === "none" || options.preconditioner === "jacobi" ? options.preconditioner : "ssor";
  const created = LinearSystem.create(reduced.matrix, void 0, {
    linearSolver: options.linearSolver,
    nodes: () => nodeLayout(model, free, 1),
    kernel: options.kernel,
    tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
    maxIterations: options.maxIterations,
    preconditioner,
    ssorOmega: options.ssorOmega,
    hooks: options.hooks
  });
  if (!created.ok)
    return fail(created.error.code, created.error.message, { dofs: nodeCount, freeDofs: free.length, constrainedDofs: constraints.values.size });
  const linearSystem = created.system;
  const solved2 = linearSystem.solve(reduced.rhs);
  const linearSolver = linearSystem.diagnostics();
  const convergence = solved2.ok ? linearSystem.convergence([solved2]) : void 0;
  linearSystem.dispose();
  if (!solved2.ok)
    return fail(solved2.error.code, solved2.error.message, {
      dofs: nodeCount,
      freeDofs: free.length,
      constrainedDofs: constraints.values.size,
      iterations: solved2.iterations,
      relativeResidual: solved2.relativeResidual
    });
  const temperature2 = new Float64Array(nodeCount);
  for (const [node, value] of constraints.values)
    temperature2[node] = value;
  for (let index = 0; index < free.length; index += 1)
    temperature2[free[index]] = solved2.solution[index];
  const internal = csrMatVec(matrix, temperature2);
  const reactionHeat = new Float64Array(nodeCount);
  for (let node = 0; node < nodeCount; node += 1)
    reactionHeat[node] = internal[node] - heat[node];
  const flux = recoverNodalHeatFlux(model, temperature2);
  if (!flux.ok)
    return flux;
  let reactionHeatW = 0;
  let exchangedHeatW = 0;
  for (const node of constraints.values.keys()) {
    reactionHeatW += reactionHeat[node];
    exchangedHeatW += Math.abs(reactionHeat[node]) / 2;
  }
  let gainedW = 0;
  let lostW = 0;
  if (film) {
    csrMatVec(film.matrix, temperature2).forEach((lost, node) => {
      const gained = film.ambientHeat[node] - lost;
      if (gained > 0)
        gainedW += gained;
      else
        lostW -= gained;
    });
    exchangedHeatW += (gainedW + lostW) / 2;
  }
  const convectionHeatW = gainedW - lostW;
  const appliedHeatW = loads.appliedSurfaceHeatW + loads.generatedHeatW;
  const balanceDenominator = Math.max(Math.abs(appliedHeatW), exchangedHeatW, 1e-12);
  const units = model.coordinateSystem.solverUnits === "m-N-s-Pa" ? "W/m^2" : "W/mm^2";
  return {
    ok: true,
    result: {
      temperature: temperature2,
      heatFlux: flux.vectors,
      heatFluxMagnitude: flux.magnitude,
      reactionHeat,
      units: { temperature: "°C", heatFlux: units, heatRate: "W" }
    },
    diagnostics: {
      dofs: nodeCount,
      freeDofs: free.length,
      constrainedDofs: constraints.values.size,
      iterations: solved2.iterations,
      relativeResidual: solved2.relativeResidual,
      matrixNonZeros: matrix.values.length,
      estimatedMatrixBytes: estimateCsrMemoryBytes(matrix),
      ...linearSolver.method === "iterative" ? { preconditioner } : {},
      linearSolver,
      appliedSurfaceHeatW: loads.appliedSurfaceHeatW,
      generatedHeatW: loads.generatedHeatW,
      reactionHeatW,
      ...film ? { convectionHeatW, convectionExchange: { gainedW, lostW, share: Math.min(1, Math.max(gainedW, lostW) / balanceDenominator) } } : {},
      energyBalanceRelativeError: Math.abs(reactionHeatW + appliedHeatW + convectionHeatW) / balanceDenominator,
      ...assembled.connections ? { connections: assembled.connections } : {},
      solver: "opencae-core-steady-thermal-cg",
      ...convergence
    }
  };
}
function assembleThermalConductivity(model, options) {
  const builder = createSparseMatrixBuilder(model.counts.nodes);
  let elementOrdinal = 0;
  const total2 = model.counts.elements;
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (!nodeCount)
      return fail("unsupported-element-type", "Steady thermal analysis supports Tet4 and Tet10 elements.");
    const conductivity = model.materials[block.materialIndex]?.thermalConductivity;
    if (!(conductivity && conductivity > 0))
      return fail("missing-thermal-conductivity", `Material ${block.material} requires positive thermalConductivity.`);
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount, elementOrdinal += 1) {
      if (options.hooks?.shouldCancel?.())
        return fail("cancelled", "Thermal solve cancelled.");
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const local = block.type === "Tet4" ? tet4Conductivity(coordinates, conductivity) : tet10Conductivity(coordinates, conductivity);
      if (!local.ok)
        return local;
      for (let row = 0; row < nodeCount; row += 1) {
        const globalRow = block.connectivity[offset + row];
        for (let col = 0; col < nodeCount; col += 1) {
          addSparseEntry(builder, globalRow, block.connectivity[offset + col], local.matrix[row * nodeCount + col]);
        }
      }
      if (elementOrdinal % 100 === 0 || elementOrdinal + 1 === total2)
        options.hooks?.onProgress?.({ phase: "assemble", completed: elementOrdinal + 1, total: total2 });
    }
  }
  const joined = assembleMeshConnectionConductance(builder, model);
  if (!joined.ok)
    return joined;
  return { ok: true, matrix: toCsrMatrix(builder), connections: joined.diagnostics };
}
function tet4Conductivity(coordinates, conductivity) {
  const geometry = computeTet4Geometry(coordinates);
  if (!geometry.ok)
    return geometry;
  const matrix = new Float64Array(16);
  for (let row = 0; row < 4; row += 1)
    for (let col = 0; col < 4; col += 1) {
      let dot13 = 0;
      for (let axis = 0; axis < 3; axis += 1)
        dot13 += geometry.gradients[row * 3 + axis] * geometry.gradients[col * 3 + axis];
      matrix[row * 4 + col] = conductivity * geometry.volume * dot13;
    }
  return { ok: true, matrix, volume: geometry.volume };
}
function tet10Conductivity(coordinates, conductivity) {
  const matrix = new Float64Array(TET10_NODE_COUNT * TET10_NODE_COUNT);
  let volume = 0;
  for (const point of TET10_GAUSS_POINTS2) {
    const local = computeTet10PhysicalGradients(coordinates, point);
    if (!local.ok)
      return local;
    const weight = local.detJ * TET10_GAUSS_WEIGHT;
    volume += weight;
    for (let row = 0; row < TET10_NODE_COUNT; row += 1)
      for (let col = 0; col < TET10_NODE_COUNT; col += 1) {
        let dot13 = 0;
        for (let axis = 0; axis < 3; axis += 1)
          dot13 += local.gradients[row * 3 + axis] * local.gradients[col * 3 + axis];
        matrix[row * TET10_NODE_COUNT + col] += conductivity * weight * dot13;
      }
  }
  return { ok: true, matrix, volume };
}
function collectTemperatureConstraints(model, names) {
  const active = new Set(names);
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set.nodes]));
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet.nodes]));
  const values = /* @__PURE__ */ new Map();
  for (const boundary of model.boundaryConditions) {
    if (!active.has(boundary.name) || boundary.type !== "prescribedTemperature")
      continue;
    if (!Number.isFinite(boundary.value))
      return fail(NON_FINITE_ERROR.code, NON_FINITE_ERROR.message);
    const nodeSetName = "nodeSet" in boundary ? boundary.nodeSet : void 0;
    const surfaceSetName = "surfaceSet" in boundary ? boundary.surfaceSet : void 0;
    const nodes = nodeSetName ? nodeSets.get(nodeSetName) ?? [] : nodesForSurface(surfaceSetName ? surfaceSets.get(surfaceSetName) : void 0, facets);
    for (const node of nodes) {
      const previous = values.get(node);
      if (previous !== void 0 && Math.abs(previous - boundary.value) > 1e-9)
        return fail("conflicting-temperature", `Two different temperatures act on the same place (node ${node}).`);
      values.set(node, boundary.value);
    }
  }
  return { ok: true, values };
}
function convections(model, names) {
  return model.boundaryConditions.flatMap((condition) => condition.type === "convection" && names.includes(condition.name) ? [condition] : []);
}
function assembleConvection(model, names) {
  const active = convections(model, names);
  if (!active.length)
    return void 0;
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet.nodes]));
  const builder = createSparseMatrixBuilder(model.counts.nodes);
  const ambientHeat = new Float64Array(model.counts.nodes);
  for (const { surfaceSet, coefficient, ambientTemperature } of active) {
    for (const facetId of surfaceSets.get(surfaceSet) ?? []) {
      const nodes = facets.get(facetId);
      for (const { shape, area } of facetQuadrature(model.nodes.coordinates, nodes)) {
        for (let row = 0; row < nodes.length; row += 1) {
          const weight = coefficient * area;
          ambientHeat[nodes[row]] += weight * shape[row] * ambientTemperature;
          for (let column = 0; column < nodes.length; column += 1)
            addSparseEntry(builder, nodes[row], nodes[column], weight * (shape[row] * shape[column]));
        }
      }
    }
  }
  return { matrix: toCsrMatrix(builder), ambientHeat };
}
function assembleThermalLoads(model, names) {
  const active = new Set(names);
  const vector2 = new Float64Array(model.counts.nodes);
  const surfaceSets = new Map(model.surfaceSets.map((set) => [set.name, set.facets]));
  const facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const elementSets = new Map(model.elementSets.map((set) => [set.name, new Set(set.elements)]));
  let appliedSurfaceHeatW = 0;
  let generatedHeatW = 0;
  for (const load of model.loads) {
    if (!active.has(load.name))
      continue;
    if (load.type === "surfaceHeatFlux") {
      for (const facetId of surfaceSets.get(load.surfaceSet) ?? []) {
        const facet = facets.get(facetId);
        if (!facet)
          continue;
        const { area, shapeAreas } = integrateFacet(model.nodes.coordinates, facet.nodes);
        appliedSurfaceHeatW += load.flux * area;
        shapeAreas.forEach((shapeArea, local) => {
          vector2[facet.nodes[local]] += load.flux * shapeArea;
        });
      }
    } else if (load.type === "volumetricHeatGeneration") {
      const selected = elementSets.get(load.elementSet) ?? /* @__PURE__ */ new Set();
      let globalElement = 0;
      for (const block of model.elementBlocks) {
        const nodeCount = elementNodeCountForBlock(block);
        for (let offset = 0; offset < block.connectivity.length; offset += nodeCount, globalElement += 1) {
          if (!selected.has(globalElement))
            continue;
          const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
          const volumeResult = block.type === "Tet4" ? computeTet4Geometry(coordinates) : computeTet10Volume(coordinates);
          if (!volumeResult.ok)
            return volumeResult;
          const heat = load.generation * volumeResult.volume;
          generatedHeatW += heat;
          if (nodeCount === 4) {
            for (let local = 0; local < 4; local += 1)
              vector2[block.connectivity[offset + local]] += heat / 4;
          } else {
            for (let local = 0; local < 4; local += 1)
              vector2[block.connectivity[offset + local]] -= heat / 20;
            for (let local = 4; local < 10; local += 1)
              vector2[block.connectivity[offset + local]] += heat / 5;
          }
        }
      }
    }
  }
  return { ok: true, vector: vector2, appliedSurfaceHeatW, generatedHeatW };
}
function recoverNodalHeatFlux(model, temperature2) {
  const accumulated = new Float64Array(model.counts.nodes * 3);
  const weights = new Float64Array(model.counts.nodes);
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    const conductivity = model.materials[block.materialIndex].thermalConductivity;
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
      const fluxFromGradients = (gradients) => {
        const q = [0, 0, 0];
        for (let source = 0; source < nodeCount; source += 1) {
          const value = temperature2[block.connectivity[offset + source]];
          for (let axis = 0; axis < 3; axis += 1)
            q[axis] -= conductivity * gradients[source * 3 + axis] * value;
        }
        return q;
      };
      let constantFlux = null;
      let volume;
      if (block.type === "Tet4") {
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok)
          return geometry;
        constantFlux = fluxFromGradients(geometry.gradients);
        volume = geometry.volume;
      } else {
        const volumeResult = computeTet10Volume(coordinates);
        if (!volumeResult.ok)
          return volumeResult;
        volume = volumeResult.volume;
      }
      for (let local = 0; local < nodeCount; local += 1) {
        let q = constantFlux;
        if (!q) {
          const geometry = computeTet10PhysicalGradients(coordinates, TET10_NODE_BARYCENTRIC[local]);
          if (!geometry.ok)
            return geometry;
          q = fluxFromGradients(geometry.gradients);
        }
        const node = block.connectivity[offset + local];
        weights[node] += volume;
        for (let axis = 0; axis < 3; axis += 1)
          accumulated[node * 3 + axis] += q[axis] * volume;
      }
    }
  }
  const magnitude = new Float64Array(model.counts.nodes);
  for (let node = 0; node < model.counts.nodes; node += 1) {
    const weight = Math.max(weights[node], 1e-30);
    for (let axis = 0; axis < 3; axis += 1)
      accumulated[node * 3 + axis] /= weight;
    magnitude[node] = Math.hypot(accumulated[node * 3], accumulated[node * 3 + 1], accumulated[node * 3 + 2]);
  }
  return { ok: true, vectors: accumulated, magnitude };
}
function nodesForSurface(facetIds, facets) {
  const nodes = /* @__PURE__ */ new Set();
  for (const id of facetIds ?? [])
    for (const node of facets.get(id) ?? [])
      nodes.add(node);
  return [...nodes];
}
function enumerateFreeNodes(count2, constraints) {
  const free = new Int32Array(count2 - constraints.size);
  let cursor = 0;
  for (let node = 0; node < count2; node += 1)
    if (!constraints.has(node))
      free[cursor++] = node;
  return free;
}
function isNormalized(input) {
  return input.nodes.coordinates instanceof Float64Array;
}
function fail(code, message, diagnostics) {
  return { ok: false, error: { code, message }, ...diagnostics ? { diagnostics } : {} };
}

// packages/solver-cpu/dist/buckling.js
var TOLERANCE = 1e-8;
var GUARD_MODES = 2;
var MODE_GAP2 = 1e-3;
var LARGEST_STRAIN = 0.1;
function solveLinearBuckling(input, request, options = {}) {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const { model } = normalized;
  const solving = { ...options, linearSolver: "direct" };
  const prepared = prepareStaticLinearTetSystem(model, request.boundaryConditions, solving, "hold");
  if (!prepared.ok)
    return prepared;
  const { system } = prepared;
  const hooks = stageHooks(options.hooks, 0, 0.5);
  try {
    if (!pushesFreePart(system, request.loads)) {
      const created = LinearSystem.create(system.reducedStiffness, nodesOfFreeDofs(system.free), {
        linearSolver: "direct",
        kernel: options.kernel,
        hooks,
        modeCount: soughtModes(request.modeCount, system)
      });
      if (!created.ok)
        return created;
      system.linearSystem = created.system;
    }
    const reference = solvePreparedStaticLoadCase(system, request.loads, { ...solving, hooks });
    if (!reference.ok)
      return reference;
    return solveModes(model, system, reference.result, request.modeCount, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted)
      throw error;
    return { ok: false, error: interrupted };
  } finally {
    system.linearSystem?.dispose();
    system.linearSystem = void 0;
  }
}
function soughtModes(requested, system) {
  return Math.min(requested + GUARD_MODES, system.free.length);
}
function solveModes(model, system, reference, requestedModeCount, options) {
  const linearSystem = system.linearSystem;
  const factor = linearSystem?.sparseFactor;
  if (!linearSystem || !factor)
    throw new Error("Buckling analysis needs a factorization.");
  if (linearSystem.singular || system.freeMotions.length) {
    return failure6("insufficient-buckling-constraints", "The part can still move as a whole. A buckling study needs supports that hold it in every direction.");
  }
  const destabilizing = reducedDestabilizingStiffness(model, system, reference, options);
  const free = system.free.length;
  const count2 = soughtModes(requestedModeCount, system);
  const solved2 = destabilizing.values.some((value) => value !== 0) ? factor.eigen({
    operator: destabilizing,
    innerProduct: system.reducedStiffness,
    count: count2,
    tolerance: TOLERANCE,
    onProgress: (fraction) => {
      options.hooks?.onProgress?.({ phase: "solve", completed: 0.5 + 0.4 * fraction, total: 1 });
      return options.hooks?.shouldCancel?.() ?? false;
    }
  }) : void 0;
  const linearSolver = linearSystem.diagnostics();
  linearSystem.dispose();
  const found2 = [];
  for (let index = 0; index < (solved2?.convergedCount ?? 0); index += 1) {
    const inverse = solved2.values[index];
    if (!(inverse > 0))
      break;
    found2.push({
      modeIndex: index + 1,
      loadFactor: 1 / inverse,
      scaledResidual: solved2.residuals[index],
      shape: normalizedShape(expandFreeVector(system.dofs, system.free, solved2.vectors[index]))
    });
  }
  const modes = found2.slice(0, requestedModeCount);
  const modeCountCheck = checkCount(system, destabilizing, found2, modes.length, options);
  const warning = modeCountCheck && modeCountCheck.counted > modeCountCheck.reported ? `The part has ${modeCountCheck.counted} buckling shapes below ${modeCountCheck.belowFactor.toPrecision(4)} times the load, but only ${modeCountCheck.reported} were found. Ask for more shapes.` : modes.length === 0 ? describeNoModes(model, system, destabilizing, reference, options) : modes.length < requestedModeCount ? `Only ${modes.length} of ${requestedModeCount} buckling shapes were found.` : void 0;
  options.hooks?.onProgress?.({ phase: "solve", completed: 1, total: 1 });
  return {
    ok: true,
    modes,
    reference,
    diagnostics: {
      dofs: system.dofs,
      freeDofs: free,
      requestedModeCount,
      convergedModeCount: modes.length,
      tolerance: TOLERANCE,
      linearSolver,
      ...modeCountCheck ? { modeCountCheck } : {},
      ...warning ? { warning } : {}
    }
  };
}
function reducedDestabilizingStiffness(model, system, { displacement: displacement2, temperatureChange }, options) {
  const mesh = solidMeshForKernel(model);
  if (!mesh.ok)
    throw new Error(mesh.error.message);
  const kernel = options.kernel?.usable ? options.kernel : sharedKernel();
  const solid = kernel.createSolid(mesh.mesh);
  try {
    const { rowCount, rowPtr, colInd, values } = solid.geometricStiffness(displacement2, temperatureChange);
    for (let entry = 0; entry < values.length; entry += 1)
      values[entry] = -values[entry];
    return reduceCsrSystem({ rowCount, colCount: rowCount, rowPtr, colInd, values }, new Float64Array(rowCount), system.free, /* @__PURE__ */ new Map()).matrix;
  } finally {
    solid.dispose();
  }
}
function countBelow(system, destabilizing, factor, options) {
  const scaled3 = { ...destabilizing, values: destabilizing.values.map((value) => -factor * value) };
  return countNegativePivots(addCsrMatrices(system.reducedStiffness, scaled3), system.free, options);
}
function checkCount(system, destabilizing, found2, reportedModes, options) {
  for (let reported = Math.max(reportedModes, 1); reported < found2.length; reported += 1) {
    const below = found2[reported - 1].loadFactor;
    const above = found2[reported].loadFactor;
    if (!(above > below * (1 + MODE_GAP2)))
      continue;
    const belowFactor = Math.sqrt(below * above);
    const counted = countBelow(system, destabilizing, belowFactor, options);
    return counted === void 0 ? void 0 : { belowFactor, counted, reported };
  }
  return void 0;
}
function describeNoModes(model, system, destabilizing, reference, options) {
  const peakStress = reference.vonMises.reduce((peak, value) => Math.max(peak, value), 0);
  const modulus = model.materials.reduce((least, material) => Math.min(least, material.youngModulus), Infinity);
  if (peakStress === 0)
    return "The load causes no stress, so it cannot buckle the part.";
  const factor = LARGEST_STRAIN * modulus / peakStress;
  return countBelow(system, destabilizing, factor, options) === 0 ? "This load does not buckle the part. Buckling needs compression." : "No buckling shape could be found. Use a finer mesh, or check the load.";
}
function normalizedShape(full) {
  let largest3 = 0;
  let signed = 0;
  for (let node = 0; node < full.length; node += 3) {
    largest3 = Math.max(largest3, Math.hypot(full[node], full[node + 1], full[node + 2]));
  }
  for (const value of full)
    if (Math.abs(value) > Math.abs(signed))
      signed = value;
  const scale4 = largest3 > 0 ? Math.sign(signed) / largest3 : 1;
  return full.map((value) => value * scale4);
}
function failure6(code, message) {
  return { ok: false, error: { code, message } };
}

// packages/solver-cpu/dist/harmonic.js
var MODE_RANGE = 2;
var SERIES_TERMS = 4;
var MAX_MODES = 150;
var DEFAULT_POINTS = 120;
var TOLERANCE2 = 1e-8;
function solveHarmonicResponse(input, request, options = {}) {
  const invalid3 = invalidRequest(request);
  if (invalid3)
    return invalid3;
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const { model } = normalized;
  const pushing = model.loads.find((load) => load.type === "bearingLoad" && request.loads.includes(load.name));
  if (pushing) {
    return failure7("unsupported-model", `${pushing.name} is a bearing load, which can only push. A load that swings pulls half of the time. Use a force instead.`);
  }
  const dofs = structuralDofCount(model);
  const limitError = structuralDofLimitError(dofs, boundedStructuralMaxDofs(options.maxDofs, "factorization"));
  if (limitError)
    return { ok: false, error: limitError };
  const prepared = prepareStructuralSystem(model, request.boundaryConditions, request.loads, options.hooks, "Modal", void 0, options.kernel);
  if (!prepared.ok)
    return prepared;
  const { system } = prepared;
  if ([...system.constraints.values()].some((value) => value !== 0)) {
    return failure7("unsupported-model", "A frequency response study cannot move a support by a set distance. Set the distance to zero, or use a fixed support.");
  }
  try {
    return respond(model, system, request, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted)
      throw error;
    return { ok: false, error: interrupted };
  }
}
function respond(model, system, request, options) {
  const load = excitation(system, request.baseAcceleration);
  const completeToHz = MODE_RANGE * request.maximumHz;
  const shift = (2 * Math.PI * completeToHz) ** 2;
  const below = countNegativePivots(shifted(system.stiffness, system.mass, shift), system.free, options);
  options.hooks?.onProgress?.({ phase: "solve", completed: 0.3, total: 1 });
  const count2 = Math.min(below ?? MAX_MODES, MAX_MODES, system.free.length);
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: "direct",
    modeCount: count2,
    kernel: options.kernel,
    hooks: stageHooks(options.hooks, 0.3, 0.6)
  });
  if (!created.ok)
    return created;
  const linearSystem = created.system;
  try {
    if (linearSystem.singular) {
      return failure7("insufficient-modal-constraints", "The part can still move as a whole. A frequency response study needs supports that hold it in every direction.");
    }
    const solved2 = count2 > 0 ? linearSystem.sparseFactor.eigen({
      operator: system.mass,
      count: count2,
      tolerance: TOLERANCE2,
      onProgress: (fraction) => {
        options.hooks?.onProgress?.({ phase: "solve", completed: 0.6 + 0.3 * fraction, total: 1 });
        return options.hooks?.shouldCancel?.() ?? false;
      }
    }) : void 0;
    const modes = (solved2?.vectors ?? []).slice(0, solved2?.convergedCount).map((vector2, index) => ({
      omega: 1 / Math.sqrt(solved2.values[index]),
      vector: vector2,
      force: dot9(vector2, load)
    }));
    const complete = below !== void 0 && modes.length >= below;
    const statically = linearSystem.solve(load);
    if (!statically.ok)
      return statically;
    const higher = [statically.solution];
    for (const { omega, vector: vector2, force } of modes)
      addScaled(higher[0], vector2, -force / omega ** 2);
    while (complete && higher.length < SERIES_TERMS) {
      const next = linearSystem.solve(higher[higher.length - 1].map((value, index) => value * system.mass[index]));
      if (!next.ok)
        return next;
      for (const { vector: vector2 } of modes)
        addScaled(next.solution, vector2, -massProduct2(vector2, system.mass, next.solution));
      higher.push(next.solution);
    }
    const superposition = new Superposition(system, modes, higher, request.dampingRatio);
    const frequencies = sweepFrequencies(request, modes);
    const points = frequencies.map((frequencyHz, index) => {
      if (index % 10 === 0)
        options.hooks?.onProgress?.({ phase: "solve", completed: 0.9 + 0.1 * (index / frequencies.length), total: 1 });
      return superposition.peak(frequencyHz);
    });
    const largest3 = points.reduce((best, point) => point.peakDisplacement > best.peakDisplacement ? point : best);
    const fields = [];
    for (const frequencyHz of /* @__PURE__ */ new Set([largest3.frequencyHz, ...request.fieldFrequenciesHz ?? []])) {
      const field2 = recoverField(model, system, superposition, frequencyHz);
      if (!field2.ok)
        return field2;
      fields.push(field2.field);
    }
    const highest2 = modes.length ? modes[modes.length - 1].omega / (2 * Math.PI) : 0;
    return {
      ok: true,
      points,
      fields,
      diagnostics: {
        dofs: model.counts.nodes * 3,
        freeDofs: system.free.length,
        totalMass: system.totalMass,
        dampingRatio: request.dampingRatio,
        modeFrequenciesHz: modes.map((mode) => mode.omega / (2 * Math.PI)),
        modesCompleteToHz: complete ? completeToHz : highest2,
        linearSolver: linearSystem.diagnostics(),
        ...complete ? {} : {
          warning: `Only the ${modes.length} lowest vibration shapes, up to ${highest2.toPrecision(4)} Hz, were followed. Results above ${(highest2 / MODE_RANGE).toPrecision(4)} Hz are approximate. Lower the highest frequency.`
        }
      }
    };
  } finally {
    linearSystem.dispose();
  }
}
var Superposition = class {
  system;
  modes;
  higher;
  dampingRatio;
  constructor(system, modes, higher, dampingRatio) {
    this.system = system;
    this.modes = modes;
    this.higher = higher;
    this.dampingRatio = dampingRatio;
  }
  /** Response on the free unknowns, split into the parts in phase with the load and a quarter cycle behind. */
  at(frequencyHz) {
    const omega = 2 * Math.PI * frequencyHz;
    const real = this.higher[0].slice();
    for (let power = 1; power < this.higher.length; power += 1)
      addScaled(real, this.higher[power], omega ** (2 * power));
    const quadrature = new Float64Array(real.length);
    for (const mode of this.modes) {
      const stiffness2 = mode.omega ** 2 - omega ** 2;
      const damping = 2 * this.dampingRatio * mode.omega * omega;
      const scale4 = mode.force / (stiffness2 ** 2 + damping ** 2);
      addScaled(real, mode.vector, scale4 * stiffness2);
      addScaled(quadrature, mode.vector, scale4 * damping);
    }
    return { real, quadrature };
  }
  full(frequencyHz, dofs) {
    const { real, quadrature } = this.at(frequencyHz);
    return { real: expandFreeVector(dofs, this.system.free, real), quadrature: expandFreeVector(dofs, this.system.free, quadrature) };
  }
  peak(frequencyHz) {
    const { real, quadrature } = this.at(frequencyHz);
    const { free } = this.system;
    let peakDisplacement = -1;
    let peakNode = 0;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (let index = 0; index < free.length; ) {
      const node = Math.floor(free[index] / 3);
      a.fill(0);
      b.fill(0);
      for (; index < free.length && Math.floor(free[index] / 3) === node; index += 1) {
        a[free[index] % 3] = real[index];
        b[free[index] % 3] = quadrature[index];
      }
      const { length: length2 } = cyclicPeak(a, b);
      if (length2 > peakDisplacement) {
        peakDisplacement = length2;
        peakNode = node;
      }
    }
    return { frequencyHz, peakDisplacement, peakNode };
  }
};
function recoverField(model, system, superposition, frequencyHz) {
  const { real, quadrature } = superposition.full(frequencyHz, model.counts.nodes * 3);
  const inPhase = recoverElementResults(model, real);
  if (!inPhase.ok)
    return inPhase;
  const behind = recoverElementResults(model, quadrature);
  if (!behind.ok)
    return behind;
  const elementStress = recoverCyclicElementStress(model, real, quadrature);
  if (!elementStress.ok)
    return elementStress;
  const nodes = model.counts.nodes;
  const displacementAmplitude = new Float64Array(nodes);
  const vonMisesAmplitude = new Float64Array(nodes);
  let largest3 = { length: 0, angle: 0 };
  for (let node = 0; node < nodes; node += 1) {
    const peak = cyclicPeak(real.subarray(node * 3, node * 3 + 3), quadrature.subarray(node * 3, node * 3 + 3));
    displacementAmplitude[node] = peak.length;
    if (peak.length > largest3.length)
      largest3 = peak;
    vonMisesAmplitude[node] = cyclicVonMises(inPhase.nodalStress.subarray(node * 6, node * 6 + 6), behind.nodalStress.subarray(node * 6, node * 6 + 6));
  }
  const { ok: _ok, ...elements } = elementStress;
  return {
    ok: true,
    field: {
      frequencyHz,
      real,
      quadrature,
      displacementAmplitude,
      shape: atAngle(real, quadrature, largest3.angle),
      vonMisesAmplitude,
      stress: { real: inPhase, quadrature: behind },
      elementStress: elements,
      reactionForce: largestReaction(system, real, quadrature)
    }
  };
}
function largestReaction(system, real, quadrature) {
  const reaction = (displacement2, load) => {
    const elastic = csrMatVec(system.fullStiffness, displacement2);
    const springs = elasticSupportForce(system.supportStiffness, displacement2);
    const force = new Float64Array(elastic.length);
    for (const dof of system.constraints.keys())
      force[dof] = elastic[dof] - (load?.[dof] ?? 0);
    if (springs)
      for (let dof = 0; dof < force.length; dof += 1)
        force[dof] += springs[dof];
    return force;
  };
  const inPhase = reaction(real, system.fullLoad);
  const behind = reaction(quadrature);
  return atAngle(inPhase, behind, cyclicPeak(total(inPhase), total(behind)).angle);
}
function total(force) {
  const sum = [0, 0, 0];
  for (let dof = 0; dof < force.length; dof += 1)
    sum[dof % 3] += force[dof];
  return sum;
}
function excitation(system, baseAcceleration) {
  if (!baseAcceleration)
    return system.load;
  return system.load.map((value, index) => value - system.mass[index] * baseAcceleration[system.free[index] % 3]);
}
function sweepFrequencies(request, modes) {
  const { minimumHz, maximumHz, dampingRatio } = request;
  const count2 = Math.max(2, Math.floor(request.pointCount ?? DEFAULT_POINTS));
  const frequencies = new Set(Array.from({ length: count2 }, (_, index) => minimumHz + (maximumHz - minimumHz) * index / (count2 - 1)));
  for (const { omega } of modes) {
    const natural = omega / (2 * Math.PI);
    const peak = natural * Math.sqrt(Math.max(0, 1 - 2 * dampingRatio ** 2));
    for (const offset of [-3, -1, -0.5, 0, 0.5, 1, 3]) {
      const frequency = peak * (1 + offset * dampingRatio);
      if (frequency >= minimumHz && frequency <= maximumHz)
        frequencies.add(frequency);
    }
  }
  return [...frequencies].sort((left, right) => left - right);
}
function shifted(stiffness2, mass, shift) {
  const values = stiffness2.values.slice();
  for (let row = 0; row < stiffness2.rowCount; row += 1) {
    for (let entry = stiffness2.rowPtr[row]; entry < stiffness2.rowPtr[row + 1]; entry += 1) {
      if (stiffness2.colInd[entry] === row)
        values[entry] -= shift * mass[row];
    }
  }
  return { ...stiffness2, values };
}
function invalidRequest({ minimumHz, maximumHz, dampingRatio }) {
  if (!(minimumHz >= 0) || !(maximumHz > minimumHz) || !Number.isFinite(maximumHz)) {
    return failure7("invalid-frequency-range", "The highest frequency must be above the lowest, and neither can be negative.");
  }
  if (!(dampingRatio > 0) || dampingRatio >= 1)
    return failure7("invalid-damping-ratio", "The damping ratio must be above 0 and below 1.");
  return void 0;
}
function addScaled(target, source, scale4) {
  for (let index = 0; index < target.length; index += 1)
    target[index] += scale4 * source[index];
}
function massProduct2(left, mass, right) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1)
    sum += left[index] * mass[index] * right[index];
  return sum;
}
function dot9(left, right) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1)
    sum += left[index] * right[index];
  return sum;
}
function failure7(code, message) {
  return { ok: false, error: { code, message } };
}

// packages/solver-cpu/dist/contact.js
var PENALTY = 10;
var SLIVER = 0.1;
var SAME_FACE_COSINE = Math.cos(Math.PI / 6);
var ROUNDING2 = 1e-12;
var LOOSE = 1e-6;
var SMALL_PAIR = 1e-3;
var PASSES_PER_DAMPING = 8;
var SWINGS_TO_DAMP = 3;
var ContactForces = class {
  pairs;
  points;
  penalty;
  /** Pressure and sliding traction carried over from the previous pass. */
  pressure;
  shear;
  /** Largest sliding traction friction can carry. */
  bound;
  /** Tangential offset at the start of the load step, from which slip counts. */
  slipOrigin;
  /** 1 where friction reached its limit in the last pass. */
  sliding;
  /** Passes of the load step, and per pair how much of its change the friction bound takes and how often it turned back. */
  passes = 0;
  share;
  swings;
  lastChange;
  /** Limit under which the last pass held, or the friction it took where there was none. */
  heldLimit;
  nodeCount;
  /** The neighbours of each point that holds a sliver. */
  besides;
  constructor(model, pairs, points) {
    this.pairs = pairs;
    this.points = points;
    const modulus = softestAtNodes(model);
    this.nodeCount = model.counts.nodes;
    this.penalty = points.facetSize.map((size, point) => PENALTY * points.nodes[point].reduce((least, node) => Math.min(least, modulus[node]), Infinity) / (size * points.coverage[point]));
    this.besides = neighboursOfSlivers(points);
    this.pressure = new Float64Array(points.count);
    this.shear = new Float64Array(points.count * 3);
    this.slipOrigin = new Float64Array(points.count * 3);
    this.sliding = new Uint8Array(points.count);
    this.share = new Float64Array(pairs.length).fill(1);
    this.swings = new Float64Array(pairs.length);
    this.lastChange = new Float64Array(points.count);
    this.heldLimit = new Float64Array(points.count);
    this.bound = Float64Array.from(points.pair, (pair, point) => (pairs[pair].friction ?? 0) > 0 && points.gap[point] <= 0 ? Infinity : 0);
  }
  save() {
    return { pressure: this.pressure.slice(), shear: this.shear.slice(), bound: this.bound.slice(), slipOrigin: this.slipOrigin.slice(), sliding: this.sliding.slice() };
  }
  restore(state) {
    this.pressure.set(state.pressure);
    this.shear.set(state.shear);
    this.bound.set(state.bound);
    this.slipOrigin.set(state.slipOrigin);
    this.sliding.set(state.sliding);
  }
  /** The pressure under the next load is not known yet, so surfaces that touch hold as strong as it takes until the first pass finds it. */
  startStep() {
    this.bound = this.bound.map((bound) => bound > 0 ? Infinity : 0);
    this.passes = 0;
    this.share.fill(1);
    this.swings.fill(0);
    this.lastChange.fill(0);
  }
  /** Slip of the next load step counts from `displacement`. */
  finishStep(displacement2) {
    const relative = this.relativeDisplacement(displacement2);
    const { normal, count: count2 } = this.points;
    for (let offset = 0; offset < count2 * 3; offset += 3) {
      const along2 = dot32(normal, offset, relative, offset);
      for (let axis = 0; axis < 3; axis += 1)
        this.slipOrigin[offset + axis] = relative[offset + axis] - along2 * normal[offset + axis];
    }
  }
  /** Nodal forces at `displacement`. */
  forces(displacement2) {
    const { count: count2, nodes, weights, area } = this.points;
    const relative = this.relativeDisplacement(displacement2);
    const force = new Float64Array(displacement2.length);
    const traction = [0, 0, 0];
    for (let point = 0; point < count2; point += 1) {
      this.traction(point, relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2], traction);
      for (let local = 0; local < nodes[point].length; local += 1) {
        const weight = area[point] * weights[point][local];
        for (let axis = 0; axis < 3; axis += 1)
          force[nodes[point][local] * 3 + axis] += weight * traction[axis];
      }
    }
    return force;
  }
  /** Power of the contact forces along a line: `length` ↦ forces(u + length·d) · d. */
  powerAlong(displacement2, direction) {
    const { points } = this;
    const current = this.relativeDisplacement(displacement2);
    const change = this.relativeDisplacement(direction);
    const traction = [0, 0, 0];
    return (length2) => {
      let total2 = 0;
      for (let point = 0; point < points.count; point += 1) {
        const [x, y, z] = [point * 3, point * 3 + 1, point * 3 + 2];
        this.traction(point, current[x] + length2 * change[x], current[y] + length2 * change[y], current[z] + length2 * change[z], traction);
        total2 += points.area[point] * (traction[0] * change[x] + traction[1] * change[y] + traction[2] * change[z]);
      }
      return total2;
    };
  }
  /** Displacement of the source relative to the target at every constraint. */
  relativeDisplacement(displacement2) {
    const { count: count2, nodes, weights } = this.points;
    const relative = new Float64Array(count2 * 3);
    for (let point = 0; point < count2; point += 1) {
      for (let local = 0; local < nodes[point].length; local += 1) {
        const dof = nodes[point][local] * 3;
        for (let axis = 0; axis < 3; axis += 1)
          relative[point * 3 + axis] += weights[point][local] * displacement2[dof + axis];
      }
    }
    return relative;
  }
  /** Traction on the source surface. Returns its pressure part. */
  traction(point, x, y, z, out) {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const along2 = nx * x + ny * y + nz * z;
    const stiffness2 = this.penalty[point];
    const pressure = Math.max(0, this.pressure[point] - stiffness2 * (gap[point] + along2));
    out[0] = pressure * nx;
    out[1] = pressure * ny;
    out[2] = pressure * nz;
    const bound = this.bound[point];
    if (bound > 0) {
      const { slipOrigin } = this;
      const sx = this.shear[point * 3] - stiffness2 * (x - along2 * nx - slipOrigin[point * 3]);
      const sy = this.shear[point * 3 + 1] - stiffness2 * (y - along2 * ny - slipOrigin[point * 3 + 1]);
      const sz = this.shear[point * 3 + 2] - stiffness2 * (z - along2 * nz - slipOrigin[point * 3 + 2]);
      const size = Math.hypot(sx, sy, sz);
      const factor = size > bound ? bound / size : 1;
      out[0] += factor * sx;
      out[1] += factor * sy;
      out[2] += factor * sz;
    }
    return pressure;
  }
  /** Derivative of −traction by the relative displacement, as xx, xy, xz, yy, yz, zz. False when it is zero. */
  tangent(point, relative, touching, out) {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const [x, y, z] = [relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2]];
    const along2 = nx * x + ny * y + nz * z;
    const stiffness2 = this.penalty[point];
    const pressing = this.pressure[point] - stiffness2 * (gap[point] + along2);
    const closed = pressing > 0 || touching && gap[point] <= 0;
    const bound = this.bound[point];
    if (!closed && !(bound > 0))
      return false;
    const pressureStiffness = closed ? stiffness2 : 0;
    let shearStiffness = 0;
    let [tx, ty, tz] = [0, 0, 0];
    let slip = 0;
    if (bound > 0) {
      shearStiffness = stiffness2;
      const { slipOrigin } = this;
      tx = this.shear[point * 3] - stiffness2 * (x - along2 * nx - slipOrigin[point * 3]);
      ty = this.shear[point * 3 + 1] - stiffness2 * (y - along2 * ny - slipOrigin[point * 3 + 1]);
      tz = this.shear[point * 3 + 2] - stiffness2 * (z - along2 * nz - slipOrigin[point * 3 + 2]);
      const size = Math.hypot(tx, ty, tz);
      if (size > bound) {
        shearStiffness = stiffness2 * bound / size;
        slip = shearStiffness / (size * size);
      }
    }
    const across = pressureStiffness - shearStiffness;
    out[0] = across * nx * nx + shearStiffness - slip * tx * tx;
    out[1] = across * nx * ny - slip * tx * ty;
    out[2] = across * nx * nz - slip * tx * tz;
    out[3] = across * ny * ny + shearStiffness - slip * ty * ty;
    out[4] = across * ny * nz - slip * ty * tz;
    out[5] = across * nz * nz + shearStiffness - slip * tz * tz;
    return true;
  }
  /**
   * Carries the tractions into the next pass and reports how far the pass was
   * from exact contact: the deepest penetration, and the pair whose friction
   * changed most for its size, or is furthest beyond its limits. `moved` is
   * the size of the motion that rounding errors grow with.
   */
  augment(displacement2, moved) {
    const { points } = this;
    const relative = this.relativeDisplacement(displacement2);
    const traction = [0, 0, 0];
    let penetration = 0;
    const changes = new Float64Array(points.count);
    const beyond = new Float64Array(this.pairs.length);
    const loose = new Float64Array(this.pairs.length);
    const size = new Float64Array(this.pairs.length);
    const rounding = new Float64Array(this.pairs.length);
    const turned = new Float64Array(this.pairs.length);
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const pair = points.pair[point];
      const pressure = this.traction(point, relative[offset], relative[offset + 1], relative[offset + 2], traction);
      const gap = points.gap[point] + dot32(points.normal, offset, relative, offset);
      if (pressure > 0)
        penetration = Math.max(penetration, -gap);
      this.pressure[point] = pressure;
      const friction = this.pairs[pair].friction ?? 0;
      if (friction > 0) {
        for (let axis = 0; axis < 3; axis += 1)
          this.shear[offset + axis] = traction[axis] - pressure * points.normal[offset + axis];
        const bound = friction * pressure;
        const limit = this.bound[point];
        const shear = Math.hypot(this.shear[offset], this.shear[offset + 1], this.shear[offset + 2]);
        this.sliding[point] = pressure > 0 && shear >= limit * (1 - 1e-6) ? 1 : 0;
        this.heldLimit[point] = limit < Infinity ? limit : Math.max(bound, shear);
        const before = Math.min(limit, 1e300);
        changes[point] = points.area[point] * (bound - before);
        beyond[pair] += points.area[point] * Math.max(0, shear - bound);
        if (pressure === 0)
          loose[pair] += points.area[point] * shear;
        const step = limit < Infinity ? bound - limit : 0;
        turned[pair] += points.area[point] * step * this.lastChange[point];
        this.lastChange[point] = step;
        size[pair] += points.area[point] * bound;
        rounding[pair] += points.area[point] * friction * ROUNDING2 * this.penalty[point] * moved;
        this.bound[point] = this.share[pair] < 1 && limit < Infinity ? limit + this.share[pair] * (bound - limit) : bound;
      }
    }
    this.damp(turned);
    for (const [sliver, besides] of this.besides) {
      if (this.pressure[sliver] === 0)
        continue;
      const near = besides.filter(({ point }) => this.pressure[point] > 0);
      const total2 = near.reduce((sum, { share }) => sum + share, 0);
      if (total2 === 0)
        continue;
      for (const { point, share } of near)
        changes[point] += share / total2 * changes[sliver];
      changes[sliver] = 0;
    }
    const change = new Float64Array(this.pairs.length);
    changes.forEach((value, point) => {
      change[points.pair[point]] += Math.abs(value);
    });
    const least = SMALL_PAIR * size.reduce((sum, value) => sum + value, 0);
    const boundChange = change.reduce((most, grouped, pair) => {
      const all = Math.max(size[pair], least);
      if (loose[pair] > rounding[pair] && loose[pair] > LOOSE * all)
        return Infinity;
      const value = Math.max(grouped, beyond[pair]);
      return Math.max(most, value > rounding[pair] ? value / all : 0);
    }, 0);
    return { penetration, boundChange };
  }
  /** Moves the friction limit halfway back to the one that held, after a pass in which it let a part go. */
  ease() {
    this.bound = this.bound.map((bound, point) => (bound + this.heldLimit[point]) / 2);
  }
  damp(turned) {
    this.passes += 1;
    turned.forEach((value, pair) => {
      if (value < 0)
        this.swings[pair] += 1;
    });
    if (this.passes % PASSES_PER_DAMPING !== 0)
      return;
    this.swings.forEach((swings, pair) => {
      if (swings >= SWINGS_TO_DAMP)
        this.share[pair] /= 2;
    });
    this.swings.fill(0);
  }
  results(displacement2) {
    const { points, pairs } = this;
    const relative = this.relativeDisplacement(displacement2);
    const results = pairs.map((pair, index) => ({
      source: pair.source,
      target: pair.target,
      force: [0, 0, 0],
      normalForce: [0, 0, 0],
      areaInContact: 0,
      totalArea: 0,
      maximumPressure: 0,
      maximumPenetration: 0,
      maximumGap: 0,
      initialAdjustment: points.largestAdjustment[index],
      ...pair.friction ? { frictionForce: [0, 0, 0], slidingFraction: 0 } : {}
    }));
    const contactPressure = new Float64Array(this.nodeCount);
    const meanPressure = this.meanPressure();
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const result = results[points.pair[point]];
      const area = points.area[point];
      const pressure = this.pressure[point];
      const gap = points.gap[point] + dot32(points.normal, offset, relative, offset);
      result.totalArea += area;
      result.maximumGap = Math.max(result.maximumGap, gap);
      for (let axis = 0; axis < 3; axis += 1) {
        const pushed = area * pressure * points.normal[offset + axis];
        const held = area * this.shear[offset + axis];
        result.normalForce[axis] += pushed;
        if (result.frictionForce)
          result.frictionForce[axis] += held;
        result.force[axis] += pushed + held;
      }
      if (pressure > 0) {
        result.areaInContact += area;
        result.maximumPressure = Math.max(result.maximumPressure, meanPressure[point]);
        result.maximumPenetration = Math.max(result.maximumPenetration, -gap);
        if (result.slidingFraction !== void 0 && this.sliding[point])
          result.slidingFraction += area;
      }
      contactPressure[points.owner[point]] = Math.max(contactPressure[points.owner[point]], meanPressure[point]);
    }
    for (const result of results) {
      if (result.slidingFraction !== void 0 && result.areaInContact > 0)
        result.slidingFraction /= result.areaInContact;
    }
    for (const { node, point, share } of points.targetPressure)
      contactPressure[node] += share * meanPressure[point];
    for (const { node, ends } of points.midsides)
      contactPressure[node] = (contactPressure[ends[0]] + contactPressure[ends[1]]) / 2;
    return { pairs: results, nodalPressure: contactPressure };
  }
  /**
   * Pressure at each constraint. Where the rim of the target cuts off more than half of its surroundings, a small force on a sliver
   * would pass for a high pressure. As far as that half is missing, its force and its area count to the constraints around it that hold
   * more, which the force may have left for the sliver, and it shows their pressure. How much counts to one of them goes to zero as it
   * holds no more than the sliver, so that it does not matter which of two alike holds more by rounding.
   */
  meanPressure() {
    const { pair, owner, nodes, area, coverage, count: count2 } = this.points;
    const pointAt2 = this.pairs.map(() => /* @__PURE__ */ new Map());
    owner.forEach((node, point) => pointAt2[pair[point]].set(node, point));
    const force = this.pressure.map((pressure, point) => pressure * area[point]);
    const seen = area.slice();
    const passed = [];
    for (let point = 0; point < count2; point += 1) {
      if (coverage[point] >= 0.5)
        continue;
      const ahead = (other) => 1 - (coverage[point] / coverage[other]) ** 2;
      const near = Array.from(nodes[point]).flatMap((node) => pointAt2[pair[point]].get(node) ?? []).filter((other) => ahead(other) > 0);
      if (!near.length)
        continue;
      const total2 = near.reduce((sum, other) => sum + area[other] * ahead(other), 0);
      passed.push({
        point,
        part: (1 - 2 * coverage[point]) * near.reduce((most, other) => Math.max(most, ahead(other)), 0),
        near: near.map((other) => ({ point: other, share: area[other] * ahead(other) / total2 }))
      });
    }
    passed.sort((left, right) => coverage[left.point] - coverage[right.point]);
    for (const { point, part, near } of passed) {
      for (const { point: other, share } of near) {
        force[other] += part * share * force[point];
        seen[other] += part * share * seen[point];
      }
      force[point] *= 1 - part;
      seen[point] *= 1 - part;
    }
    const shown = force.map((value, point) => value / seen[point]);
    for (const { point, part, near } of passed.reverse()) {
      shown[point] = (1 - part) * shown[point] + part * near.reduce((sum, { point: other, share }) => sum + share * shown[other], 0);
    }
    return shown;
  }
};
function neighboursOfSlivers({ count: count2, pair, owner, nodes, normal, area, coverage }) {
  const pointAt2 = /* @__PURE__ */ new Map();
  owner.forEach((node, point) => pointAt2.set(`${pair[point]} ${node}`, point));
  const found2 = /* @__PURE__ */ new Map();
  for (let sliver = 0; sliver < count2; sliver += 1) {
    if (coverage[sliver] >= SLIVER)
      continue;
    const near = Array.from(nodes[sliver]).flatMap((node) => pointAt2.get(`${pair[sliver]} ${node}`) ?? []).filter((point) => coverage[point] >= SLIVER && dot32(normal, 3 * sliver, normal, 3 * point) > SAME_FACE_COSINE);
    const total2 = near.reduce((sum, point) => sum + area[point], 0);
    if (near.length)
      found2.set(sliver, near.map((point) => ({ point, share: area[point] / total2 })));
  }
  return found2;
}
function softestAtNodes(model) {
  const softest = new Float64Array(model.counts.nodes).fill(Infinity);
  for (const block of model.elementBlocks) {
    const { youngModulus } = model.materials[block.materialIndex];
    for (const node of block.connectivity)
      softest[node] = Math.min(softest[node], youngModulus);
  }
  return softest;
}
function dot32(left, leftOffset, right, rightOffset) {
  return left[leftOffset] * right[rightOffset] + left[leftOffset + 1] * right[rightOffset + 1] + left[leftOffset + 2] * right[rightOffset + 2];
}

// packages/solver-cpu/dist/nearby-factor.js
var REUSE_TOLERANCE = 1e-3;
var FLOPS_PER_ENTRY = 50;
var LEAST_HOLD = 1e-4;
function solveWithNearbyFactor(matrix, factor, rhs) {
  const { factorFlops, factorEntries } = factor.plan;
  const mostIterations = Math.floor(factorFlops / (FLOPS_PER_ENTRY * factorEntries));
  const enough = REUSE_TOLERANCE * Math.sqrt(dot2(rhs, rhs));
  const solution = new Float64Array(rhs.length);
  const residual = rhs.slice();
  const direction = new Float64Array(rhs.length);
  const before = new Float64Array(rhs.length);
  let last = 1;
  for (let iteration = 0; iteration < mostIterations; iteration += 1) {
    const [step] = factor.solve([residual]);
    const size = dot2(residual, step);
    const share = iteration === 0 ? 0 : size / last;
    for (let row = 0; row < rhs.length; row += 1) {
      direction[row] = step[row] + share * direction[row];
      before[row] = residual[row] + share * before[row];
    }
    const now = csrMatVec(matrix, direction);
    const curvature = dot2(direction, now);
    if (!(curvature > LEAST_HOLD * dot2(direction, before)))
      return void 0;
    const length2 = size / curvature;
    for (let row = 0; row < rhs.length; row += 1) {
      solution[row] += length2 * direction[row];
      residual[row] -= length2 * now[row];
    }
    last = size;
    if (Math.sqrt(dot2(residual, residual)) <= enough)
      return solution;
  }
  return void 0;
}

// packages/solver-cpu/dist/tangent-assembly.js
var TangentAssembly = class {
  contact;
  pattern;
  structural;
  /** For each constraint, the block of every pair of its nodes. */
  blocks;
  /** Nine positions in the pattern per block, -1 where a support removes the unknown. */
  positions;
  diagonal;
  unknownOf;
  /** `solid` is the pattern of the full element stiffness, needed when materials yield. */
  constructor(system, contact, solid) {
    this.contact = contact;
    const { free, dofs } = system;
    const base = withMirrorEntries(system.reducedStiffness);
    const unknownOf = new Int32Array(dofs).fill(-1);
    free.forEach((dof, unknown) => {
      unknownOf[dof] = unknown;
    });
    this.unknownOf = unknownOf;
    const blockOf = /* @__PURE__ */ new Map();
    const nodeCount = dofs / 3;
    this.blocks = (contact?.points.nodes ?? []).map((nodes) => {
      const blocks = new Int32Array(nodes.length * nodes.length);
      nodes.forEach((row, i) => nodes.forEach((column, j) => {
        const key = row * nodeCount + column;
        let block = blockOf.get(key);
        if (block === void 0)
          blockOf.set(key, block = blockOf.size);
        blocks[i * nodes.length + j] = block;
      }));
      return blocks;
    });
    const added = /* @__PURE__ */ new Map();
    for (const key of blockOf.keys()) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        const unknownRow = unknownOf[row * 3 + i];
        if (unknownRow < 0)
          continue;
        let columns = added.get(unknownRow);
        if (!columns)
          added.set(unknownRow, columns = []);
        for (let j = 0; j < 3; j += 1)
          if (unknownOf[column * 3 + j] >= 0)
            columns.push(unknownOf[column * 3 + j]);
      }
    }
    const rows = base.rowCount;
    const rowPtr = new Int32Array(rows + 1);
    const colInd = [];
    const structural = [];
    for (let row = 0; row < rows; row += 1) {
      const extra = added.get(row) ?? [];
      if (solid)
        for (let entry = solid.rowPtr[free[row]]; entry < solid.rowPtr[free[row] + 1]; entry += 1) {
          const column = unknownOf[solid.colInd[entry]];
          if (column >= 0)
            extra.push(column);
        }
      extra.sort((left, right) => left - right);
      let next = 0;
      for (let entry = base.rowPtr[row]; entry <= base.rowPtr[row + 1]; entry += 1) {
        const column = entry < base.rowPtr[row + 1] ? base.colInd[entry] : rows;
        for (; next < extra.length && extra[next] <= column; next += 1) {
          const value = extra[next];
          if (value < column && value !== extra[next - 1]) {
            colInd.push(value);
            structural.push(0);
          }
        }
        if (column < rows) {
          colInd.push(column);
          structural.push(base.values[entry]);
        }
      }
      rowPtr[row + 1] = colInd.length;
    }
    this.structural = Float64Array.from(structural);
    this.pattern = { rowCount: rows, colCount: rows, rowPtr, colInd: Int32Array.from(colInd), values: new Float64Array(structural.length) };
    this.positions = new Int32Array(blockOf.size * 9).fill(-1);
    for (const [key, block] of blockOf) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const [r, c] = [unknownOf[row * 3 + i], unknownOf[column * 3 + j]];
          if (r >= 0 && c >= 0)
            this.positions[block * 9 + i * 3 + j] = this.find(r, c);
        }
      }
    }
    this.diagonal = Int32Array.from({ length: rows }, (_, row) => this.find(row, row));
  }
  /** Positions of a full matrix's entries in the pattern, -1 where a support removes the unknown. */
  locate({ rowCount, rowPtr, colInd }) {
    const positions = new Int32Array(rowPtr[rowCount]).fill(-1);
    for (let row = 0; row < rowCount; row += 1) {
      const unknown = this.unknownOf[row];
      if (unknown < 0)
        continue;
      for (let entry = rowPtr[row]; entry < rowPtr[row + 1]; entry += 1) {
        const column = this.unknownOf[colInd[entry]];
        if (column < 0)
          continue;
        positions[entry] = this.find(unknown, column);
        if (positions[entry] < 0)
          throw new Error("The tangent pattern misses an element entry.");
      }
    }
    return positions;
  }
  /** The tangent at `displacement`. `touching` counts contact points exactly at zero gap as closed. */
  matrix(displacement2, options) {
    const { values } = this.pattern;
    values.set(this.structural);
    options.softening?.positions.forEach((position, entry) => {
      if (position >= 0)
        values[position] += options.softening.change[entry];
    });
    if (this.contact)
      this.addContact(this.contact, displacement2, options.touching);
    if (options.proximal > 0)
      for (const position of this.diagonal)
        values[position] += options.proximal * this.structural[position];
    return this.pattern;
  }
  addContact(contact, displacement2, touching) {
    const { values } = this.pattern;
    const { points } = contact;
    const relative = contact.relativeDisplacement(displacement2);
    const tangent = new Float64Array(6);
    const component = [0, 1, 2, 1, 3, 4, 2, 4, 5];
    for (let point = 0; point < points.count; point += 1) {
      if (!contact.tangent(point, relative, touching, tangent))
        continue;
      const weights = points.weights[point];
      const size = weights.length;
      const blocks = this.blocks[point];
      for (let i = 0; i < size; i += 1) {
        const rowWeight = points.area[point] * weights[i];
        for (let j = 0; j < size; j += 1) {
          const weight = rowWeight * weights[j];
          const block = blocks[i * size + j] * 9;
          for (let entry = 0; entry < 9; entry += 1) {
            const position = this.positions[block + entry];
            if (position >= 0)
              values[position] += weight * tangent[component[entry]];
          }
        }
      }
    }
  }
  find(row, column) {
    const { rowPtr, colInd } = this.pattern;
    let low = rowPtr[row];
    let high = rowPtr[row + 1] - 1;
    while (low <= high) {
      const middle = low + high >> 1;
      if (colInd[middle] === column)
        return middle;
      if (colInd[middle] < column)
        low = middle + 1;
      else
        high = middle - 1;
    }
    return -1;
  }
};

// packages/solver-cpu/dist/nonlinear.js
var PENETRATION_TOLERANCE = 1e-3;
var FRICTION_TOLERANCE = 0.01;
var FORCE_TOLERANCE = 1e-8;
var ROUNDING3 = 1e-14;
var ROUNDING_OF_LOAD = 1e-3;
var MAX_NEWTON_STEPS = 60;
var MAX_AUGMENTATIONS = 40;
var MAX_EASED = 6;
var PROXIMAL = 1e-7;
var SMALLEST_STEP = 1 / 500;
function needsNonlinearSolve(model) {
  const used = new Set(model.elementBlocks.map((block) => block.material));
  return model.materials.some((material) => used.has(material.name) && material.hardening !== void 0) || (model.meshConnections ?? []).some((connection) => connection.type === "contact" && connection.separation === true);
}
function solveStaticNonlinear(input, request, options = {}) {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const { model } = normalized;
  const yields2 = model.elementBlocks.some((block) => model.materials[block.materialIndex].hardening);
  if (yields2 && model.elementBlocks.some((block) => block.type !== "Tet10")) {
    return failure8("plasticity-needs-tet10", "Yielding needs quadratic elements (Tet10). Linear ones are far too stiff once a material yields.");
  }
  const pairs = separableContacts(model).map((connection) => ({
    source: connection.source,
    target: connection.target,
    friction: connection.frictionCoefficient,
    searchDistance: connection.searchTolerance
  }));
  const found2 = pairs.length ? findContactPoints(model, pairs, new CadFaces(model)) : void 0;
  if (found2 && !found2.ok)
    return found2;
  const prepared = prepareStaticLinearTetSystem(model, request.boundaryConditions, { ...options, linearSolver: "direct" }, {
    solvedApart: found2 && { points: found2.points, holdsSliding: (pair) => (pairs[pair].friction ?? 0) > 0 }
  });
  if (!prepared.ok)
    return prepared;
  const loads = assembleLoadTerms(model, request.loads, options.kernel);
  if (!loads.ok)
    return loads;
  if (pushesFreePart(prepared.system, request.loads))
    return { ok: false, error: UNCONSTRAINED };
  removeFreeMotions(prepared.system.freeMotions, loads.forces);
  const steps2 = request.loadSteps ?? (yields2 ? DEFAULT_LOAD_STEPS.yielding : DEFAULT_LOAD_STEPS.contactOnly);
  if (!Number.isInteger(steps2) || steps2 < 1)
    return failure8("invalid-load-steps", "The number of load steps must be a positive whole number.");
  let problem;
  try {
    problem = new NonlinearProblem(model, prepared.system, loads, found2 && new ContactForces(model, pairs, found2.points), yields2, options);
    const failed = problem.solve(1 / steps2);
    return failed ? { ok: false, error: failed } : problem.finish();
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted)
      throw error;
    return { ok: false, error: interrupted };
  } finally {
    problem?.dispose();
  }
}
var Yielding = class {
  solid;
  assembly;
  positions;
  elastic;
  constructor(model, kernel, system, contact) {
    const mesh = solidMeshForKernel(model);
    if (!mesh.ok)
      throw new Error(mesh.error.message);
    this.solid = kernel.createSolid(mesh.mesh);
    try {
      const stiffness2 = this.solid.stiffness();
      this.assembly = new TangentAssembly(system, contact, stiffness2);
      this.positions = this.assembly.locate(stiffness2);
      this.elastic = stiffness2.values;
    } catch (error) {
      this.solid.dispose();
      throw error;
    }
  }
  softening(displacement2, temperatureChange) {
    const change = this.solid.plasticTangent(displacement2, temperatureChange);
    for (let entry = 0; entry < change.length; entry += 1)
      change[entry] -= this.elastic[entry];
    return { positions: this.positions, change };
  }
};
var NonlinearProblem = class {
  model;
  system;
  fullLoads;
  contact;
  options;
  displacement;
  /** Loads at the current share of the full load. */
  applied;
  /** Contact and plastic forces that balance the current displacement. */
  correction;
  kernel;
  assembly;
  yielding;
  factor;
  /** Whether `factor` holds the tangent of an earlier state that left nothing free to move. */
  reusable = false;
  proximal = false;
  iterations = 0;
  augmentations = 0;
  relativeResidual = Infinity;
  warning;
  loadFraction = 0;
  steps = [];
  elementStrains = [];
  largestStiffness;
  size;
  constructor(model, system, fullLoads, contact, yields2, options) {
    this.model = model;
    this.system = system;
    this.fullLoads = fullLoads;
    this.contact = contact;
    this.options = options;
    this.displacement = new Float64Array(system.dofs);
    this.correction = new Float64Array(system.dofs);
    this.largestStiffness = largest2(system.stiffness.values);
    this.size = modelDiagonal(model.nodes.coordinates);
    this.applied = fullLoads;
    this.kernel = options.kernel?.usable ? options.kernel : sharedKernel();
    if (yields2)
      this.yielding = new Yielding(model, this.kernel, system, contact);
    this.assembly = this.yielding?.assembly ?? new TangentAssembly(system, contact);
  }
  dispose() {
    this.factor?.dispose();
    this.yielding?.solid.dispose();
  }
  /** Applies the load in steps of at most `largest`, in smaller ones where the part starts to give way. */
  solve(largest3) {
    let size = largest3;
    while (this.loadFraction < 1) {
      const target = this.loadFraction + size > 1 - 1e-9 ? 1 : this.loadFraction + size;
      const before = { displacement: this.displacement.slice(), contact: this.contact?.save(), applied: this.applied, correction: this.correction, relativeResidual: this.relativeResidual, iterations: this.iterations };
      this.applyLoad(target);
      this.contact?.startStep();
      const failed = this.solveStep();
      if (!failed) {
        this.finishStep(target, this.iterations - before.iterations);
        size = Math.min(largest3, size * 2);
        continue;
      }
      if (!this.yielding || isMemoryShortage(failed))
        return failed;
      this.displacement = before.displacement;
      this.applied = before.applied;
      this.correction = before.correction;
      this.relativeResidual = before.relativeResidual;
      if (before.contact)
        this.contact.restore(before.contact);
      size /= 4;
      if (size >= SMALLEST_STEP)
        continue;
      if (!this.steps.length)
        return failed;
      this.warning = `The part gives way at ${Math.round(this.loadFraction * 1e3) / 10}% of the load. Results show the last state that held.`;
      return void 0;
    }
    return void 0;
  }
  applyLoad(fraction) {
    const { forces, temperatureChange } = this.fullLoads;
    this.applied = fraction === 1 ? this.fullLoads : {
      forces: forces.map((force) => fraction * force),
      temperatureChange: temperatureChange?.map((change) => fraction * change)
    };
    for (const [dof, value] of this.system.constraints)
      this.displacement[dof] = fraction * value;
  }
  finishStep(target, iterations) {
    this.loadFraction = target;
    this.contact?.finishStep(this.displacement);
    this.yielding?.solid.plasticCommit();
    const strains = this.yielding && largestPerElement(this.yielding.solid.plasticState().equivalent);
    if (strains)
      this.elementStrains.push(strains);
    this.steps.push({
      loadFraction: target,
      iterations,
      maxDisplacement: largestLength(this.displacement),
      ...strains ? { maxPlasticStrain: largest2(strains) } : {}
    });
    this.options.hooks?.onProgress?.({ phase: "solve", completed: 0.98 * target, total: 1 });
  }
  solveStep() {
    let eased = 0;
    for (let pass = 1; ; pass += 1) {
      const before = this.displacement.slice();
      const failed = this.equilibrate();
      if (failed && this.contact && pass > 1 && eased < MAX_EASED && !isMemoryShortage(failed)) {
        eased += 1;
        this.displacement = before;
        this.contact.ease();
        continue;
      }
      if (failed || !this.contact)
        return failed;
      const { penetration, boundChange } = this.contact.augment(this.displacement, this.moved());
      this.augmentations += 1;
      if (penetration <= PENETRATION_TOLERANCE * largest2(this.displacement) && boundChange <= FRICTION_TOLERANCE)
        return void 0;
      if (pass >= MAX_AUGMENTATIONS) {
        this.warning = boundChange > FRICTION_TOLERANCE ? "The friction forces did not settle. Treat the contact results as approximate." : "The faces in contact still overlap a little. Use a finer mesh there.";
        return void 0;
      }
    }
  }
  /** The motion that rounding errors grow with. A part that flies off moves without limit, and must not count as balanced for it. */
  moved() {
    return Math.min(largest2(this.displacement), this.size);
  }
  /** Unbalanced force per direction that rounding errors explain. */
  roundingForce() {
    const { forces } = this.applied;
    const load = Math.sqrt(dot10(forces, forces) / this.system.free.length);
    return Math.min(ROUNDING3 * this.largestStiffness * this.moved(), load > 0 ? ROUNDING_OF_LOAD * load : Infinity);
  }
  /** Finds the displacement that balances all forces for the current pass. */
  equilibrate() {
    const { free, stiffness: stiffness2 } = this.system;
    const { forces, temperatureChange } = this.applied;
    for (let step = 0; step < MAX_NEWTON_STEPS; step += 1) {
      const internal = csrMatVec(stiffness2, this.displacement);
      const { contact, relieved } = this.correctionAt(this.displacement);
      const residual = new Float64Array(free.length);
      let scale4 = this.roundingForce() / FORCE_TOLERANCE;
      free.forEach((dof, index) => {
        const push = contact?.[dof] ?? 0;
        const carried = internal[dof] - (relieved?.[dof] ?? 0);
        residual[index] = forces[dof] + push - carried;
        scale4 = Math.max(scale4, Math.abs(forces[dof]), Math.abs(push), Math.abs(carried));
      });
      if (!Number.isFinite(scale4))
        return NON_FINITE_ERROR;
      this.relativeResidual = scale4 > 0 ? Math.sqrt(dot10(residual, residual)) / (scale4 * Math.sqrt(free.length)) : 0;
      if (this.relativeResidual <= FORCE_TOLERANCE && (this.iterations > 0 || scale4 === 0))
        return void 0;
      const softening = this.yielding?.softening(this.displacement, temperatureChange);
      const solved2 = this.direction(residual, softening);
      if ("code" in solved2)
        return solved2;
      const direction = new Float64Array(this.system.dofs);
      free.forEach((dof, index) => {
        direction[dof] = solved2.solution[index];
      });
      const length2 = this.lineSearch(direction, dot10(internal, direction) - dot10(forces, direction), dot10(csrMatVec(stiffness2, direction), direction));
      if (length2 === void 0) {
        return UNCONSTRAINED;
      }
      for (let dof = 0; dof < direction.length; dof += 1)
        this.displacement[dof] += length2 * direction[dof];
      this.iterations += 1;
    }
    if (this.leavesPartFree())
      return UNCONSTRAINED;
    return {
      code: "not-converged",
      message: this.contact ? "No balance was found. Check that something holds every body where a contact opens or slides, and that the bodies touch at more than an edge. A finer mesh at the contact can help too." : "No balance was found. Check that the supports hold the part, and that the load is not far beyond what it can carry."
    };
  }
  /** Whether nothing but the numerical spring holds some part in the present state. */
  leavesPartFree() {
    if (!this.proximal || !this.factor)
      return false;
    const matrix = this.assembly.matrix(this.displacement, { touching: false, proximal: 0, softening: void 0 });
    this.reusable = false;
    return hasVanishingPivot(this.factor.factorize(matrix.values));
  }
  /** Forces of contact and of the stress that yielding relieves, kept together as `correction`. */
  correctionAt(displacement2) {
    const contact = this.contact?.forces(displacement2);
    const relieved = this.yielding?.solid.plasticUpdate(displacement2, this.applied.temperatureChange);
    this.correction = contact && relieved ? contact.map((force, dof) => force + relieved[dof]) : contact ?? relieved ?? new Float64Array(displacement2.length);
    return { contact, relieved };
  }
  direction(residual, softening) {
    const stop = () => this.options.hooks?.shouldCancel?.() ?? false;
    for (; ; ) {
      const matrix = this.assembly.matrix(this.displacement, { touching: this.iterations === 0, proximal: this.proximal ? PROXIMAL : 0, softening });
      if (!this.factor) {
        this.factor = this.kernel.analyze(matrix, nodesOfFreeDofs(this.system.free));
        const shortage = memoryShortage(this.kernel, this.factor.plan, matrix);
        if (shortage)
          return shortageError(shortage);
      }
      const solution = this.reusable && !this.yielding ? solveWithNearbyFactor(matrix, this.factor, residual) : void 0;
      if (solution)
        return { solution };
      this.reusable = false;
      const info = this.factor.factorize(matrix.values, stop);
      if (!hasVanishingPivot(info)) {
        this.reusable = true;
        const { solution: solution2, relativeResidual } = this.factor.solveRefined(residual);
        return Number.isFinite(relativeResidual) ? { solution: solution2 } : NON_FINITE_ERROR;
      }
      if (this.proximal)
        return { code: "singular-system", message: "The supports and contacts leave something free to move." };
      this.proximal = true;
    }
  }
  /** Minimizes the energy along a direction. Its slope never decreases. */
  lineSearch(direction, slope, curvature) {
    const contactPower = this.contact?.powerAlong(this.displacement, direction);
    const slopeAt = (length2) => {
      let total2 = slope + length2 * curvature - (contactPower?.(length2) ?? 0);
      if (this.yielding) {
        const moved = this.displacement.map((value, dof) => value + length2 * direction[dof]);
        total2 -= dot10(this.yielding.solid.plasticUpdate(moved, this.applied.temperatureChange), direction);
      }
      return total2;
    };
    const start = slopeAt(0);
    if (!(start < 0))
      return 0;
    const accepted = (this.yielding ? 0.1 : 1e-6) * -start;
    let high = 1;
    let slopeHigh = slopeAt(high);
    let low = 0;
    let slopeLow = start;
    const limit = 10 * this.size / largest2(direction);
    while (slopeHigh < -accepted) {
      if (high > limit)
        return void 0;
      [low, slopeLow] = [high, slopeHigh];
      high *= 4;
      slopeHigh = slopeAt(high);
    }
    for (let iteration = 0; iteration < 80 && Math.abs(slopeHigh) > accepted; iteration += 1) {
      const secant = low - slopeLow * (high - low) / (slopeHigh - slopeLow);
      const middle = iteration % 3 === 2 ? (low + high) / 2 : secant;
      const slopeMiddle = slopeAt(middle);
      if (Math.abs(slopeMiddle) <= accepted)
        return middle;
      if (slopeMiddle < 0)
        [low, slopeLow] = [middle, slopeMiddle];
      else
        [high, slopeHigh] = [middle, slopeMiddle];
    }
    return high;
  }
  finish() {
    const { system, model, applied, correction } = this;
    const contact = this.contact?.results(this.displacement);
    const plastic = this.yielding?.solid.plasticState();
    const forces = applied.forces.map((value, dof) => value + correction[dof]);
    const finished = finishStaticSolve(system, { ...applied, forces }, this.displacement, {
      solverMode: "sparse",
      iterations: this.iterations,
      converged: this.warning === void 0,
      matrixRows: system.dofs,
      matrixNonZeros: system.stiffness.values.length,
      visualizationSmoothing: this.options.visualizationSmoothing,
      ...freeMotionWarning(system)
    }, plastic?.strain);
    if (!finished.ok)
      return finished;
    const nonlinear = {
      kinematics: "small_strain_small_sliding",
      loadSteps: this.steps,
      loadFraction: this.loadFraction,
      iterations: this.iterations,
      relativeResidual: this.relativeResidual,
      ...contact ? { contact: { formulation: "mortar-augmented-lagrangian", augmentations: this.augmentations, pairs: contact.pairs } } : {},
      ...plastic ? {
        plasticity: {
          model: "von-mises-isotropic-hardening",
          maxPlasticStrain: largest2(plastic.equivalent),
          yieldedElements: this.elementStrains.at(-1).reduce((count2, strain) => count2 + (strain > 0 ? 1 : 0), 0)
        }
      } : {},
      ...this.warning ? { warning: this.warning } : {}
    };
    return {
      ok: true,
      result: {
        ...finished.result,
        ...contact ? { contactPressure: contact.nodalPressure } : {},
        ...plastic ? { plasticStrain: averageAtNodes(model, plastic.equivalent), elementPlasticStrain: this.elementStrains } : {}
      },
      diagnostics: { ...finished.diagnostics, nonlinear }
    };
  }
};
function dot10(left, right) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1)
    sum += left[index] * right[index];
  return sum;
}
function largest2(values) {
  return values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
}
function largestPerElement(values) {
  return Float64Array.from({ length: values.length / 4 }, (_, element) => largest2(values.subarray(element * 4, element * 4 + 4)));
}
function largestLength(vectors) {
  let most = 0;
  for (let index = 0; index < vectors.length; index += 3)
    most = Math.max(most, Math.hypot(vectors[index], vectors[index + 1], vectors[index + 2]));
  return most;
}
var UNCONSTRAINED = {
  code: "unconstrained",
  message: "A body can move away: contact does not hold it in the direction of the load. Add a support, or friction if the bodies really stick."
};
function failure8(code, message) {
  return { ok: false, error: { code, message } };
}

// packages/solver-cpu/dist/core-api.js
function solveCoreStatic(model, options = {}) {
  const meshError2 = actualMeshError(model);
  if (meshError2)
    return meshError2;
  const solved2 = solveStaticLinearTet(model, {
    ...options,
    method: "sparse",
    solverMode: "sparse"
  });
  return solved2.ok ? validated("Static", solved2.result.coreResult, solved2.diagnostics) : solved2;
}
function solveCoreDynamic(model, options = {}) {
  const meshError2 = actualMeshError(model);
  if (meshError2)
    return meshError2;
  if (model.steps[options.stepIndex ?? 0]?.type !== "dynamicLinear") {
    return failure9("invalid-dynamic-step", "Production dynamic solves require a dynamicLinear step. No preview fallback was used.");
  }
  const solved2 = solveDynamicLinearTetMDOF(model, options);
  return solved2.ok ? validated("Dynamic", solved2.result.coreResult, solved2.diagnostics) : solved2;
}
function solveCoreModal(model, options = {}) {
  const meshError2 = actualMeshError(model);
  if (meshError2)
    return meshError2;
  if (model.steps[options.stepIndex ?? 0]?.type !== "modal") {
    return failure9("invalid-modal-step", "Production modal solves require a modal step.");
  }
  const solved2 = solveModalLinearTet(model, options);
  return solved2.ok ? validated("Modal", solved2.result.coreResult, solved2.diagnostics) : solved2;
}
function solveCoreNonlinear(model, options = {}) {
  return onStaticStep(model, options, "Nonlinear", (normalized, step) => {
    const solved2 = solveStaticNonlinear(normalized, { ...step, ...options.loads ? { loads: options.loads } : {}, loadSteps: options.loadSteps }, options);
    return solved2.ok ? { ...solved2, coreResult: nonlinearCoreResultFromSolve(normalized, solved2.result, solved2.diagnostics) } : solved2;
  });
}
function solveCoreBuckling(model, options) {
  return onStaticStep(model, options, "Buckling", (normalized, step) => {
    const solved2 = solveLinearBuckling(normalized, { ...step, modeCount: options.modeCount }, options);
    return solved2.ok ? { ...solved2, coreResult: bucklingCoreResultFromSolve(normalized, solved2) } : solved2;
  });
}
function solveCoreHarmonic(model, options) {
  return onStaticStep(model, options, "Frequency response", (normalized, step) => {
    const { minimumHz, maximumHz, pointCount, dampingRatio, baseAcceleration } = options;
    const solved2 = solveHarmonicResponse(normalized, { ...step, minimumHz, maximumHz, pointCount, dampingRatio, baseAcceleration }, options);
    return solved2.ok ? { ...solved2, coreResult: harmonicCoreResultFromSolve(normalized, solved2) } : solved2;
  });
}
function onStaticStep(input, options, label, solve) {
  const meshError2 = actualMeshError(input);
  if (meshError2)
    return meshError2;
  const normalized = getNormalizedModel(input);
  if (!normalized.ok)
    return normalized;
  const step = normalized.model.steps[options.stepIndex ?? 0];
  if (step?.type !== "staticLinear")
    return failure9("invalid-step", `${label} solves require a staticLinear step.`);
  const solved2 = solve(normalized.model, { boundaryConditions: step.boundaryConditions, loads: step.loads });
  return solved2.ok ? validated(label, solved2.coreResult, solved2.diagnostics) : solved2;
}
function validated(label, result, diagnostics) {
  if (!result) {
    return { ok: false, error: { code: "missing-core-result", message: `${label} solve completed without a CoreSolveResult.` }, diagnostics };
  }
  const report2 = validateCoreResult(result);
  if (report2.ok)
    return { ok: true, result, diagnostics };
  return { ok: false, error: { code: "result-validation-failed", message: `${label} Core result failed validation.`, report: report2 }, diagnostics };
}
function failure9(code, message) {
  return { ok: false, error: { code, message } };
}
function actualMeshError(model) {
  if (model.meshProvenance?.meshSource === "display_bounds_proxy") {
    return {
      ok: false,
      error: {
        code: "actual-volume-mesh-required",
        message: "OpenFEA Core requires an actual volume mesh for this solve. No estimate fallback was used."
      }
    };
  }
  if (model.meshProvenance?.kind === "local_estimate" || model.meshProvenance?.resultSource === "computed_preview" || model.meshProvenance?.solver === "opencae-core-preview-sdof") {
    return {
      ok: false,
      error: {
        code: "preview-provenance-not-allowed",
        message: "Production OpenFEA Core solves reject preview and local-estimate provenance. No preview fallback was used."
      }
    };
  }
  return void 0;
}

// libs/openfea-solve-pipeline/src/thermalResult.ts
function thermalCoreResult(model, { result, diagnostics }) {
  const { temperature: temperature2, heatFlux, heatFluxMagnitude, units } = result;
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const onSurface = { location: "node", surfaceMeshRef: surfaceMesh.id };
  const temperatures = createCoreResultField({
    ...onSurface,
    id: "temperature",
    type: "temperature",
    units: units.temperature,
    values: surfaceMesh.nodeMap.map((node) => temperature2[node])
  });
  const heatFluxes = createCoreResultField({
    ...onSurface,
    id: "heat-flux",
    type: "heat_flux",
    units: units.heatFlux,
    values: surfaceMesh.nodeMap.map((node) => heatFluxMagnitude[node]),
    vectors: surfaceMesh.nodeMap.map((node) => [heatFlux[node * 3], heatFlux[node * 3 + 1], heatFlux[node * 3 + 2]])
  });
  const { convectionExchange } = diagnostics;
  const provenance = {
    kind: "opencae_core_fea",
    solver: "opencae-core-steady-thermal",
    resultSource: "computed",
    meshSource: model.meshProvenance?.meshSource === "structured_block_core" ? "structured_block_core" : "actual_volume_mesh",
    units: model.coordinateSystem?.solverUnits ?? "m-N-s-Pa"
  };
  const volume = thermalVolume(model, result);
  return {
    analysisType: "steady_state_thermal",
    summary: {
      analysisType: "steady_state_thermal",
      minTemperature: temperatures.min,
      maxTemperature: temperatures.max,
      temperatureUnits: units.temperature,
      maxHeatFlux: heatFluxes.max,
      heatFluxUnits: units.heatFlux,
      appliedHeat: diagnostics.appliedSurfaceHeatW,
      generatedHeat: diagnostics.generatedHeatW,
      reactionHeat: diagnostics.reactionHeatW,
      ...convectionExchange ? { convectedHeat: { gained: convectionExchange.gainedW, lost: convectionExchange.lostW, share: convectionExchange.share } } : {},
      heatRateUnits: units.heatRate,
      energyBalanceRelativeError: diagnostics.energyBalanceRelativeError,
      provenance
    },
    fields: [temperatures, heatFluxes],
    surfaceMesh,
    ...volume ? { volume } : {},
    nodalTemperatures: temperature2,
    diagnostics: [diagnostics],
    provenance
  };
}
function heatFluxIssues({ temperature: temperature2, heatFlux, heatFluxMagnitude }) {
  const issues = [];
  if (heatFlux.length !== temperature2.length * 3 || heatFluxMagnitude.length !== temperature2.length) {
    issues.push({ code: "nodal-heat-flux-length-mismatch", message: "Thermal results must have one heat flux per node of the model.", path: "heatFlux" });
  }
  if (!heatFlux.every(Number.isFinite) || !heatFluxMagnitude.every(Number.isFinite)) {
    issues.push({ code: "non-finite-nodal-heat-flux", message: "The heat flux must be finite at every node of the model.", path: "heatFlux" });
  }
  return issues;
}
function thermalVolume(model, { temperature: temperature2, heatFluxMagnitude, units }) {
  const volume = solverVolumeWithOwners(model);
  if (!volume) return void 0;
  const inside = (values) => Float32Array.from(volume.nodeMap, (node) => values[node]);
  return {
    mesh: volume.volumeMesh,
    states: [{
      fields: [
        { type: "temperature", units: units.temperature, values: inside(temperature2) },
        { type: "heat_flux", units: units.heatFlux, values: inside(heatFluxMagnitude) }
      ]
    }]
  };
}

// libs/openfea-solve-pipeline/src/index.ts
var SOLVER_CPU_VERSION2 = "0.1.5";
var BROWSER_RUNNER_VERSION = "browser-0.1.0";
var DEFAULT_BUCKLING_MODES = 3;
var DEFAULT_DYNAMIC_MS_PER_STEP = 15;
function estimateDynamicRuntime({ steps: steps2, calibratedMsPerStep = DEFAULT_DYNAMIC_MS_PER_STEP }) {
  const safeSteps = Number.isFinite(steps2) && steps2 > 0 ? Math.ceil(steps2) : 0;
  const perStep = Number.isFinite(calibratedMsPerStep) && calibratedMsPerStep > 0 ? calibratedMsPerStep : DEFAULT_DYNAMIC_MS_PER_STEP;
  return { steps: safeSteps, calibratedMsPerStep: perStep, estimatedMs: Math.round(safeSteps * perStep) };
}
function dynamicIntegrationSteps(settings) {
  const startTime = finiteNumber(settings.startTime) ?? 0;
  const endTime = finiteNumber(settings.endTime) ?? 0;
  const timeStep = finiteNumber(settings.timeStep) ?? 0;
  if (timeStep <= 0 || endTime <= startTime) return 0;
  return Math.ceil((endTime - startTime) / timeStep);
}
function solveStudyModelWithCorePipeline(input) {
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const prepared = {
    diagnostics: [...input.preparedDiagnostics ?? []],
    artifacts: input.preparedArtifacts ? { ...input.preparedArtifacts } : void 0
  };
  if (input.solverSettings?.allowPreview) {
    return failure10(400, { code: "preview-disabled", message: "Rough previews cannot be solved here." });
  }
  const model = input.model;
  const validation = validateModelJson(model);
  if (!validation.ok) {
    appendPreparedPhase(prepared, phaseDiagnostic("validation", "failed", "OpenFEA Core model validation failed.", {
      code: "validation-failed",
      errorCount: validation.errors.length
    }));
    return {
      ok: false,
      status: model.meshProvenance?.meshSource === "display_bounds_proxy" ? 400 : 422,
      error: {
        code: "validation-failed",
        message: "The setup did not pass the checks of the solver.",
        report: validation
      },
      diagnostics: prepared.diagnostics,
      artifacts: prepared.artifacts
    };
  }
  appendPreparedPhase(prepared, phaseDiagnostic("validation", "complete", "OpenFEA Core model validated.", {
    code: "core-model-validated"
  }));
  appendPreparedPhase(prepared, phaseDiagnostic("solve", "started", "OpenFEA Core solve started.", {
    code: "core-solve-started"
  }));
  const solverSettings = boundedSolverSettings(input.analysisType, input.solverSettings, model, limits);
  prepared.diagnostics.push(resourceLimitsDiagnostic(input.analysisType, solverSettings));
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  if (limitsDeviation) prepared.diagnostics.push(limitsDeviation);
  if (input.analysisType === "dynamic_structural") {
    const guard = dynamicBudgetGuard(model, solverSettings, limits);
    if (guard) {
      appendPreparedPhase(prepared, phaseDiagnostic("solve", "failed", guard.message, { code: guard.code }));
      return {
        ok: false,
        status: 422,
        error: guard,
        diagnostics: prepared.diagnostics,
        artifacts: prepared.artifacts
      };
    }
  }
  const result = solveAnalysis(input.analysisType, model, { ...solverSettings, hooks: input.hooks, kernel: input.kernel });
  if (!result.ok) {
    appendPreparedPhase(prepared, phaseDiagnostic("solve", "failed", result.error.message, {
      code: result.error.code
    }));
    return {
      ok: false,
      status: solveFailureStatus(result.error),
      error: result.error,
      diagnostics: [...prepared.diagnostics, ...result.diagnostics ? [result.diagnostics] : []],
      artifacts: prepared.artifacts
    };
  }
  appendPreparedPhase(prepared, phaseDiagnostic("solve", "complete", "OpenFEA Core solve completed.", {
    code: "core-solve-complete"
  }));
  const stamped = stampLocalBrowserProvenance(result.result, runnerVersion, prepared.diagnostics, prepared.artifacts ?? {});
  const resultValidation = validateCoreResult(stamped);
  if (!resultValidation.ok) {
    return {
      ok: false,
      status: 500,
      error: {
        code: "result-validation-failed",
        message: coreResultValidationFailureMessage(resultValidation),
        report: resultValidation
      },
      diagnostics: stamped.diagnostics,
      artifacts: stamped.artifacts
    };
  }
  stamped.diagnostics.push(phaseDiagnostic("postprocess", "complete", "OpenFEA Core result postprocessed.", {
    code: "result-postprocessed"
  }));
  if (stamped.artifacts?.meshSummary && typeof stamped.artifacts.meshSummary === "object") {
    const meshSummary = stamped.artifacts.meshSummary;
    meshSummary.phaseDiagnostics = [
      ...meshSummary.phaseDiagnostics ?? [],
      phaseDiagnostic("postprocess", "complete", "OpenFEA Core result postprocessed.", {
        code: "result-postprocessed"
      })
    ];
  }
  return { ok: true, result: stamped };
}
function solveAnalysis(analysisType, model, settings) {
  switch (analysisType) {
    case "static_stress":
      return needsNonlinearSolve(model) ? solveCoreNonlinear(model, { ...settings }) : solveCoreStatic(model, { ...settings, method: "sparse", solverMode: "sparse" });
    case "dynamic_structural":
      return solveCoreDynamic(model, settings);
    case "modal_analysis":
      return solveCoreModal(model, settings);
    case "linear_buckling":
      return solveCoreBuckling(model, { ...settings, modeCount: settings.modeCount ?? DEFAULT_BUCKLING_MODES });
    case "harmonic_response":
      return solveCoreHarmonic(model, {
        ...settings,
        minimumHz: finiteNumber(settings.minimumFrequency) ?? 0,
        maximumHz: finiteNumber(settings.maximumFrequency) ?? Number.NaN,
        pointCount: positiveInteger3(settings.frequencyCount),
        dampingRatio: finiteNumber(settings.dampingRatio) ?? Number.NaN
      });
  }
}
function solveStaticVariantsWithCorePipeline(input) {
  const validation = validateModelJson(input.model);
  if (!validation.ok) {
    return { ok: false, status: 422, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: validation } };
  }
  if (!input.cases.length) {
    return { ok: false, status: 422, error: { code: "missing-load-cases", message: "At least one enabled static load case is required." } };
  }
  const steps2 = input.cases.map((loadCase) => ({ loadCase, step: input.model.steps[loadCase.stepIndex] }));
  if (steps2.some(({ step }) => step?.type !== "staticLinear")) {
    return { ok: false, status: 422, error: { code: "invalid-step", message: "Every static load case must reference a staticLinear step." } };
  }
  const staticSteps = steps2.map(({ loadCase, step }) => ({ loadCase, step }));
  const boundaryConditions = staticSteps[0].step.boundaryConditions;
  if (staticSteps.some(({ step }) => !sameStrings2(step.boundaryConditions, boundaryConditions))) {
    return { ok: false, status: 422, error: { code: "case-support-mismatch", message: "Static load cases must share identical supports." } };
  }
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const settings = boundedSolverSettings("static_stress", input.solverSettings, input.model, limits);
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  const diagnostics = [
    resourceLimitsDiagnostic("static_stress", settings),
    ...limitsDeviation ? [limitsDeviation] : []
  ];
  const loadsByCase = new Map(staticSteps.map(({ loadCase, step }) => [loadCase.id, step.loads]));
  const variants = staticSteps.filter(({ loadCase }) => !loadCase.isPart).map(({ loadCase: { id }, step }) => ({ id, owner: { caseId: id }, loads: step.loads }));
  const caseCount = variants.length;
  for (const { id, factors } of input.combinations ?? []) {
    if (factors.some(({ caseId }) => !loadsByCase.has(caseId))) {
      return { ok: false, status: 422, combinationId: id, error: { code: "unknown-combination-case", message: `Load combination ${id} references an unsolved or disabled case.` } };
    }
    variants.push({ id, owner: { combinationId: id }, loads: factoredLoads(input.model, factors, loadsByCase) });
  }
  if (!variants.length) {
    return { ok: false, status: 422, error: { code: "missing-load-cases", message: "At least one enabled static load case or combination is required." } };
  }
  const solved2 = needsNonlinearSolve(input.model) ? solveNonlinearVariants(input, variants, staticSteps[0].loadCase.stepIndex, settings) : solveLinearVariants(input, variants, boundaryConditions, settings);
  if (!solved2.ok) {
    return { ok: false, status: solveFailureStatus(solved2.error), error: solved2.error, diagnostics: [...diagnostics, ...solved2.diagnostics ? [solved2.diagnostics] : []], ...solved2.owner };
  }
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const results = solved2.results.map((result, index) => ({ id: variants[index].id, result: stampAndValidateStaticVariant(result, runnerVersion, diagnostics) }));
  return { ok: true, cases: results.slice(0, caseCount), combinations: results.slice(caseCount) };
}
function factoredLoads(model, factors, loadsByCase) {
  return model.loads.flatMap(({ name }) => {
    const factor = factors.reduce((sum, { caseId, factor: factor2 }) => loadsByCase.get(caseId).includes(name) ? sum + factor2 : sum, 0);
    return factor === 0 ? [] : [{ name, factor }];
  });
}
function solveLinearVariants({ model, hooks, kernel }, variants, boundaryConditions, settings) {
  const batch = solveStaticLinearTetLoadCases(model, boundaryConditions, variants.map(({ loads }, index) => ({ id: String(index), loadNames: loads })), {
    method: "sparse",
    solverMode: "sparse",
    maxDofs: settings.maxDofs,
    maxIterations: settings.maxIterations,
    tolerance: settings.tolerance,
    visualizationSmoothing: settings.visualizationSmoothing,
    hooks,
    kernel
  });
  return batch.ok ? { ok: true, results: batch.cases.map(({ result }) => result.coreResult) } : { ok: false, error: batch.error, diagnostics: batch.diagnostics, owner: variants[Number(batch.caseId)]?.owner };
}
function solveNonlinearVariants({ model, hooks, kernel }, variants, stepIndex, settings) {
  const results = [];
  for (const { owner, loads } of variants) {
    const outcome = solveCoreNonlinear(model, {
      stepIndex,
      loads,
      loadSteps: positiveInteger3(settings.loadSteps),
      maxDofs: settings.maxDofs,
      visualizationSmoothing: settings.visualizationSmoothing,
      kernel,
      hooks: stageHooks(hooks, results.length / variants.length, (results.length + 1) / variants.length)
    });
    if (!outcome.ok) return { ok: false, error: outcome.error, owner };
    results.push(outcome.result);
  }
  return { ok: true, results };
}
function solveDynamicVariantsWithCorePipeline(input) {
  const validation = validateModelJson(input.model);
  if (!validation.ok) {
    return { ok: false, status: 422, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: validation } };
  }
  if (!input.cases.length) {
    return { ok: false, status: 422, error: { code: "missing-load-cases", message: "At least one enabled dynamic load case is required." } };
  }
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const settings = boundedSolverSettings("dynamic_structural", { ...input.solverSettings, stepIndex: input.cases[0].stepIndex }, input.model, limits);
  const guard = dynamicBudgetGuard(input.model, settings, limits);
  if (guard) return { ok: false, status: 422, error: guard };
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  const diagnostics = [
    resourceLimitsDiagnostic("dynamic_structural", settings),
    ...limitsDeviation ? [limitsDeviation] : []
  ];
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const firstCompleted = [];
  const solved2 = solveDynamicLinearTetLoadCases(
    input.model,
    input.cases,
    {
      ...settings,
      hooks: input.hooks,
      kernel: input.kernel,
      maxDofs: settings.maxDofs,
      maxIterations: settings.maxIterations,
      tolerance: settings.tolerance
    },
    (entry) => {
      const result = stampAndValidateStaticVariant(entry.result.coreResult, runnerVersion, diagnostics);
      if (!firstCompleted.length) firstCompleted.push({ id: entry.id, result });
      input.onCaseComplete?.({ id: entry.id, result });
    },
    false
  );
  if (!solved2.ok) {
    return {
      ok: false,
      status: solveFailureStatus(solved2.error),
      error: solved2.error,
      diagnostics: solved2.diagnostics ? [...diagnostics, solved2.diagnostics] : diagnostics,
      ...solved2.caseId ? { caseId: solved2.caseId } : {}
    };
  }
  return { ok: true, cases: firstCompleted };
}
function solveThermalModelWithCorePipeline(input) {
  const normalized = normalizeModelJson(input.model);
  if (!normalized.ok) {
    return { ok: false, status: 422, error: { code: "validation-failed", message: "The setup did not pass the checks of the solver.", report: normalized.report } };
  }
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const settings = { maxDofs: boundedThermalMaxDofs(limits.maxDofs), maxIterations: limits.maxIterations, tolerance: limits.tolerance };
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  const diagnostics = [
    resourceLimitsDiagnostic("steady_state_thermal", settings),
    ...limitsDeviation ? [limitsDeviation] : []
  ];
  const solved2 = solveSteadyStateThermal(normalized.model, { ...settings, hooks: input.hooks, kernel: input.kernel });
  if (!solved2.ok) {
    return { ok: false, status: solveFailureStatus(solved2.error), error: solved2.error, diagnostics: [...diagnostics, ...solved2.diagnostics ? [solved2.diagnostics] : []] };
  }
  const result = stampLocalBrowserProvenance(thermalCoreResult(input.model, solved2), input.runnerVersion ?? BROWSER_RUNNER_VERSION, diagnostics);
  const checked = validateCoreResult(result);
  const errors = [...checked.errors, ...heatFluxIssues(solved2.result)];
  if (errors.length) {
    const report2 = { ...checked, ok: false, errors };
    return { ok: false, status: 500, error: { code: "result-validation-failed", message: coreResultValidationFailureMessage(report2), report: report2 }, diagnostics: result.diagnostics };
  }
  return { ok: true, result };
}
function stampAndValidateStaticVariant(result, runnerVersion, diagnostics) {
  const stamped = stampLocalBrowserProvenance(result, runnerVersion, diagnostics);
  const validation = validateCoreResult(stamped);
  if (!validation.ok) throw new Error(coreResultValidationFailureMessage(validation));
  return stamped;
}
function sameStrings2(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
var NON_FINITE_CODES = /* @__PURE__ */ new Set(["non-finite-field-value", "non-finite-field-vector", "non-finite-field-tensor", "non-finite-volume-field", "non-finite-nodal-temperature", "non-finite-nodal-heat-flux", "non-finite-summary"]);
function coreResultValidationFailureMessage(report2) {
  if (report2.errors.some((error) => error.code === "surface-field-length-mismatch")) return "Solver surface field length does not match surface mesh node count.";
  return report2.errors.some((error) => NON_FINITE_CODES.has(error.code)) ? "The solver did not find a value for every point of the part, so there is no result to show. Check the values in the setup, then run the study again." : "The results do not fit the surface of the mesh, so they are not shown.";
}
var STUDY_FAILURES = /* @__PURE__ */ new Set(["actual-volume-mesh-required", "insufficient-modal-constraints", "max-dofs-exceeded", "factor-exceeds-memory"]);
function solveFailureStatus({ code }) {
  return STUDY_FAILURES.has(code) ? 422 : 500;
}
function failure10(status, error) {
  return { ok: false, status, error };
}
function appendPreparedPhase(prepared, diagnostic) {
  prepared.diagnostics.push(diagnostic);
  const meshSummary = prepared.artifacts?.meshSummary;
  if (meshSummary && typeof meshSummary === "object") {
    const summary = meshSummary;
    summary.phaseDiagnostics = [...summary.phaseDiagnostics ?? [], diagnostic];
  }
}
function phaseDiagnostic(phase, status, message, extra = {}) {
  return {
    id: "core-local-phase",
    phase,
    status,
    message,
    ...extra
  };
}
function boundedSolverSettings(analysisType, input, model, limits) {
  const selectedStep = model.steps?.[positiveInteger3(input?.stepIndex) ?? 0];
  const dynamicStep = selectedStep?.type === "dynamicLinear" ? selectedStep : void 0;
  const solver = analysisType === "static_stress" && !needsNonlinearSolve(model) ? "multigrid" : "factorization";
  const settings = {
    ...input,
    maxDofs: Math.min(boundedStructuralMaxDofs(input?.maxDofs, solver), limits.maxDofs),
    maxIterations: Math.min(positiveInteger3(input?.maxIterations) ?? limits.maxIterations, limits.maxIterations),
    tolerance: Math.max(finiteNumber(input?.tolerance) ?? limits.tolerance, limits.tolerance)
  };
  if (analysisType === "dynamic_structural") {
    const requestedMaxFrames = positiveInteger3(input?.maxFrames);
    const dofAwareMaxFrames = Math.min(
      limits.maxFrames,
      transientFrameBudget(meshCounts(model), limits.transientFieldBytes)
    );
    settings.maxFrames = Math.min(requestedMaxFrames ?? dofAwareMaxFrames, dofAwareMaxFrames);
    if (requestedMaxFrames !== void 0 && settings.maxFrames < requestedMaxFrames) {
      settings.truncation = {
        ...settings.truncation ?? {},
        maxFrames: { requested: requestedMaxFrames, applied: settings.maxFrames }
      };
    }
    const requestedEndTime = finiteNumber(input?.endTime) ?? finiteNumber(dynamicStep?.endTime);
    settings.endTime = Math.min(
      requestedEndTime ?? limits.endTimeSeconds,
      limits.endTimeSeconds
    );
    const requestedTimeStep = finiteNumber(input?.timeStep) ?? finiteNumber(dynamicStep?.timeStep);
    settings.timeStep = Math.max(
      requestedTimeStep ?? limits.minTimeStepSeconds,
      limits.minTimeStepSeconds
    );
    if (requestedTimeStep !== void 0 && settings.timeStep > requestedTimeStep) {
      settings.truncation = {
        ...settings.truncation ?? {},
        timeStep: { requested: requestedTimeStep, applied: settings.timeStep }
      };
    }
    const requestedOutputInterval = finiteNumber(input?.outputInterval) ?? finiteNumber(dynamicStep?.outputInterval);
    const startTime = finiteNumber(input?.startTime) ?? finiteNumber(dynamicStep?.startTime) ?? 0;
    settings.startTime = startTime;
    const fitting = shortestOutputInterval(settings.maxFrames, { startTime, endTime: settings.endTime, timeStep: settings.timeStep });
    settings.outputInterval = Math.max(
      requestedOutputInterval ?? settings.timeStep,
      limits.minOutputIntervalSeconds,
      settings.timeStep,
      fitting
    );
    if (requestedOutputInterval !== void 0 && settings.outputInterval > requestedOutputInterval) {
      settings.truncation = {
        ...settings.truncation ?? {},
        outputInterval: { requested: requestedOutputInterval, applied: settings.outputInterval }
      };
    }
    const requestedTolerance = finiteNumber(input?.tolerance);
    const appliedTolerance = settings.tolerance ?? limits.tolerance;
    if (requestedTolerance !== void 0 && appliedTolerance > requestedTolerance) {
      settings.truncation = {
        ...settings.truncation ?? {},
        tolerance: { requested: requestedTolerance, applied: appliedTolerance }
      };
    }
  }
  if (analysisType === "modal_analysis" || analysisType === "linear_buckling") {
    const modalStep = selectedStep?.type === "modal" ? selectedStep : void 0;
    const fallback = analysisType === "modal_analysis" ? positiveInteger3(modalStep?.modeCount) ?? 6 : DEFAULT_BUCKLING_MODES;
    settings.modeCount = Math.min(positiveInteger3(input?.modeCount) ?? fallback, MAX_MODE_COUNT);
  }
  return settings;
}
function meshCounts(model) {
  const nodes = Math.max(Math.floor((model.nodes?.coordinates?.length ?? 0) / 3), 1);
  const elements = Math.max(
    (model.elementBlocks ?? []).reduce((count2, block) => {
      const nodesPerElement3 = block.type === "Tet10" ? 10 : 4;
      return count2 + Math.floor((block.connectivity?.length ?? 0) / nodesPerElement3);
    }, 0),
    1
  );
  return { nodes, elements };
}
function resourceLimitsDiagnostic(analysisType, settings) {
  return {
    id: "core-local-resource-limits",
    maxDofs: settings.maxDofs,
    maxIterations: settings.maxIterations,
    tolerance: settings.tolerance,
    ...analysisType === "dynamic_structural" ? {
      maxFrames: settings.maxFrames,
      endTime: settings.endTime,
      timeStep: settings.timeStep,
      outputInterval: settings.outputInterval,
      ...settings.truncation ? { truncation: settings.truncation } : {}
    } : settings.modeCount !== void 0 ? { modeCount: settings.modeCount } : {}
  };
}
function browserLimitsDeviationDiagnostic(limits) {
  const deviations = {};
  for (const key of Object.keys(CLOUD_SOLVER_LIMITS)) {
    if (limits[key] !== CLOUD_SOLVER_LIMITS[key]) {
      deviations[key] = { applied: limits[key], reference: CLOUD_SOLVER_LIMITS[key] };
    }
  }
  if (!Object.keys(deviations).length) return void 0;
  return {
    id: "browser-solve-limits",
    message: "The local browser solve is using its guarded resource limits.",
    deviations
  };
}
function dynamicBudgetGuard(model, settings, limits) {
  const limitError = structuralDofLimitError(model.nodes?.coordinates?.length ?? 0, positiveInteger3(settings.maxDofs) ?? limits.maxDofs);
  if (limitError) return limitError;
  const steps2 = dynamicIntegrationSteps(settings);
  if (steps2 > limits.maxTimeSteps) {
    const estimate = estimateDynamicRuntime({ steps: steps2 });
    return {
      code: "dynamic-step-budget-exceeded",
      message: `This run needs ${steps2} time steps, more than the ${limits.maxTimeSteps} that can be solved here (about ${Math.round(estimate.estimatedMs / 1e3)} s at ${estimate.calibratedMsPerStep} ms for each). Use a longer time step or an earlier end time.`
    };
  }
  return void 0;
}
function stampLocalBrowserProvenance(result, runnerVersion, diagnostics = [], artifacts = {}) {
  const provenance = {
    ...result.provenance,
    coreVersion: OPENFEA_CORE_VERSION,
    solverCpuVersion: SOLVER_CPU_VERSION2,
    runnerVersion
  };
  const stampedArtifacts = {
    ...result.artifacts ?? {},
    ...artifacts
  };
  const stampedDiagnostics = [...diagnostics, ...result.diagnostics.map((diagnostic) => {
    if (!diagnostic || typeof diagnostic !== "object" || !("id" in diagnostic)) return diagnostic;
    if (diagnostic.id !== "core-solve-diagnostics") return diagnostic;
    return {
      ...diagnostic,
      coreVersion: OPENFEA_CORE_VERSION,
      solverCpuVersion: SOLVER_CPU_VERSION2,
      runnerVersion
    };
  })];
  return {
    ...result,
    summary: { ...result.summary, provenance },
    provenance,
    artifacts: stampedArtifacts,
    diagnostics: stampedDiagnostics
  };
}
function positiveInteger3(value) {
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : void 0;
  }
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : void 0;
}
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}

// libs/openfea-schema/src/limits.ts
var MAX_EMBEDDED_MODEL_BYTES = 32 * 1024 * 1024;
var MAX_VISUAL_MESH_BYTES = 8 * 1024 * 1024;
var MAX_MODE_COUNT2 = 30;
var SIGNIFICANT_RELATIVE_RESIDUAL = 1e-6;

// libs/openfea-units/src/unitKinds.ts
var MM_PER_INCH = 25.4;
var KILOGRAMS_PER_POUND = 0.45359237;
var KPA_PER_PSI = 6.894757293168361;
var NEWTONS_PER_LBF = 4.4482216152605;
var JOULES_PER_BTU = 1055.05585262;
var METRES_PER_FOOT = 0.3048;
var SECONDS_PER_HOUR = 3600;
var KELVINS_PER_FAHRENHEIT_DEGREE = 5 / 9;
var WATTS_PER_BTU_PER_HOUR = JOULES_PER_BTU / SECONDS_PER_HOUR;
var same = (symbol) => ({ symbol, storedPerUnit: 1 });
var UNIT_KINDS = {
  length: { label: "Length", stored: "mm", SI: same("mm"), US: { symbol: "in", storedPerUnit: MM_PER_INCH } },
  velocity: { label: "Velocity", stored: "mm/s", SI: same("mm/s"), US: { symbol: "in/s", storedPerUnit: MM_PER_INCH } },
  acceleration: { label: "Acceleration", stored: "mm/s^2", SI: same("mm/s²"), US: { symbol: "in/s²", storedPerUnit: MM_PER_INCH } },
  force: { label: "Force", stored: "N", SI: same("N"), US: { symbol: "lbf", storedPerUnit: NEWTONS_PER_LBF } },
  pressure: { label: "Pressure", stored: "kPa", SI: same("kPa"), US: { symbol: "psi", storedPerUnit: KPA_PER_PSI } },
  /** Result stresses, as the solver reports them. */
  stress: { label: "Stress", stored: "MPa", SI: same("MPa"), US: { symbol: "ksi", storedPerUnit: KPA_PER_PSI } },
  /** Material moduli and strengths, stored in Pa. */
  strength: { label: "Strength", stored: "Pa", SI: { symbol: "MPa", storedPerUnit: 1e6 }, US: { symbol: "ksi", storedPerUnit: KPA_PER_PSI * 1e6 } },
  mass: { label: "Mass", stored: "kg", SI: same("kg"), US: { symbol: "lb", storedPerUnit: KILOGRAMS_PER_POUND } },
  density: { label: "Density", stored: "kg/m^3", SI: same("kg/m³"), US: { symbol: "lb/in³", storedPerUnit: KILOGRAMS_PER_POUND / 0.0254 ** 3 } },
  force_density: { label: "Force per volume", stored: "N/m^3", SI: same("N/m³"), US: { symbol: "lbf/in³", storedPerUnit: NEWTONS_PER_LBF / 0.0254 ** 3 } },
  foundation_modulus: { label: "Foundation modulus", stored: "N/m^3", SI: { symbol: "N/mm³", storedPerUnit: 1e9 }, US: { symbol: "lbf/in³", storedPerUnit: NEWTONS_PER_LBF / 0.0254 ** 3 } },
  temperature: { label: "Temperature", stored: "°C", SI: same("°C"), US: { symbol: "°F", storedPerUnit: KELVINS_PER_FAHRENHEIT_DEGREE, offset: 32 } },
  temperature_difference: { label: "Temperature difference", stored: "K", SI: same("°C"), US: { symbol: "°F", storedPerUnit: KELVINS_PER_FAHRENHEIT_DEGREE } },
  heat_rate: { label: "Heat rate", stored: "W", SI: same("W"), US: { symbol: "BTU/h", storedPerUnit: WATTS_PER_BTU_PER_HOUR } },
  heat_flux: { label: "Heat flux", stored: "W/m^2", SI: same("W/m²"), US: { symbol: "BTU/(h·ft²)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 2 } },
  heat_generation: { label: "Heat generation", stored: "W/m^3", SI: same("W/m³"), US: { symbol: "BTU/(h·ft³)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 3 } },
  heat_transfer_coefficient: { label: "Heat transfer coefficient", stored: "W/(m^2·K)", SI: same("W/(m²·K)"), US: { symbol: "BTU/(h·ft²·°F)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 2 / KELVINS_PER_FAHRENHEIT_DEGREE } },
  thermal_conductivity: { label: "Thermal conductivity", stored: "W/(m·K)", SI: same("W/(m·K)"), US: { symbol: "BTU/(h·ft·°F)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT / KELVINS_PER_FAHRENHEIT_DEGREE } },
  thermal_expansion: { label: "Thermal expansion", stored: "1/K", SI: { symbol: "µm/(m·°C)", storedPerUnit: 1e-6 }, US: { symbol: "µin/(in·°F)", storedPerUnit: 1e-6 / KELVINS_PER_FAHRENHEIT_DEGREE } },
  frequency: { label: "Frequency", stored: "Hz", SI: same("Hz"), US: same("Hz") },
  time: { label: "Time", stored: "s", SI: same("s"), US: same("s") },
  /** Stored as length per length. */
  strain: { label: "Strain", stored: "", SI: { symbol: "%", storedPerUnit: 0.01 }, US: { symbol: "%", storedPerUnit: 0.01 } },
  /** A true ratio, such as a safety factor or a mode shape scaled to 1. */
  ratio: { label: "Ratio", stored: "", SI: same(""), US: same("") }
};
function displayUnit(kind, unitSystem) {
  return UNIT_KINDS[kind][unitSystem];
}
function toDisplayUnit(stored, kind, unitSystem) {
  const unit4 = displayUnit(kind, unitSystem);
  return stored / unit4.storedPerUnit + (unit4.offset ?? 0);
}

// libs/openfea-units/src/parseQuantity.ts
var NONE = [0, 0, 0, 0];
var METRES_PER_INCH = 0.0254;
var METRES_PER_FOOT2 = 0.3048;
var PASCALS_PER_PSI = NEWTONS_PER_LBF / METRES_PER_INCH ** 2;
var STANDARD_GRAVITY = 9.80665;
var KELVINS_PER_FAHRENHEIT_DEGREE2 = 5 / 9;
var UNITS = [
  {
    dimension: [0, 1, 0, 0],
    units: [
      [1, "m"],
      [1e-3, "mm"],
      [0.01, "cm"],
      [1e-6, "µm", "um", "micron", "microns"],
      [METRES_PER_INCH, "in", "inch", "inches", '"'],
      [METRES_PER_FOOT2, "ft", "foot", "feet", "'"],
      [METRES_PER_INCH / 1e3, "mil", "mils", "thou"],
      [METRES_PER_INCH / 1e6, "µin", "uin"]
    ]
  },
  {
    dimension: [1, 0, 0, 0],
    units: [
      [1, "kg"],
      [1e-3, "g"],
      [1e3, "t", "tonne", "tonnes"],
      [KILOGRAMS_PER_POUND, "lb", "lbs", "lbm", "pound", "pounds"],
      [KILOGRAMS_PER_POUND / 16, "oz"],
      [NEWTONS_PER_LBF / METRES_PER_FOOT2, "slug", "slugs"]
    ]
  },
  { dimension: [0, 0, 1, 0], units: [[1, "s", "sec"], [1e-3, "ms"], [1e-6, "µs", "us"], [60, "min"], [3600, "h", "hr"]] },
  { dimension: [0, 0, -1, 0], units: [[1, "Hz"], [1e3, "kHz"], [1e6, "MHz"], [1 / 60, "rpm"]] },
  { dimension: [0, 0, 0, 1], units: [[1, "K"], [1, "°C", "C"], [KELVINS_PER_FAHRENHEIT_DEGREE2, "°F", "F"]] },
  {
    dimension: [1, 1, -2, 0],
    units: [[1, "N"], [1e3, "kN"], [1e6, "MN"], [NEWTONS_PER_LBF, "lbf"], [NEWTONS_PER_LBF * 1e3, "kip", "kips"], [STANDARD_GRAVITY, "kgf"]]
  },
  {
    dimension: [1, -1, -2, 0],
    units: [
      [1, "Pa"],
      [1e3, "kPa"],
      [1e6, "MPa"],
      [1e9, "GPa"],
      [1e5, "bar"],
      [100, "mbar"],
      [101325, "atm"],
      [PASCALS_PER_PSI, "psi"],
      [PASCALS_PER_PSI * 1e3, "ksi"],
      [PASCALS_PER_PSI * 1e6, "Msi"],
      [NEWTONS_PER_LBF / METRES_PER_FOOT2 ** 2, "psf"]
    ]
  },
  { dimension: [1, 2, -2, 0], units: [[1, "J"], [1e3, "kJ"], [JOULES_PER_BTU, "BTU"]] },
  { dimension: [1, 2, -3, 0], units: [[1, "W"], [1e-3, "mW"], [1e3, "kW"], [1e6, "MW"]] },
  { dimension: NONE, units: [[0.01, "%"], [1e-6, "ppm", "µε"]] }
];
var UNIT_ENTRIES = UNITS.flatMap(({ dimension, units }) => units.flatMap(([si, ...names]) => names.map((name) => ({ name, canonical: names[0], unit: { si, dimension } }))));
var BY_NAME = new Map(UNIT_ENTRIES.map((entry) => [entry.name, entry]));
var BY_CASE_FOLDED_NAME = new Map(UNIT_ENTRIES.map((entry) => [foldCase(entry.name), entry]));
var BY_LOWER_CASE_NAME = new Map(UNIT_ENTRIES.map((entry) => [entry.name.toLowerCase(), entry]));
function foldCase(name) {
  return name.replace(/[^mM]/g, (letter) => letter.toLowerCase());
}

// libs/openfea-units/src/index.ts
var STANDARD_GRAVITY2 = 9.80665;
var PASCALS_PER_PSI2 = 6894.757293168;
var PASCALS_PER_PRESSURE_UNIT = /* @__PURE__ */ new Map([
  ["pa", 1],
  ["kpa", 1e3],
  ["mpa", 1e6],
  ["psi", PASCALS_PER_PSI2]
]);
var PASCALS_PER_SOLVER_STRESS_UNIT = {
  "m-N-s-Pa": 1,
  "mm-N-s-MPa": 1e6
};
function pascalsPerPressureUnit(units) {
  if (typeof units !== "string") return 1;
  return PASCALS_PER_PRESSURE_UNIT.get(units.toLowerCase()) ?? 1;
}
function pressureToPascals(value, units) {
  return value * pascalsPerPressureUnit(units);
}
function pressureToSolverStress(value, units, solverUnits) {
  return value * (pascalsPerPressureUnit(units) / PASCALS_PER_SOLVER_STRESS_UNIT[solverUnits]);
}
var NEWTONS_PER_POUND_FORCE = NEWTONS_PER_LBF;
var NEWTONS_PER_CUBIC_METRE_PER_FOUNDATION_UNIT = {
  "N/m^3": 1,
  "N/mm^3": 1e9,
  "lbf/in^3": NEWTONS_PER_POUND_FORCE / 0.0254 ** 3
};
var NEWTONS_PER_CUBIC_METRE_PER_SOLVER_FOUNDATION_UNIT = {
  "m-N-s-Pa": 1,
  "mm-N-s-MPa": 1e9
};
function foundationModulusToSolverUnits(valueNPerM3, solverUnits) {
  return valueNPerM3 / NEWTONS_PER_CUBIC_METRE_PER_SOLVER_FOUNDATION_UNIT[solverUnits];
}

// libs/openfea-study-core/src/boundaryDefinition.ts
function boundaryEntryName(entry) {
  const label = entry.parameters?.label;
  return typeof label === "string" && label.trim() ? label.trim() : entry.id;
}
function describeQuantity(value, kind, context) {
  const unit4 = displayUnit(kind, context.unitSystem).symbol;
  if (typeof value !== "number" || !Number.isFinite(value)) return `-- ${unit4}`.trim();
  return `${context.formatNumber(toDisplayUnit(value, kind, context.unitSystem))} ${unit4}`.trim();
}
function defaultQuantities(quantities, storedUnits) {
  return {
    ...Object.fromEntries(quantities.flatMap(({ key, defaultValue }) => defaultValue === void 0 ? [] : [[key, defaultValue]])),
    ...storedUnits ? { units: storedUnits } : {}
  };
}

// libs/openfea-schema/src/supports.ts
var SUPPORT_COMPONENTS = ["x", "y", "z"];
var ELASTIC_SUPPORT_STIFFNESS_UNITS = "N/m^3";
function elasticSupportStiffness(constraint) {
  if (constraint.type !== "elastic_support") return { normal: 0, tangential: 0 };
  const read = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  return { normal: read(constraint.parameters.normalStiffness), tangential: read(constraint.parameters.tangentialStiffness) };
}
function fixedSupportComponents(constraint) {
  if (constraint.type !== "fixed") return [];
  const components = constraint.parameters.components;
  if (!Array.isArray(components) || components.length === 0) return [...SUPPORT_COMPONENTS];
  return SUPPORT_COMPONENTS.filter((component) => components.includes(component));
}

// libs/openfea-study-core/src/constraintTypes.ts
var FOUNDATION_EXAMPLE = { SI: "0.05 N/mm³", US: "200 lbf/in³" };
var displacement = [{ key: "value", label: "Displacement", kind: "length", defaultValue: 0, example: { SI: "0.5 mm", US: "0.02 in" }, signed: true }];
var temperature = [{ key: "value", label: "Temperature", kind: "temperature", example: { SI: "80 °C", US: "180 °F" }, signed: true }];
var convection = [
  { key: "coefficient", label: "Heat transfer coefficient", kind: "heat_transfer_coefficient", example: { SI: "10 W/(m²·K)", US: "2 BTU/(h·ft²·°F)" } },
  { key: "ambientTemperature", label: "Fluid temperature", kind: "temperature", defaultValue: 20, example: { SI: "20 °C", US: "68 °F" }, signed: true }
];
var foundation = [
  { key: "normalStiffness", label: "Normal stiffness", kind: "foundation_modulus", example: FOUNDATION_EXAMPLE },
  { key: "tangentialStiffness", label: "Tangential stiffness", kind: "foundation_modulus", example: FOUNDATION_EXAMPLE }
];
var stiffnessProblem = { id: "stiffness", message: (name) => `Elastic support ${name} needs a positive normal or tangential stiffness.` };
var CONSTRAINT_DEFINITIONS = {
  fixed: {
    label: "Fixed",
    noun: "fixed support",
    help: "Holds the face still in the chosen directions, all three by default.",
    physics: "structural",
    selection: "face",
    labelPrefix: "FS",
    quantities: [],
    controls: ["held_components"],
    multiFace: "each",
    problems: { components: { id: "components", message: (name) => `Support ${name} must hold at least one of x, y and z.` } },
    defaultParameters: () => ({}),
    describe: (entry) => {
      const components = fixedSupportComponents(entry);
      if (components.length === SUPPORT_COMPONENTS.length) return "Fixed support (X, Y, Z)";
      const free = SUPPORT_COMPONENTS.filter((component) => !components.includes(component));
      return `Fixed support (${componentList(components)}; ${componentList(free)} free)`;
    }
  },
  prescribed_displacement: {
    label: "Displacement",
    noun: "prescribed displacement",
    help: "Moves the face a set distance along one axis. Zero holds it still along that axis.",
    physics: "structural",
    selection: "face",
    labelPrefix: "PD",
    storedUnits: "mm",
    quantities: displacement,
    controls: ["displacement_component"],
    multiFace: "each",
    problems: {
      value: { id: "value", message: (name) => `Support ${name} needs a distance.` },
      component: { id: "component", message: (name) => `Support ${name} needs an axis: x, y or z.` }
    },
    defaultParameters: () => ({ ...defaultQuantities(displacement, "mm"), component: "z" }),
    describe: (entry, context) => `Displacement (${describeQuantity(entry.parameters.value, "length", context)} ${String(entry.parameters.component ?? "z")})`
  },
  symmetry: {
    label: "Symmetry",
    noun: "symmetry support",
    help: "Holds a flat face only at right angles to itself, as on a symmetry plane or a roller.",
    physics: "structural",
    selection: "face",
    labelPrefix: "SYM",
    quantities: [],
    controls: [],
    multiFace: "each",
    problems: {},
    defaultParameters: () => ({}),
    describe: (_entry, context) => context.heldAxis ? `Symmetry (holds ${context.heldAxis.toUpperCase()}, at right angles to the face)` : "Symmetry (holds at right angles to the face)"
  },
  elastic_support: {
    label: "Elastic",
    noun: "elastic support",
    help: "Rests the face on springs, like a rubber pad or soil.",
    caution: "Every point of the face sits on its own springs, one square to the face and one along it (a Winkler foundation). They pull as well as push, so the part cannot lift off.",
    physics: "structural",
    selection: "face",
    labelPrefix: "ES",
    storedUnits: ELASTIC_SUPPORT_STIFFNESS_UNITS,
    quantities: foundation,
    controls: [],
    multiFace: "each",
    problems: { normalStiffness: stiffnessProblem, tangentialStiffness: stiffnessProblem },
    defaultParameters: () => defaultQuantities(foundation, ELASTIC_SUPPORT_STIFFNESS_UNITS),
    describe: (entry, context) => `Elastic support (normal ${describeQuantity(entry.parameters.normalStiffness, "foundation_modulus", context)}, tangential ${describeQuantity(entry.parameters.tangentialStiffness, "foundation_modulus", context)})`
  },
  prescribed_temperature: {
    label: "Temperature",
    noun: "fixed temperature",
    help: "Keeps the face at a set temperature.",
    physics: "thermal",
    selection: "face",
    labelPrefix: "T",
    storedUnits: "°C",
    quantities: temperature,
    controls: [],
    multiFace: "each",
    problems: { value: { id: "value", message: (name) => `Fixed temperature ${name} needs a value above absolute zero.` } },
    defaultParameters: () => defaultQuantities(temperature, "°C"),
    describe: (entry, context) => `Fixed temperature (${describeQuantity(entry.parameters.value, "temperature", context)})`
  },
  convection: {
    label: "Convection",
    noun: "convection",
    help: "Lets the face exchange heat with a fluid, such as air or cooling water.",
    caution: "One coefficient holds for the whole face at every temperature. Typical values: still air 5–25, moving air 25–250, water 500–10,000 W/(m²·K).",
    physics: "thermal",
    selection: "face",
    labelPrefix: "CV",
    storedUnits: "W/(m²·K)",
    quantities: convection,
    controls: [],
    multiFace: "each",
    problems: {
      coefficient: { id: "coefficient", message: (name) => `Convection ${name} needs a positive heat transfer coefficient.` },
      ambientTemperature: { id: "ambient-temperature", message: (name) => `Convection ${name} needs a fluid temperature above absolute zero.` }
    },
    defaultParameters: () => defaultQuantities(convection, "W/(m²·K)"),
    describe: (entry, context) => `Convection (${describeQuantity(entry.parameters.coefficient, "heat_transfer_coefficient", context)}, fluid at ${describeQuantity(entry.parameters.ambientTemperature, "temperature", context)})`
  },
  unsupported: {
    label: "Not supported",
    noun: "unsupported entry",
    help: "Made by a newer version of OpenFEA. It is kept and saved, but this version cannot apply it.",
    physics: null,
    selection: "face",
    labelPrefix: "NS",
    quantities: [],
    controls: [],
    multiFace: false,
    problems: {},
    defaultParameters: () => ({}),
    describe: (entry) => `Not supported by this version${entry.unsupportedType ? ` (${entry.unsupportedType})` : ""}`
  }
};
function componentList(components) {
  return components.map((component) => component.toUpperCase()).join(", ");
}

// libs/openfea-study-core/src/loadTypes.ts
var MAGNITUDE = { id: "value", message: (name) => `Load ${name} needs a size above zero.` };
var SIGNED_MAGNITUDE = { id: "value", message: (name) => `Load ${name} needs a size other than zero.` };
var DIRECTION = { id: "direction", message: (name) => `Load ${name} needs a direction.` };
var bodyTemperature = [
  { key: "value", label: "Temperature", kind: "temperature", example: { SI: "80 °C", US: "180 °F" }, signed: true },
  { key: "referenceTemperature", label: "Stress-free temperature", kind: "temperature", defaultValue: 20, example: { SI: "20 °C", US: "68 °F" }, signed: true }
];
var FORCE_EXAMPLE = { SI: "1.5 kN", US: "300 lbf" };
var PRESSURE_EXAMPLE = { SI: "2 MPa", US: "300 psi" };
function loadDefinition(physics, shape) {
  const { quantity, storedUnits, selection = "face", controls = [], problems = {}, ...text } = shape;
  const structural = physics === "structural";
  const quantities = [{ key: "value", ...quantity }];
  return {
    ...text,
    noun: text.label.toLowerCase(),
    physics,
    selection,
    labelPrefix: "L",
    storedUnits,
    quantities,
    controls: structural ? ["direction", ...controls] : controls,
    problems: { value: structural ? MAGNITUDE : SIGNED_MAGNITUDE, ...structural ? { direction: DIRECTION } : {}, ...problems },
    defaultParameters: () => ({ ...defaultQuantities(quantities, storedUnits), ...structural ? { direction: [0, 0, -1] } : {} }),
    describe: (entry, context) => `${text.label} ${describeQuantity(entry.parameters.value, quantity.kind, context)}`
  };
}
var LOAD_DEFINITIONS = {
  force: loadDefinition("structural", {
    label: "Force",
    help: "A total force, spread evenly over the face. Where its arrow stands does not matter.",
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    multiFace: "shared",
    multiFaceNote: {
      row: "total force shared by area",
      form: (faceCount) => `The total force is shared across all ${faceCount} faces in proportion to their area, not applied in full to each face.`
    }
  }),
  pressure: loadDefinition("structural", {
    label: "Pressure",
    help: "Force per area on the face, at right angles to it everywhere.",
    alongFaceNormal: true,
    storedUnits: "kPa",
    quantity: { label: "Pressure", kind: "pressure", example: PRESSURE_EXAMPLE },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full pressure acts on each of the ${faceCount} faces.` }
  }),
  gravity: loadDefinition("structural", {
    label: "Payload mass",
    help: "The weight of a carried object, placed on the part.",
    storedUnits: "kg",
    quantity: { label: "Payload mass", kind: "mass", example: { SI: "5 kg", US: "10 lb" } },
    controls: ["payload_object"],
    multiFace: false
  }),
  surface_traction: loadDefinition("structural", {
    label: "Surface traction",
    help: "Force per area dragged along or pulled off the face.",
    storedUnits: "kPa",
    quantity: { label: "Traction", kind: "pressure", example: PRESSURE_EXAMPLE },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full traction acts on each of the ${faceCount} faces.` }
  }),
  volume_force: loadDefinition("structural", {
    label: "Body force",
    help: "Force per volume through the whole body, such as its own weight or acceleration.",
    storedUnits: "N/m^3",
    quantity: { label: "Force per volume", kind: "force_density", example: { SI: "77 kN/m³", US: "0.28 lbf/in³" } },
    selection: "body",
    multiFace: false
  }),
  remote_force: loadDefinition("structural", {
    label: "Remote force",
    help: "A force acting at a point away from the face, applied as a force and a moment.",
    caution: "The force and its moment are spread over the face, which can still bend. Nothing rigid connects the point of the force to the face.",
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    controls: ["remote_point"],
    problems: { remotePoint: { id: "remote-point", message: (name) => `Remote force ${name} needs the point it acts at.` } },
    multiFace: "shared",
    multiFaceNote: {
      row: "force and moment shared over the combined area",
      form: (faceCount) => `The remote force and its moment are distributed over the combined area of all ${faceCount} faces.`
    }
  }),
  bearing_load: loadDefinition("structural", {
    label: "Bearing load",
    help: "A pin pressing on one side of a round hole, or a hub on a round pin.",
    caution: "The pressure is highest where the force points and fades to zero a quarter turn away. That shape is assumed: the pin's own stiffness, its clearance and friction are left out.",
    acrossCylinder: true,
    storedUnits: "N",
    quantity: { label: "Force", kind: "force", example: FORCE_EXAMPLE },
    restriction: { id: "push-only", message: (name) => `Load ${name} is a bearing load, which can only push. It applies to static stress, load over time and buckling studies only.` },
    multiFace: "shared",
    multiFaceNote: {
      row: "one hole or pin, total force shared",
      form: (faceCount) => `The ${faceCount} faces must belong to one hole or one pin. Together they take the total force.`
    }
  }),
  bolt_preload: loadDefinition("structural", {
    label: "Bolt preload",
    help: "Equal and opposite clamping force between two faces.",
    caution: "An approximation: it only pulls the two faces together. The joint cannot open or slip, and the bolt has no stiffness.",
    storedUnits: "N",
    quantity: { label: "Preload", kind: "force", example: FORCE_EXAMPLE },
    controls: ["opposing_face"],
    problems: { secondarySelectionRef: { id: "secondary-selection", message: (name) => `Bolt preload ${name} needs another face to pull against.` } },
    restriction: { id: "static-only", message: (name) => `Load ${name} is a bolt preload, which applies to static stress and buckling studies only.` },
    multiFace: false
  }),
  temperature: {
    label: "Temperature",
    noun: "temperature",
    help: "Heats or cools the body, which makes it expand or shrink.",
    caution: "The temperature makes the part expand or shrink, but movement does not change the temperature. The material is the same at every temperature.",
    physics: "structural",
    selection: "body",
    labelPrefix: "L",
    storedUnits: "°C",
    quantities: bodyTemperature,
    controls: ["temperature_source"],
    multiFace: false,
    requiredMaterialProperties: ["thermalExpansionCoefficient"],
    problems: {
      value: { id: "value", message: (name) => `Temperature ${name} needs a value above absolute zero that differs from the stress-free temperature.` },
      referenceTemperature: { id: "reference-temperature", message: (name) => `Temperature ${name} needs a stress-free temperature above absolute zero.` }
    },
    restriction: { id: "steady-only", message: (name) => `Temperature ${name} is steady, so it applies to static stress and buckling studies only.` },
    defaultParameters: () => defaultQuantities(bodyTemperature, "°C"),
    describe: (entry, context) => {
      const reference = describeQuantity(entry.parameters.referenceTemperature, "temperature", context);
      return typeof entry.parameters.sourceStudyId === "string" ? `Temperature from a heat study (stress-free at ${reference})` : `Temperature ${describeQuantity(entry.parameters.value, "temperature", context)} (stress-free at ${reference})`;
    }
  },
  heat_flux: loadDefinition("thermal", {
    label: "Heat flux",
    help: "Heat entering through the face. A negative value takes heat out.",
    storedUnits: "W/m²",
    quantity: { label: "Inward heat flux", kind: "heat_flux", example: { SI: "10 kW/m²", US: "3000 BTU/(h·ft²)" }, signed: true },
    multiFace: "each",
    multiFaceNote: { row: "full value on each face", form: (faceCount) => `The full heat flux enters each of the ${faceCount} faces.` }
  }),
  heat_generation: loadDefinition("thermal", {
    label: "Heat generation",
    help: "Heat made evenly through the whole body, such as electrical losses.",
    storedUnits: "W/m³",
    quantity: { label: "Heat per volume", kind: "heat_generation", example: { SI: "1 MW/m³", US: "100000 BTU/(h·ft³)" }, signed: true },
    selection: "body",
    multiFace: false
  }),
  unsupported: {
    label: "Not supported",
    noun: "unsupported entry",
    help: "Made by a newer version of OpenFEA. It is kept and saved, but this version cannot apply it.",
    physics: null,
    selection: "face",
    labelPrefix: "L",
    quantities: [],
    controls: [],
    multiFace: false,
    problems: {},
    defaultParameters: () => ({}),
    describe: (entry) => `Not supported by this version${entry.unsupportedType ? ` (${entry.unsupportedType})` : ""}`
  }
};

// libs/openfea-study-core/src/boundaryEntries.ts
function selectionRefsFor(entry) {
  const refs = [entry.selectionRef, ...entry.selectionRefs ?? []];
  return [...new Set(refs.filter((ref) => typeof ref === "string" && ref.length > 0))];
}
function boundaryDefinition(type) {
  return type in LOAD_DEFINITIONS ? LOAD_DEFINITIONS[type] : CONSTRAINT_DEFINITIONS[type];
}
function missingQuantity({ type, parameters }) {
  return typeof parameters.sourceStudyId === "string" ? void 0 : boundaryDefinition(type).quantities.find(({ key }) => parameters[key] === void 0);
}

// libs/openfea-study-core/src/loadColumns.ts
var holderId = (loadId) => `load:${loadId}`;
function holdsOneLoad({ id, enabled, loadIds }) {
  return !enabled && loadIds.length === 1 && id === holderId(loadIds[0]);
}
function storedLoadCases({ loads, loadCases }) {
  return loadCases?.length ? loadCases : [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map(({ id }) => id) }];
}
function loadColumns(study) {
  const cases = storedLoadCases(study);
  const own = cases.filter((loadCase) => !holdsOneLoad(loadCase));
  const combinations = study.loadCombinations ?? [];
  const holders = study.loads.map(({ id }) => holderId(id));
  const caseIds = /* @__PURE__ */ new Set([...holders, ...own.map(({ id }) => id)]);
  const taken = /* @__PURE__ */ new Set([...caseIds, ...combinations.map(({ id }) => id)]);
  const free = (kind, id) => {
    const next = `${kind}:${id}`;
    if (taken.has(next)) return free(kind, next);
    taken.add(next);
    return next;
  };
  return [
    ...own.map(({ loadIds, ...loadCase }) => ({ ...loadCase, id: holders.includes(loadCase.id) ? free("case", loadCase.id) : loadCase.id, factors: new Map(loadIds.map((id) => [id, 1])) })),
    ...combinations.map(({ id, factors, ...combination }) => {
      const byLoad = /* @__PURE__ */ new Map();
      for (const { caseId, factor } of factors) {
        for (const loadId of cases.find((loadCase) => loadCase.id === caseId)?.loadIds ?? []) byLoad.set(loadId, (byLoad.get(loadId) ?? 0) + factor);
      }
      return { ...combination, id: caseIds.has(id) ? free("combination", id) : id, factors: new Map([...byLoad].filter(([, factor]) => factor !== 0)) };
    })
  ];
}

// libs/openfea-study-core/src/solverSettings.ts
var TRANSIENT_LIMITS = {
  endTimeSeconds: 10,
  minTimeStepSeconds: 1e-6,
  timeSteps: 2e4
};
var TOO_MANY_STEPS = `A run can take at most ${TRANSIENT_LIMITS.timeSteps.toLocaleString("en-US")} time steps.`;
var DEFAULT_OUTPUT_INTERVAL_SECONDS2 = 5e-3;
function outputIntervalFor(timeStep, requested) {
  return Math.max(requested ?? DEFAULT_OUTPUT_INTERVAL_SECONDS2, timeStep);
}
function openingContacts(study) {
  return study.contacts.filter((connection) => connection.type === "contact" && connection.separation === true);
}
function yields(study) {
  return study.type === "static_stress" && study.solverSettings.yielding === true;
}
function isNonlinearStudy(study) {
  return study.type === "static_stress" && (yields(study) || openingContacts(study).length > 0);
}
var MULTIGRID_LOAD_CASES = 10;
function studySolver(study) {
  if (study.type === "steady_state_thermal") return "multigrid";
  return study.type === "static_stress" && !isNonlinearStudy(study) && !bodiesDifferInMaterial(study.materialAssignments) && loadColumns(study).filter(({ enabled }) => enabled).length <= MULTIGRID_LOAD_CASES ? "multigrid" : "factorization";
}

// libs/openfea-study-core/src/studySteps.ts
var STUDY_STEPS = ["model", "material", "supports", "loads", "connections", "mesh", "run", "goal", "results"];

// libs/openfea-study-core/src/studyTypeLabels.ts
var STUDY_TYPE_LABELS = {
  static_stress: { label: "Static stress", term: "Static structural", description: "Stress and movement under steady loads." },
  dynamic_structural: { label: "Load over time", term: "Transient dynamic", description: "Motion and stress over time under changing loads." },
  linear_buckling: { label: "Buckling", term: "Linear eigenvalue buckling", description: "How far a load can grow before a slender part buckles." },
  harmonic_response: { label: "Frequency response", term: "Harmonic response", description: "How strongly the part vibrates under a repeating load, at each frequency." },
  modal_analysis: { label: "Vibration", term: "Modal analysis", description: "The natural frequencies, and how the part moves at each." },
  steady_state_thermal: { label: "Heat", term: "Steady-state thermal", description: "Temperature and heat flow once the part has settled." },
  unsupported: { label: "Not supported by this version", term: "Unknown analysis", description: "Made by a newer version of OpenFEA. It is kept and saved, but cannot be solved here." }
};

// libs/openfea-study-core/src/studyTypes.ts
var STRUCTURAL_TERMS = {
  support: "support",
  supports: "supports",
  load: "load",
  loads: "loads",
  supportsTitle: "Supports",
  loadsTitle: "Loads",
  askSupport: { question: "What holds it? Click that face.", hint: "Where it is bolted, welded or resting on something.", task: "Hold the part" },
  askLoad: { question: "What pushes or pulls on it? Click that face.", hint: "Add a force or a pressure. More can follow.", task: "Add a load" }
};
var THERMAL_TERMS = {
  support: "temperature",
  supports: "temperatures",
  load: "heat load",
  loads: "heat loads",
  supportsTitle: "Temperatures",
  loadsTitle: "Heat loads",
  askSupport: { question: "Where does the heat go out? Click that face.", hint: "A face that is kept at a temperature, or that air or water cools.", task: "Add a temperature" },
  askLoad: { question: "Where does the heat go in? Click that face.", hint: "Such as a heater or a chip. A second, different temperature also makes heat flow.", task: "Add a heat load" }
};
var STRUCTURAL_LOADS = ["force", "pressure", "bearing_load", "surface_traction", "volume_force", "remote_force", "gravity"];
var SWINGING_LOADS = STRUCTURAL_LOADS.filter((type) => type !== "bearing_load");
var STUDY_TYPES = {
  static_stress: {
    type: "static_stress",
    ...STUDY_TYPE_LABELS.static_stress,
    studyPhrase: "a static stress study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["safetyFactor", "maxDisplacementMm", "maxPlasticStrain"],
    usesLoads: true,
    usesLoadCases: true,
    usesLoadCombinations: true,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: [...STRUCTURAL_LOADS, "bolt_preload", "temperature"],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "yieldStrength"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["stress", "displacement", "safety_factor", "contact_pressure", "plastic_strain"],
    defaultSettings: () => ({ analysisType: "linear_static", smallDisplacement: true }),
    solver: { method: "sparse_static", label: "Sparse linear static", id: "opencae-core-sparse-tet" }
  },
  linear_buckling: {
    type: "linear_buckling",
    ...STUDY_TYPE_LABELS.linear_buckling,
    studyPhrase: "a buckling study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["minLoadFactor"],
    usesLoads: true,
    // One reference load: the answer is the factor on all of it.
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: [...STRUCTURAL_LOADS, "bolt_preload", "temperature"],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio"],
    terms: { ...STRUCTURAL_TERMS, askLoad: { ...STRUCTURAL_TERMS.askLoad, hint: "The load that could make the part buckle." } },
    resultFields: ["mode_shape"],
    defaultSettings: () => ({ modeCount: 3 }),
    solver: { method: "shift_invert_buckling", label: "Linear eigenvalue buckling", id: "opencae-core-buckling-tet" }
  },
  harmonic_response: {
    type: "harmonic_response",
    ...STUDY_TYPE_LABELS.harmonic_response,
    studyPhrase: "a frequency response study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["maxDisplacementMm"],
    usesLoads: true,
    // Every load swings together at the same frequency.
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "symmetry", "elastic_support"],
    carriedConstraintTypes: ["prescribed_displacement"],
    loadTypes: SWINGING_LOADS,
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density", "yieldStrength"],
    terms: { ...STRUCTURAL_TERMS, askLoad: { ...STRUCTURAL_TERMS.askLoad, hint: "The load that repeats, such as a motor out of balance." } },
    resultFields: ["displacement", "stress", "safety_factor"],
    defaultSettings: () => ({ minimumFrequency: 0, maximumFrequency: 2e3, dampingRatio: 0.02, frequencyCount: 120 }),
    solver: { method: "modal_superposition", label: "Superposition of vibration shapes", id: "opencae-core-harmonic-tet" }
  },
  dynamic_structural: {
    type: "dynamic_structural",
    ...STUDY_TYPE_LABELS.dynamic_structural,
    studyPhrase: "a load over time study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["safetyFactor", "maxDisplacementMm"],
    usesLoads: true,
    usesLoadCases: true,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: STRUCTURAL_LOADS,
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density", "yieldStrength"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["stress", "displacement", "safety_factor", "velocity", "acceleration"],
    defaultSettings: () => ({
      startTime: 0,
      endTime: 0.1,
      timeStep: 5e-3,
      outputInterval: 5e-3,
      dampingRatio: 0.02,
      integrationMethod: "newmark_average_acceleration",
      loadProfile: "ramp"
    }),
    solver: { method: "mdof_dynamic", label: "Newmark time integration", id: "opencae-core-mdof-tet" }
  },
  modal_analysis: {
    type: "modal_analysis",
    ...STUDY_TYPE_LABELS.modal_analysis,
    studyPhrase: "a vibration study",
    physics: "structural",
    steps: STUDY_STEPS.filter((step) => step !== "loads"),
    goals: ["minFrequencyHz", "clearBandHz"],
    // Frequencies depend on stiffness and mass alone. Loads kept from another
    // study type stay in the file and are ignored.
    usesLoads: false,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "symmetry", "elastic_support"],
    carriedConstraintTypes: ["prescribed_displacement"],
    loadTypes: [],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["mode_shape"],
    defaultSettings: () => ({ modeCount: 6 }),
    solver: { method: "block_shift_invert_modal", label: "Shift-invert eigenvalue", id: "opencae-core-modal-tet" }
  },
  steady_state_thermal: {
    type: "steady_state_thermal",
    ...STUDY_TYPE_LABELS.steady_state_thermal,
    studyPhrase: "a heat study",
    physics: "thermal",
    steps: STUDY_STEPS,
    goals: ["maxTemperatureC", "minTemperatureC"],
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["prescribed_temperature", "convection"],
    loadTypes: ["heat_flux", "heat_generation"],
    requiredMaterialProperties: ["thermalConductivity"],
    terms: THERMAL_TERMS,
    resultFields: ["temperature", "heat_flux"],
    defaultSettings: () => ({ backend: "auto", fidelity: "standard" }),
    solver: { method: "sparse_steady_thermal", label: "Sparse steady conduction", id: "opencae-core-steady-thermal" }
  },
  unsupported: {
    type: "unsupported",
    ...STUDY_TYPE_LABELS.unsupported,
    studyPhrase: "this study",
    physics: null,
    steps: STUDY_STEPS.filter((step) => step !== "goal"),
    goals: [],
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: [],
    loadTypes: [],
    requiredMaterialProperties: [],
    terms: STRUCTURAL_TERMS,
    resultFields: [],
    defaultSettings: () => ({}),
    solver: null
  }
};

// libs/openfea-study-core/src/validation.ts
function drivenByImposedMotion(study) {
  return study.constraints.some((constraint) => constraint.type === "prescribed_displacement" && !missingQuantity(constraint) && Number(constraint.parameters.value) !== 0);
}
function reversedOneWayLoads(study) {
  const oneWay = study.loads.filter(({ type }) => type === "bearing_load" || type === "bolt_preload");
  return !oneWay.length ? [] : loadColumns(study).filter(({ enabled }) => enabled).flatMap((column) => oneWay.filter(({ id }) => column.factors.get(id) < 0).map((load) => ({
    columnId: column.id,
    loadId: load.id,
    message: load.type === "bearing_load" ? `Load case ${column.name} multiplies bearing load ${boundaryEntryName(load)} by a negative factor, but it can only push. Use a positive factor, or add a bearing load in the other direction.` : `Load case ${column.name} multiplies bolt preload ${boundaryEntryName(load)} by a negative factor, but it can only clamp. Use a positive factor.`
  })));
}

// libs/openfea-study-core/src/index.ts
function modelAxisToGlobalBuildAxis(axis, displayModel) {
  if (!displayModel) return axis;
  let vector2 = vectorForAxis(axis);
  if (usesLegacySampleFrame(displayModel)) vector2 = rotateX(vector2, Math.PI / 2);
  const orientation = displayModel.orientation ?? { x: 0, y: 0, z: 0 };
  vector2 = rotateX(vector2, degreesToRadians(orientation.x));
  vector2 = rotateY(vector2, degreesToRadians(orientation.y));
  vector2 = rotateZ(vector2, degreesToRadians(orientation.z));
  return dominantAxis(vector2);
}
function inferGlobalCriticalPrintAxis(study, faces, displayModel) {
  const modelAxis = inferCriticalPrintAxis(study, faces);
  return modelAxis ? modelAxisToGlobalBuildAxis(modelAxis, displayModel) : void 0;
}
function usesLegacySampleFrame(displayModel) {
  return displayModel.bodyCount !== 0 && !displayModel.nativeCad && !displayModel.visualMesh && !displayModel.id.includes("uploaded");
}
function inferCriticalPrintAxis(study, faces) {
  const supportFaces = study.constraints.map((constraint) => faceForSelection(study, faces, constraint.selectionRef)).filter((face) => Boolean(face));
  if (!supportFaces.length) return void 0;
  const candidates = [];
  for (const load of study.loads) {
    const loadFace = faceForSelection(study, faces, load.selectionRef);
    if (!loadFace) continue;
    const loadPoint = vectorFrom(load.parameters.applicationPoint) ?? loadFace.center;
    const support = nearestFace(loadPoint, supportFaces);
    if (!support) continue;
    const span = subtract4(loadPoint, support.center);
    const spanLength = length(span);
    const direction = vectorFrom(load.parameters.direction);
    if (!direction || spanLength <= 0) continue;
    const spanUnit = normalize(span);
    const directionUnit = normalize(direction);
    const axialSpan = scale3(directionUnit, dot11(span, directionUnit));
    const bendingLever = subtract4(span, axialSpan);
    const bendingLeverLength = length(bendingLever);
    const isAxial = bendingLeverLength / spanLength < 0.35;
    const axis = isAxial ? dominantAxis(spanUnit) : dominantAxis(bendingLever);
    candidates.push({
      axis,
      spanLength,
      bendingLeverLength,
      isAxial,
      equivalentForceN: equivalentLoadForceNewtons(load, loadFace)
    });
  }
  if (!candidates.length) return void 0;
  if (candidates.length > 1 && candidates.some((candidate) => candidate.equivalentForceN === void 0)) return void 0;
  const characteristicLength = Math.max(...candidates.map((candidate) => candidate.spanLength), 1e-9);
  let best;
  for (const candidate of candidates) {
    const normalizedLever = candidate.isAxial ? 1 : candidate.bendingLeverLength / characteristicLength;
    const score = (candidate.equivalentForceN ?? 1) * normalizedLever;
    if (!best || score > best.score) best = { axis: candidate.axis, score };
  }
  return best?.axis;
}
function equivalentLoadForceNewtons(load, face) {
  const explicit = positiveNumber(load.parameters.equivalentForceN);
  if (explicit !== void 0) return explicit;
  const value = positiveNumber(load.parameters.value);
  if (value === void 0) return void 0;
  const units = typeof load.parameters.units === "string" ? load.parameters.units : void 0;
  if (load.type === "gravity") {
    if (units === "N") return value;
    const massKg = units === "lb" ? value * 0.45359237 : value;
    return massKg * 9.80665;
  }
  if (load.type === "pressure") {
    if (!(face.areaM2 && Number.isFinite(face.areaM2) && face.areaM2 > 0)) return void 0;
    return pressureToPascals(value, units) * face.areaM2;
  }
  return units === "lbf" ? value * 4.4482216152605 : value;
}
function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function isDirection(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item)) && Math.hypot(value[0], value[1], value[2]) > 1e-12;
}
function vectorForAxis(axis) {
  if (axis === "x") return [1, 0, 0];
  return axis === "y" ? [0, 1, 0] : [0, 0, 1];
}
function degreesToRadians(value) {
  return (Number.isFinite(value) ? value ?? 0 : 0) * Math.PI / 180;
}
function rotateX([x, y, z], radians) {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [x, y * cosine - z * sine, y * sine + z * cosine];
}
function rotateY([x, y, z], radians) {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [x * cosine + z * sine, y, -x * sine + z * cosine];
}
function rotateZ([x, y, z], radians) {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [x * cosine - y * sine, x * sine + y * cosine, z];
}
function faceForSelection(study, faces, selectionRef) {
  const selection = study.namedSelections.find((item) => item.id === selectionRef);
  const entityId = selection?.geometryRefs[0]?.entityId;
  return faces.find((face) => face.selectionId === selectionRef || entityId && face.entityId === entityId);
}
function nearestFace(point, faces) {
  return faces.reduce((nearest, face) => {
    if (!nearest) return face;
    return distance3(point, face.center) < distance3(point, nearest.center) ? face : nearest;
  }, void 0);
}
function vectorFrom(value) {
  return isDirection(value) ? value : void 0;
}
function subtract4(left, right) {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}
function dot11(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
function scale3(vector2, scalar) {
  return [vector2[0] * scalar, vector2[1] * scalar, vector2[2] * scalar];
}
function length(vector2) {
  return Math.hypot(vector2[0], vector2[1], vector2[2]);
}
function normalize(vector2) {
  const vectorLength = length(vector2) || 1;
  return [vector2[0] / vectorLength, vector2[1] / vectorLength, vector2[2] / vectorLength];
}
function distance3(left, right) {
  return length(subtract4(left, right));
}
function dominantAxis(vector2) {
  const values = [
    { axis: "x", value: Math.abs(vector2[0]) },
    { axis: "y", value: Math.abs(vector2[1]) },
    { axis: "z", value: Math.abs(vector2[2]) }
  ];
  return values.sort((left, right) => right.value - left.value)[0]?.axis ?? "x";
}

// libs/openfea-core-adapter/src/entryLabels.ts
function loadLabel(study, load) {
  return `Load ${storedLabel(load) ?? `L${study.loads.indexOf(load) + 1}`}`;
}
function supportLabel(study, constraint) {
  const prefix = CONSTRAINT_DEFINITIONS[constraint.type].labelPrefix;
  const peers = study.constraints.filter((candidate) => CONSTRAINT_DEFINITIONS[candidate.type].labelPrefix === prefix);
  return `Support ${storedLabel(constraint) ?? `${prefix} ${peers.indexOf(constraint) + 1}`}`;
}
function storedLabel(entry) {
  const label = entry.parameters.label;
  return typeof label === "string" && label.trim() ? label.trim() : void 0;
}

// libs/openfea-core-adapter/src/backend.ts
var DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS = 5e-3;
var COMPLEX_CORE_MESH_REQUIRED_REASON = "This part needs a mesh before it can be solved, and no mesh can be made here. Upload the part as a STEP file, or use another browser.";
var OPENFEA_CORE_MESH_REQUIRED_REASON = "A mesh needs a part that was built here or uploaded.";

// libs/openfea-core-adapter/src/faceMapping.ts
var UnmappedFaceError = class extends Error {
  constructor(entryLabel, faceLabel) {
    super(
      `${entryLabel}: the mesh has no surface for "${faceLabel}". Another body may cover the face, or the mesh may be older than the selection. Pick the face again, then generate the mesh.`
    );
    this.entryLabel = entryLabel;
    this.faceLabel = faceLabel;
    this.name = "UnmappedFaceError";
  }
  entryLabel;
  faceLabel;
};
function createSurfaceSetResolver(model, study) {
  const facetsByFace = /* @__PURE__ */ new Map();
  const facetsBySelection = /* @__PURE__ */ new Map();
  for (const facet of model.surfaceFacets ?? []) {
    if (facet.sourceFaceId) collect(facetsByFace, facet.sourceFaceId, [facet.id]);
    if (facet.sourceSelectionRef) collect(facetsBySelection, facet.sourceSelectionRef, [facet.id]);
  }
  for (const set of model.surfaceSets ?? []) collect(facetsByFace, set.name, set.facets);
  const selectionById = new Map(study.namedSelections.map((selection) => [selection.id, selection]));
  const surfaceSets = [...model.surfaceSets ?? []];
  const mappings = [];
  const facesOf2 = (selectionRef) => {
    const selection = selectionById.get(selectionRef);
    if (!selection) return [{ id: selectionRef, label: selectionRef }];
    return selection.geometryRefs.filter((ref) => ref.entityType === "face").map((ref) => ({ id: ref.entityId, label: ref.label || ref.entityId }));
  };
  const facetsOf = (selectionRef, face) => {
    const byFace = facetsByFace.get(face.id);
    if (byFace?.size) return { mode: "byFace", facets: byFace };
    const bySelection = selectionById.has(selectionRef) ? void 0 : facetsBySelection.get(selectionRef);
    return bySelection?.size ? { mode: "bySelection", facets: bySelection } : void 0;
  };
  return {
    surfaceSets,
    mappings,
    resolve(entryLabel, role, selectionRefs) {
      if (!selectionRefs.length) throw new Error(`${entryLabel} has no face selected. Pick a face for it.`);
      const union = /* @__PURE__ */ new Set();
      let faceCount = 0;
      const resolved = selectionRefs.map((selectionRef) => {
        const faces = facesOf2(selectionRef);
        if (!faces.length) throw new Error(`${entryLabel} has no face selected. Pick a face for it.`);
        faceCount += faces.length;
        const matched = /* @__PURE__ */ new Set();
        let mode = "byFace";
        for (const face of faces) {
          const match = facetsOf(selectionRef, face);
          if (!match) throw new UnmappedFaceError(entryLabel, face.label);
          mode = match.mode;
          for (const facet of match.facets) {
            matched.add(facet);
            union.add(facet);
          }
        }
        return { selectionRef, mode, matchedFacetCount: matched.size };
      });
      const name = selectionRefs.length === 1 && faceCount > 1 ? `${selectionRefs[0]}:faces` : selectionRefs.join("+");
      const surfaceSet = { name, facets: [...union].sort((left, right) => left - right) };
      const existing = surfaceSets.findIndex((candidate) => candidate.name === name);
      if (existing >= 0) surfaceSets[existing] = surfaceSet;
      else surfaceSets.push(surfaceSet);
      for (const entry of resolved) mappings.push({ role, surfaceSet: name, ...entry });
      return surfaceSet;
    },
    primaryFacets(selectionRefs) {
      const selectionRef = selectionRefs[0];
      const face = selectionRef === void 0 ? void 0 : facesOf2(selectionRef)[0];
      return face ? [...facetsOf(selectionRef, face)?.facets ?? []] : [];
    }
  };
}
function collect(index, key, facets) {
  let entry = index.get(key);
  if (!entry) index.set(key, entry = /* @__PURE__ */ new Set());
  for (const facet of facets) entry.add(facet);
}

// libs/openfea-core-adapter/src/topology-policy.ts
var TOPOLOGY_MAPPING_POLICY = Object.freeze({
  /** Machine-precision multiplier used only to protect collapsed-span arithmetic. */
  spanEpsilonMultiplier: 64
});
function topologySpanTolerance(characteristicLength) {
  return TOPOLOGY_MAPPING_POLICY.spanEpsilonMultiplier * Number.EPSILON * Math.max(0, Math.abs(characteristicLength));
}
function topologySpanIsUsable(span, characteristicLength) {
  return Number.isFinite(span) && span > topologySpanTolerance(characteristicLength);
}

// libs/openfea-core-adapter/src/frames.ts
function displayDirectionToSolverFrame(direction, displayModel) {
  if (!displayModel || !displayModelUsesUprightSolverFrame(displayModel)) {
    return [direction[0], direction[1], direction[2]];
  }
  return [direction[0], negated(direction[2]), direction[1]];
}
function displayPointToSolverFrame(point, displayModel) {
  if (!displayModel.dimensions) return null;
  const facing = (axis, sign) => displayModel.faces.filter(({ normal }) => normal[axis] * sign > AXIS_ALIGNED).sort((left2, right2) => (right2.center[axis] - left2.center[axis]) * sign)[0]?.center;
  const [length2, height, depth] = dimensionMeters(displayModel.dimensions);
  const [left, right] = [facing(0, -1), facing(0, 1)];
  const [bottom, top] = [facing(1, -1), facing(1, 1)];
  const [size, from, to] = left ? [length2, left[0], right?.[0] ?? -left[0]] : [height, bottom?.[1] ?? Number.NaN, top?.[1] ?? Number.NaN];
  if (!topologySpanIsUsable(to - from, from)) return null;
  const metres = size / (to - from);
  const end = left ?? bottom;
  const lowX = left?.[0] ?? (right ? right[0] - length2 / metres : end[0] - length2 / metres / 2);
  const lowY = bottom?.[1] ?? end[1] - height / metres / 2;
  return [
    (point[0] - lowX) * metres,
    // The end faces are in the middle of the depth.
    depth / 2 - (point[2] - end[2]) * metres,
    (point[1] - lowY) * metres
  ];
}
var AXIS_ALIGNED = 0.999;
function displayComponentToSolverFrame(component, displayModel) {
  const unit4 = component === "x" ? [1, 0, 0] : component === "y" ? [0, 1, 0] : [0, 0, 1];
  const mapped = displayDirectionToSolverFrame(unit4, displayModel);
  return mapped[0] !== 0 ? "x" : mapped[1] !== 0 ? "y" : "z";
}
function solverFixedSupportComponents(constraint, displayModel) {
  const mapped = new Set(fixedSupportComponents(constraint).map((component) => displayComponentToSolverFrame(component, displayModel)));
  return SUPPORT_COMPONENTS.filter((component) => mapped.has(component));
}
function displayModelUsesUprightSolverFrame(displayModel) {
  return displayModel.bodyCount !== 0 && !displayModel.nativeCad && !displayModel.visualMesh && !displayModel.id.includes("uploaded");
}
function dimensionMeters(dimensions) {
  const scale4 = dimensions.units === "mm" ? 1e-3 : 1;
  return [dimensions.x * scale4, dimensions.y * scale4, dimensions.z * scale4];
}
function vector3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item)) ? [value[0], value[1], value[2]] : null;
}
function normalize2(vector2) {
  if (!vector2) return null;
  const length2 = Math.hypot(...vector2);
  return length2 > 1e-12 ? [vector2[0] / length2, vector2[1] / length2, vector2[2] / length2] : null;
}
function dot12(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
function negated(value) {
  return value === 0 ? 0 : -value;
}

// libs/openfea-core-adapter/src/pressureAction.ts
var PRESSURE_DIRECTION_POLICY = Object.freeze({
  /** Facets within this angle of their mean normal make a flat face, and a stored direction within it is that normal. */
  flatFaceToleranceDegrees: 1,
  /** A curved face's stored mean normal comes from the display tessellation, so it only roughly matches the mesh's. */
  curvedFaceToleranceDegrees: 5
});
var INTO_FACE = "opposite normal";
var OUT_OF_FACE = "normal";
function pressureActionForLoad(input) {
  const mode = typeof input.directionMode === "string" ? input.directionMode.trim().toLowerCase().replace(/_/g, " ") : void 0;
  const direction = normalize2(input.direction);
  if (!direction) return { kind: "normal", sense: mode === OUT_OF_FACE ? -1 : 1 };
  const aligned = senseAlong(input.facets, direction);
  if (aligned) return { kind: "normal", sense: aligned };
  const faceRelative = mode === INTO_FACE || mode === OUT_OF_FACE;
  if (!faceRelative && mode !== void 0) return { kind: "traction", direction };
  const face = faceOrientation(input.primaryFacets);
  if (!face) return { kind: "traction", direction };
  if (faceRelative && !face.flat) return { kind: "normal", sense: mode === OUT_OF_FACE ? -1 : 1 };
  if (!faceRelative && face.flat) return { kind: "traction", direction };
  const tolerance = face.flat ? PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees : PRESSURE_DIRECTION_POLICY.curvedFaceToleranceDegrees;
  const cosine = dot12(face.meanNormal, direction);
  if (Math.abs(cosine) < cosDegrees(tolerance)) return { kind: "traction", direction };
  return { kind: "normal", sense: cosine > 0 ? -1 : 1 };
}
function senseAlong(facets, direction) {
  const minimum = cosDegrees(PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees);
  let sense;
  for (const facet of facets) {
    if (!facet.normal) return void 0;
    const cosine = dot12(facet.normal, direction);
    if (Math.abs(cosine) < minimum) return void 0;
    const facetSense = cosine > 0 ? -1 : 1;
    if (sense !== void 0 && sense !== facetSense) return void 0;
    sense = facetSense;
  }
  return sense;
}
function faceOrientation(facets) {
  const sum = [0, 0, 0];
  for (const facet of facets) {
    if (!facet.normal) return void 0;
    for (let axis = 0; axis < 3; axis += 1) sum[axis] += facet.normal[axis] * (facet.area ?? 1);
  }
  const area = facets.reduce((total2, facet) => total2 + (facet.area ?? 1), 0);
  if (!(area > 0)) return void 0;
  const meanNormal = normalize2(sum) ?? [0, 0, 0];
  const minimum = cosDegrees(PRESSURE_DIRECTION_POLICY.flatFaceToleranceDegrees);
  return { meanNormal, flat: facets.every((facet) => dot12(facet.normal, meanNormal) >= minimum) };
}
function cosDegrees(degrees) {
  return Math.cos(degrees * Math.PI / 180);
}

// libs/openfea-core-adapter/src/studyConditions.ts
var PRESSURE_AS_TRACTION_DIAGNOSTIC_ID = "pressure-as-traction";
var ONE_SIDED_BEARING_DIAGNOSTIC_ID = "one-sided-bearing";
var LOAD_DIAGNOSTIC_IDS = /* @__PURE__ */ new Set([PRESSURE_AS_TRACTION_DIAGNOSTIC_ID, ONE_SIDED_BEARING_DIAGNOSTIC_ID]);
function payloadContactKey(load) {
  const payload = load.parameters.payloadObject;
  return JSON.stringify([typeof payload?.id === "string" ? payload.id : null, normalize2(vector3(load.parameters.direction))]);
}
function studyConditionsOnMesh(study, displayModel, context) {
  const { model } = context;
  const surfaces = createSurfaceSetResolver(model, study);
  const elementSets = [...model.elementSets];
  const diagnosticsByLoadId = /* @__PURE__ */ new Map();
  const { nodeSets, boundaryConditions } = supportsOnMesh(study, displayModel, model, surfaces);
  const loads = [];
  const coreLoadNameByStudyLoadId = /* @__PURE__ */ new Map();
  for (const [index, load] of (STUDY_TYPES[study.type].usesLoads ? study.loads : []).entries()) {
    const coreLoad = loadOnMesh(study, load, index, displayModel, context, surfaces, elementSets, diagnosticsByLoadId);
    if (!coreLoad) continue;
    loads.push(coreLoad);
    coreLoadNameByStudyLoadId.set(load.id, coreLoad.name);
  }
  const meshConnections = connectionsOnMesh(study, model, surfaces);
  return {
    surfaceSets: surfaces.surfaceSets,
    elementSets,
    nodeSets,
    boundaryConditions,
    loads,
    meshConnections,
    coreLoadNameByStudyLoadId,
    selectionMapping: surfaces.mappings,
    diagnosticsByLoadId
  };
}
function loadActs(load) {
  const value = load.parameters.value;
  if (load.type === "temperature") return thermalSourceOf(load) !== void 0 || value !== void 0 && value !== load.parameters.referenceTemperature;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return false;
  return load.type === "pressure" || normalize2(vector3(load.parameters.direction)) !== null;
}
function thermalSourceOf(load) {
  const source = load.type === "temperature" ? load.parameters.sourceStudyId : void 0;
  return typeof source === "string" && source ? source : void 0;
}
function supportsOnMesh(study, displayModel, model, surfaces) {
  const solverUnits = solverUnitsOf(model);
  const nodeSets = model.nodeSets.filter((set) => !/^fixedNodes\d+$/.test(set.name));
  const boundaryConditions = [];
  for (const [index, constraint] of study.constraints.entries()) {
    const label = supportLabel(study, constraint);
    const surfaceSet = surfaces.resolve(label, "fixed_support", selectionRefsFor(constraint));
    const nodeSetFor = () => {
      const nodeSet = deriveFixedSupportNodeSetFromSurface(`fixedNodes${index}`, surfaceSet.name, { ...model, surfaceSets: surfaces.surfaceSets });
      nodeSets.push(nodeSet);
      return nodeSet.name;
    };
    switch (constraint.type) {
      case "fixed":
        boundaryConditions.push({ name: `fixedSupport${index}`, type: "fixed", nodeSet: nodeSetFor(), components: solverFixedSupportComponents(constraint, displayModel) });
        break;
      case "symmetry":
        boundaryConditions.push({ name: `symmetrySupport${index}`, type: "fixed", nodeSet: nodeSetFor(), components: [symmetryComponent(label, model, surfaceSet.facets)] });
        break;
      case "elastic_support": {
        boundaryConditions.push({
          name: `elasticSupport${index}`,
          type: "elasticSupport",
          surfaceSet: surfaceSet.name,
          normalStiffness: foundationModulusToSolverUnits(requiredNumber(constraint, label, "normal stiffness", "normalStiffness"), solverUnits),
          tangentialStiffness: foundationModulusToSolverUnits(requiredNumber(constraint, label, "tangential stiffness", "tangentialStiffness"), solverUnits)
        });
        break;
      }
      case "prescribed_displacement": {
        const component = constraint.parameters.component;
        if (component !== "x" && component !== "y" && component !== "z") throw new Error(`${label}: choose the direction to displace the face in.`);
        const valueMm = requiredNumber(constraint, label, "displacement");
        boundaryConditions.push({
          name: `prescribedDisplacement${index}`,
          type: "prescribedDisplacement",
          nodeSet: nodeSetFor(),
          component,
          value: solverUnits === "mm-N-s-MPa" ? valueMm : valueMm / 1e3
        });
        break;
      }
      case "prescribed_temperature":
        boundaryConditions.push({ name: `prescribedTemperature${index}`, type: "prescribedTemperature", nodeSet: nodeSetFor(), value: requiredNumber(constraint, label, "temperature") });
        break;
      case "convection": {
        const coefficient = requiredNumber(constraint, label, "heat transfer coefficient", "coefficient");
        boundaryConditions.push({
          name: `convection${index}`,
          type: "convection",
          surfaceSet: surfaceSet.name,
          coefficient: solverUnits === "mm-N-s-MPa" ? coefficient / 1e6 : coefficient,
          ambientTemperature: requiredNumber(constraint, label, "fluid temperature", "ambientTemperature")
        });
        break;
      }
      case "unsupported":
        throw new Error(`${label}: this support type cannot be solved.`);
      default:
        return unhandled(constraint.type);
    }
  }
  return { nodeSets, boundaryConditions };
}
function symmetryComponent(label, model, facetIds) {
  const ids = new Set(facetIds);
  const axis = symmetrySupportAxisForFacets(model.nodes.coordinates, (model.surfaceFacets ?? []).filter((facet) => ids.has(facet.id)));
  if (!axis.ok) throw new Error(`${label}: ${axis.message}`);
  return axis.component;
}
function loadOnMesh(study, load, index, displayModel, context, surfaces, elementSets, diagnosticsByLoadId) {
  const { model } = context;
  const label = loadLabel(study, load);
  const solverUnits = solverUnitsOf(model);
  const mm = solverUnits === "mm-N-s-MPa";
  const solverDirection = () => {
    const direction = normalize2(vector3(load.parameters.direction));
    if (!direction) throw new Error(`${label}: choose a direction for the load.`);
    return displayDirectionToSolverFrame(direction, displayModel);
  };
  if (load.type === "heat_generation") {
    const raw = requiredNumber(load, label, "heat generation");
    const generation = perVolumeInSolverUnits(raw, load.parameters.units, "w/m^3", "w/mm^3", mm);
    return { name: `volumetricHeatGeneration${index}`, type: "volumetricHeatGeneration", elementSet: elementSetForSelection(label, model, elementSets, study, displayModel, load.selectionRef).name, generation };
  }
  if (load.type === "heat_flux") {
    const raw = requiredNumber(load, label, "heat flux");
    const units = normalizedUnits(load.parameters.units, "w/m^2");
    const flux = mm ? units === "w/mm^2" ? raw : raw / 1e6 : units === "w/mm^2" ? raw * 1e6 : raw;
    return { name: `surfaceHeatFlux${index}`, type: "surfaceHeatFlux", surfaceSet: resolveLoadSurface(study, load, context, surfaces).name, flux };
  }
  if (load.type === "temperature") {
    const referenceTemperature = requiredNumber(load, label, "stress-free temperature", "referenceTemperature");
    const source = thermalSourceOf(load);
    const nodal = source === void 0 ? void 0 : context.nodalTemperatures?.get(source);
    const temperature2 = source === void 0 ? requiredNumber(load, label, "temperature") : nodal ? [...nodal] : referenceTemperature;
    return { name: `temperature${index}`, type: "temperature", temperature: temperature2, referenceTemperature };
  }
  const magnitude = requiredNumber(load, label, "load value");
  if (magnitude < 0) throw new Error(`${label}: enter a positive value and set its sense with the direction.`);
  const surfaceSet = load.type === "volume_force" ? void 0 : resolveLoadSurface(study, load, context, surfaces);
  if (magnitude === 0) return void 0;
  if (load.type === "volume_force") {
    const direction = solverDirection();
    const elementSet = elementSetForSelection(label, model, elementSets, study, displayModel, load.selectionRef);
    const density = forceDensityNewtonsPerCubicMeter(magnitude, load.parameters.units);
    return { name: `bodyForceDensity${index}`, type: "bodyForceDensity", elementSet: elementSet.name, forceDensity: scaled2(direction, mm ? density / 1e9 : density) };
  }
  if (!surfaceSet) throw new Error(`${label} has no face selected. Pick a face for it.`);
  switch (load.type) {
    case "force":
      return { name: `appliedForce${index}`, type: "surfaceForce", surfaceSet: surfaceSet.name, totalForce: scaled2(solverDirection(), magnitude) };
    case "gravity":
      return { name: `payloadGravity${index}`, type: "surfaceForce", surfaceSet: surfaceSet.name, totalForce: scaled2(solverDirection(), magnitude * STANDARD_GRAVITY2) };
    case "surface_traction":
      return { name: `surfaceTraction${index}`, type: "surfaceTraction", surfaceSet: surfaceSet.name, traction: scaled2(solverDirection(), pressureToSolverStress(magnitude, load.parameters.units, solverUnits)) };
    case "pressure": {
      const pressure = pressureToSolverStress(magnitude, load.parameters.units, solverUnits);
      const stored = vector3(load.parameters.direction);
      const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet]));
      const facetsFor = (ids) => ids.flatMap((id) => facetById.get(id) ?? []);
      const action = pressureActionForLoad({
        direction: stored ? displayDirectionToSolverFrame(stored, displayModel) : null,
        directionMode: load.parameters.directionMode,
        facets: facetsFor(surfaceSet.facets),
        primaryFacets: facetsFor(surfaces.primaryFacets(selectionRefsFor(load)))
      });
      if (action.kind === "normal") {
        return { name: `pressure${index}`, type: "pressure", surfaceSet: surfaceSet.name, pressure: action.sense * pressure };
      }
      diagnosticsByLoadId.set(load.id, [tractionWarning(label, load)]);
      return { name: `pressure${index}`, type: "surfaceTraction", surfaceSet: surfaceSet.name, traction: scaled2(action.direction, pressure) };
    }
    case "remote_force": {
      const remotePoint = vector3(load.parameters.remotePoint);
      if (!remotePoint) throw new Error(`${label}: enter the point the remote force acts at.`);
      return {
        name: `remoteForce${index}`,
        type: "remoteForce",
        surfaceSet: surfaceSet.name,
        totalForce: scaled2(solverDirection(), magnitude),
        remotePoint: remotePointInSolverFrame(label, remotePoint, displayModel, context)
      };
    }
    case "bearing_load": {
      const totalForce = scaled2(solverDirection(), magnitude);
      const pressure = bearingPressureOnModel(model, surfaceSet.facets, totalForce);
      if (!pressure.ok) throw new Error(`${label} ${pressure.problem.message}.`);
      const { sidewaysForce } = pressure.bearing;
      if (sidewaysForce) diagnosticsByLoadId.set(load.id, [oneSidedBearingNote(label, Math.hypot(...sidewaysForce) / magnitude)]);
      return { name: `bearingLoad${index}`, type: "bearingLoad", surfaceSet: surfaceSet.name, totalForce };
    }
    case "bolt_preload":
      if (study.type !== "static_stress" && study.type !== "linear_buckling") throw new Error("A bolt preload applies to static stress and buckling studies only.");
      return {
        name: `equivalentBoltPreload${index}`,
        type: "equivalentBoltPreload",
        surfaceSetA: surfaceSet.name,
        surfaceSetB: resolvePreloadReaction(study, load, surfaces).name,
        axis: solverDirection(),
        preloadForce: magnitude
      };
    case "unsupported":
      throw new Error(`${label}: this load type cannot be solved.`);
    default:
      return unhandled(load.type);
  }
}
function resolveLoadSurface(study, load, context, surfaces) {
  const label = loadLabel(study, load);
  const contact = context.payloadContacts?.find((candidate) => candidate.loadId === load.id && candidate.payloadKey === payloadContactKey(load));
  return surfaces.resolve(label, "load_surface", contact ? [contact.faceId] : selectionRefsFor(load));
}
function resolvePreloadReaction(study, load, surfaces) {
  const label = loadLabel(study, load);
  const opposing = load.parameters.secondarySelectionRef;
  if (typeof opposing !== "string" || !opposing || selectionRefsFor(load).includes(opposing)) {
    throw new Error(`${label}: a bolt preload needs another face to pull against.`);
  }
  return surfaces.resolve(label, "load_surface", [opposing]);
}
function connectionsOnMesh(study, model, surfaces) {
  const role = "load_surface";
  const connections = (study.contacts ?? []).flatMap((connection, index) => {
    if (connection.type === "fuse") return [];
    const label = `${connection.type === "tie" ? "Tie" : "Contact"} ${index + 1}`;
    return [{
      label,
      source: surfaces.resolve(label, role, [connection.source]),
      target: surfaces.resolve(label, role, [connection.target]),
      connection
    }];
  });
  assertConnectionsJoinMesh(model, connections);
  return connections.map(({ connection, source, target }) => ({
    type: connection.type === "tie" ? "tie" : "contact",
    source: source.name,
    target: target.name,
    ...connection.type === "contact" ? { formulation: "frictionless", kinematics: "small_sliding" } : {},
    // Only a static study can let faces part; every other analysis is linear and holds them together.
    ...connection.type === "contact" && connection.separation && study.type === "static_stress" ? { separation: true, ...connection.frictionCoefficient ? { frictionCoefficient: connection.frictionCoefficient } : {} } : {},
    ...connection.searchTolerance !== void 0 ? { searchTolerance: connection.searchTolerance } : {},
    ...connection.penaltyScale !== void 0 ? { penaltyScale: connection.penaltyScale } : {}
  }));
}
function assertConnectionsJoinMesh(model, connections) {
  const { componentCount, elementComponentIds } = connectedComponents({ elementBlocks: model.elementBlocks });
  if (componentCount === 1) return;
  if (!connections.length) {
    throw new Error(`The mesh has ${componentCount} separate pieces. Fuse the bodies, or join them with ties or contacts.`);
  }
  const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet]));
  const pieceOf = (label, set) => {
    const pieces = new Set(set.facets.flatMap((facetId) => {
      const element = facetById.get(facetId)?.element;
      return element === void 0 ? [] : [elementComponentIds[element]];
    }));
    if (pieces.size !== 1) throw new Error(`${label}: each side must lie on one body.`);
    return [...pieces][0];
  };
  const parent = Array.from({ length: componentCount }, (_value, piece) => piece);
  const rootOf = (piece) => {
    let root = piece;
    while (parent[root] !== root) root = parent[root];
    return root;
  };
  for (const { label, source, target } of connections) {
    const from = pieceOf(label, source);
    const to = pieceOf(label, target);
    if (from === to) throw new Error(`${label}: both sides lie on the same body.`);
    parent[rootOf(to)] = rootOf(from);
  }
  const joined = parent.filter((_value, piece) => rootOf(piece) === rootOf(0)).length;
  if (joined !== componentCount) {
    throw new Error(`The ties and contacts join ${joined} of the ${componentCount} separate pieces of the mesh. Connect every body, or fuse the bodies that belong together.`);
  }
}
function displayFaceSurfaceSets(surfaceFacets, displayModel) {
  return displayModel.faces.flatMap((face) => {
    const normal = normalize2(displayDirectionToSolverFrame(face.normal, displayModel));
    if (!normal) return [];
    const contact = blockContactLength(face.id, displayModel);
    const facets = surfaceFacets.filter((facet) => facet.normal && dot12(facet.normal, normal) > BLOCK_FACE_NORMAL_AGREEMENT).filter((facet) => !contact || facet.center && facet.center[0] >= contact[0] && facet.center[0] <= contact[1]).map((facet) => facet.id);
    return facets.length ? [{ name: face.id, facets }] : [];
  });
}
function blockContactLength(faceId2, displayModel) {
  const geometry = displayModel.coreCloudGeometry;
  const surfaces = geometry?.descriptor?.surfaces;
  if (geometry?.kind !== "structured_block" || !surfaces || typeof surfaces !== "object") return null;
  const surface = Object.values(surfaces).find((candidate) => candidate?.sourceFaceId === faceId2);
  const range = surface?.contactLength;
  if (!Array.isArray(range) || range.length !== 2 || !range.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const metres = geometry.units === "m" ? 1 : 1e-3;
  return [range[0] * metres, range[1] * metres];
}
var BLOCK_FACE_NORMAL_AGREEMENT = Math.cos(Math.PI / 180);
function remotePointInSolverFrame(label, point, displayModel, context) {
  const scale4 = solverUnitsOf(context.model) === "mm-N-s-MPa" ? 1e3 : 1;
  if (displayModelUsesUprightSolverFrame(displayModel)) {
    const metres = displayPointToSolverFrame(point, displayModel);
    if (!metres) throw new Error(`${label}: where the remote point lies on the part is not known. Upload the part again.`);
    return metres.map((value) => value * scale4);
  }
  const frame = context.displayFrame;
  if (!frame) throw new Error(`${label}: the mesh does not say where the remote point lies. Generate the mesh again.`);
  return point.map((value, axis) => (value - frame.offset[axis]) / frame.scale);
}
function tractionWarning(label, load) {
  const mode = load.parameters.directionMode;
  const direction = typeof mode === "string" && /^[+-]?[xyz]$/i.test(mode) ? ` (${mode.toUpperCase()})` : "";
  return {
    id: PRESSURE_AS_TRACTION_DIAGNOSTIC_ID,
    severity: "warning",
    source: "solver",
    message: `${label}: this pressure has a fixed direction${direction} that is not at right angles to its faces, so it was applied as a traction in that direction over the whole face. Set its direction to "Into the face" for an ordinary pressure.`,
    suggestedActions: []
  };
}
function oneSidedBearingNote(label, sideways) {
  return {
    id: ONE_SIDED_BEARING_DIAGNOSTIC_ID,
    severity: "warning",
    source: "solver",
    message: `${label}: the part ends at the plane through the axis and the load, so it was taken for half of a symmetric part. The pressure also pushes sideways with ${Math.round(100 * sideways)}% of the force, which the symmetry support on that plane has to take. If this is the whole part, turn the load towards the middle of the face.`,
    suggestedActions: []
  };
}
function elementSetForSelection(label, model, elementSets, study, displayModel, selectionRef) {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  const candidateNames = new Set([
    selectionRef,
    selection?.name ?? "",
    ...selection?.geometryRefs.flatMap((ref) => [ref.entityId, ref.label]) ?? []
  ].filter(Boolean).map(normalizedSelectionName));
  const existing = elementSets.find((set) => candidateNames.has(normalizedSelectionName(set.name)));
  if (existing?.elements.length) return existing;
  if (displayModel.bodyCount !== 1) {
    throw new Error(`${label}: its body is not in the mesh. Generate the mesh again.`);
  }
  const allElements = elementSets.find((set) => set.name === "allElements" || set.name === "all");
  if (allElements?.elements.length) return allElements;
  const count2 = model.elementBlocks.reduce((total2, block) => total2 + block.connectivity.length / (block.type === "Tet10" ? 10 : 4), 0);
  const all = { name: "allElements", elements: Array.from({ length: count2 }, (_value, element) => element) };
  elementSets.push(all);
  return all;
}
function normalizedSelectionName(value) {
  const collapsed = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed.charCodeAt(start) === 95) start += 1;
  while (end > start && collapsed.charCodeAt(end - 1) === 95) end -= 1;
  return collapsed.slice(start, end);
}
function requiredNumber(entry, label, quantity, parameter = "value") {
  const value = entry.parameters[parameter];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}: enter a number for the ${quantity}.`);
  return value;
}
function normalizedUnits(units, fallback) {
  return typeof units === "string" ? units.toLowerCase().replace(/³/g, "^3").replace(/²/g, "^2") : fallback;
}
function perVolumeInSolverUnits(value, units, perM3, perMm3, mm) {
  const isPerMm3 = normalizedUnits(units, perM3) === perMm3;
  if (mm) return isPerMm3 ? value : value / 1e9;
  return isPerMm3 ? value * 1e9 : value;
}
function forceDensityNewtonsPerCubicMeter(value, units) {
  switch (normalizedUnits(units, "n/m^3")) {
    case "kn/m^3":
      return value * 1e3;
    case "n/mm^3":
      return value * 1e9;
    case "lbf/in^3":
      return value * 271447.14116097;
    default:
      return value;
  }
}
function solverUnitsOf(model) {
  return model.coordinateSystem?.solverUnits === "mm-N-s-MPa" ? "mm-N-s-MPa" : "m-N-s-Pa";
}
function scaled2(vector2, magnitude) {
  return [vector2[0] * magnitude, vector2[1] * magnitude, vector2[2] * magnitude];
}
function unhandled(value) {
  throw new Error(`Unhandled study entry type: ${String(value)}`);
}

// libs/openfea-core-adapter/src/studyModel.ts
function isSimpleBlockLikeDisplayModel2(displayModel) {
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) return false;
  if (displayModel.bodyCount !== 1) return false;
  if (displayModel.nativeCad || displayModel.visualMesh) return false;
  if (displayModel.coreCloudGeometry?.kind === "structured_block") return true;
  const text = displayModelText(displayModel);
  if (/\b(bracket|hole|holes|rib|gusset|upright|fillet|web[- ]front|mounting)\b/i.test(text)) return false;
  if (/\b(cantilever|beam|block|rectangular|plate)\b/i.test(text)) return true;
  return displayModel.faces.length > 0 && displayModel.faces.length <= 6;
}
function hasActualCoreVolumeMesh(study, displayModel) {
  void displayModel;
  const artifact = actualCoreVolumeMeshArtifact(study);
  if (!artifact?.model) return false;
  if (meshSourceForActualArtifact(artifact) !== "actual_volume_mesh") return false;
  return connectedComponentCountForActualArtifact(artifact) === 1 || study.contacts.some((connection) => connection.type === "tie" || connection.type === "contact");
}
function hasMeshableGeometrySource(study, displayModel) {
  return Boolean(geometrySourceForStudy(study, displayModel));
}
function geometrySourceForStudy(study, displayModel) {
  const explicit = coreCloudGeometryFromUnknown(displayModel?.coreCloudGeometry) ?? coreCloudGeometryFromUnknown(study.meshSettings.summary?.artifacts?.coreCloudGeometry) ?? coreCloudGeometryFromUnknown(study.meshSettings.summary?.artifacts?.geometry);
  if (explicit) return explicit;
  if (displayModel?.nativeCad) {
    return {
      kind: "uploaded_cad",
      format: displayModel.nativeCad.format,
      filename: displayModel.nativeCad.filename,
      contentBase64: displayModel.nativeCad.contentBase64,
      units: displayModel.dimensions?.units === "m" ? "m" : "mm"
    };
  }
  if (displayModel?.visualMesh) {
    return {
      kind: "uploaded_cad",
      format: displayModel.visualMesh.format,
      filename: displayModel.visualMesh.filename,
      contentBase64: displayModel.visualMesh.contentBase64,
      units: displayModel.dimensions?.units === "m" ? "m" : "mm"
    };
  }
  if (displayModel && isBracketDemoGeometry(study, displayModel)) {
    return {
      kind: "sample_procedural",
      sampleId: "bracket",
      units: "mm"
    };
  }
  if (displayModel && isSimpleBlockLikeDisplayModel2(displayModel)) {
    const dimensions = displayModel.dimensions;
    if (!dimensions) return null;
    return {
      kind: "structured_block",
      units: dimensions.units === "m" ? "m" : "mm",
      descriptor: {
        length: dimensions.x,
        width: dimensions.z,
        height: dimensions.y,
        surfaces: {
          fixedSupport: selectionSurfaceDescriptor(study, "fixed", "FS1"),
          loadSurface: selectionSurfaceDescriptor(study, "load", "L1")
        }
      }
    };
  }
  return null;
}
function isComplexGeometry(displayModel, study) {
  if (!displayModel) return false;
  if (hasActualCoreVolumeMeshForDisplay(displayModel)) return true;
  if (isSimpleBlockLikeDisplayModel2(displayModel)) return false;
  const text = `${displayModelText(displayModel)} ${study?.geometryScope.map((scope) => scope.label).join(" ") ?? ""}`;
  if (/\b(bracket|hole|holes|rib|gusset|upright|uploaded|step|stl|obj|mounting)\b/i.test(text)) return true;
  if (displayModel.nativeCad || displayModel.visualMesh) return true;
  return displayModel.faces.length > 6;
}
function openFeaCoreEligibility(study, displayModel, capabilities, customMaterials = []) {
  const { usesLoads, solver } = STUDY_TYPES[study.type];
  if (!solver) {
    return { ok: false, reason: "This version cannot solve the study." };
  }
  if (study.constraints.some((constraint) => constraint.type === "unsupported") || usesLoads && study.loads.some((load) => load.type === "unsupported")) {
    return { ok: false, reason: "This study has a support or load made by a newer version of OpenFEA. Remove it before solving here." };
  }
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) {
    return { ok: false, reason: "The size of this part is not known. Upload it again." };
  }
  if (isComplexGeometry(displayModel, study) && !hasActualCoreVolumeMesh(study, displayModel) && !capabilities?.canMeshOnDemand) {
    return { ok: false, reason: COMPLEX_CORE_MESH_REQUIRED_REASON };
  }
  if (!study.materialAssignments.length) return { ok: false, reason: "Choose what the part is made of." };
  let assignedMaterials;
  try {
    assignedMaterials = study.materialAssignments.map((assignment) => materialResolutionForAssignment(assignment, customMaterials));
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "The material of this part is not known here. Choose another one." };
  }
  const storedModel = actualCoreVolumeMeshArtifact(study)?.model;
  const perBodyMeshReason = storedModel ? perBodyMaterialMeshMismatch(study, storedModel) : void 0;
  if (perBodyMeshReason) return { ok: false, reason: perBodyMeshReason };
  if (study.type === "steady_state_thermal") {
    if (assignedMaterials.some((assigned) => !assigned.material.thermalConductivity)) return { ok: false, reason: "A heat study needs a material with a thermal conductivity." };
    if (!study.constraints.some((constraint) => constraint.type === "prescribed_temperature" || constraint.type === "convection")) return { ok: false, reason: "A heat study needs a temperature or convection on at least one face." };
    if (study.loads.some((load) => load.type !== "heat_flux" && load.type !== "heat_generation")) return { ok: false, reason: "A heat study takes heat flux and heat generation only." };
    return { ok: true };
  }
  if (!study.constraints.some((constraint) => constraint.type === "fixed" || constraint.type === "prescribed_displacement" || constraint.type === "symmetry" || constraint.type === "elastic_support")) {
    return { ok: false, reason: "Nothing holds the part. Add a support." };
  }
  const elasticOnly = !study.constraints.some((constraint) => constraint.type === "fixed" || constraint.type === "prescribed_displacement" || constraint.type === "symmetry");
  if (elasticOnly && !study.constraints.some((constraint) => {
    const stiffness2 = elasticSupportStiffness(constraint);
    return stiffness2.normal > 0 && stiffness2.tangential > 0;
  })) {
    return { ok: false, reason: "An elastic support with only normal or only tangential stiffness cannot hold the part on its own. Give one elastic support both stiffnesses, or add a fixed support." };
  }
  if (!usesLoads) return { ok: true };
  if (study.type === "dynamic_structural" || study.type === "harmonic_response") {
    if (study.loads.some((load) => load.type === "bolt_preload")) return { ok: false, reason: "A bolt preload applies to static stress and buckling studies only." };
    if (study.loads.some((load) => load.type === "temperature")) return { ok: false, reason: "A temperature load is steady, so it applies to static stress and buckling studies only." };
    if (study.type === "harmonic_response" && study.loads.some((load) => load.type === "bearing_load")) return { ok: false, reason: "A bearing load can only push, so it cannot swing in a frequency response study. Use a force instead." };
  }
  if (study.loads.some((load) => load.type === "temperature") && assignedMaterials.some(({ material }) => material.thermalExpansionCoefficient === void 0)) {
    return { ok: false, reason: "A temperature load needs a material with a thermal expansion coefficient." };
  }
  const isDriven = study.loads.length === 0 && drivenByImposedMotion(study);
  if (!study.loads.length && !isDriven) return { ok: false, reason: "Nothing acts on the part. Add a load." };
  const reversed = reversedOneWayLoads(study)[0];
  if (reversed) return { ok: false, reason: reversed.message };
  const columns = loadColumns(study).filter(({ enabled }) => enabled);
  if (!columns.length) return { ok: false, reason: "Switch on a load case that has loads." };
  const hasNonzeroLoad = study.loads.some((load) => loadActs(load) && columns.some(({ factors }) => factors.has(load.id)));
  if (!hasNonzeroLoad && !isDriven) {
    return { ok: false, reason: "No load has a size and a direction yet. Give one to at least one load." };
  }
  return { ok: true };
}
function buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials = [], nodalTemperatures, loadedAs = study, meshedFor = study) {
  if (!displayModel?.dimensions) throw new Error("The size of this part is not known. Upload it again.");
  const actualMesh = actualCoreVolumeMeshArtifact(study);
  const material = materialForStudy(study, customMaterials);
  const criticalLayerAxis = inferGlobalCriticalPrintAxis(loadedAs, displayModel.faces.map((face) => ({
    entityId: face.id,
    center: face.center,
    ...face.area ? { areaM2: face.area * 1e-6 } : {}
  })), displayModel);
  const yields2 = study.type === "static_stress" && study.solverSettings.yielding === true;
  const coreMaterialFor = (resolution) => {
    const effective = effectiveMaterialProperties(resolution.material, resolution.parameters, {
      criticalLayerAxis
    });
    return {
      name: effective.id,
      type: "isotropicLinearElastic",
      youngModulus: effective.youngsModulus,
      poissonRatio: effective.poissonRatio,
      yieldStrength: effective.yieldStrength ?? resolution.material.yieldStrength,
      density: effective.density ?? resolution.material.density,
      thermalConductivity: effective.thermalConductivity ?? resolution.material.thermalConductivity,
      ...effective.thermalExpansionCoefficient === void 0 ? {} : { thermalExpansion: effective.thermalExpansionCoefficient },
      // Elastic, perfectly plastic: no stress above yield.
      ...yields2 ? { hardening: [[0, effective.yieldStrength]] } : {}
    };
  };
  const coreMaterial = coreMaterialFor(material);
  let model;
  let meshSource;
  let meshConnectivity;
  if (actualMesh?.model) {
    if (!hasActualCoreVolumeMesh(study, displayModel)) {
      throw new Error("The mesh does not fit this part, or its bodies are not joined. Generate the mesh again.");
    }
    model = cloneModelForLocalSolve(actualMesh.model);
    meshSource = "actual_volume_mesh";
    meshConnectivity = connectedComponentCountForActualArtifact(actualMesh) ? { connectedComponents: connectedComponentCountForActualArtifact(actualMesh) } : void 0;
  } else {
    if (isComplexGeometry(displayModel, study)) {
      if (hasMeshableGeometrySource(study, displayModel)) {
        throw new Error(
          "This part has no mesh yet. Generate the mesh first."
        );
      }
      throw new Error(OPENFEA_CORE_MESH_REQUIRED_REASON);
    }
    const mesh = tetMeshForDisplayModel(displayModel, meshedFor);
    model = volumeMeshToModelJson({
      nodes: { coordinates: solverFrameCoordinates(mesh.solverCoordinates, displayModel) },
      materials: [coreMaterial],
      elementBlocks: [{
        name: "structured-block-tet10",
        type: "Tet10",
        material: coreMaterial.name,
        connectivity: mesh.connectivity
      }],
      coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
      meshProvenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-local",
        resultSource: "computed",
        meshSource: "structured_block_core"
      }
    });
    model = { ...model, surfaceSets: displayFaceSurfaceSets(model.surfaceFacets ?? [], displayModel) };
    meshSource = "structured_block_core";
  }
  const perBodyMeshReason = perBodyMaterialMeshMismatch(study, model);
  if (perBodyMeshReason) throw new Error(perBodyMeshReason);
  const materials = [];
  const elementBlocks = model.elementBlocks.map((block) => {
    const bodyId = bodyIdFromElementBlockName(block.name);
    const assignment = bodyId === void 0 ? void 0 : materialAssignmentForBody(study.materialAssignments, bodyId);
    if (bodyId !== void 0 && !assignment) throw new Error(`${bodyLabelForId(bodyId)} has no material assigned. Choose a material for every body.`);
    const blockMaterial = addDistinctMaterial(
      materials,
      assignment ? coreMaterialFor(materialResolutionForAssignment(assignment, customMaterials)) : coreMaterial
    );
    return block.material === blockMaterial.name ? block : { ...block, material: blockMaterial.name };
  });
  model = {
    ...model,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    materials: materials.map((entry) => materialInModelUnits(entry, model.coordinateSystem?.solverUnits)),
    elementBlocks,
    meshProvenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-local",
      resultSource: "computed",
      meshSource
    },
    coordinateSystem: model.coordinateSystem ?? { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" }
  };
  const conditions = studyConditionsOnMesh(study, displayModel, {
    model,
    displayFrame: actualMesh?.displayFrame,
    payloadContacts: actualMesh?.payloadContacts,
    nodalTemperatures
  });
  const { boundaryConditions, loads, coreLoadNameByStudyLoadId } = conditions;
  if (!boundaryConditions.length) throw new Error(study.type === "steady_state_thermal" ? "A heat study needs a temperature or convection on at least one face." : "Nothing holds the part. Add a support.");
  if (STUDY_TYPES[study.type].usesLoads && study.type !== "steady_state_thermal" && !loads.length && !drivenByImposedMotion(study)) throw new Error("Nothing acts on the part. Add a load.");
  model = {
    ...model,
    surfaceSets: conditions.surfaceSets,
    elementSets: conditions.elementSets,
    nodeSets: conditions.nodeSets,
    boundaryConditions,
    loads,
    meshConnections: conditions.meshConnections,
    steps: localStepsForStudy(study, boundaryConditions.map((condition) => condition.name), coreLoadNameByStudyLoadId)
  };
  const validation = validateModelJson(model);
  if (!validation.ok) {
    const first = validation.errors[0];
    throw new Error(`The setup could not be turned into equations: ${first?.message ?? "unknown reason"}`);
  }
  return {
    model,
    coreLoadNameByStudyLoadId,
    meshSource,
    selectionMapping: conditions.selectionMapping,
    diagnosticsByLoadId: conditions.diagnosticsByLoadId,
    ...meshConnectivity ? { meshConnectivity } : {}
  };
}
function cloneModelForLocalSolve(model) {
  return {
    ...model,
    nodes: { coordinates: [...model.nodes.coordinates] },
    materials: model.materials.map((material) => ({ ...material })),
    elementBlocks: model.elementBlocks.map((block) => ({ ...block, connectivity: [...block.connectivity] })),
    nodeSets: model.nodeSets.map((set) => ({ name: set.name, nodes: [...set.nodes] })),
    elementSets: model.elementSets.map((set) => ({ name: set.name, elements: [...set.elements] })),
    surfaceFacets: model.surfaceFacets?.map((facet) => ({ ...facet, nodes: [...facet.nodes] })) ?? [],
    surfaceSets: model.surfaceSets?.map((set) => ({ name: set.name, facets: [...set.facets] })) ?? [],
    boundaryConditions: [],
    loads: [],
    steps: []
  };
}
function localStepsForStudy(study, boundaryConditions, coreLoadNameByStudyLoadId) {
  if (study.type === "unsupported") throw new Error("This version cannot solve the study.");
  if (study.type === "modal_analysis") {
    return [{ name: "modalStep", type: "modal", boundaryConditions, modeCount: modalSettingsForStudy(study).modeCount }];
  }
  if (study.type === "steady_state_thermal") {
    return [{ name: "thermalStep", type: "steadyStateThermal", boundaryConditions, loads: [...coreLoadNameByStudyLoadId.values()] }];
  }
  if (study.type === "linear_buckling" || study.type === "harmonic_response") {
    return [{ name: "loadStep", type: "staticLinear", boundaryConditions, loads: [...coreLoadNameByStudyLoadId.values()] }];
  }
  if (study.type !== "dynamic_structural") {
    return structuralLoadCases(study).map((loadCase) => ({
      name: `loadCase:${loadCase.id}`,
      type: "staticLinear",
      boundaryConditions,
      loads: loadCase.loadIds.flatMap((loadId) => {
        const name = coreLoadNameByStudyLoadId.get(loadId);
        return name ? [name] : [];
      })
    }));
  }
  const settings = dynamicSettingsForStudy(study);
  return structuralLoadCases(study).map((loadCase) => ({
    name: `loadCase:${loadCase.id}`,
    type: "dynamicLinear",
    boundaryConditions,
    loads: loadCase.loadIds.flatMap((loadId) => {
      const name = coreLoadNameByStudyLoadId.get(loadId);
      return name ? [name] : [];
    }),
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    loadProfile: settings.loadProfile,
    dampingRatio: settings.dampingRatio,
    ..."rayleighAlpha" in settings && typeof settings.rayleighAlpha === "number" ? { rayleighAlpha: settings.rayleighAlpha } : {},
    ..."rayleighBeta" in settings && typeof settings.rayleighBeta === "number" ? { rayleighBeta: settings.rayleighBeta } : {}
  }));
}
function structuralLoadCases(study) {
  return hasLoadCases(study) && study.loadCases?.length ? study.loadCases : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
}
function hasLoadCases(study) {
  return study.type === "static_stress" || study.type === "dynamic_structural";
}
function structuralLoadCombinations(study) {
  return hasLoadCases(study) ? study.loadCombinations ?? [] : [];
}
function modalSettingsForStudy(study) {
  const count2 = Number(study.solverSettings.modeCount);
  return {
    ...study.solverSettings,
    modeCount: Number.isInteger(count2) ? Math.min(MAX_MODE_COUNT2, Math.max(1, count2)) : 6
  };
}
function dynamicSettingsForStudy(study) {
  const raw = study.solverSettings;
  const timeStep = finiteOr2(raw.timeStep, DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS);
  return {
    backend: "opencae_core_local",
    fidelity: raw.fidelity ?? "standard",
    startTime: finiteOr2(raw.startTime, 0),
    endTime: finiteOr2(raw.endTime, 0.1),
    timeStep,
    outputInterval: outputIntervalFor(timeStep, Number.isFinite(raw.outputInterval) ? raw.outputInterval : void 0),
    dampingRatio: finiteOr2(raw.dampingRatio, 0.02),
    integrationMethod: "newmark_average_acceleration",
    loadProfile: isDynamicLoadProfile(raw.loadProfile) ? raw.loadProfile : "ramp",
    ...raw.allowFreeMotion === true ? { allowFreeMotion: true } : {}
  };
}
function materialInModelUnits(material, solverUnits) {
  if (solverUnits !== "mm-N-s-MPa") return material;
  return {
    ...material,
    youngModulus: material.youngModulus / 1e6,
    ...material.yieldStrength !== void 0 ? { yieldStrength: material.yieldStrength / 1e6 } : {},
    ...material.density !== void 0 ? { density: material.density / 1e12 } : {},
    ...material.thermalConductivity !== void 0 ? { thermalConductivity: material.thermalConductivity / 1e3 } : {},
    ...material.hardening ? { hardening: material.hardening.map(([strain, stress]) => [strain, stress / 1e6]) } : {}
  };
}
function materialForStudy(study, customMaterials = []) {
  const assignment = materialAssignmentForBody(study.materialAssignments, void 0) ?? study.materialAssignments[0];
  if (!assignment) throw new Error("Choose what the part is made of.");
  return materialResolutionForAssignment(assignment, customMaterials);
}
function materialResolutionForAssignment(assignment, customMaterials) {
  return {
    material: resolveMaterial(assignment.materialId, customMaterials),
    parameters: assignment.parameters ?? {}
  };
}
function perBodyMaterialMeshMismatch(study, model) {
  if (!bodiesDifferInMaterial(study.materialAssignments)) return void 0;
  const mixed = actualCoreVolumeMeshArtifact(study)?.meshConnectivity?.joinedBodies?.find((bodies) => bodiesDifferInMaterial(bodies.flatMap((body) => materialAssignmentForBody(study.materialAssignments, `step-object-${body + 1}`) ?? [])));
  if (mixed) {
    return `The bodies ${mixed.map((body) => body + 1).join(", ")} overlap and were joined into one for the mesh, so they cannot have different materials. Give them the same material, or remove the overlap in your CAD program.`;
  }
  if (model.elementBlocks.some((block) => bodyIdFromElementBlockName(block.name) !== void 0)) return void 0;
  return "The mesh was generated before the bodies had their own materials. Generate the mesh again so each body carries its material.";
}
var NODES_PER_ELEMENT2 = { Tet4: 4, Tet10: 10 };
function meshStatisticsForCoreModel(coreModel) {
  const model = coreModel.model;
  const nodes = Math.floor(model.nodes.coordinates.length / 3);
  const elements = model.elementBlocks.reduce((sum, block) => sum + Math.floor(block.connectivity.length / (NODES_PER_ELEMENT2[block.type] ?? 4)), 0);
  const totalDofs = nodes * 3;
  const structuralStep = model.steps.find((step) => step.type === "staticLinear" || step.type === "dynamicLinear" || step.type === "modal");
  const activeBoundaryConditions = new Set(structuralStep?.boundaryConditions ?? []);
  const nodeSetByName = new Map(model.nodeSets.map((nodeSet) => [nodeSet.name, nodeSet.nodes]));
  const surfaceSetByName = new Map((model.surfaceSets ?? []).map((surfaceSet) => [surfaceSet.name, surfaceSet.facets]));
  const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet.nodes]));
  const componentIndex = /* @__PURE__ */ new Map([["x", 0], ["y", 1], ["z", 2]]);
  const constrained = /* @__PURE__ */ new Set();
  for (const boundaryCondition of model.boundaryConditions) {
    if (!activeBoundaryConditions.has(boundaryCondition.name)) continue;
    if (boundaryCondition.type === "elasticSupport" || boundaryCondition.type === "convection") continue;
    const constrainedNodes = typeof boundaryCondition.nodeSet === "string" ? nodeSetByName.get(boundaryCondition.nodeSet) : boundaryCondition.type === "fixed" && typeof boundaryCondition.surfaceSet === "string" ? [...new Set((surfaceSetByName.get(boundaryCondition.surfaceSet) ?? []).flatMap((facetId) => Array.from(facetById.get(facetId) ?? [])))] : void 0;
    if (!constrainedNodes) continue;
    const components = boundaryCondition.type === "fixed" ? boundaryCondition.components : boundaryCondition.type === "prescribedDisplacement" ? [boundaryCondition.component] : [];
    for (const node of constrainedNodes) {
      for (const component of components) {
        const index = componentIndex.get(component);
        if (index === void 0) continue;
        constrained.add(node * 3 + index);
      }
    }
  }
  const constrainedDofs = constrained.size;
  return {
    nodes,
    elements,
    totalDofs,
    constrainedDofs,
    freeDofs: Math.max(0, totalDofs - constrainedDofs),
    representativeElementSizeMm: representativeElementSizeMm(model)
  };
}
function representativeElementSizeMm(model) {
  const coordinates = model.nodes.coordinates;
  const lengthScale = (model.coordinateSystem?.solverUnits ?? "m-N-s-Pa").startsWith("m-") ? 1e3 : 1;
  const cornerEdges = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  let total2 = 0;
  let count2 = 0;
  for (const block of model.elementBlocks) {
    const nodesPerElement3 = NODES_PER_ELEMENT2[block.type] ?? 4;
    for (let offset = 0; offset + nodesPerElement3 <= block.connectivity.length; offset += nodesPerElement3) {
      for (const [leftLocal, rightLocal] of cornerEdges) {
        const left = block.connectivity[offset + leftLocal];
        const right = block.connectivity[offset + rightLocal];
        if (left === void 0 || right === void 0) continue;
        const dx = (coordinates[right * 3] ?? Number.NaN) - (coordinates[left * 3] ?? Number.NaN);
        const dy = (coordinates[right * 3 + 1] ?? Number.NaN) - (coordinates[left * 3 + 1] ?? Number.NaN);
        const dz = (coordinates[right * 3 + 2] ?? Number.NaN) - (coordinates[left * 3 + 2] ?? Number.NaN);
        const length2 = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(length2) || length2 <= 0) continue;
        total2 += length2;
        count2 += 1;
      }
    }
  }
  return count2 ? total2 / count2 * lengthScale : Number.EPSILON;
}
function tetMeshForDisplayModel(displayModel, study) {
  const dimensions = displayModel.dimensions;
  if (!dimensions) throw new Error("The size of this part is not known. Upload it again.");
  const [physicalX, physicalY, physicalZ] = dimensionMeters(dimensions);
  const [cellsX, cellsY, cellsZ] = blockDivisionsForSolve([physicalX, physicalY, physicalZ], study);
  const solverCoordinates = [];
  const nodeIndex = (i, j, k) => i + (cellsX + 1) * (j + (cellsY + 1) * k);
  for (let k = 0; k <= cellsZ; k += 1) {
    const tz = k / cellsZ;
    for (let j = 0; j <= cellsY; j += 1) {
      const ty = j / cellsY;
      for (let i = 0; i <= cellsX; i += 1) {
        const tx = i / cellsX;
        solverCoordinates.push(tx * physicalX, ty * physicalY, tz * physicalZ);
      }
    }
  }
  const connectivity = [];
  const addTet = (a, b, c, d) => {
    const signedVolume = signedTetVolume(solverCoordinates, a, b, c, d);
    if (Math.abs(signedVolume) <= 1e-18) return;
    if (signedVolume > 0) {
      connectivity.push(a, b, c, d);
    } else {
      connectivity.push(b, a, c, d);
    }
  };
  for (let k = 0; k < cellsZ; k += 1) {
    for (let j = 0; j < cellsY; j += 1) {
      for (let i = 0; i < cellsX; i += 1) {
        const n000 = nodeIndex(i, j, k);
        const n100 = nodeIndex(i + 1, j, k);
        const n010 = nodeIndex(i, j + 1, k);
        const n110 = nodeIndex(i + 1, j + 1, k);
        const n001 = nodeIndex(i, j, k + 1);
        const n101 = nodeIndex(i + 1, j, k + 1);
        const n011 = nodeIndex(i, j + 1, k + 1);
        const n111 = nodeIndex(i + 1, j + 1, k + 1);
        addTet(n000, n100, n110, n111);
        addTet(n000, n110, n010, n111);
        addTet(n000, n010, n011, n111);
        addTet(n000, n011, n001, n111);
        addTet(n000, n001, n101, n111);
        addTet(n000, n101, n100, n111);
      }
    }
  }
  const tet4Elements = [];
  for (let offset = 0; offset < connectivity.length; offset += 4) {
    tet4Elements.push(connectivity.slice(offset, offset + 4));
  }
  const elevated = elevateTet4MeshToTet10({ coordinates: solverCoordinates, elements: tet4Elements });
  return {
    solverCoordinates: elevated.coordinates,
    connectivity: elevated.elements.flat()
  };
}
function solverFrameCoordinates(displayFrameCoordinates, displayModel) {
  if (!displayModelUsesUprightSolverFrame(displayModel)) return displayFrameCoordinates;
  const widthMeters = dimensionMeters(displayModel.dimensions)[2];
  const coordinates = new Array(displayFrameCoordinates.length);
  for (let index = 0; index < displayFrameCoordinates.length; index += 3) {
    coordinates[index] = displayFrameCoordinates[index] ?? 0;
    coordinates[index + 1] = widthMeters - (displayFrameCoordinates[index + 2] ?? 0);
    coordinates[index + 2] = displayFrameCoordinates[index + 1] ?? 0;
  }
  return coordinates;
}
var LOCAL_CELLS_ACROSS_MIN_DIMENSION = {
  coarse: 2,
  medium: 3,
  fine: 4,
  ultra: 5
};
var LOCAL_MAX_DIVISIONS_PER_AXIS = 32;
var LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET = 8e3;
function typedSizeNodeBudget([x, y, z], study) {
  return Math.floor(structuralDofBudget({ volume: x * y * z, surfaceArea: 2 * (x * y + y * z + x * z), diagonal: Math.hypot(x, y, z) }, studySolver(study)) / 3);
}
function blockGridForDimensions(dimensions, study) {
  const { preset, targetSizeMm } = study.meshSettings;
  const typed = targetSizeMm === void 0 ? null : divisionsForTypedSize(dimensions, targetSizeMm / 1e3, typedSizeNodeBudget(dimensions, study));
  const divisions = typed?.divisions ?? meshDivisionsForDimensions(dimensions, preset, LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET);
  return {
    divisions,
    nodes: tet10GridNodes(divisions),
    elements: 6 * divisions[0] * divisions[1] * divisions[2],
    cellSizeMm: Math.max(...dimensions.map((dimension, axis) => dimension / divisions[axis])) * 1e3,
    ...typed && typed.requestedNodes > typed.maxNodes ? { coarsened: { requestedSizeMm: targetSizeMm, requestedNodes: typed.requestedNodes, maxNodes: typed.maxNodes } } : {}
  };
}
function blockDivisionsForSolve(dimensions, study) {
  return divisionsOfTypedMesh(dimensions, study.meshSettings) ?? blockGridForDimensions(dimensions, study).divisions;
}
function divisionsOfTypedMesh(dimensions, { status, targetSizeMm, summary }) {
  const { requestedMeshSizeMm, actualMeshSizeMm } = summary?.density ?? {};
  if (status !== "complete" || targetSizeMm === void 0 || requestedMeshSizeMm !== targetSizeMm || typeof actualMeshSizeMm !== "number") return null;
  const divisions = divisionsAtSize(dimensions, actualMeshSizeMm / 1e3);
  const nodes = tet10GridNodes(divisions);
  return nodes === summary?.nodes && 3 * nodes <= LARGEST_MODEL_DOFS.multigrid ? divisions : null;
}
function divisionsAtSize(dimensions, size) {
  return dimensions.map((dimension) => Math.max(2, Math.ceil(dimension / size - 1e-9)));
}
function divisionsForTypedSize(dimensions, requestedSize, maxNodes) {
  let size = requestedSize;
  let divisions = divisionsAtSize(dimensions, size);
  const requestedNodes = tet10GridNodes(divisions);
  while (tet10GridNodes(divisions) > maxNodes) {
    size *= Math.max(1.01, Math.cbrt(tet10GridNodes(divisions) / maxNodes));
    divisions = divisionsAtSize(dimensions, size);
  }
  return { divisions, requestedNodes, maxNodes };
}
function tet10GridNodes([x, y, z]) {
  return (2 * x + 1) * (2 * y + 1) * (2 * z + 1);
}
function meshDivisionsForDimensions(dimensions, preset, nodeBudget) {
  const positiveDims = dimensions.map((value) => Number.isFinite(value) && value > 0 ? value : 1);
  const cellsAcross = LOCAL_CELLS_ACROSS_MIN_DIMENSION[preset] ?? LOCAL_CELLS_ACROSS_MIN_DIMENSION.medium;
  const targetCellSize = Math.min(...positiveDims) / cellsAcross;
  const divisions = positiveDims.map(
    (dimension) => Math.min(Math.max(Math.round(dimension / targetCellSize), 2), LOCAL_MAX_DIVISIONS_PER_AXIS)
  );
  while (tet10GridNodes(divisions) > nodeBudget && divisions.some((value) => value > 2)) {
    const scale4 = Math.cbrt(nodeBudget / tet10GridNodes(divisions));
    let shrunk = false;
    for (let axis = 0; axis < 3; axis += 1) {
      const next = Math.max(Math.floor(divisions[axis] * scale4), 2);
      if (next < divisions[axis]) shrunk = true;
      divisions[axis] = next;
    }
    if (!shrunk) break;
  }
  return divisions;
}
function signedTetVolume(coordinates, a, b, c, d) {
  const ax = coordinates[a * 3] ?? 0;
  const ay = coordinates[a * 3 + 1] ?? 0;
  const az = coordinates[a * 3 + 2] ?? 0;
  const bax = (coordinates[b * 3] ?? 0) - ax;
  const bay = (coordinates[b * 3 + 1] ?? 0) - ay;
  const baz = (coordinates[b * 3 + 2] ?? 0) - az;
  const cax = (coordinates[c * 3] ?? 0) - ax;
  const cay = (coordinates[c * 3 + 1] ?? 0) - ay;
  const caz = (coordinates[c * 3 + 2] ?? 0) - az;
  const dax = (coordinates[d * 3] ?? 0) - ax;
  const day = (coordinates[d * 3 + 1] ?? 0) - ay;
  const daz = (coordinates[d * 3 + 2] ?? 0) - az;
  return (bax * (cay * daz - caz * day) - bay * (cax * daz - caz * dax) + baz * (cax * day - cay * dax)) / 6;
}
function coreCloudGeometryFromUnknown(value) {
  if (!value || typeof value !== "object") return null;
  const raw = value;
  if (!isCoreCloudGeometryKind(raw.kind)) return null;
  const descriptor = recordOrUndefined(raw.descriptor) ?? recordOrUndefined(raw.geometryDescriptor);
  return {
    kind: raw.kind,
    ...isCoreCloudSampleId(raw.sampleId) ? { sampleId: raw.sampleId } : {},
    ...isCoreCloudGeometryFormat(raw.format) ? { format: raw.format } : {},
    ...typeof raw.filename === "string" && raw.filename ? { filename: raw.filename } : {},
    ...typeof raw.contentBase64 === "string" && raw.contentBase64 ? { contentBase64: raw.contentBase64 } : {},
    ...raw.units === "m" ? { units: "m" } : { units: "mm" },
    ...descriptor ? { descriptor } : {}
  };
}
function isCoreCloudGeometryKind(value) {
  return value === "sample_procedural" || value === "uploaded_cad" || value === "uploaded_mesh" || value === "structured_block";
}
function isCoreCloudSampleId(value) {
  return value === "cantilever" || value === "beam" || value === "bracket";
}
function isCoreCloudGeometryFormat(value) {
  return value === "step" || value === "stl" || value === "obj" || value === "msh" || value === "json";
}
function recordOrUndefined(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function isBracketDemoGeometry(study, displayModel) {
  const text = `${displayModelText(displayModel)} ${study.geometryScope.map((scope) => scope.label).join(" ")}`;
  return /\bbracket\b/i.test(text) && /\b(gusset|rib|upright|mounting|hole|holes)\b/i.test(text);
}
function selectionSurfaceDescriptor(study, role, fallbackSelectionRef) {
  const item = role === "fixed" ? study.constraints.find((constraint) => constraint.type === "fixed") : study.loads[0];
  const selection = item?.selectionRef ? study.namedSelections.find((candidate) => candidate.id === item.selectionRef) : void 0;
  const face = selection?.geometryRefs.find((ref) => ref.entityType === "face");
  return {
    selectionRef: item?.selectionRef ?? fallbackSelectionRef,
    sourceFaceId: face?.entityId,
    name: role === "fixed" ? "fixed_support" : "load_surface"
  };
}
function displayModelText(displayModel) {
  return [
    displayModel.id,
    displayModel.name,
    ...displayModel.faces.flatMap((face) => [face.id, face.label])
  ].join(" ").toLowerCase();
}
function hasActualCoreVolumeMeshForDisplay(displayModel) {
  const candidate = displayModel.actualCoreMesh;
  return Boolean(candidate);
}
function actualCoreVolumeMeshArtifact(study) {
  const summary = study.meshSettings.summary;
  const artifacts = summary?.artifacts;
  const raw = artifacts?.actualCoreModel ?? artifacts?.coreModel ?? artifacts?.volumeMesh;
  if (!raw || typeof raw !== "object") return null;
  const model = "model" in raw ? raw.model : raw;
  if (!isOpenFeaModelJson(model)) return null;
  return {
    model,
    displayFrame: displayFrameFromUnknown(raw.displayFrame),
    payloadContacts: payloadContactsFromUnknown(raw.payloadContacts),
    ...artifacts?.meshConnectivity ? { meshConnectivity: artifacts.meshConnectivity } : {}
  };
}
function displayFrameFromUnknown(value) {
  const raw = value;
  const offset = vector3(raw?.offset);
  return offset && finitePositive2(raw?.scale) ? { scale: raw.scale, offset } : void 0;
}
function payloadContactsFromUnknown(value) {
  return Array.isArray(value) ? value.filter((entry) => ["loadId", "payloadKey", "faceId"].every((key) => typeof entry?.[key] === "string")) : [];
}
function meshSourceForActualArtifact(artifact) {
  return artifact.model.meshProvenance?.meshSource;
}
function connectedComponentCountForActualArtifact(artifact) {
  const components = connectedComponents({ elementBlocks: artifact.model.elementBlocks });
  return components.componentCount;
}
function isOpenFeaModelJson(value) {
  if (!value || typeof value !== "object") return false;
  const model = value;
  return model.schema === "opencae.model" && Array.isArray(model.nodes?.coordinates) && Array.isArray(model.materials) && Array.isArray(model.elementBlocks) && Array.isArray(model.nodeSets) && Array.isArray(model.boundaryConditions) && Array.isArray(model.loads) && Array.isArray(model.steps);
}
function positiveDimensions(dimensions) {
  return Boolean(dimensions && finitePositive2(dimensions.x) && finitePositive2(dimensions.y) && finitePositive2(dimensions.z));
}
function finitePositive2(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function finiteOr2(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function isDynamicLoadProfile(value) {
  return value === "ramp" || value === "step" || value === "quasi_static" || value === "sinusoidal";
}

// libs/openfea-core-adapter/src/solve.ts
function trySolveOpenFeaCoreStudy({ study, sourceStudies = [], runId, displayModel, customMaterials = [], hooks, kernel, onVariantComplete }) {
  const eligibility = openFeaCoreEligibility(study, displayModel, void 0, customMaterials);
  if (!eligibility.ok) return eligibility;
  try {
    const kernelOptions = { hooks, kernel };
    if (study.type === "steady_state_thermal") {
      const coreBuild2 = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials);
      const solved3 = solveThermalModelWithCorePipeline({ model: coreBuild2.model, limits: BROWSER_SOLVE_LIMITS, ...kernelOptions });
      return solved3.ok ? thermalOutcome(coreBuild2, solved3.result, runId) : solveFailure(solved3.error);
    }
    const sources = temperaturesFromThermalStudies(study, sourceStudies, displayModel, customMaterials, kernelOptions);
    if (!sources.ok) return sources;
    const structuralBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials, sources.nodalTemperatures);
    const coreBuild = { ...structuralBuild, diagnosticsByLoadId: new Map([...structuralBuild.diagnosticsByLoadId, ...sources.warningsByLoadId]) };
    if (study.type === "static_stress") {
      const loadCases = structuralLoadCases(study);
      const enabledCombinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
      const requiredCaseIds = /* @__PURE__ */ new Set([
        ...loadCases.filter((loadCase) => loadCase.enabled).map((loadCase) => loadCase.id),
        ...enabledCombinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId))
      ]);
      const solveCases = loadCases.filter((loadCase) => requiredCaseIds.has(loadCase.id));
      const solved3 = solveStaticVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: solveCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id), isPart: !loadCase.enabled })),
        combinations: enabledCombinations.map((combination) => ({ id: combination.id, factors: combination.factors })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel
      });
      if (!solved3.ok) return solveFailure(solved3.error);
      const caseById = new Map(loadCases.map((loadCase) => [loadCase.id, loadCase]));
      const combinationById = new Map(enabledCombinations.map((combination) => [combination.id, combination]));
      const variants = [
        ...solved3.cases.map((entry) => runVariantFromCoreResult({
          id: `case:${entry.id}`,
          name: caseById.get(entry.id)?.name ?? entry.id,
          kind: "case",
          caseId: entry.id,
          result: entry.result,
          runId,
          loadDiagnostics: loadDiagnosticsForCases(coreBuild, caseById.get(entry.id)),
          appliedForce: appliedForceMagnitude(coreBuild.model, [{ caseId: entry.id, factor: 1 }])
        })),
        ...solved3.combinations.map((entry) => runVariantFromCoreResult({
          id: `combination:${entry.id}`,
          name: combinationById.get(entry.id)?.name ?? entry.id,
          kind: "combination",
          combinationId: entry.id,
          result: entry.result,
          runId,
          loadDiagnostics: loadDiagnosticsForCases(coreBuild, ...(combinationById.get(entry.id)?.factors ?? []).map(({ caseId, factor }) => factor !== 0 ? caseById.get(caseId) : void 0)),
          appliedForce: appliedForceMagnitude(coreBuild.model, combinationById.get(entry.id)?.factors ?? [])
        }))
      ];
      if (variants.length > 1) variants.push(staticEnvelopeVariant(variants, runId));
      const active = variants[0];
      if (!active) return { ok: false, code: "missing-load-cases", reason: "Switch on a load case that has loads." };
      const results = [...solved3.cases, ...solved3.combinations].map(({ result: result2 }) => result2);
      return {
        ok: true,
        solverBackend: solverOf(active.summary, study),
        result: {
          summary: active.summary,
          fields: active.fields,
          variants,
          activeVariantId: active.id,
          surfaceMesh: results[0]?.surfaceMesh,
          ...volumeOf(results[0]?.volume, active),
          diagnostics: results.flatMap(({ diagnostics }) => diagnostics),
          ...elementPeaksOf(results.map((result2, index) => [variants[index].id, result2])),
          artifacts: {
            ...results[0]?.artifacts ?? {},
            ...coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {},
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    if (study.type === "dynamic_structural") {
      const loadCases = structuralLoadCases(study).filter((loadCase) => loadCase.enabled);
      let firstCompleted;
      const solved3 = solveDynamicVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: loadCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id) })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel,
        onCaseComplete: (entry) => {
          const loadCase = loadCases.find((candidate) => candidate.id === entry.id);
          const variant = runVariantFromCoreResult({
            id: `case:${entry.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: entry.id,
            result: entry.result,
            runId,
            loadDiagnostics: loadDiagnosticsForCases(coreBuild, loadCase)
          });
          if (!firstCompleted) firstCompleted = variant;
          onVariantComplete?.(variant, entry.result);
        }
      });
      if (!solved3.ok) return solveFailure(solved3.error);
      const active = firstCompleted;
      const firstCore = solved3.cases[0]?.result;
      if (!active || !firstCore) return { ok: false, code: "missing-load-cases", reason: "Switch on a load case that has loads." };
      return {
        ok: true,
        solverBackend: "opencae-core-mdof-tet",
        result: {
          summary: active.summary,
          fields: active.fields,
          variants: [active],
          variantRefs: loadCases.map((loadCase) => ({
            id: `case:${loadCase.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: loadCase.id,
            persistedSeparately: true
          })),
          activeVariantId: active.id,
          surfaceMesh: firstCore.surfaceMesh,
          ...volumeOf(firstCore.volume, active),
          diagnostics: firstCore.diagnostics,
          ...elementPeaksOf([[active.id, firstCore]]),
          artifacts: {
            ...firstCore.artifacts ?? {},
            ...coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {},
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    const solved2 = solveStudyModelWithCorePipeline({
      model: coreBuild.model,
      analysisType: study.type,
      solverSettings: pipelineSolverSettingsForStudy(study),
      limits: BROWSER_SOLVE_LIMITS,
      hooks,
      kernel
    });
    if (!solved2.ok) return solveFailure(solved2.error);
    const { volume, ...result } = solved2.result;
    return {
      ok: true,
      solverBackend: solverOf(result.summary, study),
      result: {
        ...result,
        ...volume ? { volumeMesh: volume.mesh, volumeStates: volume.states } : {},
        summary: { ...result.summary, diagnostics: [...solverWarnings(result.diagnostics ?? []), ...new Set([...coreBuild.diagnosticsByLoadId.values()].flat())] },
        artifacts: {
          ...result.artifacts ?? {},
          ...coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {},
          meshStatistics: meshStatisticsForCoreModel(coreBuild)
        }
      }
    };
  } catch (error) {
    const outOfMemory = outOfMemoryError(error);
    if (outOfMemory) return solveFailure(outOfMemory);
    return { ok: false, reason: error instanceof Error ? error.message : "The run failed." };
  }
}
function solveFailure(error, prefix = "") {
  return { ok: false, code: error.code, reason: error.code === "cancelled" ? "The run was stopped." : `${prefix}${error.message}` };
}
function elementPeaksOf(results) {
  const known = results.flatMap(([id, { elementPeaks }]) => elementPeaks ? [[id, elementPeaks]] : []);
  return known.length ? { elementPeaks: Object.fromEntries(known) } : {};
}
function volumeOf(volume, active) {
  return volume && active.volumeStates ? { volumeMesh: volume.mesh, volumeStates: active.volumeStates } : {};
}
function solverOf(summary, study) {
  return summary.provenance?.solver ?? STUDY_TYPES[study.type].solver?.id ?? "opencae-core-sparse-tet";
}
function temperaturesFromThermalStudies(study, sourceStudies, displayModel, customMaterials, options) {
  const nodalTemperatures = /* @__PURE__ */ new Map();
  const warningsBySourceId = /* @__PURE__ */ new Map();
  for (const load of study.loads) {
    const sourceId = thermalSourceOf(load);
    if (sourceId === void 0 || nodalTemperatures.has(sourceId)) continue;
    const source = sourceStudies.find((candidate) => candidate.id === sourceId);
    if (source?.type !== "steady_state_thermal") {
      return { ok: false, reason: `${loadLabel(study, load)}: the heat study it takes its temperatures from no longer exists. Choose another one or enter a temperature.` };
    }
    const onThisMesh = { ...source, meshSettings: study.meshSettings };
    const eligibility = openFeaCoreEligibility(onThisMesh, displayModel, void 0, customMaterials);
    if (!eligibility.ok) return { ok: false, reason: `${loadLabel(study, load)}: ${source.name} cannot be solved. ${eligibility.reason}` };
    const { model } = buildOpenFeaCoreModelForStudy(onThisMesh, displayModel, customMaterials, void 0, void 0, study);
    const solved2 = solveThermalModelWithCorePipeline({ model, limits: BROWSER_SOLVE_LIMITS, ...options });
    if (!solved2.ok) return solveFailure(solved2.error, `${source.name} could not be solved: `);
    nodalTemperatures.set(sourceId, Array.from(solved2.result.nodalTemperatures));
    warningsBySourceId.set(sourceId, solverWarnings(solved2.result.diagnostics).map((warning) => ({ ...warning, message: `${source.name}: ${warning.message}` })));
  }
  const loads = STUDY_TYPES[study.type].usesLoads ? study.loads : [];
  const warningsByLoadId = new Map(loads.flatMap((load) => {
    const warnings = warningsBySourceId.get(thermalSourceOf(load) ?? "");
    return warnings ? [[load.id, warnings]] : [];
  }));
  return { ok: true, nodalTemperatures, warningsByLoadId };
}
function thermalOutcome(coreBuild, { summary, fields, surfaceMesh, volume, diagnostics, provenance }, runId) {
  const warnings = solverWarnings(diagnostics);
  const surfaceMeshRef = `${runId}-surface`;
  return {
    ok: true,
    solverBackend: provenance.solver,
    result: {
      summary: { ...summary, ...warnings.length ? { diagnostics: warnings } : {} },
      fields: fields.map((field2) => ({ ...field2, id: `${runId}-${field2.id}`, runId, surfaceMeshRef, provenance })),
      surfaceMesh: { ...surfaceMesh, id: surfaceMeshRef },
      ...volume ? { volumeMesh: volume.mesh, volumeStates: volume.states } : {},
      diagnostics,
      artifacts: { ...coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}, meshStatistics: meshStatisticsForCoreModel(coreBuild) }
    }
  };
}
function pipelineSolverSettingsForStudy(study) {
  if (study.type === "modal_analysis") {
    return { ...study.solverSettings, modeCount: modalSettingsForStudy(study).modeCount };
  }
  if (study.type !== "dynamic_structural") return { ...study.solverSettings };
  const settings = dynamicSettingsForStudy(study);
  return {
    ...study.solverSettings,
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    dampingRatio: settings.dampingRatio,
    loadProfile: dynamicLoadProfileForCore(settings.loadProfile)
  };
}
function coreStepIndexForLoadCase(model, caseId) {
  const index = model.steps.findIndex((step) => step.name === `loadCase:${caseId}`);
  if (index < 0) throw new Error(`OpenFEA Core model is missing the step for load case ${caseId}.`);
  return index;
}
function solverWarnings(entries) {
  const warnings = /* @__PURE__ */ new Map();
  const add2 = (id, message) => {
    if (typeof message === "string" && message) warnings.set(message, solverWarning(id, message));
  };
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { id, partialConvergenceWarning, trueRelativeResidual, precisionLimitWarning, unconstrainedMotionWarning, linearSolver } = entry;
    const negligible = typeof trueRelativeResidual === "number" && trueRelativeResidual <= SIGNIFICANT_RELATIVE_RESIDUAL;
    if (id !== "modal-solve-diagnostics" && !negligible) add2("partial-convergence", partialConvergenceWarning);
    add2("modal-precision-limit", precisionLimitWarning);
    add2("unconstrained-motion", unconstrainedMotionWarning ?? linearSolver?.unconstrainedMotionWarning);
    if (linearSolver?.fallbackReason === "factor-exceeds-memory") {
      add2("iterative-solver", `${directSolverShortage(linearSolver)} An iterative solver was used instead. It is slower and less accurate on slender parts. To avoid it, use ${SMALLER_MESH}.`);
    }
    if (linearSolver?.fallbackReason === "kernel-fault") {
      const substitute = linearSolver.method === "iterative" ? "A simpler one was used instead. It is slower and less accurate on slender parts." : "Another one, just as accurate, was used instead.";
      add2("kernel-fault", `The solver stopped because of a fault in OpenFEA, not in your setup. ${substitute} Please report it: ${linearSolver.fallbackDetail ?? "no details"}`);
    }
  }
  return [...warnings.values()];
}
function directSolverShortage({ requiredBytes, availableBytes }) {
  return requiredBytes && availableBytes ? `The direct solver needs about ${(requiredBytes / 1e9).toFixed(1)} GB of memory for this mesh, and this browser can use ${(availableBytes / 1e9).toFixed(1)} GB for it.` : "The browser did not give the direct solver the memory it needs for this mesh.";
}
function solverWarning(id, message) {
  return { id, severity: "warning", source: "solver", message, suggestedActions: [] };
}
function loadDiagnosticsForCases(coreBuild, ...loadCases) {
  const loadIds = new Set(loadCases.flatMap((loadCase) => loadCase?.loadIds ?? []));
  return [...new Set([...loadIds].flatMap((loadId) => coreBuild.diagnosticsByLoadId.get(loadId) ?? []))];
}
function appliedForceMagnitude(model, factors) {
  let total2 = 0;
  for (const { caseId, factor } of factors) {
    if (factor === 0) continue;
    const step = model.steps[coreStepIndexForLoadCase(model, caseId)];
    const moved = model.boundaryConditions.some((condition) => condition.type === "prescribedDisplacement" && condition.value !== 0 && step.boundaryConditions.includes(condition.name));
    const applied = assembleNodalLoadVectorWithDiagnostics(model, "loads" in step ? step.loads : []).diagnostics.perLoad;
    if (moved || applied.some((load) => load.type === "temperature" || load.type === "equivalentBoltPreload")) return void 0;
    for (const load of applied) {
      const source = model.loads.find(({ name }) => name === load.name);
      const force = source?.type === "pressure" ? Math.abs(source.pressure) * (load.surfaceArea ?? 0) : load.totalAppliedForceMagnitude;
      total2 += Math.abs(factor) * force;
    }
  }
  return total2;
}
function runVariantFromCoreResult({ id, name, kind, caseId, combinationId, result, runId, loadDiagnostics, appliedForce }) {
  const diagnostics = [...solverWarnings(result.diagnostics), ...loadDiagnostics];
  return {
    id,
    name,
    kind,
    ...caseId ? { caseId } : {},
    ...combinationId ? { combinationId } : {},
    summary: {
      ...result.summary,
      // Loads that cancel leave no factor, and a project takes no result without the number.
      safetyFactor: result.summary.safetyFactor ?? 0,
      ...appliedForce !== void 0 ? { loadSummary: { appliedLoadMagnitude: appliedForce } } : {},
      ...diagnostics.length ? { diagnostics } : {}
    },
    fields: result.fields.map((field2) => ({ ...field2, runId, variantId: id })),
    ...result.volume ? { volumeStates: result.volume.states } : {}
  };
}
var ENVELOPE_WARNING_IDS = /* @__PURE__ */ new Set(["partial-convergence", "iterative-solver", "kernel-fault"]);
function staticEnvelopeVariant(variants, runId) {
  if (!variants.length) throw new Error("A static envelope requires at least one case or combination.");
  const stressFields = variants.map((variant) => variant.fields.find(
    (field2) => field2.type === "stress" && field2.location === "node" && (field2.component === void 0 || field2.component === "von_mises")
  ));
  const displacementFields = variants.map((variant) => variant.fields.find((field2) => field2.type === "displacement" && field2.location === "node"));
  const stressLength = stressFields[0]?.values.length ?? 0;
  const displacementLength = displacementFields[0]?.values.length ?? 0;
  if (!stressLength || !displacementLength || stressFields.some((field2) => field2?.values.length !== stressLength) || displacementFields.some((field2) => field2?.values.length !== displacementLength)) {
    throw new Error("Static envelope fields must share aligned surface stress and displacement arrays.");
  }
  const stress = new Array(stressLength).fill(Number.NEGATIVE_INFINITY);
  const stressGoverning = new Array(stressLength).fill(0);
  for (let variantIndex = 0; variantIndex < stressFields.length; variantIndex += 1) {
    const values = stressFields[variantIndex].values;
    for (let node = 0; node < values.length; node += 1) {
      if (values[node] > stress[node]) {
        stress[node] = values[node];
        stressGoverning[node] = variantIndex;
      }
    }
  }
  const displacement2 = new Array(displacementLength).fill(0);
  const displacementVectors = new Array(displacementLength).fill([0, 0, 0]);
  const displacementGoverning = new Array(displacementLength).fill(0);
  for (let variantIndex = 0; variantIndex < displacementFields.length; variantIndex += 1) {
    const field2 = displacementFields[variantIndex];
    for (let node = 0; node < field2.values.length; node += 1) {
      const vector2 = field2.vectors?.[node] ?? [0, 0, 0];
      const magnitude = Math.hypot(vector2[0], vector2[1], vector2[2]);
      if (magnitude > displacement2[node]) {
        displacement2[node] = magnitude;
        displacementVectors[node] = [...vector2];
        displacementGoverning[node] = variantIndex;
      }
    }
  }
  const referenceStress = stressFields[0];
  const referenceDisplacement = displacementFields[0];
  const structuralSummaries = variants.map((variant) => variant.summary).filter((summary) => "maxStress" in summary);
  const stressExtent = finiteExtrema(stress) ?? { min: 0, max: 0 };
  const displacementExtent = finiteExtrema(displacement2) ?? { min: 0, max: 0 };
  const safetyFactor = finiteExtrema(structuralSummaries, (summary) => {
    const value = summary.safetyFactor;
    return Number.isFinite(value) && value > 0 ? value : Number.NaN;
  })?.min ?? Number.POSITIVE_INFINITY;
  const reactionForce = finiteExtrema(structuralSummaries, (summary) => summary.reactionForce)?.max ?? 0;
  const governing = structuralSummaries.reduce((worst, summary) => summary.maxStress > worst.maxStress ? summary : worst, structuralSummaries[0]);
  const maxFieldStress = Math.max(stressExtent.max, 0);
  const maxStress = Math.max(maxFieldStress, governing?.maxStress ?? 0);
  const maxDisplacement = Math.max(displacementExtent.max, 0);
  const peakLocations = envelopePeakLocations(referenceStress, stress, maxFieldStress, referenceDisplacement, displacement2, maxDisplacement);
  const governingPeak = governing && governing.maxStress >= maxFieldStress ? governing.peakLocations?.stress : void 0;
  const nonlinear = envelopeNonlinear(variants);
  return {
    id: "envelope",
    name: "Envelope",
    kind: "envelope",
    summary: {
      maxStress,
      maxStressUnits: referenceStress.units,
      maxDisplacement,
      maxDisplacementUnits: referenceDisplacement.units,
      safetyFactor: Number.isFinite(safetyFactor) ? safetyFactor : 0,
      reactionForce: Math.max(reactionForce, 0),
      reactionForceUnits: structuralSummaries[0]?.reactionForceUnits ?? "N",
      provenance: structuralSummaries[0]?.provenance,
      ...nonlinear ? { nonlinear } : {},
      diagnostics: [...new Map(structuralSummaries.flatMap((summary) => (summary.diagnostics ?? []).filter(({ id }) => ENVELOPE_WARNING_IDS.has(id) || LOAD_DIAGNOSTIC_IDS.has(id)).map((diagnostic) => [diagnostic.message, diagnostic]))).values()],
      ...governingPeak ? { peakLocations: { ...peakLocations.peakLocations, stress: governingPeak } } : peakLocations
    },
    fields: [
      {
        ...referenceStress,
        id: "envelope-stress-surface",
        runId,
        variantId: "envelope",
        component: "von_mises",
        // Each node comes from its own case, so no case's stress tensor belongs to the envelope.
        tensorValues: void 0,
        values: stress,
        min: stressExtent.min,
        max: maxFieldStress
      },
      {
        ...referenceDisplacement,
        id: "envelope-displacement-surface",
        runId,
        variantId: "envelope",
        values: displacement2,
        vectors: displacementVectors,
        min: displacementExtent.min,
        max: maxDisplacement
      },
      ...envelopeSurfaceFields(variants, runId)
    ],
    ...envelopeVolume(variants),
    governingVariantIndices: {
      variantIds: variants.map((variant) => variant.id),
      stress: stressGoverning,
      displacement: displacementGoverning
    }
  };
}
var MAX_WARNING_LENGTH = 2048;
function envelopeNonlinear(variants) {
  const solves = variants.flatMap(({ name, summary }) => "nonlinear" in summary && summary.nonlinear ? [{ name, ...summary.nonlinear }] : []);
  if (!solves.length) return void 0;
  const weakest = solves.reduce((worst, solve) => solve.loadFraction < worst.loadFraction ? solve : worst);
  const yielding = solves.flatMap(({ plasticity }) => plasticity ?? []).sort((left, right) => right.maxPlasticStrain - left.maxPlasticStrain);
  const others = solves.filter(({ loadFraction }) => loadFraction < 1).length - 1;
  const warnings = [
    ...weakest.loadFraction < 1 ? [`${weakest.name} gives way at ${Math.round(weakest.loadFraction * 1e3) / 10}% of its load${others ? `, and ${others} more before the full load` : ""}. The envelope shows the last state that held.`] : [],
    ...solves.flatMap(({ name, loadFraction, warning }) => loadFraction >= 1 && warning ? [`${name}: ${warning}`] : [])
  ];
  return {
    loadSteps: Math.max(...solves.map(({ loadSteps }) => loadSteps)),
    loadFraction: weakest.loadFraction,
    // No pair is listed: the force between two parts belongs to one variant.
    ...solves.some(({ contacts }) => contacts) ? { contacts: [] } : {},
    ...yielding.length ? {
      plasticity: { ...yielding[0], yieldedElements: Math.max(...yielding.map(({ yieldedElements }) => yieldedElements)) }
    } : {},
    ...warnings.length ? { warning: warnings.join(" ").slice(0, MAX_WARNING_LENGTH) } : {}
  };
}
var ENVELOPE_SURFACE_MEASURES = [
  { id: "envelope-stress-principal-max-surface", type: "stress", component: "principal_max", worst: Math.max },
  { id: "envelope-stress-principal-min-surface", type: "stress", component: "principal_min", worst: Math.min },
  { id: "envelope-stress-max-shear-surface", type: "stress", component: "max_shear", worst: Math.max },
  { id: "envelope-safety-factor-surface", type: "safety_factor", worst: Math.min },
  { id: "envelope-plastic-strain-surface", type: "plastic_strain", worst: Math.max }
];
function envelopeSurfaceFields(variants, runId) {
  return ENVELOPE_SURFACE_MEASURES.flatMap(({ id, type, component, worst }) => {
    const fields = variants.map((variant) => variant.fields.find((field2) => field2.type === type && field2.component === component && field2.location === "node"));
    const [reference] = fields;
    if (!reference || fields.some((field2) => field2?.values.length !== reference.values.length)) return [];
    const values = reference.values.map((first, node) => fields.reduce((value, field2) => worst(value, field2.values[node]), first));
    const { min, max } = finiteExtrema(values) ?? { min: 0, max: 0 };
    return [{ ...reference, id, runId, variantId: "envelope", values, min, max }];
  });
}
function worstOf(fields, variants) {
  const [first] = fields;
  if (!first || fields.length < variants) return [];
  return [{ ...first, values: first.values.map((value, node) => fields.reduce((most, field2) => Math.max(most, field2.values[node]), value)) }];
}
function envelopeVolume(variants) {
  const states = variants.map((variant) => {
    const [state] = variant.volumeStates ?? [];
    const stress2 = state?.fields.find((field2) => field2.type === "stress" && field2.component === "von_mises");
    const magnitude2 = state?.fields.find((field2) => field2.type === "displacement");
    const strain = state?.fields.find((field2) => field2.type === "plastic_strain");
    return stress2 && magnitude2 && state?.displacement ? { stress: stress2, magnitude: magnitude2, strain, vectors: state.displacement } : void 0;
  });
  const [first] = states;
  if (!first || states.includes(void 0)) return {};
  const stress = first.stress.values.slice();
  const magnitude = first.magnitude.values.slice();
  const displacement2 = first.vectors.slice();
  const strains = states.flatMap((state) => state.strain ?? []);
  for (const state of states.slice(1)) {
    state.stress.values.forEach((value, node) => {
      if (value > stress[node]) stress[node] = value;
    });
    state.magnitude.values.forEach((value, node) => {
      if (!(value > magnitude[node])) return;
      magnitude[node] = value;
      displacement2.set(state.vectors.subarray(node * 3, node * 3 + 3), node * 3);
    });
  }
  return {
    volumeStates: [{ fields: [{ ...first.stress, values: stress }, { ...first.magnitude, values: magnitude }, ...worstOf(strains, states.length)], displacement: displacement2 }]
  };
}
function envelopePeakLocations(stressField, stress, maxStress, displacementField, displacement2, maxDisplacement) {
  const locate = (field2, values, peak) => {
    if (!field2.surfaceMeshRef || !(peak > 0)) return void 0;
    const surfaceNodeIndex = values.indexOf(peak);
    return surfaceNodeIndex >= 0 ? { surfaceMeshId: field2.surfaceMeshRef, surfaceNodeIndex } : void 0;
  };
  const stressLocation = locate(stressField, stress, maxStress);
  const displacementLocation = locate(displacementField, displacement2, maxDisplacement);
  if (!stressLocation && !displacementLocation) return {};
  return {
    peakLocations: {
      ...stressLocation ? { stress: stressLocation } : {},
      ...displacementLocation ? { displacement: displacementLocation } : {}
    }
  };
}
function dynamicLoadProfileForCore(value) {
  return value === "quasi_static" ? "quasiStatic" : value;
}

// libs/openfea-engine/src/study.ts
var faceId = (face) => `face-${face}`;
var MATERIAL_ID = "material";
var BODY = { bodyId: "body", entityType: "body", entityId: "body", label: "Part" };
var DISPLAY_MODEL = { id: "display-uploaded", name: "Part", bodyCount: 1, dimensions: { x: 1, y: 1, z: 1, units: "mm" }, faces: [] };
var fault = (code, message, details = {}) => new EngineError(code, message, details);
var invalid2 = (path, message, details = {}) => fault("invalid-study", message, { path, ...details });
function readStudy(input, faceCount) {
  if (input?.type !== "static") throw invalid2("type", "The type of the study has to be static.");
  const faces = new FaceReader(faceCount);
  const supports = listOf(input.supports, "supports");
  const loads = listOf(input.loads, "loads");
  const material = readMaterial(input.material, loads.some((load) => load?.type === "weight"));
  if (!supports.length) throw fault("no-support", "Nothing holds the part. Add a support.");
  const constraints = supports.map((support, at) => readSupport(support, `supports[${at}]`, `support-${at}`, faces));
  const acting = loads.flatMap((load, at) => readLoad(load, `loads[${at}]`, `load-${at}`, faces, input.material));
  const moves = supports.some((support) => support.type === "displacement" && support.distanceMm !== 0);
  if (!acting.length && !moves) throw fault("no-load", "Nothing acts on the part. Add a load.");
  const springsOnly = supports.every((support) => support.type === "elastic");
  if (springsOnly && !supports.some((support) => support.type === "elastic" && support.normalStiffnessNPerMm3 > 0 && support.tangentialStiffnessNPerMm3 > 0)) {
    throw fault("unheld", "An elastic support with only one of its two stiffnesses cannot hold the part on its own. Give one elastic support both, or add another support.");
  }
  return {
    supports,
    materials: [material],
    study: {
      id: "study",
      projectId: "project",
      name: "Static stress",
      type: "static_stress",
      geometryScope: [BODY],
      materialAssignments: [{ id: "material-assignment", materialId: MATERIAL_ID, selectionRef: "body", parameters: {}, status: "complete" }],
      namedSelections: [
        { id: "body", name: "Body", entityType: "body", geometryRefs: [BODY], fingerprint: "body" },
        ...faces.named().map((face) => ({
          id: faceId(face),
          name: faceId(face),
          entityType: "face",
          geometryRefs: [{ bodyId: BODY.bodyId, entityType: "face", entityId: faceId(face), label: `Face ${face}` }],
          fingerprint: faceId(face)
        }))
      ],
      contacts: [],
      constraints,
      loads: acting,
      meshSettings: { preset: "medium", status: "complete" },
      solverSettings: {},
      validation: [],
      runs: []
    }
  };
}
function listOf(value, path) {
  if (!Array.isArray(value)) throw invalid2(path, `The ${path} of the study have to be a list.`);
  return value;
}
var FaceReader = class {
  constructor(faceCount) {
    this.faceCount = faceCount;
  }
  faceCount;
  #seen = /* @__PURE__ */ new Set();
  named() {
    return [...this.#seen].sort((left, right) => left - right);
  }
  read(faces, path) {
    if (!Array.isArray(faces) || !faces.length) throw invalid2(`${path}.faces`, "A support or load needs at least one face.");
    faces.forEach((face, at) => {
      if (!isFaceNumber(face)) throw invalid2(`${path}.faces[${at}]`, "A face has to be a whole number from 0.");
      if (face >= this.faceCount) throw fault("unknown-face", `The part has no face ${face}. Its faces are numbered from 0 to ${this.faceCount - 1}.`, { path: `${path}.faces[${at}]`, faces: [face] });
      this.#seen.add(face);
    });
    const [first, ...others] = [...new Set(faces)].map(faceId);
    return { selectionRef: first, ...others.length ? { selectionRefs: others } : {} };
  }
};
function readMaterial(material, needsDensity) {
  const path = "material";
  if (material === null || typeof material !== "object") throw invalid2(path, "The study needs a material.");
  const value = (property, words, isRight, range) => {
    const given2 = material[property];
    if (given2 === void 0 || given2 === null) throw fault("missing-material-value", `The material has no ${words}.`, { path: `${path}.${property}`, property });
    if (!Number.isFinite(given2) || !isRight(given2)) throw invalid2(`${path}.${property}`, `The ${words} of the material has to be ${range}.`);
    return given2;
  };
  const isPositive = (given2) => given2 > 0;
  const hasDensity = needsDensity || material.densityKgPerM3 !== void 0 && material.densityKgPerM3 !== null;
  return {
    id: MATERIAL_ID,
    name: "Material",
    category: "metal",
    verification: "user_supplied_unverified",
    youngsModulus: value("youngsModulusMPa", "Young's modulus", isPositive, "above 0 MPa") * 1e6,
    poissonRatio: value("poissonsRatio", "Poisson's ratio", (given2) => given2 >= 0 && given2 < 0.5, "from 0 to below 0.5"),
    yieldStrength: value("yieldStrengthMPa", "yield strength", isPositive, "above 0 MPa") * 1e6,
    ...hasDensity ? { density: value("densityKgPerM3", "density", isPositive, "above 0 kg/m³") } : {}
  };
}
var AXES3 = ["x", "y", "z"];
function readSupport(support, path, id, faces) {
  const entry = (type, parameters) => ({ id, type, ...faces.read(support.faces, path), parameters, status: "complete" });
  switch (support?.type) {
    case "fixed": {
      const { directions } = support;
      if (directions !== void 0 && !(Array.isArray(directions) && directions.length && directions.every((axis) => AXES3.includes(axis)))) {
        throw invalid2(`${path}.directions`, "The directions of a fixed support have to be one or more of x, y and z.");
      }
      return entry("fixed", directions ? { components: [...directions] } : {});
    }
    case "displacement":
      if (!AXES3.includes(support.direction)) throw invalid2(`${path}.direction`, "The direction of a displacement has to be x, y or z.");
      return entry("prescribed_displacement", { component: support.direction, value: finite(support.distanceMm, `${path}.distanceMm`, "distance"), units: "mm" });
    case "symmetry":
      return entry("symmetry", {});
    case "elastic": {
      const stiffness2 = (name) => {
        const given2 = finite(support[name], `${path}.${name}`, "stiffness");
        if (given2 < 0) throw invalid2(`${path}.${name}`, "The stiffness of an elastic support cannot be below 0.");
        return given2 * 1e9;
      };
      const normalStiffness = stiffness2("normalStiffnessNPerMm3");
      const tangentialStiffness = stiffness2("tangentialStiffnessNPerMm3");
      if (!normalStiffness && !tangentialStiffness) throw invalid2(`${path}.normalStiffnessNPerMm3`, "An elastic support needs a stiffness above 0.");
      return entry("elastic_support", { normalStiffness, tangentialStiffness, units: "N/m^3" });
    }
    default:
      throw invalid2(`${path}.type`, "This type of support is not known here.");
  }
}
function readLoad(load, path, id, faces, { densityKgPerM3 }) {
  const entry = (type, selection, parameters) => parameters.value === 0 ? [] : [{ id, type, ...selection, parameters, status: "complete" }];
  switch (load?.type) {
    case "force": {
      const selection = faces.read(load.faces, path);
      const direction = vector(load.forceN, `${path}.forceN`, "force");
      return entry("force", selection, { value: Math.hypot(...direction), direction, units: "N" });
    }
    case "pressure": {
      const selection = faces.read(load.faces, path);
      const pressure = finite(load.pressureMPa, `${path}.pressureMPa`, "pressure");
      return entry("pressure", selection, { value: Math.abs(pressure), directionMode: pressure < 0 ? "Normal" : "Opposite normal", units: "MPa" });
    }
    case "payload": {
      const selection = faces.read(load.faces, path);
      const massKg = finite(load.massKg, `${path}.massKg`, "mass");
      if (massKg < 0) throw invalid2(`${path}.massKg`, "The mass cannot be below 0.");
      return entry("gravity", selection, { value: massKg, direction: directionOf(load.direction, `${path}.direction`), units: "kg" });
    }
    case "weight":
      return entry("volume_force", { selectionRef: "body" }, { value: densityKgPerM3 * STANDARD_GRAVITY2, direction: directionOf(load.direction, `${path}.direction`), units: "N/m^3" });
    default:
      throw invalid2(`${path}.type`, "This type of load is not known here.");
  }
}
function finite(value, path, words) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid2(path, `The ${words} has to be a number.`);
  return value;
}
function vector(value, path, words) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((part) => typeof part === "number" && Number.isFinite(part))) throw invalid2(path, `The ${words} has to be three numbers.`);
  return [value[0], value[1], value[2]];
}
function directionOf(value, path) {
  const direction = vector(value, path, "direction");
  const length2 = Math.hypot(...direction);
  if (!(length2 > 0)) throw invalid2(path, "The direction cannot be zero.");
  return [direction[0] / length2, direction[1] / length2, direction[2] / length2];
}

// libs/openfea-engine/src/solver.ts
async function createSolver(wasm) {
  setKernelModule(await moduleOf2(wasm, "solver"));
  return { solve: (mesh, study, options) => solveStudy(trySolveOpenFeaCoreStudy, mesh, study, options) };
}
function solveStudy(run, mesh, study, options = {}) {
  checkMesh(mesh);
  const read = readStudy(study, mesh.faceCount);
  const estimate = estimateSolve(mesh, options);
  if (!estimate.fits) throw tooLarge(estimate);
  setKernelMemoryBudget(estimate.limit.maxMemoryBytes);
  try {
    return solveWithin(run, mesh, study, read, estimate, options);
  } catch (error) {
    if (error instanceof EngineError || error instanceof CallbackError) throw error instanceof CallbackError ? error.thrown : error;
    if (outOfMemoryError(error)) throw noMemory(estimate, messageOf(error));
    throw new EngineError("solver-fault", BROKE_DOWN, { cause: messageOf(error) });
  }
}
var BROKE_DOWN = "The solver broke down. This is a fault in OpenFEA and not in the study.";
function solveWithin(run, mesh, asked, { study, materials, supports }, estimate, options) {
  const calls = new Calls(options);
  if (calls.hooks.shouldCancel()) throw calls.ending();
  const model = modelOf(mesh);
  supports.forEach((support, at) => {
    if (support.type === "symmetry") checkSymmetry(model, support.faces, `supports[${at}].faces`);
  });
  const outcome = run({
    study: withModel(study, mesh, model),
    runId: "run",
    displayModel: DISPLAY_MODEL,
    customMaterials: materials,
    hooks: calls.hooks
  });
  calls.rethrow();
  if (!outcome.ok) throw failure11(outcome.code, outcome.reason, calls, estimate);
  const result = resultOf(mesh, asked, outcome.result, estimate.unknowns);
  calls.tell({ phase: "recover", done: 1 });
  if (calls.hooks.shouldCancel()) throw calls.ending();
  return result;
}
function checkMesh(mesh) {
  const wrong = (cause) => new EngineError("wrong-mesh", "This mesh was not made by this version of the package, or it is damaged. Mesh the part again.", { cause });
  if (mesh?.format !== 1 || mesh.engine !== engineInfo.id) throw wrong(`made by ${mesh?.engine}`);
  const { nodesMm, elements, triangles, triangleFaces, minSicn } = mesh;
  const lists = [elements, triangles, triangleFaces];
  if (!(nodesMm instanceof Float64Array) || !lists.every((list) => list instanceof Uint32Array)) throw wrong("no typed arrays");
  if (![nodesMm, ...lists].every(({ length: length2 }) => length2 > 0)) throw wrong("an empty array");
  if (!(minSicn >= MESH_QUALITY_REJECT_MIN_SICN)) throw new EngineError("mesh-quality", "The worst element of the mesh is almost flat. Mesh the part again with another size.", { minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
  if (mesh.checksum !== checksumOf(mesh)) throw wrong("the checksum");
}
function modelOf(mesh) {
  const triangles = Array.from({ length: mesh.faceCount }, () => []);
  mesh.triangleFaces.forEach((face, triangle) => {
    for (let at = 6 * triangle; at < 6 * triangle + 6; at += 1) triangles[face].push(mesh.triangles[at]);
  });
  const artifact = intakeOwnMesh({
    nodeTags: Uint32Array.from({ length: mesh.nodesMm.length / 3 }, (_, node) => node),
    coordinates: mesh.nodesMm,
    nodesPerElement: 10,
    bodies: [{ elements: mesh.elements }],
    faces: triangles.map((nodes, face) => ({ number: face, id: faceId(face), triangles: nodes }))
  });
  if (artifact.surfaceFacets.length !== mesh.triangleFaces.length) throw new EngineError("wrong-mesh", "Some triangles of the mesh are not on the outside of an element. Mesh the part again.");
  try {
    enforceWasmMeshQualityGate(artifact, mesh.minSicn);
  } catch (error) {
    if (error instanceof MeshQualityError) throw new EngineError("mesh-quality", error.message, { minSicn: mesh.minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
    throw error;
  }
  return coreMeshModelFromVolumeMesh(artifact);
}
function withModel(study, mesh, model) {
  const summary = {
    nodes: mesh.nodesMm.length / 3,
    elements: mesh.elements.length / 10,
    artifacts: { actualCoreModel: { model }, meshConnectivity: { connectedComponents: 1 } }
  };
  return { ...study, meshSettings: { ...study.meshSettings, summary } };
}
function checkSymmetry(model, faces, path) {
  const ids = new Set(faces.map(faceId));
  const axis = symmetrySupportAxisForFacets(model.nodes.coordinates, (model.surfaceFacets ?? []).filter(({ sourceFaceId }) => sourceFaceId !== void 0 && ids.has(sourceFaceId)));
  if (!axis.ok) throw new EngineError("invalid-study", axis.message, { path, faces: [...faces] });
}
var CallbackError = class extends Error {
  constructor(thrown) {
    super("A callback threw.");
    this.thrown = thrown;
  }
  thrown;
};
var Calls = class {
  constructor(options) {
    this.options = options;
  }
  options;
  #threw;
  #stopped = false;
  hooks = {
    onProgress: ({ phase, completed, total: total2 }) => {
      if (phase !== "assemble" && phase !== "solve") return;
      const done = total2 > 0 ? Math.min(completed / total2, 1) : 0;
      this.tell({ phase, done });
      if (phase === "solve" && done === 1) this.tell({ phase: "recover", done: 0 });
    },
    shouldCancel: () => {
      if (!this.#threw && !this.#stopped) this.#guard(() => this.#stopped = this.options.shouldStop?.() === true);
      return this.#stopped || this.#threw !== void 0;
    }
  };
  tell(progress) {
    if (!this.#threw) this.#guard(() => this.options.onProgress?.(progress));
  }
  rethrow() {
    if (this.#threw) throw this.#threw;
  }
  ending() {
    return this.#threw ?? new EngineError("stopped", "The solve was stopped.");
  }
  #guard(call) {
    try {
      call();
    } catch (error) {
      this.#threw = new CallbackError(error);
    }
  }
};
var gigabytes2 = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
function tooLarge({ unknowns, memoryBytes, limit }) {
  const details = { unknowns, memoryBytes, limit };
  const advice = limit.maxNodes ? `Use elements about ${limit.sizeFactor.toFixed(1)} times as large.` : "No mesh is small enough for that.";
  return unknowns > limit.maxUnknowns ? new EngineError("too-many-unknowns", `The mesh has ${unknowns.toLocaleString("en-US")} unknowns, more than the ${limit.maxUnknowns.toLocaleString("en-US")} that are allowed. ${advice}`, details) : new EngineError("not-enough-memory", `The solve would need about ${gigabytes2(memoryBytes)} of memory, more than the ${gigabytes2(limit.maxMemoryBytes)} that are allowed. ${advice}`, details);
}
var noMemory = ({ unknowns, memoryBytes, limit }, cause) => new EngineError("not-enough-memory", `The browser did not give the memory that the solve needs, about ${gigabytes2(memoryBytes)}. Close other tabs, or use larger elements.`, { unknowns, memoryBytes, limit, cause });
var FAILURES = {
  "singular-system": ["unheld", "The supports leave the part free to move, and the loads push it that way. Hold it in every direction."],
  "conflicting-prescribed-displacement": ["invalid-study", "Two supports move the same place by different distances. Faces that meet at an edge share the nodes there."],
  "cg-not-converged": ["not-converged", "The solver did not reach its accuracy, so there is no result. Another element size may help."],
  "not-converged": ["not-converged", "The solver did not reach its accuracy, so there is no result. Another element size may help."]
};
function failure11(code, reason, calls, estimate) {
  const cause = code ? `${code}: ${reason}` : reason;
  if (code === "cancelled") return calls.ending();
  if (code === "out-of-memory" || code === "factor-exceeds-memory") return noMemory(estimate, cause);
  const [own, message] = code && Object.hasOwn(FAILURES, code) && FAILURES[code] || ["solver-fault", BROKE_DOWN];
  return new EngineError(own, message, { ...own === "invalid-study" ? { path: "supports" } : {}, cause });
}
function warningsOf(summary) {
  return (summary.diagnostics ?? []).map(({ id, message }) => {
    if (id === "partial-convergence") throw new EngineError(...FAILURES["not-converged"], { cause: message });
    return id === "unconstrained-motion" ? { code: "free-motion", message: "The supports leave the part free to move, but the loads do not push it that way. The stresses are right. The displacements are only right up to that motion." } : { code: "solver", message };
  });
}
var MAX_SAFETY_FACTOR = 1e4;
var MIN_SAFETY_FACTOR = 0.01;
function resultOf(mesh, { material }, { summary: anySummary, fields, surfaceMesh, volumeMesh, volumeStates, diagnostics = [] }, unknowns) {
  const summary = anySummary;
  const warnings = warningsOf(summary);
  const surface = surfaceOf(mesh, surfaceMesh);
  const count2 = surface.meshNodes.length;
  const field2 = (type, location, component) => found(fields.find((candidate) => candidate.type === type && candidate.location === location && candidate.component === component), `${type} by ${location}`);
  const displacement2 = field2("displacement", "node");
  const stress = field2("stress", "node", "von_mises");
  const displacementMm = numbers("displacement", 3 * count2, found(displacement2.vectors, "displacement").flat());
  const vonMisesMPa = numbers("von Mises stress", count2, stress.values);
  const { reactionBalance, stressErrorEstimate } = found(diagnostics.find((entry) => entry.reactionBalance), "reaction");
  const onSurface = (value, node) => ({ value, atMm: pointOf(surface.nodesMm, node), face: surface.triangleFaces[Math.floor(surface.triangles.indexOf(node) / 3)] });
  const { stress: stressPeak, displacement: displacementPeak } = summary.peakLocations ?? {};
  const elementStress = () => {
    const values = field2("stress", "element", "von_mises").values;
    const nodes = mesh.elements.subarray(10 * highest(values), 10 * highest(values) + 4);
    return pointOf(mean([...nodes].map((node) => pointOf(mesh.nodesMm, node))), 0);
  };
  const innerDisplacement = () => {
    const moved = found(volumeStates?.[0]?.displacement, "displacement inside");
    const node = highest(Float64Array.from({ length: moved.length / 3 }, (_, at) => Math.hypot(moved[3 * at], moved[3 * at + 1], moved[3 * at + 2])));
    return pointOf(Float64Array.from(found(volumeMesh, "mesh inside").nodePositions, (metres) => metres * 1e3), node);
  };
  const maxVonMisesMPa = stressPeak || summary.maxStress === 0 ? onSurface(summary.maxStress, stressPeak?.surfaceNodeIndex ?? 0) : { value: summary.maxStress, atMm: elementStress(), face: null };
  const maxDisplacementMm = displacementPeak || summary.maxDisplacement === 0 ? onSurface(summary.maxDisplacement, displacementPeak?.surfaceNodeIndex ?? 0) : { value: summary.maxDisplacement, atMm: innerDisplacement(), face: null };
  return {
    type: "static",
    format: 1,
    engine: engineInfo.id,
    surface,
    displacementMm,
    stressMPa: numbers("stress", 6 * count2, found(stress.tensorValues, "stress")),
    vonMisesMPa,
    safetyFactor: numbers("safety factor", count2, field2("safety_factor", "node").values),
    summary: {
      maxDisplacementMm,
      maxVonMisesMPa,
      minSafetyFactor: Math.min(MAX_SAFETY_FACTOR, Math.max(MIN_SAFETY_FACTOR, material.yieldStrengthMPa / summary.maxStress)),
      appliedForceN: [...reactionBalance.appliedLoad],
      reactionForceN: [...reactionBalance.reaction],
      unknowns,
      stressError: found(stressErrorEstimate, "estimate of the error").relativeErrorPercent / 100,
      minSicn: mesh.minSicn,
      stretched: mesh.stretched && { ...mesh.stretched }
    },
    warnings: [...mesh.warnings, ...warnings]
  };
}
function surfaceOf(mesh, { triangles, nodeMap }) {
  const keyOf = (corners) => Array.from(corners).sort((left, right) => left - right).join();
  const faces = /* @__PURE__ */ new Map();
  mesh.triangleFaces.forEach((face, triangle) => faces.set(keyOf(mesh.triangles.subarray(6 * triangle, 6 * triangle + 3)), face));
  const triangleFaces = new Uint32Array(triangles.length);
  for (let first = 0; first < triangles.length; first += 4) {
    const face = faces.get(keyOf([0, 1, 2].map((corner) => nodeMap[triangles[first + corner][corner]])));
    if (face === void 0) throw new EngineError("solver-fault", BROKE_DOWN, { cause: "a triangle of the result is on no face" });
    triangleFaces.fill(face, first, first + 4);
  }
  if (triangles.length !== 4 * mesh.triangleFaces.length) throw new EngineError("solver-fault", BROKE_DOWN, { cause: "the surface of the result is not that of the mesh" });
  const meshNodes = Uint32Array.from(nodeMap);
  const nodesMm = new Float64Array(3 * meshNodes.length);
  meshNodes.forEach((node, at) => nodesMm.set(mesh.nodesMm.subarray(3 * node, 3 * node + 3), 3 * at));
  return { nodesMm, triangles: Uint32Array.from(triangles.flat()), triangleFaces, meshNodes };
}
function found(value, what) {
  if (value === void 0) throw new EngineError("solver-fault", BROKE_DOWN, { cause: `the result has no ${what}` });
  return value;
}
function numbers(what, length2, values) {
  const own = Float64Array.from(values);
  if (own.length !== length2 || !own.every(Number.isFinite)) throw new EngineError("solver-fault", BROKE_DOWN, { cause: `the ${what} is not a number everywhere` });
  return own;
}
var pointOf = (coordinates, node) => [coordinates[3 * node], coordinates[3 * node + 1], coordinates[3 * node + 2]];
var mean = (points) => [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
function highest(values) {
  let best = 0;
  for (let at = 1; at < values.length; at += 1) if (values[at] > values[best]) best = at;
  return best;
}

// libs/openfea-engine/src/index.ts
var transferables = (data) => {
  const arrays = "surface" in data ? [data.surface.nodesMm, data.surface.triangles, data.surface.triangleFaces, data.surface.meshNodes, data.displacementMm, data.stressMPa, data.vonMisesMPa, data.safetyFactor] : [data.nodesMm, data.elements, data.triangles, data.triangleFaces];
  return arrays.map(({ buffer }) => buffer);
};
export {
  EngineError,
  createMesher,
  createSolver,
  engineInfo,
  estimateSolve,
  transferables
};
