import { extractBoundarySurfaceFacets, type BoundaryConditionJson, type OpenFEAModelJson, type SolverSurfaceMesh } from "@openfea/core";
import type { PlasticStrainRegions, SolveRecord, StressRegion, StressRegions } from "@openfea/schema";
import { CURVE_REACH, mostLoadedSurfaceNode, nodesOfElement, nodesPerElement, solverLengthToMm } from "./peakStressSite";

type Vec3 = [number, number, number];
type OpenRegion = Exclude<StressRegion, "rest">;

/*
 * At a sharp inside corner and at the edge of a clamped face linear elasticity
 * has no finite stress, so the value there belongs to the mesh. The band kept
 * apart around them belongs to the part: 0.4 of the thinner wall behind the two
 * faces that meet there, the distance from a weld toe at which the hot-spot
 * method reads the stress of the part. A low step disturbs the stress no farther
 * than about its own height, so the band is never wider than either face.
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

/**
 * A face held in one direction meets a free one without a singularity at up to
 * a right angle, like a symmetry plane. Where the free face turns less than that
 * from it, as around a pad on a flat face, its edge is one.
 */
const WIDE_TURN_DEGREES = 90 - SHARP_TURN_DEGREES;

/** Enough to find the thin end of a line where two faces meet. */
const READINGS_PER_LINE = 16;

/** A piece of a sharp inside corner or of the edge of a clamped face: one element edge. Lengths are in model units. */
interface OpenEdge {
  region: OpenRegion;
  /** The two faces of the part that meet here. */
  line: string;
  start: Vec3;
  end: Vec3;
  /** The two faces, and where a body rests on another the face it rests on. */
  sides: readonly [FaceAtEdge, FaceAtEdge, FaceAtEdge?];
  elementSize: number;
  bandWidth: number;
  /** The elements here are larger than the wall is thick, so the band is wider than it should be. */
  tooCoarse: boolean;
}

interface FaceAtEdge {
  /** The middle of the edge, on this face. */
  middle: Vec3;
  /** The surface sets of the face; empty where the model names none. */
  face: string;
  normal: Vec3;
  /** In the face, straight away from the edge. */
  away: Vec3;
}

export interface StressRegionMap {
  edges: readonly OpenEdge[];
  /** For each element the edge whose band it touches, or -1 in the rest of the part. */
  edgeOfElement: Int32Array;
  /** For each node the directions it is held in, as bits. */
  heldDirections: Uint8Array;
  /** For each kind of edge the part has, how far its elements are from it. */
  distances: Partial<Record<OpenRegion, ElementDistances>>;
}

/**
 * Distances from the edges of one kind, on the scale of the widest band. What
 * is as far from its own line, in shares of the band there, is as far on it.
 */
export interface ElementDistances {
  usualMm: number;
  fromMm: readonly number[];
  /** With how many of the first of these distances each element is still judged. None for one in the band of the other kind. */
  judgedSteps: Uint8Array;
  /** Past which distance each element is left out. */
  leftOutPastMm: Float64Array;
  /** The first of these distances that an element at the edge is small enough to show. */
  shownFromMm: (element: number) => number;
}

/** Splits a part into what lies at its sharp inside corners, at the edges of its clamped faces, and the rest. */
export function mapStressRegions(model: OpenFEAModelJson): StressRegionMap {
  const heldDirections = directionsHeld(model);
  const edges = openEdges(model, heldDirections);
  const map = { edges, edgeOfElement: edgesOfElements(model, edges), heldDirections };
  return { ...map, distances: { ...distancesFrom("corner", model, map), ...distancesFrom("held_edge", model, map) } };
}

/** Nearer than this share of the band there are no elements in most meshes. */
const NEAREST_STEP = 0.1;
const STEPS_PER_DECADE = 20;
/** In shares of the band. Past the last step it makes no difference how far something is. */
const FAR_AWAY = 2 * CURVE_REACH;

/** Round distances, which are the same for every mesh of a part, and the one that applies as long as nobody chooses another. */
function distanceSteps(usualMm: number): number[] {
  const steps = [0, usualMm];
  for (let step = Math.ceil(STEPS_PER_DECADE * Math.log10(NEAREST_STEP * usualMm)); step <= STEPS_PER_DECADE * Math.log10(CURVE_REACH * usualMm); step += 1) {
    const distance = Number((10 ** (step / STEPS_PER_DECADE)).toPrecision(2));
    if (Math.abs(distance - usualMm) > 1e-6 * usualMm) steps.push(distance);
  }
  return steps.sort((left, right) => left - right);
}

