import type { NormalizedOpenFEAModel } from "@openfea/core";
import type { CadFaces } from "./cad-faces";
import { facetIndex, trianglesNear, type Bounds, type Triangle } from "./facet-index";
import { ontoCylinder, radialAt } from "./vectors";

type Vec3 = [number, number, number];

export type ContactPair = {
  /** Surface sets that may touch. Each must face the other. */
  source: string;
  target: string;
  /** Coulomb coefficient; 0 or omitted means frictionless. */
  friction?: number;
  /** Points farther apart than this never touch. Defaults to a tenth of the model's diagonal. */
  searchDistance?: number;
  /** Gaps and overlaps up to this size count as touching. Defaults to 0.01% of the facet size, which only absorbs rounding, plus what curved facets stray from the true surface. */
  adjustDistance?: number;
};

/**
 * Contact constraints, one per corner node of the source surface. Pressure is
 * linear between those nodes, and each node sees the gap and the relative
 * displacement averaged over its surroundings (mortar method). Enforcing
 * contact at single points instead makes the pressure oscillate.
 *
 * The averaged relative displacement of a constraint is Σ weights·u over its
 * `nodes`, positive on the source and negative on the target.
 */
export type ContactPoints = {
  count: number;
  pair: Int32Array;
  /** Source node that carries the constraint's pressure. One whose constraint was joined to others has none. */
  owner: Int32Array;
  /** Facets of both surfaces that the average is taken over. */
  facets: number[][];
  nodes: Int32Array[];
  weights: Float64Array[];
  /** Unit normal out of the target surface. */
  normal: Float64Array;
  /** Share of the surface that belongs to the constraint. */
  area: Float64Array;
  /** How much of the surface around the owner faces the target, 0 to 1. */
  coverage: Float64Array;
  gap: Float64Array;
  facetSize: Float64Array;
  /** How far the curved facets stray from the true surface. */
  stray: Float64Array;
  /** Corner nodes that own no constraint, of the target and of slivers, with the constraints whose pressure they see, and how much of it. */
  seenPressure: Array<{ node: number; point: number; share: number }>;
  /** Midside nodes of both surfaces with the corners they lie between. */
  midsides: Array<{ node: number; ends: [number, number] }>;
  /** Largest gap or overlap that was treated as touching, per pair. */
  largestAdjustment: Float64Array;
  /** Corner nodes of the source surfaces that face nothing. */
  uncoveredNodes: number;
};

type Constraint = { pair: number; owner: number; facets: Set<number>; corners: Set<number>; area: number; surroundings: number; gap: number; roundGap: number; size: number; stray: number; normal: Vec3; weights: Map<number, number> };

type Facet = Triangle & { id: number; nodes: number[]; normal: Vec3; size: number; stray: number };

const LINEAR_RULE = symmetricPoints(1 / 6, 1 / 3);
const QUADRATIC_RULE = [
  ...symmetricPoints(0.445948490915965, 0.223381589678011),
  ...symmetricPoints(0.091576213509771, 0.109951743655322)
];

/**
 * With `faces`, a gap between round faces that is more than the facets explain is taken from the faces.
 * With `joinSlivers` no constraint is left that holds next to nothing, which matters where each has to be held exactly.
 */
