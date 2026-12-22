/**
 * A nodal result on the solid mesh, so a section can show values inside the part.
 *
 * Contract for whoever supplies it:
 * - Node positions are in the coordinates of the result surface mesh on screen (solver
 *   space, metres for solver meshes) and describe the undeformed part.
 * - `scalar` is the quantity being contoured: same field, component, frame and display unit
 *   as the surface field. Averaging must match it too, or the cut edge and the surface will
 *   disagree in colour.
 * - `displacement` is in the unit of the surface displacement field. Without it the section
 *   is drawn undeformed, so omit it only when the surface is undeformed as well.
 * - Arrays are read, never kept or written; a new frame is a new object.
 */
export interface ResultVolumeField {
  /** x, y, z per node. */
  nodePositions: ArrayLike<number>;
  /** `nodesPerElement` node indices per tetrahedron. */
  connectivity: ArrayLike<number>;
  /** 4 for corner nodes only. 10 adds the mid-edge nodes in solver order: 01 12 02 03 13 23. */
  nodesPerElement: 4 | 10;
  /** One value per node. */
  scalar: ArrayLike<number>;
  /** x, y, z per node. */
  displacement?: ArrayLike<number>;
}

/** Points with `normal · p + constant >= 0` are kept, as in three.js clipping planes. */
export interface SectionPlaneEquation {
  normal: readonly [number, number, number];
  constant: number;
}

/** Unindexed triangles lying on the plane, with the result interpolated at each vertex. */
export interface VolumeSection {
  positions: Float32Array;
  scalars: Float32Array;
}

/** Local index standing for the element's centre, which has no node of its own. */
const CENTRE = 10;
/** A ten-node tetrahedron as linear ones. Their outer faces are the four triangles the solver
 *  surface uses for a six-node facet, so the section meets the surface exactly. */
const QUADRATIC_SUB_TETS = [
  [0, 4, 6, 7],
  [4, 1, 5, 8],
  [6, 5, 2, 9],
  [7, 8, 9, 3],
  // The inner octahedron, split about its centre: a split along one of its diagonals would
  // draw the average of two mid-edge values there instead of the element's own value.
  [CENTRE, 4, 6, 7],
  [CENTRE, 4, 5, 8],
  [CENTRE, 6, 5, 9],
  [CENTRE, 7, 8, 9],
  [CENTRE, 4, 5, 6],
  [CENTRE, 4, 8, 7],
  [CENTRE, 5, 9, 8],
  [CENTRE, 6, 9, 7]
] as const;
/** Quadratic shape functions at the element's centre. */
const CENTRE_CORNER_WEIGHT = -1 / 8;
const CENTRE_MID_EDGE_WEIGHT = 1 / 4;
const LINEAR_SUB_TETS = [[0, 1, 2, 3]] as const;

/**
 * Cuts the solid mesh, displaced by `vectorScale`, with a plane.
 *
 * Values are interpolated linearly between neighbouring nodes, mid-edge ones included, the
 * same approximation the surface contours make. They are exact at every node and at the
 * centre of a ten-node element.
 */
