import { extractBoundarySurfaceFacets, type BoundaryConditionJson, type OpenFEAModelJson, type SolverSurfaceMesh } from "@openfea/core";
import type { SolveRecord, StressRegion, StressRegions } from "@openfea/schema";
import { mostLoadedSurfaceNode, nodesOfElement, nodesPerElement, solverLengthToMm } from "./peakStressSite";

type Vec3 = [number, number, number];
type OpenRegion = Exclude<StressRegion, "rest">;

/*
 * At a sharp inside corner and at the edge of a clamped face linear elasticity
 * has no finite stress, so the value there belongs to the mesh. The band kept
 * apart around them belongs to the part: 0.4 of the wall thickness, the distance
 * from a weld toe at which the hot-spot method reads the stress of the part.
 */
const BAND_OF_WALL = 0.4;

/** Two faces that turn less than this meet smoothly, as a fillet does with the face beside it. */
const SHARP_TURN_DEGREES = 20;

/**
 * The same where the model does not say which face a facet belongs to. A bore or
 * fillet of eight or more facets turns 45 degrees or less at each, a right-angle
 * corner turns 90.
 */
const SHARP_FACET_TURN_DEGREES = 50;

/** Enough to find the thin end of a line where two faces meet. */
const THICKNESS_READINGS_PER_LINE = 16;

/** A piece of a sharp inside corner or of the edge of a clamped face: one element edge. Lengths are in model units. */
interface OpenEdge {
  region: OpenRegion;
  /** The two faces of the part that meet here. */
  line: string;
  start: Vec3;
  end: Vec3;
  /** From the edge into the material, at the same distance from both faces. */
  inward: Vec3;
  elementSize: number;
  bandWidth: number;
  /** The elements here are larger than the wall is thick, so the band is wider than it should be. */
  tooCoarse: boolean;
}

export interface StressRegionMap {
  edges: readonly OpenEdge[];
  /** For each element the edge whose band it touches, or -1 in the rest of the part. */
  edgeOfElement: Int32Array;
  /** For each node the directions it is held in, as bits. */
  heldDirections: Uint8Array;
}

/** Splits a part into what lies at its sharp inside corners, at the edges of its clamped faces, and the rest. */
export function mapStressRegions(model: OpenFEAModelJson): StressRegionMap {
  const heldDirections = directionsHeld(model);
  const edges = openEdges(model, heldDirections);
  return { edges, edgeOfElement: edgesOfElements(model, edges), heldDirections };
}

export interface PeakStressLocation {
  /** Solver-frame position in millimetres. */
  pointMm: Vec3;
  site: NonNullable<NonNullable<SolveRecord["stress"]>["peakSite"]>;
  /** Straight-line distance to the nearest clamped node; absent when nothing is clamped. */
  distanceToSupportMm?: number;
}

const SITE_OF_REGION = { corner: "inside_corner", held_edge: "support_edge", rest: "elsewhere" } as const;

/** Says whether a reported stress peak belongs to the mesh or to the part. */
export function locatePeakStress(
  model: OpenFEAModelJson,
  map: StressRegionMap,
  surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "nodeMap">,
  peak: { surfaceNodeIndex: number; elementIndex?: number }
): PeakStressLocation | null {
  const point = surfaceMesh.nodes[peak.surfaceNodeIndex];
  if (!point) return null;
  const toMm = solverLengthToMm(model);
  const supportDistance = distanceToClampedNodes(model, map, point);
  const region = peak.elementIndex === undefined
    ? regionAroundNode(model, map, surfaceMesh.nodeMap[peak.surfaceNodeIndex]!)
    : regionOfElement(map, peak.elementIndex);
  return {
    pointMm: scaled(point, toMm),
    site: SITE_OF_REGION[region],
    ...(supportDistance !== null ? { distanceToSupportMm: supportDistance * toMm } : {})
  };
}

function regionOfElement({ edges, edgeOfElement }: StressRegionMap, element: number): StressRegion {
  return edges[edgeOfElement[element]!]?.region ?? "rest";
}

/** The region of the elements that share a node, a corner before a held edge. */
function regionAroundNode(model: OpenFEAModelJson, map: StressRegionMap, node: number): StressRegion {
  const found = new Set<StressRegion>();
  let element = 0;
  for (const { connectivity, type } of model.elementBlocks) {
    const size = nodesPerElement(type);
    connectivity.forEach((candidate, index) => {
      if (candidate === node) found.add(regionOfElement(map, element + Math.floor(index / size)));
    });
    element += connectivity.length / size;
  }
  return found.has("corner") ? "corner" : found.has("held_edge") ? "held_edge" : "rest";
}