/**
 * For each node of a solved surface the distance past which the stress there is
 * left out, in millimetres on the scale of the stress curves, for corners and for
 * held edges. An element is left out whole, so it is the least of the elements
 * around the node. A kind of edge the part does not have is absent.
 */
export function distancesOnSurface({ nodeMap }: Pick<SolverSurfaceMesh, "nodeMap">, model: OpenFEAModelJson, { distances }: Pick<StressRegionMap, "distances">): Partial<Record<OpenRegion, number[]>> {
  const ofNodes = ({ usualMm, leftOutPastMm }: ElementDistances) => {
    const least = new Float64Array(model.nodes.coordinates.length / 3).fill(FAR_AWAY * usualMm);
    let element = 0;
    for (const { connectivity, type } of model.elementBlocks) {
      const size = nodesPerElement(type);
      connectivity.forEach((node, index) => { least[node] = Math.min(least[node]!, leftOutPastMm[element + Math.floor(index / size)]!); });
      element += connectivity.length / size;
    }
    return nodeMap.map((node) => Number(least[node]!.toPrecision(4)));
  };
  const { corner, held_edge: heldEdge } = distances;
  return { ...(corner ? { corner: ofNodes(corner) } : {}), ...(heldEdge ? { held_edge: ofNodes(heldEdge) } : {}) };
}

/** The widest band of these edges, without the last digits, which differ from mesh to mesh. Zero where none has one. */
function usualDistanceMm(edges: readonly OpenEdge[], model: OpenFEAModelJson): number {
  const widest = edges.reduce((width, { bandWidth }) => Math.max(width, bandWidth), 0);
  return Number((widest * solverLengthToMm(model)).toPrecision(9));
}

function distancesFrom(region: OpenRegion, model: OpenFEAModelJson, map: Pick<StressRegionMap, "edges" | "edgeOfElement">): StressRegionMap["distances"] {
  const edges = map.edges.filter((edge) => edge.region === region);
  const usualMm = usualDistanceMm(edges, model);
  if (!usualMm) return {};
  const fromMm = distanceSteps(usualMm);
  const at = nodeReader(model);
  const tree = edgeTree(edges);
  const far: NearestEdge = { share: FAR_AWAY, edge: edges[0]! };
  const ofNode: Array<NearestEdge | undefined> = [];
  const nearestTo = (node: number) => ofNode[node] ??= nearestEdge(at(node), tree, far);
  const nearestOf = (corners: readonly number[]) => corners.reduce((nearest, corner) => (isNearer(nearestTo(corner), nearest) ? nearestTo(corner) : nearest), far);
  const judgedSteps = new Uint8Array(map.edgeOfElement.length);
  // One in the band of the other kind is left out there, never here.
  const leftOutPastMm = new Float64Array(judgedSteps.length).fill(far.share * usualMm);
  let element = 0;
  for (const { connectivity, type } of model.elementBlocks) {
    for (let start = 0; start < connectivity.length; start += nodesPerElement(type), element += 1) {
      const own = regionOfElement(map, element);
      if (own !== region && own !== "rest") continue;
      const corners = connectivity.slice(start, start + 4);
      const { share, edge } = nearestOf(corners);
      // Closer than its own size an element beside the edge does not tell, so it stays in.
      const resolved = share < 1 ? Math.max(share, shareResolved(corners, edge, at)) : share;
      const isBeyond = (distance: number) => distance === 0 || (distance === usualMm ? own === "rest" : resolved * usualMm >= distance * (1 - 1e-9));
      judgedSteps[element] = fromMm.findLastIndex(isBeyond) + 1;
      // As above, the usual distance splits the elements by their region.
      leftOutPastMm[element] = usualMm * (own === "rest" ? Math.max(1, resolved) : Math.min(0.99, resolved));
    }
  }
  const shownFromMm = (element: number) => {
    const corners = nodesOfElement(model, element).slice(0, 4);
    const sizeMm = usualMm * shareResolved(corners, nearestOf(corners).edge, at);
    return Math.min(usualMm, fromMm.find((distance) => distance * (1 - 1e-9) > sizeMm)!);
  };
  return { [region]: { usualMm, fromMm, judgedSteps, leftOutPastMm, shownFromMm } };
}