export function sliceVolumeField(field: ResultVolumeField, plane: SectionPlaneEquation, vectorScale = 0): VolumeSection {
  const { nodePositions, connectivity, nodesPerElement, scalar, displacement } = field;
  const nodeCount = scalar.length;
  if (nodePositions.length !== nodeCount * 3 || (displacement && displacement.length !== nodeCount * 3)) {
    throw new Error("Volume field arrays do not describe the same nodes.");
  }
  if (connectivity.length % nodesPerElement !== 0) {
    throw new Error("Volume field connectivity is not a whole number of elements.");
  }

  const scale = displacement ? vectorScale : 0;
  // One slot past the nodes holds the centre of the element being cut.
  const centre = nodeCount;
  const drawn = new Float64Array((nodeCount + 1) * 3);
  const distance = new Float64Array(nodeCount + 1);
  const values = new Float64Array(nodeCount + 1);
  for (let node = 0; node < nodeCount; node += 1) {
    let sum = plane.constant;
    for (let axis = 0; axis < 3; axis += 1) {
      const index = node * 3 + axis;
      const value = nodePositions[index]! + (scale ? scale * displacement![index]! : 0);
      drawn[index] = value;
      sum += plane.normal[axis]! * value;
    }
    distance[node] = sum;
    values[node] = scalar[node]!;
  }
  const placeCentre = (element: number) => {
    distance[centre] = 0;
    values[centre] = 0;
    drawn.fill(0, centre * 3);
    for (let local = 0; local < nodesPerElement; local += 1) {
      const node = connectivity[element + local]!;
      const weight = local < 4 ? CENTRE_CORNER_WEIGHT : CENTRE_MID_EDGE_WEIGHT;
      distance[centre]! += weight * distance[node]!;
      values[centre]! += weight * values[node]!;
      for (let axis = 0; axis < 3; axis += 1) drawn[centre * 3 + axis]! += weight * drawn[node * 3 + axis]!;
    }
  };

  const positions: number[] = [];
  const scalars: number[] = [];
  const cut = [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)] as const;

  const crossEdge = (kept: number, removed: number, out: Float64Array) => {
    const t = distance[kept]! / (distance[kept]! - distance[removed]!);
    for (let axis = 0; axis < 3; axis += 1) {
      const from = drawn[kept * 3 + axis]!;
      out[axis] = from + t * (drawn[removed * 3 + axis]! - from);
    }
    out[3] = values[kept]! + t * (values[removed]! - values[kept]!);
  };
  const emit = (a: Float64Array, b: Float64Array, c: Float64Array) => {
    // A plane through a node collapses its triangle onto that node.
    if (samePoint(a, b) || samePoint(b, c) || samePoint(c, a)) return;
    // One winding for the whole cut, facing the removed half. The renderer lights the back
    // of a triangle as if it faced away, which drew single elements in a darker colour.
    for (const vertex of facesAlong(plane.normal, a, b, c) ? [a, c, b] : [a, b, c]) {
      positions.push(vertex[0]!, vertex[1]!, vertex[2]!);
      scalars.push(vertex[3]!);
    }
  };

  const subTets = nodesPerElement === 10 ? QUADRATIC_SUB_TETS : LINEAR_SUB_TETS;
  const kept: number[] = [];
  const removed: number[] = [];
  for (let element = 0; element < connectivity.length; element += nodesPerElement) {
    let nearest = Number.POSITIVE_INFINITY;
    let farthest = Number.NEGATIVE_INFINITY;
    for (let local = 0; local < nodesPerElement; local += 1) {
      const node = connectivity[element + local]!;
      if (!(node >= 0 && node < nodeCount)) throw new Error("Volume field connectivity references a missing node.");
      nearest = Math.min(nearest, distance[node]!);
      farthest = Math.max(farthest, distance[node]!);
    }
    if (nearest >= 0 || farthest < 0) continue;
    if (nodesPerElement === 10) placeCentre(element);
    for (const subTet of subTets) {
      kept.length = 0;
      removed.length = 0;
      for (const local of subTet) {
        const node = local === CENTRE ? centre : connectivity[element + local]!;
        // Nodes on the plane count as kept, so a face lying in it is drawn once, by the
        // element on the removed side.
        (distance[node]! >= 0 ? kept : removed).push(node);
      }
      if (!kept.length || !removed.length) continue;
      if (kept.length === 2) {
        crossEdge(kept[0]!, removed[0]!, cut[0]);
        crossEdge(kept[0]!, removed[1]!, cut[1]);
        crossEdge(kept[1]!, removed[1]!, cut[2]);
        crossEdge(kept[1]!, removed[0]!, cut[3]);
        emit(cut[0], cut[1], cut[2]);
        emit(cut[0], cut[2], cut[3]);
      } else {
        const single = kept.length === 1;
        for (let index = 0; index < 3; index += 1) {
          crossEdge(single ? kept[0]! : kept[index]!, single ? removed[index]! : removed[0]!, cut[index]!);
        }
        emit(cut[0], cut[1], cut[2]);
      }
    }
  }
  return { positions: Float32Array.from(positions), scalars: Float32Array.from(scalars) };
}

/** True when the corners, seen from the side `normal` points to, run anticlockwise. */
function facesAlong(normal: readonly [number, number, number], a: Float64Array, b: Float64Array, c: Float64Array): boolean {
  const [ux, uy, uz] = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const [vx, vy, vz] = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  return normal[0] * (uy * vz - uz * vy) + normal[1] * (uz * vx - ux * vz) + normal[2] * (ux * vy - uy * vx) > 0;
}

function samePoint(a: Float64Array, b: Float64Array): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
