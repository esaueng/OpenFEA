import type { SolverSurfaceMesh } from "../../../projectFile";

/**
 * Dihedral angle past which a surface edge is an edge of the part: it shades sharp and is
 * drawn in the outline. The coarsest hole the mesher makes has 12 sides, 30 degrees apart,
 * and must read as a curve.
 */
const CREASE_ANGLE_DEGREES = 35;

export interface SurfaceTopology {
  /**
   * Surface node behind each render vertex. A node on a crease has one vertex per smooth
   * side, so a flat face keeps its own normal and is not shaded towards its neighbour.
   */
  vertexNode: Uint32Array;
  /** Render-vertex triples, in the order of `surfaceMesh.triangles`. */
  indices: Uint32Array;
  /** Render-vertex pairs along the part's outline: creases, open and non-manifold edges. */
  featureEdges: Uint32Array;
  /** Render-vertex pairs along the element boundaries. */
  elementEdges: Uint32Array;
}

export function buildSurfaceTopology(surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "triangles">): SurfaceTopology {
  const { nodes, triangles } = surfaceMesh;
  const cornerNode = new Uint32Array(triangles.length * 3);
  triangles.forEach((triangle, index) => cornerNode.set(triangle, index * 3));
  const normals = unitTriangleNormals(nodes, triangles);
  const edges = collectEdges(nodes.length, cornerNode);

  const creaseCosine = Math.cos((CREASE_ANGLE_DEGREES * Math.PI) / 180);
  const quadraticFacet = quadraticFacetOfTriangles(triangles);
  const smoothGroup = new CornerGroups(cornerNode.length);
  const featureCorners: number[] = [];
  const elementCorners: number[] = [];

  for (let edge = 0; edge < edges.count; edge += 1) {
    const cornerA = edges.firstCorner[edge]!;
    const cornerB = edges.secondCorner[edge]!;
    const manifold = edges.uses[edge] === 2;
    const triangleA = Math.floor(cornerA / 3);
    const triangleB = manifold ? Math.floor(cornerB / 3) : -1;
    const cosine = manifold ? dot(normals, triangleA, triangleB) : -1;
    if (cosine >= creaseCosine) {
      const endA = nextCorner(cornerA);
      const endB = nextCorner(cornerB);
      // The two triangles usually run along the edge in opposite directions.
      const opposed = cornerNode[cornerA] === cornerNode[endB];
      smoothGroup.join(cornerA, opposed ? endB : cornerB);
      smoothGroup.join(endA, opposed ? cornerB : endB);
    } else {
      featureCorners.push(cornerA, nextCorner(cornerA));
    }
    const insideQuadraticFacet = manifold && quadraticFacet !== null && quadraticFacet[triangleA] === quadraticFacet[triangleB];
    if (!insideQuadraticFacet) elementCorners.push(cornerA, nextCorner(cornerA));
  }

  const vertexOfGroup = new Int32Array(cornerNode.length).fill(-1);
  const indices = new Uint32Array(cornerNode.length);
  const vertexNode: number[] = [];
  for (let corner = 0; corner < cornerNode.length; corner += 1) {
    const group = smoothGroup.find(corner);
    if (vertexOfGroup[group] === -1) {
      vertexOfGroup[group] = vertexNode.length;
      vertexNode.push(cornerNode[corner]!);
    }
    indices[corner] = vertexOfGroup[group]!;
  }
  return {
    vertexNode: Uint32Array.from(vertexNode),
    indices,
    featureEdges: Uint32Array.from(featureCorners, (corner) => indices[corner]!),
    elementEdges: Uint32Array.from(elementCorners, (corner) => indices[corner]!)
  };
}

/**
 * The quadratic facet each triangle belongs to, or null for a surface of linear facets.
 *
 * The solver writes a six-node facet as four consecutive triangles, three at the corners and
 * one joining the mid-side nodes. The mesh carries no element order, so the pattern is
 * matched, and only when the whole surface follows it.
 */