/** The size of an element by its corners, in shares of the band of an edge beside it and never more than one. */
function shareResolved([a, b, c, d]: readonly number[], { bandWidth }: OpenEdge, at: (node: number) => Vec3): number {
  // Each side belongs to two of the faces, so this is the mean of all six.
  const size = (meanSide([a!, b!, c!], at) + meanSide([a!, b!, d!], at) + meanSide([a!, c!, d!], at) + meanSide([b!, c!, d!], at)) / 4;
  return Math.min(1, size / bandWidth);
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

function regionOfElement({ edges, edgeOfElement }: Pick<StressRegionMap, "edges" | "edgeOfElement">, element: number): StressRegion {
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
  /** When it has them, in a run over time. */
  timeSeconds?: ArrayLike<number>;
  surfaceMesh?: SolverSurfaceMesh;
  /** The averaged stress on the nodes of the surface mesh. */
  averaged?: ArrayLike<number>;
}

/** Highest unaveraged stress in each region, or the lowest safety factor where the bodies differ in strength. */
export function regionPeaks(model: OpenFEAModelJson, map: StressRegionMap, results: ElementResults): StressRegions {
  const { stress, safetyFactor, timeSeconds } = results;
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
    return { stress: stress[element]!, ...(factor > 0 ? { safetyFactor: factor } : {}), pointMm: placeOfElement(model, element, results), ...(timeSeconds ? { timeSeconds: timeSeconds[element]! } : {}) };
  };
  const curveOf = (region: OpenRegion) => {
    const distances = map.distances[region];
    if (!distances) return {};
    const { usualMm, fromMm, judgedSteps, shownFromMm } = distances;
    // The worst element of each group that drops out at the same distance.
    const worstUpTo: Array<number | undefined> = fromMm.map(() => undefined);
    judgedSteps.forEach((steps, element) => {
      const last = worstUpTo[steps - 1];
      if (steps && (last === undefined || demand(element) > demand(last))) worstUpTo[steps - 1] = element;
    });
    const steps: Array<ReturnType<typeof peakAt> & { fromMm: number }> = [];
    let judged: number | undefined;
    for (let step = fromMm.length - 1; step >= 0; step -= 1) {
      const candidate = worstUpTo[step];
      if (candidate !== undefined && (judged === undefined || demand(candidate) > demand(judged))) {
        // The one so far starts where this one drops out.
        if (judged !== undefined) steps.unshift({ fromMm: fromMm[step + 1]!, ...peakAt(judged) });
        judged = candidate;
      }
    }
    return { curve: { usualMm, meshMm: shownFromMm(worst[region]!), steps: [{ fromMm: 0, ...peakAt(judged!) }, ...steps] } };
  };
  const openPeak = (region: OpenRegion) => {
    const element = worst[region];
    if (element === undefined) return {};
    // What a band too wide takes from the rest only matters where it carries more than the rest does.
    const meshTooCoarse = (besideCoarseEdge[region] ?? 0) > (worst.rest === undefined ? 0 : stress[worst.rest]!);
    const bandMm = map.edges[map.edgeOfElement[element]!]!.bandWidth * solverLengthToMm(model);
    return { [region]: { ...peakAt(element), bandMm, ...(meshTooCoarse ? { meshTooCoarse } : {}), ...curveOf(region) } };
  };
  return { ...openPeak("corner"), ...openPeak("held_edge"), ...(worst.rest !== undefined ? { rest: peakAt(worst.rest) } : {}) };
}

/** The largest permanent strain in each region, from that of every element after each load step. */
export function strainPeaks(model: OpenFEAModelJson, map: StressRegionMap, steps: ReadonlyArray<ArrayLike<number>>, surface: Pick<ElementResults, "surfaceMesh" | "averaged">): PlasticStrainRegions {
  const last = steps.at(-1)!;
  const worst: Partial<Record<StressRegion, number>> = {};
  const restSteps = steps.map(() => 0);
  map.edgeOfElement.forEach((_, element) => {
    const region = regionOfElement(map, element);
    const sofar = worst[region];
    if (sofar === undefined || last[element]! > last[sofar]!) worst[region] = element;
    if (region === "rest") steps.forEach((strains, step) => { restSteps[step] = Math.max(restSteps[step]!, strains[element]!); });
  });
  const peaks = Object.entries(worst).map(([region, element]) => [region, { strain: last[element]!, pointMm: placeOfElement(model, element, surface) }]);
  return { ...Object.fromEntries(peaks), restSteps };
}

