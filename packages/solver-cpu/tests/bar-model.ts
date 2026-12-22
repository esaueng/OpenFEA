import { elevateTet4MeshToTet10, extractBoundarySurfaceFacets, type OpenFEAModelJson, type SurfaceSetJson } from "@openfea/core";

/** Corners of the six tetrahedra that fill a brick and match those of its neighbours. */
const KUHN_TETS = [[0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6], [0, 5, 1, 6]] as const;

export type BarOptions = {
  size: [number, number, number];
  cells: [number, number, number];
  order?: "Tet4" | "Tet10";
  youngModulus?: number;
  poissonRatio?: number;
  density?: number;
};

/**
 * A steel bar from the origin along x in mm-N-s-MPa, clamped at x = 0 by the
 * boundary condition "clamp". Surface sets "left" and "right" are its ends.
 */
export function barModel(options: BarOptions): OpenFEAModelJson {
  const { size, cells } = options;
  const node = (i: number, j: number, k: number) => (i * (cells[1] + 1) + j) * (cells[2] + 1) + k;
  let coordinates: number[] = [];
  for (let i = 0; i <= cells[0]; i += 1) {
    for (let j = 0; j <= cells[1]; j += 1) {
      for (let k = 0; k <= cells[2]; k += 1) coordinates.push((size[0] * i) / cells[0], (size[1] * j) / cells[1], (size[2] * k) / cells[2]);
    }
  }
  let elements: number[][] = [];
  for (let i = 0; i < cells[0]; i += 1) {
    for (let j = 0; j < cells[1]; j += 1) {
      for (let k = 0; k < cells[2]; k += 1) {
        const corners = [
          node(i, j, k), node(i + 1, j, k), node(i + 1, j + 1, k), node(i, j + 1, k),
          node(i, j, k + 1), node(i + 1, j, k + 1), node(i + 1, j + 1, k + 1), node(i, j + 1, k + 1)
        ];
        for (const tet of KUHN_TETS) elements.push(tet.map((corner) => corners[corner]));
      }
    }
  }
  const order = options.order ?? "Tet10";
  if (order === "Tet10") ({ coordinates, elements } = elevateTet4MeshToTet10({ coordinates, elements }));
  const base: OpenFEAModelJson = {
    schema: "opencae.model",
    schemaVersion: "0.4.0",
    nodes: { coordinates },
    materials: [{
      name: "steel",
      type: "isotropicLinearElastic",
      youngModulus: options.youngModulus ?? 210_000,
      poissonRatio: options.poissonRatio ?? 0.3,
      density: options.density ?? 7.85e-9,
      yieldStrength: 250
    }],
    elementBlocks: [{ name: "bar", type: order, material: "steel", connectivity: elements.flat() }],
    nodeSets: [],
    elementSets: [{ name: "all", elements: elements.map((_, index) => index) }],
    boundaryConditions: [],
    loads: [],
    steps: [],
    coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" }
  };
  const surfaceFacets = extractBoundarySurfaceFacets(base);
  const nodesAt = (x: number) => Array.from({ length: coordinates.length / 3 }, (_, index) => index).filter((index) => Math.abs(coordinates[index * 3] - x) < 1e-9 * size[0]);
  const end = (name: string, x: number): SurfaceSetJson => {
    const onEnd = new Set(nodesAt(x));
    return { name, facets: surfaceFacets.filter((facet) => facet.nodes.every((index) => onEnd.has(index))).map((facet) => facet.id) };
  };
  return {
    ...base,
    surfaceFacets,
    surfaceSets: [end("left", 0), end("right", size[0])],
    nodeSets: [{ name: "leftNodes", nodes: nodesAt(0) }, { name: "rightNodes", nodes: nodesAt(size[0]) }],
    boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "leftNodes", components: ["x", "y", "z"] }],
    steps: [{ name: "reference", type: "modal", boundaryConditions: ["clamp"], modeCount: 1 }]
  };
}