function distanceToClampedNodes(model: OpenFEAModelJson, { heldDirections }: StressRegionMap, point: Vec3): number | null {
  const at = nodeReader(model);
  let nearest = Number.POSITIVE_INFINITY;
  heldDirections.forEach((directions, node) => {
    if (isClamped(directions)) nearest = Math.min(nearest, Math.hypot(...subtract(at(node), point)));
  });
  return Number.isFinite(nearest) ? nearest : null;
}

/** Held in two or more directions. One is a symmetry plane or a roller, which meets a free face without a singularity. */
function isClamped(directions: number): boolean {
  return (directions & (directions - 1)) !== 0;
}

export interface ElementResults {
  /** Highest von Mises stress of each element. */
  stress: ArrayLike<number>;
  /** Its safety factor, or zero where it has no stress or no strength. */
  safetyFactor?: ArrayLike<number>;
  surfaceMesh?: SolverSurfaceMesh;
  /** The averaged stress on the nodes of the surface mesh. */
  averaged?: ArrayLike<number>;
}

/** Highest unaveraged stress in each region, or the lowest safety factor where the bodies differ in strength. */
export function regionPeaks(model: OpenFEAModelJson, map: StressRegionMap, results: ElementResults): StressRegions {
  const { stress, safetyFactor } = results;
  const demand = safetyFactor && Array.prototype.some.call(safetyFactor, (factor: number) => factor > 0)
    ? (element: number) => (safetyFactor[element]! > 0 ? 1 / safetyFactor[element]! : 0)
    : (element: number) => stress[element]!;
  const worst: Partial<Record<StressRegion, number>> = {};
  const besideCoarseEdge: Partial<Record<StressRegion, number>> = {};
  map.edgeOfElement.forEach((edgeIndex, element) => {
    const region = regionOfElement(map, element);
    const sofar = worst[region];
    if (sofar === undefined || demand(element) > demand(sofar)) worst[region] = element;
    if (map.edges[edgeIndex]?.tooCoarse) besideCoarseEdge[region] = Math.max(besideCoarseEdge[region] ?? 0, stress[element]!);
  });

  const peakAt = (element: number) => {
    const factor = safetyFactor?.[element] ?? 0;
    return { stress: stress[element]!, ...(factor > 0 ? { safetyFactor: factor } : {}), pointMm: placeOfElement(model, element, results) };
  };
  const openPeak = (region: OpenRegion) => {
    const element = worst[region];
    if (element === undefined) return {};
    // What a band too wide takes from the rest only matters where it carries more than the rest does.
    const meshTooCoarse = (besideCoarseEdge[region] ?? 0) > (worst.rest === undefined ? 0 : stress[worst.rest]!);
    const bandMm = map.edges[map.edgeOfElement[element]!]!.bandWidth * solverLengthToMm(model);
    return { [region]: { ...peakAt(element), bandMm, ...(meshTooCoarse ? { meshTooCoarse } : {}) } };
  };
  return { ...openPeak("corner"), ...openPeak("held_edge"), ...(worst.rest !== undefined ? { rest: peakAt(worst.rest) } : {}) };
}

/** The most loaded node of the element on the surface of the part, or its middle where it is inside. */
function placeOfElement(model: OpenFEAModelJson, element: number, { surfaceMesh, averaged }: ElementResults): Vec3 {
  const nodes = nodesOfElement(model, element);
  const onSurface = surfaceMesh && averaged ? mostLoadedSurfaceNode(nodes, surfaceMesh, averaged) : undefined;
  if (surfaceMesh && onSurface !== undefined) return scaled(surfaceMesh.nodes[onSurface]!, solverLengthToMm(model));
  const corners = nodes.slice(0, 4).map(nodeReader(model));
  return scaled([0, 1, 2].map((axis) => corners.reduce((sum, corner) => sum + corner[axis]! / 4, 0)) as Vec3, solverLengthToMm(model));
}

const DIRECTION_BITS = { x: 1, y: 2, z: 4 } as const;