/** The most loaded node of the element on the surface of the part, or its middle where it is inside. */
function placeOfElement(model: OpenFEAModelJson, element: number, { surfaceMesh, averaged }: Pick<ElementResults, "surfaceMesh" | "averaged">): Vec3 {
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
  const held = facets.map(({ nodes }) => nodes.reduce((directions, node) => directions & heldDirections[node]!, 7));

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

  const { wallAt, reachAt, distanceTo } = sectionReader(corners, normals, faces, at);
  const opposite = joinedFacets(model, facets);

  const edges: OpenEdge[] = [];
  for (const { a, b, left, right, turn } of shared) {
    const [besideLeft, besideRight] = [left, right].map((facet) => corners[facet]!.find((node) => node !== a && node !== b)!) as [number, number];
    const isSharp = faces[left] === faces[right]
      ? faces[left] === "" && turn > SHARP_FACET_TURN_DEGREES
      : turn - (curving[besideLeft]! + curving[besideRight]!) / 2 > SHARP_TURN_DEGREES;
    const [start, end] = [at(a), at(b)];
    // Material folds towards the other facet's outward side only at an inside corner.
    const foldsInward = dot(normals[left]!, subtract(at(besideRight), start)) > 0;
    const isHeldEdge = isClamped(held[left]!) !== isClamped(held[right]!)
      || (!held[left] !== !held[right] && (foldsInward || turn < WIDE_TURN_DEGREES));
    if (!isSharp && !isHeldEdge) continue;
    const elementSize = (meanSide(corners[left]!, at) + meanSide(corners[right]!, at)) / 2;
    const middle = start.map((value, axis) => (value + end[axis]!) / 2) as Vec3;
    const sideAt = (facet: number, beside: number): FaceAtEdge => {
      const across = cross(normals[facet]!, subtract(end, start));
      const length = Math.hypot(...across) * Math.sign(dot(across, subtract(at(beside), start)));
      return { middle, face: faces[facet]!, normal: normals[facet]!, away: scaled(across, 1 / length) };
    };
    const sides = [sideAt(left, besideLeft), sideAt(right, besideRight)] as const;
    // Two bodies held or pressed together make a corner where one ends on a face of the other.
    const restsOn = (side: number): FaceAtEdge | undefined => {
      const others = opposite.get([left, right][side]!);
      if (!isSharp || foldsInward || !others || others.has([right, left][side]!)) return undefined;
      const { normal, away } = sides[side]!;
      const gap = distanceTo(middle, scaled(away, -1), normal, others, 1e-3 * elementSize);
      return gap <= elementSize ? { middle: middle.map((value, axis) => value + gap * normal[axis]!) as Vec3, face: "", normal: scaled(normal, -1), away: scaled(away, -1) } : undefined;
    };
    const below = restsOn(0) ?? restsOn(1);
    const isInsideCorner = (isSharp && foldsInward) || below !== undefined;
    if (!isInsideCorner && !isHeldEdge) continue;
    edges.push({
      region: isInsideCorner ? "corner" : "held_edge",
      line: faces[left] === "" || faces[right] === "" ? `${a}:${b}` : [faces[left], faces[right]].sort().join("|"),
      start,
      end,
      sides: [...sides, below],
      elementSize,
      bandWidth: 0,
      tooCoarse: true
    });
  }
  const lines = new Map<string, OpenEdge[]>();
  for (const edge of edges) {
    const key = `${edge.region} ${edge.line}`;
    const line = lines.get(key);
    if (line) line.push(edge);
    else lines.set(key, [edge]);
  }
  for (const line of lines.values()) {
    const wall = thinEndOf(line, wallAt) ?? 0;
    const bandWidth = Math.min(BAND_OF_WALL * wall, thinEndOf(line, reachAt) ?? Number.POSITIVE_INFINITY);
    for (const edge of line) {
      edge.bandWidth = bandWidth;
      edge.tooCoarse = edge.elementSize > wall;
    }
  }
  return edges;
}

