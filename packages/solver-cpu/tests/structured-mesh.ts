import { extractBoundarySurfaceFacets, type OpenFEAModelJson, type SurfaceFacetJson } from "@openfea/core";

export type Point = [number, number, number];

/** Maps parametric coordinates in [0, 1]³ to a point of the solid. Must preserve orientation. */
export type SolidMapping = (u: number, v: number, w: number) => Point;

export type BlockFace = "u0" | "u1" | "v0" | "v1" | "w0" | "w1";

export type StructuredTetMesh = {
  order: "Tet4" | "Tet10";
  coordinates: number[];
  /** Element connectivity; Tet10 midside nodes follow edges 01, 12, 02, 03, 13, 23. */
  connectivity: number[];
  elementCount: number;
  /** Parametric coordinates of each node. */
  parameters: Point[];
  facets: SurfaceFacetJson[];
  /** Facet ids on each face of the parametric block. */
  faceFacets: Record<BlockFace, number[]>;
  nodesWhere(select: (parameters: Point) => boolean): number[];
};

const TET10_EDGES = [[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]] as const;
const AXIS_PATHS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const;
const PARAMETER_TOLERANCE = 1e-9;

/**
 * Meshes a mapped block with nu × nv × nw hexahedra, each split into six
 * tetrahedra along its main diagonal, so neighbouring cells always match.
 * Tet10 midside nodes are mapped like the vertices, which puts them on the
 * true curved surface, unless `straightEdges` centres them between their
 * vertices.
 */
export function structuredTetMesh(options: {
  divisions: Point;
  order: "Tet4" | "Tet10";
  map: SolidMapping;
  /** Cell boundaries in each parametric direction; uniform by default. */
  grading?: [number[] | undefined, number[] | undefined, number[] | undefined];
  straightEdges?: boolean;
}): StructuredTetMesh {
  const [nu, nv, nw] = options.divisions;
  const stations = options.divisions.map((count, axis) => {
    const given = options.grading?.[axis];
    if (given && given.length !== count + 1) throw new Error(`Grading of axis ${axis} needs ${count + 1} stations.`);
    return given ?? Array.from({ length: count + 1 }, (_, index) => index / count);
  });
  // Nodes live on a grid of half cells; only the ones an element uses are kept.
  const parameter = (axis: number, half: number) => {
    const line = stations[axis]!;
    const cell = Math.floor(half / 2);
    return half % 2 === 0 ? line[cell]! : (line[cell]! + line[cell + 1]!) / 2;
  };
  const nodeByKey = new Map<string, number>();
  const coordinates: number[] = [];
  const parameters: Point[] = [];
  const parametersAt = (half: readonly number[]): Point => [parameter(0, half[0]!), parameter(1, half[1]!), parameter(2, half[2]!)];
  const pointAt = (half: readonly number[]): Point => {
    if (!options.straightEdges) return options.map(...parametersAt(half));
    // Every edge runs from a lower to a higher vertex, so odd entries give its direction.
    const start = options.map(...parametersAt(half.map((value) => value - value % 2)));
    const end = options.map(...parametersAt(half.map((value) => value + value % 2)));
    return [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
  };
  const nodeAt = (half: readonly number[]): number => {
    const key = half.join(",");
    const existing = nodeByKey.get(key);
    if (existing !== undefined) return existing;
    const node = parameters.length;
    nodeByKey.set(key, node);
    parameters.push(parametersAt(half));
    coordinates.push(...pointAt(half));
    return node;
  };

  const connectivity: number[] = [];
  let elementCount = 0;
  for (let k = 0; k < nw; k += 1) for (let j = 0; j < nv; j += 1) for (let i = 0; i < nu; i += 1) {
    AXIS_PATHS.forEach((path, pathIndex) => {
      const corners = [[2 * i, 2 * j, 2 * k]];
      for (const axis of path) corners.push(corners.at(-1)!.map((value, index) => index === axis ? value + 2 : value));
      // Odd axis permutations give left-handed tetrahedra.
      if (pathIndex === 1 || pathIndex === 2 || pathIndex === 5) [corners[1], corners[2]] = [corners[2]!, corners[1]!];
      connectivity.push(...corners.map(nodeAt));
      if (options.order === "Tet10") {
        for (const [a, b] of TET10_EDGES) connectivity.push(nodeAt(corners[a]!.map((value, index) => (value + corners[b]![index]!) / 2)));
      }
      elementCount += 1;
    });
  }

  const facets = extractBoundarySurfaceFacets({
    nodes: { coordinates },
    elementBlocks: [{ name: "solid", type: options.order, material: "solid", connectivity }]
  });
  const facetsWhere = (axis: number, value: number) => facets
    .filter((facet) => facet.nodes.every((node) => Math.abs(parameters[node]![axis]! - value) < PARAMETER_TOLERANCE))
    .map((facet) => facet.id);
  return {
    order: options.order,
    coordinates,
    connectivity,
    elementCount,
    parameters,
    facets,
    faceFacets: {
      u0: facetsWhere(0, 0),
      u1: facetsWhere(0, 1),
      v0: facetsWhere(1, 0),
      v1: facetsWhere(1, 1),
      w0: facetsWhere(2, 0),
      w1: facetsWhere(2, 1)
    },
    nodesWhere: (select) => parameters.flatMap((at, node) => select(at) ? [node] : [])
  };
}

export type SupportSpec = { nodes: number[]; components: Array<"x" | "y" | "z"> };

/** A static one-material model (m-N-s-Pa) on a structured mesh; surface sets are the block faces. */
export function structuredModel(
  mesh: StructuredTetMesh,
  options: {
    material: { youngModulus: number; poissonRatio: number; density?: number; yieldStrength?: number };
    supports: SupportSpec[];
    loads: OpenFEAModelJson["loads"];
  }
): OpenFEAModelJson {
  return {
    schema: "opencae.model",
    schemaVersion: "0.4.0",
    nodes: { coordinates: mesh.coordinates },
    materials: [{ name: "solid", type: "isotropicLinearElastic", ...options.material }],
    elementBlocks: [{ name: "solid", type: mesh.order, material: "solid", connectivity: mesh.connectivity }],
    nodeSets: options.supports.map((support, index) => ({ name: `support-${index}`, nodes: support.nodes })),
    elementSets: [{ name: "all", elements: Array.from({ length: mesh.elementCount }, (_, element) => element) }],
    surfaceFacets: mesh.facets,
    surfaceSets: Object.entries(mesh.faceFacets).flatMap(([name, facets]) => facets.length ? [{ name, facets }] : []),
    boundaryConditions: options.supports.map((support, index) => ({
      name: `support-${index}`,
      type: "fixed",
      nodeSet: `support-${index}`,
      components: support.components
    })),
    loads: options.loads,
    steps: [{
      name: "static",
      type: "staticLinear",
      boundaryConditions: options.supports.map((_, index) => `support-${index}`),
      loads: options.loads.map((load) => load.name)
    }],
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" }
  };
}

export const near = (value: number, target: number) => Math.abs(value - target) < PARAMETER_TOLERANCE;

/** Relative difference from a nonzero reference. */
export const relativeError = (value: number, reference: number) => value / reference - 1;

/** Cell boundaries that grow geometrically from 0 to 1; `ratio` is last cell over first. */
export function gradedStations(count: number, ratio: number): number[] {
  const growth = count > 1 ? ratio ** (1 / (count - 1)) : 1;
  const sizes = Array.from({ length: count }, (_, index) => growth ** index);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  let position = 0;
  return [0, ...sizes.map((size, index) => (index === count - 1 ? 1 : (position += size / total)))];
}