export function findContactPoints(model: NormalizedOpenFEAModel, pairs: ContactPair[], faces?: CadFaces, options: { joinSlivers?: boolean } = {}):
  | { ok: true; points: ContactPoints }
  | { ok: false; error: { code: string; message: string } } {
  const surfaceSets = new Map(model.surfaceSets.map((surface) => [surface.name, surface]));
  const facetsById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const coordinates = model.nodes.coordinates;
  const diagonal = modelDiagonal(coordinates);
  const constraints: Constraint[] = [];
  const targetShares: Array<Map<number, Map<number, number>>> = [];
  const midsides = new Map<number, [number, number]>();
  const largestAdjustment = new Float64Array(pairs.length);
  let uncoveredNodes = 0;

  const readFacets = (name: string): Facet[] => withStray(coordinates, Array.from(surfaceSets.get(name)?.facets ?? [], (id) => readFacet(coordinates, facetsById.get(id)!)));

  for (const [pairIndex, definition] of pairs.entries()) {
    let source = readFacets(definition.source);
    let target = readFacets(definition.target);
    if (!source.length || !target.length) {
      return failure("missing-contact-surface", `${definition.source} to ${definition.target}: one of the two is not in the mesh. Pick the faces again.`);
    }
    // The finer surface integrates the pressure; a coarse one would let the
    // finer mesh pass through between its points.
    if (meanSize(source) > meanSize(target)) [source, target] = [target, source];
    const spatial = facetIndex(target);
    const search = definition.searchDistance ?? diagonal / 10;
    const before = constraints.length;
    const constraintOf = new Map<number, number>();
    const shares = new Map<number, Map<number, number>>();
    targetShares.push(shares);
    const surroundings = new Map<number, number>();
    for (const { nodes, size } of source) for (const node of nodes.slice(0, 3)) addTo(surroundings, node, size ** 2 / 3);
    for (const { nodes } of [...source, ...target]) {
      for (let side = 3; side < nodes.length; side += 1) midsides.set(nodes[side], [nodes[side - 3], nodes[(side - 2) % 3]]);
    }
    for (const facet of source) {
      const rule = facet.nodes.length === 6 ? QUADRATIC_RULE : LINEAR_RULE;
      for (const candidate of trianglesNear(spatial, boundsOf(facet), search)) {
        const partner = target[candidate];
        if (dot(facet.normal, partner.normal) > -0.2) continue;
        for (const { barycentric, weight } of overlapPoints(facet, partner, rule)) {
          const own = surfacePoint(coordinates, facet.nodes, barycentric);
          const facing = projectOnto(coordinates, partner.nodes, own.position);
          if (!facing) continue;
          const separation = subtract(own.position, facing.position);
          const gap = dot(separation, facing.normal);
          const sideways = norm(subtract(separation, scale(facing.normal, gap)));
          // The nearest point lies on the rim: this point has nothing to touch.
          if (sideways > 0.02 * facet.size || Math.abs(gap) > search) continue;
          const roundGap = faces ? gapBetweenRound(faces, facet.id, partner.id, own.position, facing.normal) : NaN;
          const pointArea = own.area * weight;
          const targetShare = clampBarycentric(facing.barycentric);
          for (let corner = 0; corner < 3; corner += 1) {
            const owner = facet.nodes[corner];
            const share = pointArea * barycentric[corner];
            let index = constraintOf.get(owner);
            if (index === undefined) {
              constraintOf.set(owner, (index = constraints.length));
              constraints.push({ pair: pairIndex, owner, facets: new Set(), corners: new Set(), area: 0, surroundings: surroundings.get(owner)!, gap: 0, roundGap: 0, size: 0, stray: 0, normal: [0, 0, 0], weights: new Map() });
            }
            const constraint = constraints[index];
            constraint.area += share;
            constraint.facets.add(facet.id).add(partner.id);
            for (const near of facet.nodes.slice(0, 3)) constraint.corners.add(near);
            constraint.gap += share * gap;
            constraint.roundGap += share * roundGap;
            constraint.size += share * facet.size;
            constraint.stray += share * (facet.stray + partner.stray);
            for (let axis = 0; axis < 3; axis += 1) constraint.normal[axis] += share * facing.normal[axis];
            facet.nodes.forEach((node, local) => addTo(constraint.weights, node, share * own.shape[local]));
            partner.nodes.forEach((node, local) => addTo(constraint.weights, node, -share * facing.shape[local]));
            for (let targetCorner = 0; targetCorner < 3; targetCorner += 1) {
              const node = partner.nodes[targetCorner];
              let seen = shares.get(node);
              if (!seen) shares.set(node, (seen = new Map()));
              addTo(seen, index, share * targetShare[targetCorner]);
            }
          }
        }
      }
    }
    uncoveredNodes += new Set(source.flatMap(({ nodes }) => nodes.slice(0, 3))).size - (constraints.length - before);
    if (constraints.length === before) {
      return failure("contact-surfaces-apart", `${definition.source} and ${definition.target} are too far apart, or do not face each other.`);
    }
  }
  const joined = options.joinSlivers ? joinSlivers(constraints) : new Map<number, Share[]>();
  for (const [index, constraint] of constraints.entries()) {
    if (joined.has(index)) continue;
    const adjust = pairs[constraint.pair].adjustDistance ?? (1e-4 * constraint.size + constraint.stray) / constraint.area;
    const gap = Math.abs(constraint.gap / constraint.area);
    if (gap === 0) continue;
    if (gap > adjust) {
      // The mesh of a thin pin can reach far into that of its hole. Solved as it is, that is a press fit.
      if (pairs[constraint.pair].adjustDistance !== undefined || Number.isNaN(constraint.roundGap)) continue;
      constraint.gap = constraint.roundGap;
      if (Math.abs(constraint.gap) > 1e-4 * constraint.size) continue;
    }
    largestAdjustment[constraint.pair] = Math.max(largestAdjustment[constraint.pair], gap);
    constraint.gap = 0;
  }
  const largestArea = constraints.reduce((largest, constraint) => Math.max(largest, constraint.area), 0);
  // So little of the surface is rounding, and too little to average over.
  const kept = constraints.map((constraint, index) => constraint.area > 1e-6 * largestArea && !joined.has(index));
  const keptIndex = Int32Array.from(kept);
  for (let index = 0, next = 0; index < kept.length; index += 1) keptIndex[index] = kept[index] ? next++ : -1;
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
      normal: Float64Array.from(used.flatMap((constraint) => unit(constraint.normal))),
      area: Float64Array.from(used, (constraint) => constraint.area),
      coverage: Float64Array.from(used, (constraint) => Math.min(1, constraint.area / constraint.surroundings)),
      gap: Float64Array.from(used, (constraint) => constraint.gap / constraint.area),
      facetSize: Float64Array.from(used, (constraint) => constraint.size / constraint.area),
      stray: Float64Array.from(used, (constraint) => constraint.stray / constraint.area),
      seenPressure: [
        ...targetShares.flatMap((shares) => [...shares].flatMap(([node, seen]) => {
          const total = [...seen.values()].reduce((sum, share) => sum + share, 0);
          return [...seen].flatMap(([index, share]) => (joined.get(index) ?? [{ index, share: 1 }]).map((part) => ({ node, index: part.index, share: share * part.share / total })));
        })),
        ...[...joined].flatMap(([sliver, parts]) => parts.map((part) => ({ node: constraints[sliver].owner, ...part })))
      ].flatMap(({ node, index, share }) => (keptIndex[index] >= 0 && share > 0 ? [{ node, point: keptIndex[index], share }] : [])),
      midsides: [...midsides].map(([node, ends]) => ({ node, ends })),
      largestAdjustment,
      uncoveredNodes
    }
  };
}