/** For each facet of a tie or contact the facets it is joined to. */
function joinedFacets({ meshConnections = [], surfaceSets = [] }: OpenFEAModelJson, facets: ReadonlyArray<{ id: number }>): Map<number, Set<number>> {
  const joined = new Map<number, Set<number>>();
  if (!meshConnections.length) return joined;
  const indexOf = new Map(facets.map(({ id }, index) => [id, index]));
  const facetsOf = (name: string) => surfaceSets.find((set) => set.name === name)?.facets.flatMap((id) => indexOf.get(id) ?? []) ?? [];
  for (const { source, target } of meshConnections) {
    const sides = [facetsOf(source), facetsOf(target)] as const;
    for (const [own, others] of [sides, [sides[1], sides[0]]] as const) {
      const set = new Set(others);
      for (const facet of own) joined.set(facet, joined.has(facet) ? new Set([...joined.get(facet)!, ...others]) : set);
    }
  }
  return joined;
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

/** The section at the thin end of a line, by the lower quartile of its readings: a ray can miss the far side beside a vertex. */
function thinEndOf(line: readonly OpenEdge[], readingAt: (edge: OpenEdge) => number): number | undefined {
  const step = Math.max(1, line.length / READINGS_PER_LINE);
  const readings: number[] = [];
  for (let position = 0; position < line.length; position += step) readings.push(readingAt(line[Math.floor(position)]!));
  const found = readings.filter(Number.isFinite).sort((left, right) => left - right);
  return found[Math.floor(found.length / 4)];
}

const FACET_GROUPS_PER_SIDE = 16;

/** Facets that lie close together and the box around them, so that a ray skips most of a large part. */
function facetGroups(triangles: Float64Array): Array<{ facets: number[]; low: Vec3; high: Vec3 }> {
  const origins = triangles.filter((_, index) => index % 9 < 3);
  const grid = cellsOver(origins, FACET_GROUPS_PER_SIDE);
  const groups = new Map<number, { facets: number[]; low: Vec3; high: Vec3 }>();
  for (let facet = 0; facet * 9 < triangles.length; facet += 1) {
    const [x, y, z] = [triangles[facet * 9]!, triangles[facet * 9 + 1]!, triangles[facet * 9 + 2]!];
    const key = grid.key(grid.along(x, 0), grid.along(y, 1), grid.along(z, 2));
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { facets: [], low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity] }));
    group.facets.push(facet);
    for (let axis = 0; axis < 3; axis += 1) {
      const from = triangles[facet * 9 + axis]!;
      const [second, third] = [triangles[facet * 9 + 3 + axis]!, triangles[facet * 9 + 6 + axis]!];
      group.low[axis] = Math.min(group.low[axis]!, from + Math.min(0, second, third));
      group.high[axis] = Math.max(group.high[axis]!, from + Math.max(0, second, third));
    }
  }
  return [...groups.values()];
}

function rayMeetsBox(origin: Vec3, direction: Vec3, low: Vec3, high: Vec3, within: number): boolean {
  let near = 0;
  let far = within;
  for (let axis = 0; axis < 3; axis += 1) {
    const toLow = (low[axis]! - origin[axis]!) / direction[axis]!;
    const toHigh = (high[axis]! - origin[axis]!) / direction[axis]!;
    near = Math.max(near, Math.min(toLow, toHigh));
    far = Math.min(far, Math.max(toLow, toHigh));
  }
  // A ray that runs in a side of the box gives no number there, and does meet it. The slack covers a facet flat on that side.
  return !(near > far * (1 + 1e-9) + 1e-9 * (high[0] - low[0] + high[1] - low[1] + high[2] - low[2]));
}

const ON_EDGE: Vec3 = [0, 0, 0];
const UNDER_FACE = [Math.PI / 8, Math.PI / 4, (3 * Math.PI) / 8];