function directionsHeld(model: OpenFEAModelJson): Uint8Array {
  const held = new Uint8Array(model.nodes.coordinates.length / 3);
  for (const condition of model.boundaryConditions) {
    const components = condition.type === "fixed" ? condition.components : condition.type === "prescribedDisplacement" ? [condition.component] : [];
    const bits = components.reduce((mask, component) => mask | DIRECTION_BITS[component], 0);
    if (bits) for (const node of nodesOfCondition(model, condition)) held[node]! |= bits;
  }
  return held;
}

function nodesOfCondition(model: OpenFEAModelJson, condition: BoundaryConditionJson): Iterable<number> {
  if ("nodeSet" in condition && condition.nodeSet) {
    return model.nodeSets.find((set) => set.name === condition.nodeSet)?.nodes ?? [];
  }
  if (!("surfaceSet" in condition) || !condition.surfaceSet) return [];
  const facetIds = new Set(model.surfaceSets?.find((set) => set.name === condition.surfaceSet)?.facets ?? []);
  return (model.surfaceFacets ?? []).filter((facet) => facetIds.has(facet.id)).flatMap((facet) => facet.nodes);
}

function openEdges(model: OpenFEAModelJson, heldDirections: Uint8Array): OpenEdge[] {
  const facets = model.surfaceFacets ?? extractBoundarySurfaceFacets(model);
  const corners = facets.map(({ nodes }) => [nodes[0]!, nodes[1]!, nodes[2]!] as Vec3);
  const at = nodeReader(model);
  const normals = outwardNormals(corners, at);
  const faces = facesOfFacets(facets, model.surfaceSets ?? []);
  const isHeld = corners.map(([a, b, c]) => isClamped(heldDirections[a]! & heldDirections[b]! & heldDirections[c]!));

  const shared = sharedEdges(corners, heldDirections.length).map((edge) => ({
    ...edge,
    turn: (Math.acos(Math.min(1, dot(normals[edge.left]!, normals[edge.right]!))) * 180) / Math.PI
  }));
  // How much a curved face turns from facet to facet, which is no corner of the part.
  const curving = new Float64Array(heldDirections.length);
  for (const { a, b, left, right, turn } of shared) {
    if (faces[left] !== faces[right]) continue;
    curving[a] = Math.max(curving[a]!, turn);
    curving[b] = Math.max(curving[b]!, turn);
  }

  const edges: OpenEdge[] = [];
  for (const { a, b, left, right, turn } of shared) {
    const [besideLeft, besideRight] = [left, right].map((facet) => corners[facet]!.find((node) => node !== a && node !== b)!) as [number, number];
    const isSharp = faces[left] === faces[right]
      ? faces[left] === "" && turn > SHARP_FACET_TURN_DEGREES
      : turn - (curving[besideLeft]! + curving[besideRight]!) / 2 > SHARP_TURN_DEGREES;
    const [start, end] = [at(a), at(b)];
    // Material folds towards the other facet's outward side only at an inside corner.
    const isInsideCorner = isSharp && dot(normals[left]!, subtract(at(besideRight), start)) > 0;
    if (!isInsideCorner && isHeld[left] === isHeld[right]) continue;
    const opening = 1 + dot(normals[left]!, normals[right]!);
    edges.push({
      region: isInsideCorner ? "corner" : "held_edge",
      line: faces[left] === "" || faces[right] === "" ? `${a}:${b}` : [faces[left], faces[right]].sort().join("|"),
      start,
      end,
      inward: normals[left]!.map((value, axis) => -(value + normals[right]![axis]!) / opening) as Vec3,
      elementSize: (meanSide(corners[left]!, at) + meanSide(corners[right]!, at)) / 2,
      bandWidth: 0,
      tooCoarse: true
    });
  }
  const thicknessAt = wallThickness(corners, at);
  const lines = new Map<string, OpenEdge[]>();
  for (const edge of edges) {
    const key = `${edge.region} ${edge.line}`;
    const line = lines.get(key);
    if (line) line.push(edge);
    else lines.set(key, [edge]);
  }
  for (const line of lines.values()) {
    const wall = thinEndOf(line, thicknessAt);
    for (const edge of line) {
      edge.bandWidth = BAND_OF_WALL * wall;
      edge.tooCoarse = edge.elementSize > wall;
    }
  }
  return edges;
}