/** A constraint that takes over part of another one. */
type Share = { index: number; share: number };

/** Below this share of its surroundings a constraint holds a sliver, and its neighbours take it over. */
const SLIVER = 0.05;

/**
 * Adds constraints that hold a sliver, beside the rim of the target, to their neighbours on the same facets. A sliver and its
 * neighbours average over nearly the same places, so to hold each of them exactly takes huge pressures of opposite effect.
 * Friction never settles with those, and with little stiffness it takes dozens of passes to get there. Shared out by area a
 * uniform pressure stays exact. This is how unfitted meshes extend the functions of cells that are cut off (Höllig, Reif and
 * Wipper, 2001). A sliver without a better neighbour stays as it is.
 */
function joinSlivers(constraints: Constraint[]): Map<number, Share[]> {
  const isSliver = constraints.map(({ area, surroundings }) => area < SLIVER * surroundings);
  const normals = constraints.map(({ normal }) => unit(normal));
  const at = new Map(constraints.map(({ pair, owner }, index) => [`${pair} ${owner}`, index]));
  const joined = new Map<number, Share[]>();
  constraints.forEach(({ pair, corners }, index) => {
    if (!isSliver[index]) return;
    const near = [...corners].flatMap((node) => at.get(`${pair} ${node}`) ?? [])
      .filter((other) => !isSliver[other] && dot(normals[index], normals[other]) > SAME_SURFACE_COSINE);
    const total = near.reduce((sum, other) => sum + constraints[other].area, 0);
    if (near.length) joined.set(index, near.map((other) => ({ index: other, share: constraints[other].area / total })));
  });
  for (const [index, parts] of joined) {
    const sliver = constraints[index];
    for (const { index: other, share } of parts) {
      const into = constraints[other];
      into.area += share * sliver.area;
      into.gap += share * sliver.gap;
      // Part of the sliver may be on a face that is not round.
      into.roundGap += share * (Number.isNaN(sliver.roundGap) ? sliver.gap : sliver.roundGap);
      into.size += share * sliver.size;
      into.stray += share * sliver.stray;
      for (let axis = 0; axis < 3; axis += 1) into.normal[axis] += share * sliver.normal[axis];
      for (const id of sliver.facets) into.facets.add(id);
      for (const [node, weight] of sliver.weights) addTo(into.weights, node, share * weight);
    }
  }
  return joined;
}