/** Looks from an edge through the material: how thick it is behind the two faces that meet there, and how far they reach. */
function sectionReader(corners: readonly Vec3[], normals: readonly Vec3[], faces: readonly string[], at: (node: number) => Vec3) {
  const triangles = new Float64Array(corners.length * 9);
  corners.forEach(([a, b, c], index) => {
    const origin = at(a);
    triangles.set([...origin, ...subtract(at(b), origin), ...subtract(at(c), origin)], index * 9);
  });
  const groups = facetGroups(triangles);
  /** The first facet along a ray that is in the way, if any, and how far it is. */
  const firstAlong = (origin: Vec3, direction: Vec3, nearest: number, isInTheWay: (facet: number) => boolean): { distance: number; facet: number } => {
    const [ox, oy, oz] = origin;
    const [dx, dy, dz] = direction;
    let distance = Number.POSITIVE_INFINITY;
    let first = -1;
    for (const { facets, low, high } of groups) {
      if (!rayMeetsBox(origin, direction, low, high, distance)) continue;
      for (const facet of facets) {
        // Möller-Trumbore intersection, written out because it runs for very many facets.
        const i = facet * 9;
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
        const found = (e2x * qx + e2y * qy + e2z * qz) * inverse;
        if (found > nearest && found < distance && isInTheWay(facet)) [distance, first] = [found, facet];
      }
    }
    return { distance, facet: first };
  };
  /** Looks from the middle of an edge, or from just beside it so that the ray does not run along a facet. */
  const lookFrom = (middle: Vec3, step: number, towards: Vec3, direction: Vec3, isInTheWay: (facet: number) => boolean = () => true) =>
    firstAlong(middle.map((value, axis) => value + step * towards[axis]!) as Vec3, direction, step, isInTheWay);
  const stepAt = ({ start, end }: OpenEdge) => 1e-3 * Math.hypot(...subtract(end, start));
  /** Where a face ends. A curved face turns out of the ray's way, which is not its end; without names nothing tells the two apart. */
  const endOf = (side: FaceAtEdge | undefined, step: number) => (side?.face
    ? lookFrom(side.middle, step, scaled(side.normal, -1), side.away, (facet) => faces[facet] !== side.face)
    : { distance: Number.POSITIVE_INFINITY, facet: -1 });
  return {
    wallAt: (edge: OpenEdge) => {
      const [left, right] = edge.sides;
      const step = stepAt(edge);
      // Between the straight looks behind the two faces, where a hole nearby ends the wall as its far side does. The depth counts, not the slant.
      const between = (share: number) => {
        const slanted = left.normal.map((value, axis) => (share - 1) * value - share * right.normal[axis]!) as Vec3;
        return lookFrom(left.middle, step, ON_EDGE, scaled(slanted, -1 / Math.min(dot(slanted, left.normal), dot(slanted, right.normal)))).distance;
      };
      // The face beside it runs along the ray, and leans into it where it is curved. The far side of a wall lies across it.
      const behind = ({ middle, normal, away }: FaceAtEdge) => lookFrom(middle, step, away, scaled(normal, -1), (facet) => Math.abs(dot(normals[facet]!, normal)) > 0.5).distance;
      // Close under a face that folds inward, for a hole beside the corner. What ends the face itself is no wall.
      const under = (side: FaceAtEdge) => {
        const end = endOf(side, step).facet;
        if (end < 0) return [];
        return UNDER_FACE.map((angle) => lookFrom(side.middle, step, ON_EDGE, side.away.map((value, axis) => Math.cos(angle) * value - Math.sin(angle) * side.normal[axis]!) as Vec3))
          .flatMap(({ distance, facet }) => (facet < 0 || faces[facet] === faces[end] || faces[facet] === side.face ? [] : [distance]));
      };
      const foldsInward = dot(right.away, left.normal) > 0;
      // Straight behind the faces of an edge sharper than a right angle there is no material.
      if (!foldsInward && dot(right.away, left.away) > 0.1) return between(0.5);
      return Math.min(
        ...edge.sides.map((side) => (side ? behind(side) : Number.POSITIVE_INFINITY)),
        between(0.25), between(0.5), between(0.75),
        ...(foldsInward ? [...under(left), ...under(right)] : [])
      );
    },
    reachAt: (edge: OpenEdge) => Math.min(...edge.sides.map((side) => endOf(side, stepAt(edge)).distance)),
    /** From a point just beside `middle` straight to the nearest of some facets, which may lie on it. */
    distanceTo: (middle: Vec3, towards: Vec3, direction: Vec3, targets: ReadonlySet<number>, step: number) => {
      const from = middle.map((value, axis) => value + step * (towards[axis]! - 2 * direction[axis]!)) as Vec3;
      return firstAlong(from, direction, step, (facet) => targets.has(facet)).distance - 2 * step;
    }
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

/** A grid over points given as x, y, z after each other: the cell of a value along an axis, and one number for three of them. */
function cellsOver(points: ArrayLike<number>, perSide: number) {
  const origin: Vec3 = [Infinity, Infinity, Infinity];
  let far = -Infinity;
  for (let index = 0; index < points.length; index += 1) origin[index % 3] = Math.min(origin[index % 3]!, points[index]!);
  for (let index = 0; index < points.length; index += 1) far = Math.max(far, points[index]! - origin[index % 3]!);
  return {
    along: (value: number, axis: number) => Math.min(perSide - 1, Math.max(0, Math.floor(((value - origin[axis]!) / far) * perSide))),
    key: (x: number, y: number, z: number) => (x * perSide + y) * perSide + z
  };
}

const NODE_CELLS_PER_SIDE = 64;

/** Sorts the nodes into a grid over the part, so that each edge only looks at the ones around it. */
function nodesByCell(model: OpenFEAModelJson): (low: Vec3, high: Vec3) => Generator<number> {
  const { coordinates } = model.nodes;
  const { along: cellAt, key: keyOf } = cellsOver(coordinates, NODE_CELLS_PER_SIDE);
  const cells = new Map<number, number[]>();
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

interface NearestEdge {
  /** The distance in shares of the band there. */
  share: number;
  edge: OpenEdge;
}

/** Where two lines meet, both are as near: the one with the thinner wall counts, whatever the order. */
const isNearer = (one: NearestEdge, other: NearestEdge) => one.share < other.share || (one.share === other.share && one.edge.bandWidth < other.edge.bandWidth);

/** Edges that lie close together and the box around them, halved until few are left, so that a point only looks at the ones near it. */
interface EdgeTree {
  low: Vec3;
  high: Vec3;
  widestBand: number;
  edges: readonly OpenEdge[];
  halves?: readonly [EdgeTree, EdgeTree];
}

const EDGES_PER_LEAF = 4;

function edgeTree(edges: readonly OpenEdge[]): EdgeTree {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  let widestBand = 0;
  for (const { start, end, bandWidth } of edges) {
    widestBand = Math.max(widestBand, bandWidth);
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis]!, start[axis]!, end[axis]!);
      high[axis] = Math.max(high[axis]!, start[axis]!, end[axis]!);
    }
  }
  const box = { low, high, widestBand, edges };
  if (edges.length <= EDGES_PER_LEAF) return box;
  const size = subtract(high, low);
  const longest = size.indexOf(Math.max(...size));
  const sorted = [...edges].sort((left, right) => left.start[longest]! + left.end[longest]! - right.start[longest]! - right.end[longest]!);
  const middle = sorted.length >> 1;
  return { ...box, halves: [edgeTree(sorted.slice(0, middle)), edgeTree(sorted.slice(middle))] };
}

function nearestEdge(point: Vec3, { halves, edges }: EdgeTree, sofar: NearestEdge): NearestEdge {
  let nearest = sofar;
  if (!halves) {
    for (const edge of edges) {
      const distance = distanceToEdge(point, edge);
      const share = distance > 0 ? distance / edge.bandWidth : 0;
      if (isNearer({ share, edge }, nearest)) nearest = { share, edge };
    }
    return nearest;
  }
  const shares = [shareToBox(point, halves[0]), shareToBox(point, halves[1])] as const;
  for (const half of shares[0] <= shares[1] ? [0, 1] as const : [1, 0] as const) {
    if (shares[half] <= nearest.share) nearest = nearestEdge(point, halves[half], nearest);
  }
  return nearest;
}

/** No edge in the box is nearer than this. */
function shareToBox([x, y, z]: Vec3, { low, high, widestBand }: EdgeTree): number {
  const distance = Math.hypot(Math.max(low[0] - x, 0, x - high[0]), Math.max(low[1] - y, 0, y - high[1]), Math.max(low[2] - z, 0, z - high[2]));
  return distance > 0 ? distance / widestBand : 0;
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