/** Every edge that two facets share. */
function sharedEdges(corners: readonly Vec3[], nodeCount: number): Array<{ a: number; b: number; left: number; right: number }> {
  const owners = new Map<number, number>();
  const shared: Array<{ a: number; b: number; left: number; right: number }> = [];
  corners.forEach((facet, right) => {
    for (let side = 0; side < 3; side += 1) {
      const a = facet[side]!;
      const b = facet[(side + 1) % 3]!;
      const key = Math.min(a, b) * nodeCount + Math.max(a, b);
      const left = owners.get(key);
      if (left === undefined) owners.set(key, right);
      else shared.push({ a, b, left, right });
    }
  });
  return shared;
}

/** For each facet the surface sets that hold it: facets of one CAD face are in the same ones. Empty where the model names none. */
function facesOfFacets(facets: ReadonlyArray<{ id: number }>, sets: NonNullable<OpenFEAModelJson["surfaceSets"]>): string[] {
  const indexOf = new Map(facets.map(({ id }, index) => [id, index]));
  const faces = facets.map(() => "");
  sets.forEach((set, setIndex) => {
    for (const id of set.facets) {
      const index = indexOf.get(id);
      if (index !== undefined) faces[index] += `${setIndex},`;
    }
  });
  return faces;
}

/** The wall at the thin end of a line, by the lower quartile of its readings: a ray can miss the wall beside a vertex. */
function thinEndOf(line: readonly OpenEdge[], thicknessAt: (edge: OpenEdge) => number): number {
  const step = Math.max(1, line.length / THICKNESS_READINGS_PER_LINE);
  const readings: number[] = [];
  for (let position = 0; position < line.length; position += step) readings.push(thicknessAt(line[Math.floor(position)]!));
  const found = readings.filter(Number.isFinite).sort((left, right) => left - right);
  return found[Math.floor(found.length / 4)] ?? 0;
}

/** Looks from an edge straight through the material: the distance of the far side from the faces that meet at the edge. */
function wallThickness(corners: readonly Vec3[], at: (node: number) => Vec3): (edge: OpenEdge) => number {
  const triangles = new Float64Array(corners.length * 9);
  corners.forEach(([a, b, c], index) => {
    const origin = at(a);
    triangles.set([...origin, ...subtract(at(b), origin), ...subtract(at(c), origin)], index * 9);
  });
  return ({ start, end, inward }) => {
    const [dx, dy, dz] = inward;
    const [ox, oy, oz] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
    // The facets at the edge itself are hit where the ray starts.
    const nearest = 1e-3 * Math.hypot(...subtract(end, start));
    let thickness = Number.POSITIVE_INFINITY;
    // Möller-Trumbore intersection, written out because it runs for every facet of the part.
    for (let i = 0; i < triangles.length; i += 9) {
      const e1x = triangles[i + 3]!, e1y = triangles[i + 4]!, e1z = triangles[i + 5]!;
      const e2x = triangles[i + 6]!, e2y = triangles[i + 7]!, e2z = triangles[i + 8]!;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const inverse = 1 / (e1x * px + e1y * py + e1z * pz);
      const sx = ox - triangles[i]!, sy = oy - triangles[i + 1]!, sz = oz - triangles[i + 2]!;
      const u = (sx * px + sy * py + sz * pz) * inverse;
      if (!(u >= -1e-9 && u <= 1 + 1e-9)) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inverse;
      if (!(v >= -1e-9 && u + v <= 1 + 1e-9)) continue;
      const distance = (e2x * qx + e2y * qy + e2z * qz) * inverse;
      if (distance > nearest && distance < thickness) thickness = distance;
    }
    return thickness;
  };
}

function edgesOfElements(model: OpenFEAModelJson, edges: readonly OpenEdge[]): Int32Array {
  const at = nodeReader(model);
  const nodesIn = nodesByCell(model);
  // A corner comes before a held edge, and among the same kind the nearer one: lower ranks win.
  const rank = new Float64Array(model.nodes.coordinates.length / 3).fill(Number.POSITIVE_INFINITY);
  const edgeOfNode = new Int32Array(rank.length).fill(-1);
  edges.forEach((edge, index) => {
    const low = edge.start.map((value, axis) => Math.min(value, edge.end[axis]!) - edge.bandWidth) as Vec3;
    const high = edge.start.map((value, axis) => Math.max(value, edge.end[axis]!) + edge.bandWidth) as Vec3;
    for (const node of nodesIn(low, high)) {
      const distance = distanceToEdge(at(node), edge);
      if (distance > edge.bandWidth) continue;
      const nodeRank = (edge.region === "corner" ? 0 : 2) + (distance > 0 ? distance / edge.bandWidth : 0);
      if (nodeRank < rank[node]!) [rank[node], edgeOfNode[node]] = [nodeRank, index];
    }
  });

  const edgeOfElement: number[] = [];
  for (const { connectivity, type } of model.elementBlocks) {
    for (let start = 0; start < connectivity.length; start += nodesPerElement(type)) {
      let nearest = connectivity[start]!;
      for (let corner = 1; corner < 4; corner += 1) {
        const node = connectivity[start + corner]!;
        if (rank[node]! < rank[nearest]!) nearest = node;
      }
      edgeOfElement.push(edgeOfNode[nearest]!);
    }
  }
  return Int32Array.from(edgeOfElement);
}