/** The gap where a point of one round face looks at another, NaN where one of them is not round. */
function gapBetweenRound(faces: CadFaces, facet: number, partner: number, point: Vec3, facing: Vec3): number {
  const [own, other] = [faces.faceOf(facet), faces.faceOf(partner)];
  if (!own.cylinder || !other.cylinder || own.isPolygon || other.isPolygon) return NaN;
  const at = ontoCylinder(point, own.cylinder);
  const normal = radialAt(at, other.cylinder);
  return dot(subtract(at, ontoCylinder(at, other.cylinder)), normal) * (dot(normal, facing) < 0 ? -1 : 1);
}

function readFacet(coordinates: ArrayLike<number>, facet: NormalizedOpenFEAModel["surfaceFacets"][number]): Facet {
  const nodes = Array.from(facet.nodes);
  const [a, b, c] = nodes.map((node) => pointAt(coordinates, node));
  const scaled = cross(subtract(b, a), subtract(c, a));
  if (facet.normal && dot(facet.normal, scaled) < 0) {
    // Wound inward: swap two corners, and the midsides next to the third.
    const [n0, n1, n2, n01, n12, n20] = nodes;
    nodes.splice(0, nodes.length, ...(nodes.length === 6 ? [n0, n2, n1, n20, n12, n01] : [n0, n2, n1]));
    return { id: facet.id, nodes, a, b: c, c: b, normal: unit(scale(scaled, -1)), size: Math.sqrt(norm(scaled) / 2), stray: 0 };
  }
  return { id: facet.id, nodes, a, b, c, normal: unit(scaled), size: Math.sqrt(norm(scaled) / 2), stray: 0 };
}

/** How far each of these facets, which make up one surface, strays from it at most, and on average to the side that its winding faces. */
export function facetStrays(model: NormalizedOpenFEAModel, ids: readonly number[], sameSurface: number): Map<number, { most: number; mean: number }> {
  const wanted = new Set(ids);
  const facets = model.surfaceFacets.filter(({ id }) => wanted.has(id));
  const found = withStray(model.nodes.coordinates, facets.map((facet) => readFacet(model.nodes.coordinates, facet)), sameSurface);
  return new Map(facets.map(({ id, nodes }, index) => {
    const { stray, bulge, nodes: turned } = found[index];
    return [id, { most: stray, mean: nodes[1] === turned[1] ? bulge : -bulge }];
  }));
}

/** Facets whose normals differ by more than this at a shared corner meet at an edge of the part. */
const SAME_SURFACE_COSINE = Math.cos(Math.PI / 6);

/**
 * Adds how far each facet strays from the true surface, which is the size of the
 * gaps and overlaps that two meshes of one curved surface leave between them.
 *
 * The normals at the ends of an edge tell how far the surface bulges by δ over
 * its length s. A quadratic edge follows that to within δ³/s². An edge kept
 * straight, as in linear elements and where curving would turn an element inside
 * out, misses all of δ.
 */
