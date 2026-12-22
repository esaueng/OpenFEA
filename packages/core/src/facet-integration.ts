export type FacetIntegration = {
  /** True area of the (possibly curved) facet. */
  area: number;
  /** Integral of the unit normal over the facet, oriented by the node winding. */
  areaVector: [number, number, number];
  /** Area-weighted centroid. */
  centroid: [number, number, number];
  /** Integral of each shape function over the area; sums to `area`. */
  shapeAreas: Float64Array;
  /** Integral of each shape function times the unit normal, x, y, z per node; sums to `areaVector`. */
  shapeAreaVectors: Float64Array;
};

type FacetShapePoint = {
  shape: number[];
  /** Shape-function derivatives with respect to the second and third barycentric coordinates. */
  dXi: number[];
  dEta: number[];
  weight: number;
};

// Seven-point rule of degree 5. The normal times a Tri6 shape function is a
// polynomial of degree 4 on a curved facet, so its integral is exact.
const ROOT_15 = Math.sqrt(15);
const TRIANGLE_QUADRATURE: ReadonlyArray<{ barycentric: readonly [number, number, number]; weight: number }> = [
  { barycentric: [1 / 3, 1 / 3, 1 / 3], weight: 9 / 80 },
  ...symmetricPoints((6 - ROOT_15) / 21, (155 - ROOT_15) / 2400),
  ...symmetricPoints((6 + ROOT_15) / 21, (155 + ROOT_15) / 2400)
];

/** The centroid rule is exact for the linear shape functions of a flat triangle. */
const TRI3_POINTS: FacetShapePoint[] = [{ shape: [1 / 3, 1 / 3, 1 / 3], dXi: [-1, 1, 0], dEta: [-1, 0, 1], weight: 1 / 2 }];
const TRI3_PRODUCT_POINTS = TRIANGLE_QUADRATURE.map(({ barycentric, weight }): FacetShapePoint => ({
  shape: [...barycentric], dXi: [-1, 1, 0], dEta: [-1, 0, 1], weight
}));
const TRI6_POINTS = TRIANGLE_QUADRATURE.map(({ barycentric, weight }) => tri6Point(barycentric, weight));

/** Integrals a distributed surface load needs, on the isoparametric Tri3 or Tri6 facet. */
export function integrateFacet(coordinates: ArrayLike<number>, nodes: ArrayLike<number>): FacetIntegration {
  const count = nodes.length;
  const shapeAreas = new Float64Array(count);
  const shapeAreaVectors = new Float64Array(count * 3);
  const areaVector: [number, number, number] = [0, 0, 0];
  let area = 0;
  for (const point of pointsFor(count)) {
    const vector = scaledNormal(coordinates, nodes, point);
    const pointArea = Math.hypot(vector[0], vector[1], vector[2]);
    area += pointArea;
    for (let component = 0; component < 3; component += 1) areaVector[component] += vector[component];
    for (let local = 0; local < count; local += 1) {
      const shape = point.shape[local];
      shapeAreas[local] += shape * pointArea;
      for (let component = 0; component < 3; component += 1) {
        shapeAreaVectors[local * 3 + component] += shape * vector[component];
      }
    }
  }
  const centroid: [number, number, number] = [0, 0, 0];
  for (let local = 0; local < count; local += 1) {
    const weight = area > 0 ? shapeAreas[local] / area : 1 / count;
    for (let component = 0; component < 3; component += 1) {
      centroid[component] += weight * coordinateAt(coordinates, nodes[local], component);
    }
  }
  return { area, areaVector, centroid, shapeAreas, shapeAreaVectors };
}

/**
 * Quadrature points of a facet with their shape functions, unit normal and
 * share of the area. Products of two shape functions integrate exactly on a
 * flat facet.
 */
export function facetQuadrature(
  coordinates: ArrayLike<number>,
  nodes: ArrayLike<number>
): Array<{ shape: number[]; normal: [number, number, number]; area: number }> {
  return (nodes.length === 3 ? TRI3_PRODUCT_POINTS : pointsFor(nodes.length)).map((point) => {
    const [x, y, z] = scaledNormal(coordinates, nodes, point);
    const area = Math.hypot(x, y, z);
    return { shape: point.shape, normal: area > 0 ? [x / area, y / area, z / area] : [0, 0, 0], area };
  });
}

/** x,ξ × x,η times the quadrature weight. */
function scaledNormal(
  coordinates: ArrayLike<number>,
  nodes: ArrayLike<number>,
  point: FacetShapePoint
): [number, number, number] {
  let ux = 0;
  let uy = 0;
  let uz = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  for (let local = 0; local < nodes.length; local += 1) {
    const x = coordinateAt(coordinates, nodes[local], 0);
    const y = coordinateAt(coordinates, nodes[local], 1);
    const z = coordinateAt(coordinates, nodes[local], 2);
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

function pointsFor(nodeCount: number): FacetShapePoint[] {
  if (nodeCount === 3) return TRI3_POINTS;
  if (nodeCount === 6) return TRI6_POINTS;
  throw new Error(`Surface facets need three or six nodes; received ${nodeCount}.`);
}

/** Tri6 node order: three corners, then the midsides of (0,1), (1,2) and (2,0). */
function tri6Point([a, b, c]: readonly [number, number, number], weight: number): FacetShapePoint {
  return {
    shape: [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a],
    dXi: [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c],
    dEta: [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)],
    weight
  };
}

/** The three points with barycentric coordinates (1 − 2t, t, t) and its rotations. */
function symmetricPoints(t: number, weight: number) {
  const s = 1 - 2 * t;
  return ([[s, t, t], [t, s, t], [t, t, s]] as const).map((barycentric) => ({ barycentric, weight }));
}

function coordinateAt(coordinates: ArrayLike<number>, node: number, component: number): number {
  return coordinates[node * 3 + component] ?? 0;
}