const CELLS_PER_SIDE = 64;

/** Sorts the nodes into a grid over the part, so that each edge only looks at the ones around it. */
function nodesByCell(model: OpenFEAModelJson): (low: Vec3, high: Vec3) => Generator<number> {
  const { coordinates } = model.nodes;
  const origin: Vec3 = [Infinity, Infinity, Infinity];
  let far = -Infinity;
  for (let index = 0; index < coordinates.length; index += 1) origin[index % 3] = Math.min(origin[index % 3]!, coordinates[index]!);
  for (let index = 0; index < coordinates.length; index += 1) far = Math.max(far, coordinates[index]! - origin[index % 3]!);
  const cellAt = (value: number, axis: number) => Math.min(CELLS_PER_SIDE - 1, Math.max(0, Math.floor(((value - origin[axis]!) / far) * CELLS_PER_SIDE)));
  const cells = new Map<number, number[]>();
  const keyOf = (x: number, y: number, z: number) => (x * CELLS_PER_SIDE + y) * CELLS_PER_SIDE + z;
  for (let node = 0; node * 3 < coordinates.length; node += 1) {
    const key = keyOf(cellAt(coordinates[node * 3]!, 0), cellAt(coordinates[node * 3 + 1]!, 1), cellAt(coordinates[node * 3 + 2]!, 2));
    const cell = cells.get(key);
    if (cell) cell.push(node);
    else cells.set(key, [node]);
  }
  return function* (low, high) {
    for (let x = cellAt(low[0], 0); x <= cellAt(high[0], 0); x += 1) {
      for (let y = cellAt(low[1], 1); y <= cellAt(high[1], 1); y += 1) {
        for (let z = cellAt(low[2], 2); z <= cellAt(high[2], 2); z += 1) yield* cells.get(keyOf(x, y, z)) ?? [];
      }
    }
  };
}

function distanceToEdge([x, y, z]: Vec3, { start, end }: OpenEdge): number {
  const [alongX, alongY, alongZ] = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
  const [fromX, fromY, fromZ] = [x - start[0], y - start[1], z - start[2]];
  const share = Math.max(0, Math.min(1, (fromX * alongX + fromY * alongY + fromZ * alongZ) / (alongX ** 2 + alongY ** 2 + alongZ ** 2)));
  return Math.hypot(fromX - share * alongX, fromY - share * alongY, fromZ - share * alongZ);
}

function outwardNormals(corners: readonly Vec3[], at: (node: number) => Vec3): Vec3[] {
  let volume = 0;
  const areas = corners.map(([a, b, c]) => {
    const origin = at(a);
    const area = cross(subtract(at(b), origin), subtract(at(c), origin));
    volume += dot(origin, area);
    return area;
  });
  return areas.map((area) => {
    const length = Math.hypot(...area) * Math.sign(volume);
    return [area[0] / length, area[1] / length, area[2] / length];
  });
}

function meanSide([a, b, c]: Vec3, at: (node: number) => Vec3): number {
  return (Math.hypot(...subtract(at(a), at(b))) + Math.hypot(...subtract(at(b), at(c))) + Math.hypot(...subtract(at(c), at(a)))) / 3;
}

function scaled([x, y, z]: Vec3, factor: number): Vec3 {
  return [x * factor, y * factor, z * factor];
}

function nodeReader({ nodes: { coordinates } }: Pick<OpenFEAModelJson, "nodes">): (node: number) => Vec3 {
  return (node) => [coordinates[node * 3]!, coordinates[node * 3 + 1]!, coordinates[node * 3 + 2]!];
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}