function withStray(coordinates: ArrayLike<number>, facets: Facet[], sameSurface = SAME_SURFACE_COSINE): Array<Facet & { bulge: number }> {
  const cornerNormals = new Map<number, Vec3[]>();
  const ownNormals = facets.map(({ nodes, normal }) => [0, 1, 2].map((corner) => {
    const own = nodes.length === 6 ? surfacePoint(coordinates, nodes, [0, 1, 2].map((other) => (other === corner ? 1 : 0)) as Vec3).normal : normal;
    const known = cornerNormals.get(nodes[corner]);
    if (known) known.push(own);
    else cornerNormals.set(nodes[corner], [own]);
    return own;
  }));
  return facets.map((facet, index) => {
    const corners = facet.nodes.slice(0, 3).map((node) => pointAt(coordinates, node));
    const normals = ownNormals[index].map((own, corner) => {
      const sum: Vec3 = [0, 0, 0];
      for (const other of cornerNormals.get(facet.nodes[corner])!) {
        if (dot(own, other) > sameSurface) for (let axis = 0; axis < 3; axis += 1) sum[axis] += other[axis];
      }
      return unit(sum);
    });
    let [stray, mean] = [0, 0];
    for (let side = 0; side < 3; side += 1) {
      const [start, end] = [side, (side + 1) % 3];
      const chord = subtract(corners[end], corners[start]);
      const length = norm(chord);
      const turn = Math.asin(Math.min(1, Math.max(-1, dot(subtract(normals[end], normals[start]), chord) / (2 * length))));
      const bulge = (length / 2) * Math.tan(turn / 2);
      const middle = facet.nodes[side + 3];
      const outward = unit([0, 1, 2].map((axis) => normals[start][axis] + normals[end][axis]) as Vec3);
      const drawn = middle === undefined ? 0 : dot(subtract(pointAt(coordinates, middle), scale([0, 1, 2].map((axis) => corners[start][axis] + corners[end][axis]) as Vec3, 0.5)), outward);
      // The middles of the sides carry the whole of a quadratic bulge.
      mean += (bulge - drawn) / 3;
      stray = Math.max(stray, Math.abs(bulge - drawn) + Math.abs(bulge) ** 3 / length ** 2);
    }
    return { ...facet, stray, bulge: mean };
  });
}

function addTo<Key>(sums: Map<Key, number>, key: Key, value: number): void {
  sums.set(key, (sums.get(key) ?? 0) + value);
}

export function modelDiagonal(coordinates: ArrayLike<number>): number {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < coordinates.length; index += 1) {
    low[index % 3] = Math.min(low[index % 3], coordinates[index]);
    high[index % 3] = Math.max(high[index % 3], coordinates[index]);
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

type SurfacePoint = { position: Vec3; normal: Vec3; area: number; shape: number[]; barycentric: Vec3 };

function surfacePoint(coordinates: ArrayLike<number>, nodes: number[], barycentric: Vec3): SurfacePoint {
  const { shape, dXi, dEta } = facetShape(nodes.length, barycentric);
  const position = combine(coordinates, nodes, shape);
  const scaled = cross(combine(coordinates, nodes, dXi), combine(coordinates, nodes, dEta));
  return { position, normal: unit(scaled), area: norm(scaled) / 2, shape, barycentric };
}

/**
 * Integration points on the part of a source facet that a target facet covers,
 * seen along the source normal. Integrating overlap by overlap keeps the forces
 * on both surfaces exact when their meshes do not match.
 */
function overlapPoints(facet: Facet, partner: Facet, rule: Array<{ barycentric: Vec3; weight: number }>): Array<{ barycentric: Vec3; weight: number }> {
  const edgeB = subtract(facet.b, facet.a);
  const edgeC = subtract(facet.c, facet.a);
  const scaled = cross(edgeB, edgeC);
  const twiceArea = norm(scaled);
  const onFacet = (point: Vec3): Vec3 => {
    const offset = subtract(point, facet.a);
    const b = dot(cross(offset, edgeC), facet.normal) / twiceArea;
    const c = dot(cross(edgeB, offset), facet.normal) / twiceArea;
    return [1 - b - c, b, c];
  };
  let polygon = [partner.a, partner.b, partner.c].map(onFacet);
  for (let corner = 0; corner < 3 && polygon.length > 0; corner += 1) {
    polygon = polygon.flatMap((point, index) => {
      const next = polygon[(index + 1) % polygon.length];
      const kept = point[corner] >= 0 ? [point] : [];
      if ((point[corner] >= 0) === (next[corner] >= 0)) return kept;
      const share = point[corner] / (point[corner] - next[corner]);
      return [...kept, point.map((value, axis) => value + share * (next[axis] - value)) as Vec3];
    });
  }
  const points: Array<{ barycentric: Vec3; weight: number }> = [];
  for (let index = 1; index + 1 < polygon.length; index += 1) {
    const [p, q, r] = [polygon[0], polygon[index], polygon[index + 1]];
    // Barycentric coordinates b and c span a triangle of area 1/2.
    const share = Math.abs((q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]));
    if (share < 1e-9) continue;
    for (const { barycentric: [u, v, w], weight } of rule) {
      points.push({ barycentric: [0, 1, 2].map((axis) => u * p[axis] + v * q[axis] + w * r[axis]) as Vec3, weight: weight * share });
    }
  }
  return points;
}