export function quadraticFacetOfTriangles(triangles: SolverSurfaceMesh["triangles"]): Uint32Array | null {
  if (!triangles.length || triangles.length % 4 !== 0) return null;
  const facet = new Uint32Array(triangles.length);
  for (let start = 0; start < triangles.length; start += 4) {
    const [, mid01, mid20] = triangles[start]!;
    const [secondMid01, , mid12] = triangles[start + 1]!;
    const [thirdMid20, thirdMid12] = triangles[start + 2]!;
    const inner = triangles[start + 3]!;
    const matches = secondMid01 === mid01 && thirdMid20 === mid20 && thirdMid12 === mid12
      && inner[0] === mid01 && inner[1] === mid12 && inner[2] === mid20;
    if (!matches) return null;
    facet.fill(start / 4, start, start + 4);
  }
  return facet;
}

interface EdgeTable {
  count: number;
  /** Corner whose triangle side, to the next corner, is the edge; from the first two triangles. */
  firstCorner: Uint32Array;
  secondCorner: Uint32Array;
  uses: Uint8Array;
}

function collectEdges(nodeCount: number, cornerNode: Uint32Array): EdgeTable {
  // Buckets chained per lower node: a Map of string or packed keys is several times slower
  // at the 300k edges of a fine surface.
  const bucket = new Int32Array(nodeCount).fill(-1);
  const chain = new Int32Array(cornerNode.length);
  const upperNode = new Uint32Array(cornerNode.length);
  const firstCorner = new Uint32Array(cornerNode.length);
  const secondCorner = new Uint32Array(cornerNode.length);
  const uses = new Uint8Array(cornerNode.length);
  let count = 0;
  for (let corner = 0; corner < cornerNode.length; corner += 1) {
    const start = cornerNode[corner]!;
    const end = cornerNode[nextCorner(corner)]!;
    if (start === end) continue;
    const lower = Math.min(start, end);
    const upper = Math.max(start, end);
    let edge = bucket[lower]!;
    while (edge !== -1 && upperNode[edge] !== upper) edge = chain[edge]!;
    if (edge === -1) {
      edge = count;
      count += 1;
      upperNode[edge] = upper;
      firstCorner[edge] = corner;
      uses[edge] = 1;
      chain[edge] = bucket[lower]!;
      bucket[lower] = edge;
    } else {
      if (uses[edge] === 1) secondCorner[edge] = corner;
      if (uses[edge]! < 255) uses[edge]! += 1;
    }
  }
  return { count, firstCorner, secondCorner, uses };
}

function nextCorner(corner: number): number {
  return corner % 3 === 2 ? corner - 2 : corner + 1;
}

function unitTriangleNormals(nodes: SolverSurfaceMesh["nodes"], triangles: SolverSurfaceMesh["triangles"]): Float64Array {
  const normals = new Float64Array(triangles.length * 3);
  triangles.forEach(([a, b, c], index) => {
    const origin = nodes[a];
    const second = nodes[b];
    const third = nodes[c];
    if (!origin || !second || !third) return;
    const ux = second[0] - origin[0], uy = second[1] - origin[1], uz = second[2] - origin[2];
    const vx = third[0] - origin[0], vy = third[1] - origin[1], vz = third[2] - origin[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    // A degenerate triangle keeps a zero normal and so reads as a crease on every side.
    if (!(length > 0)) return;
    normals[index * 3] = nx / length;
    normals[index * 3 + 1] = ny / length;
    normals[index * 3 + 2] = nz / length;
  });
  return normals;
}

function dot(normals: Float64Array, a: number, b: number): number {
  return normals[a * 3]! * normals[b * 3]! + normals[a * 3 + 1]! * normals[b * 3 + 1]! + normals[a * 3 + 2]! * normals[b * 3 + 2]!;
}

/** Union-find over triangle corners. */
class CornerGroups {
  private readonly parent: Uint32Array;

  constructor(count: number) {
    this.parent = Uint32Array.from({ length: count }, (_, index) => index);
  }

  find(corner: number): number {
    const { parent } = this;
    let root = corner;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]!]!;
      root = parent[root]!;
    }
    return root;
  }

  join(a: number, b: number): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) this.parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  }
}