function boundsOf({ a, b, c }: Facet): Bounds {
  return {
    min: [0, 1, 2].map((axis) => Math.min(a[axis], b[axis], c[axis])) as Vec3,
    max: [0, 1, 2].map((axis) => Math.max(a[axis], b[axis], c[axis])) as Vec3
  };
}

/**
 * Foot of the perpendicular on the curved facet, by Gauss-Newton. The foot may lie slightly past the edge, where a
 * neighbouring facet continues the surface.
 */
function projectOnto(coordinates: ArrayLike<number>, nodes: number[], point: Vec3): SurfacePoint | undefined {
  let [xi, eta] = [1 / 3, 1 / 3];
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const { shape, dXi, dEta } = facetShape(nodes.length, [1 - xi - eta, xi, eta]);
    const offset = subtract(point, combine(coordinates, nodes, shape));
    const u = combine(coordinates, nodes, dXi);
    const v = combine(coordinates, nodes, dEta);
    const [uu, uv, vv, ou, ov] = [dot(u, u), dot(u, v), dot(v, v), dot(offset, u), dot(offset, v)];
    const determinant = uu * vv - uv * uv;
    if (!(determinant > 0)) return undefined;
    const nextXi = Math.min(1.1, Math.max(-0.1, xi + (vv * ou - uv * ov) / determinant));
    const nextEta = Math.min(1.1, Math.max(-0.1, eta + (uu * ov - uv * ou) / determinant));
    const moved = Math.abs(nextXi - xi) + Math.abs(nextEta - eta);
    [xi, eta] = [nextXi, nextEta];
    if (moved < 1e-12) break;
  }
  const excess = Math.max(-xi, -eta, xi + eta - 1);
  if (excess > 0.05) [, xi, eta] = clampBarycentric([1 - xi - eta, xi, eta]);
  return surfacePoint(coordinates, nodes, [1 - xi - eta, xi, eta]);
}

/** Shape functions and their derivatives by the second and third barycentric coordinates. */
function facetShape(nodeCount: number, [a, b, c]: Vec3): { shape: number[]; dXi: number[]; dEta: number[] } {
  if (nodeCount < 6) return { shape: [a, b, c], dXi: [-1, 1, 0], dEta: [-1, 0, 1] };
  return {
    shape: [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a],
    dXi: [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c],
    dEta: [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)]
  };
}

function clampBarycentric(barycentric: Vec3): Vec3 {
  const clamped = barycentric.map((value) => Math.max(0, value));
  const sum = clamped[0] + clamped[1] + clamped[2];
  return [clamped[0] / sum, clamped[1] / sum, clamped[2] / sum];
}

function symmetricPoints(t: number, weight: number): Array<{ barycentric: Vec3; weight: number }> {
  const s = 1 - 2 * t;
  return ([[s, t, t], [t, s, t], [t, t, s]] as Vec3[]).map((barycentric) => ({ barycentric, weight }));
}

function combine(coordinates: ArrayLike<number>, nodes: number[], weights: number[]): Vec3 {
  const sum: Vec3 = [0, 0, 0];
  for (let local = 0; local < nodes.length; local += 1) {
    for (let axis = 0; axis < 3; axis += 1) sum[axis] += weights[local] * coordinates[nodes[local] * 3 + axis];
  }
  return sum;
}

function meanSize(facets: Facet[]): number {
  return facets.reduce((sum, facet) => sum + facet.size, 0) / facets.length;
}

function pointAt(coordinates: ArrayLike<number>, node: number): Vec3 {
  return [coordinates[node * 3], coordinates[node * 3 + 1], coordinates[node * 3 + 2]];
}
function subtract(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function scale(a: Vec3, factor: number): Vec3 { return [a[0] * factor, a[1] * factor, a[2] * factor]; }
function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a: Vec3): number { return Math.hypot(a[0], a[1], a[2]); }
function unit(a: Vec3): Vec3 { return scale(a, 1 / (norm(a) || 1)); }
function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function failure(code: string, message: string): { ok: false; error: { code: string; message: string } } { return { ok: false, error: { code, message } }; }
