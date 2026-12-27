import { cylinderOnModel, integrateFacet, type BearingCylinder, type NormalizedOpenFEAModel } from "@openfea/core";
import { facetStrays } from "./contact-geometry";
import { along, axisDistance, cross, distance, dot, mix, scaled, subtract, unit, type Vec3 } from "./vectors";

/** The corner nodes of a mesh lie on the CAD surface. Farther off than this, relative to its size, the surface is another one. */
const ON_SURFACE = 1e-4;
/** Pieces into which a curved edge is cut. */
const EDGE_STEPS = 16;
/** A facet on a cylinder is cut into pieces that turn by at most this around it, in radians. */
const PIECE_TURN = 0.4;
/** Facets of one face that turn by less than this from each other are still on one smooth surface: six go around a hole. */
const SMOOTH_COSINE = Math.cos((75 * Math.PI) / 180);
/** Share of the bulge of an edge by which a curve through its corners can miss the true one, when only the corners tell. */
const CURVE_DOUBT = 0.25;
/** The same where a midside node is on that curve, up to this share of the bulge. */
const SHOWN_CURVE_DOUBT = 0.05;
const SHOWN = 0.1;
/** Share of the layer between a facet and its face that is in doubt where the face is no cylinder. */
const LAYER_DOUBT = 0.5;
/** A plane that leans less than this from the axis of a cylinder cuts it along a line. */
const ALONG_AXIS = 0.05;
/** A flat side this much wider than the average facet of a round face may be a face of its own. */
const WIDE_SIDE = 1.25;

/** An edge of a face, from corner to corner in the direction in which its facet is wound. */
export type FaceEdge = {
  facet: number;
  /** Points along the edge as the mesh draws it, and as far along the true curve. The same ones where that is not known. */
  drawn: Vec3[];
  exact: Vec3[];
  /** How far the true curve can still be from the exact one, and across which surface it does not leave. */
  stray: number;
  normal?: Vec3;
};

export type CadFace = {
  facets: number[];
  /** Undefined unless it is one cylinder. */
  cylinder?: BearingCylinder;
  /** The normal of a flat one. */
  flat?: Vec3;
  /** A cylinder that a body can turn in, and not a bar of flat sides whose corners are on one. */
  isRound: boolean;
  /** Its facets may all be such sides. */
  isPolygon: boolean;
};

type Patch = { area: number; centroid: Vec3 };
/** What lies between a facet and its face: positive where the part has more than its mesh. */
export type Layer = { volume: number; middle: Vec3; doubt: number };

/**
 * What the mesh says about the faces of the part it was made from. Few facets
 * go around a small hole, and their edges may cut across it, so they are far
 * from its shape. Their corners are on it, and tell it exactly.
 */
export class CadFaces {
  private readonly facets: Map<number, NormalizedOpenFEAModel["surfaceFacets"][number]>;
  /** The smallest surface set with a facet is the face it is on: a selection can hold several. */
  private readonly nameOfFacet = new Map<number, string>();
  private readonly facetsOfFace = new Map<string, number[]>();
  private readonly faces = new Map<string, CadFace>();
  private readonly strays = new Map<string, ReturnType<typeof facetStrays>>();
  private readonly parts = new Map<string, Array<CadFace & { edges: FaceEdge[] }>>();
  private readonly drawnPatches = new Map<number, Patch>();
  private readonly truePatches = new Map<number, Patch & { layer: Pick<Layer, "volume" | "middle"> }>();
  private readonly layers = new Map<number, Layer | undefined>();
  private outward?: Map<number, number>;
  private facetsAtEdge?: Map<string, number[]>;

  constructor(private readonly model: NormalizedOpenFEAModel) {
    this.facets = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
    for (const { name, facets } of [...model.surfaceSets].sort((one, other) => other.facets.length - one.facets.length)) {
      for (const id of facets) this.nameOfFacet.set(id, name);
    }
    for (const [id, name] of this.nameOfFacet) {
      const known = this.facetsOfFace.get(name);
      if (known) known.push(id);
      else this.facetsOfFace.set(name, [id]);
    }
  }

  nodesOf(facet: number): ArrayLike<number> {
    return this.facets.get(facet)!.nodes;
  }

  position(node: number): Vec3 {
    const at = this.model.nodes.coordinates;
    return [at[node * 3], at[node * 3 + 1], at[node * 3 + 2]];
  }

  /** The face that a facet is on. */
  faceOf(facet: number): CadFace {
    return this.face(this.nameOfFacet.get(facet));
  }

  /** The faces in a surface set, each with those of its facets that are in it and the edges around them. */
  facesOfSurface(name: string): ReadonlyArray<CadFace & { edges: FaceEdge[] }> {
    let parts = this.parts.get(name);
    if (!parts) {
      const byFace = new Map<string | undefined, number[]>();
      for (const id of this.model.surfaceSets.find((set) => set.name === name)?.facets ?? []) {
        const face = this.nameOfFacet.get(id);
        const known = byFace.get(face);
        if (known) known.push(id);
        else byFace.set(face, [id]);
      }
      parts = [...byFace].map(([face, facets]) => ({ ...this.face(face), facets, edges: this.edgesAround(facets) }));
      this.parts.set(name, parts);
    }
    return parts;
  }

  /** Area and middle of a facet as the mesh has it. */
  drawnPatch(facet: number): Patch {
    let patch = this.drawnPatches.get(facet);
    if (!patch) this.drawnPatches.set(facet, (patch = integrateFacet(this.model.nodes.coordinates, this.nodesOf(facet))));
    return patch;
  }

  /** The same for the piece of its face that the facet stands for. */
  truePatch(facet: number): Patch {
    const { cylinder, isPolygon } = this.faceOf(facet);
    return cylinder && !isPolygon ? this.onCylinder(facet, cylinder) : this.drawnPatch(facet);
  }

  /** Undefined where the facet is on its face. */
  layerAt(facet: number): Layer | undefined {
    if (!this.layers.has(facet)) this.layers.set(facet, this.findLayer(facet));
    return this.layers.get(facet);
  }

  /** 1 for a facet that is wound to face out of the part, -1 for one that faces in. */
  outwardSign(facet: number): number {
    return (this.outward ??= outwardSigns(this.model)).get(facet)!;
  }

  private findLayer(facet: number): Layer | undefined {
    const { cylinder, flat } = this.faceOf(facet);
    if (flat) return undefined;
    if (cylinder) {
      const { volume, middle } = this.onCylinder(facet, cylinder).layer;
      return volume === 0 ? undefined : { volume: this.outwardSign(facet) * volume, middle, doubt: 0 };
    }
    const stray = this.straysAt(facet);
    if (!stray?.most) return undefined;
    const { area, centroid } = this.drawnPatch(facet);
    return { volume: this.outwardSign(facet) * area * stray.mean, middle: centroid, doubt: LAYER_DOUBT * area * stray.most };
  }

  private onCylinder(facet: number, cylinder: BearingCylinder): Patch & { layer: Pick<Layer, "volume" | "middle"> } {
    let patch = this.truePatches.get(facet);
    if (!patch) this.truePatches.set(facet, (patch = patchOnCylinder(Array.from(this.nodesOf(facet), this.position, this), cylinder)));
    return patch;
  }

  /** How far a facet can be from the face it is on, where that is no cylinder. */
  strayOf(facet: number): number {
    return this.straysAt(facet)?.most ?? 0;
  }

  private straysAt(facet: number): { most: number; mean: number } | undefined {
    const name = this.nameOfFacet.get(facet);
    if (name === undefined) return undefined;
    let strays = this.strays.get(name);
    if (!strays) this.strays.set(name, (strays = facetStrays(this.model, this.face(name).facets, SMOOTH_COSINE)));
    return strays.get(facet);
  }

  private face(name: string | undefined): CadFace {
    if (name === undefined) return { facets: [], isRound: false, isPolygon: false };
    let face = this.faces.get(name);
    if (!face) {
      const facets = this.facetsOfFace.get(name) ?? [];
      const cylinder = this.cylinderThrough(facets);
      const flat = this.planeThrough(facets);
      face = { facets, cylinder, flat, isRound: false, isPolygon: false, ...(cylinder ? this.sidesOnCylinder(facets, cylinder) : {}) };
      this.faces.set(name, face);
    }
    return face;
  }

  private planeThrough(facets: readonly number[]): Vec3 | undefined {
    if (!facets.length) return undefined;
    const [a, b, c] = [0, 1, 2].map((corner) => this.position(this.nodesOf(facets[0])[corner]));
    const normal = unit(cross(subtract(b, a), subtract(c, a)));
    const size = Math.sqrt(distance(b, a) * distance(c, a));
    const isFlat = facets.every((id) => Array.from(this.nodesOf(id)).every((node) => {
      const arm = subtract(this.position(node), a);
      return Math.abs(dot(arm, normal)) <= ON_SURFACE * Math.max(size, Math.hypot(...arm));
    }));
    return isFlat ? normal : undefined;
  }

  private cylinderThrough(facets: readonly number[]): BearingCylinder | undefined {
    const cylinder = facets.length ? cylinderOnModel(this.model, facets) : undefined;
    if (!cylinder) return undefined;
    let [low, high, deviation] = [Infinity, -Infinity, 0];
    for (const id of facets) for (const { start, end, middle } of this.sidesOf(id)) {
      const height = dot(subtract(start, cylinder.center), cylinder.axis);
      [low, high] = [Math.min(low, height), Math.max(high, height)];
      // A midside node is on the surface, or the mesher moved it towards the straight line between the corners.
      const [inner, reach] = [axisDistance(mix(start, end, 0.5), cylinder), axisDistance(middle, cylinder)];
      deviation = Math.max(deviation, Math.abs(axisDistance(start, cylinder) - cylinder.radius), reach - cylinder.radius, inner - reach);
    }
    // A slight taper or bulge is another surface: a load can push along it, and it can hold a pin.
    return deviation <= ON_SURFACE * Math.min(high - low, cylinder.radius) ? cylinder : undefined;
  }

  /** Whether facets on a cylinder are the sides of a bar of flat sides, whose corners lie on one too. That bar cannot turn in its hole. */
  private sidesOnCylinder(facets: readonly number[], cylinder: BearingCylinder): Pick<CadFace, "isRound" | "isPolygon"> {
    const sides = facets.map((id) => {
      const edges = this.sidesOf(id);
      const widths = edges.map(({ start, end }) => distance(radialAt(start, cylinder), radialAt(end, cylinder)));
      // The three corners of a side are on two of the lines along which the sides meet.
      const isFlat = Math.min(...widths) <= ON_SURFACE && edges.every(({ start, end, middle }, index) => {
        const sagitta = cylinder.radius - axisDistance(mix(start, end, 0.5), cylinder);
        return widths[index] <= ON_SURFACE || cylinder.radius - axisDistance(middle, cylinder) > 0.5 * sagitta;
      });
      return { width: Math.max(...widths), isFlat };
    });
    const mean = sides.reduce((sum, { width }) => sum + width, 0) / sides.length;
    const isPolygon = sides.every(({ isFlat }) => isFlat);
    return { isPolygon, isRound: !isPolygon && !sides.some(({ isFlat, width }) => isFlat && width > WIDE_SIDE * mean) };
  }

  /** The three sides of a facet, with their midside nodes or the middle of a straight one. */
  private sidesOf(facet: number): Array<{ start: Vec3; end: Vec3; middle: Vec3 }> {
    const nodes = this.nodesOf(facet);
    return [0, 1, 2].map((side) => {
      const [start, end] = [this.position(nodes[side]), this.position(nodes[(side + 1) % 3])];
      return { start, end, middle: nodes.length === 6 ? this.position(nodes[side + 3]) : mix(start, end, 0.5) };
    });
  }

  /** The edges around some facets of one face. */
  private edgesAround(facets: readonly number[]): FaceEdge[] {
    const own = new Set(facets);
    type Chain = { edges: MeshEdge[]; own: CadFace; neighbour: CadFace | undefined };
    const chains = new Map<string, Chain>();
    for (const id of facets) {
      const nodes = this.nodesOf(id);
      for (let side = 0; side < 3; side += 1) {
        const [start, end] = [nodes[side], nodes[(side + 1) % 3]];
        const others = this.edgeFacets().get(edgeKey(start, end))!.filter((other) => other !== id);
        if (others.some((other) => own.has(other))) continue;
        // One curve of the part lies between two faces. Where a face is not known, several may.
        const [face, neighbour] = [this.nameOfFacet.get(id), others.length === 1 ? this.nameOfFacet.get(others[0]) : undefined];
        const isCurve = face !== undefined && neighbour !== undefined && face !== neighbour;
        const key = isCurve ? `${face}\n${neighbour}` : edgeKey(start, end);
        let chain = chains.get(key);
        if (!chain) chains.set(key, (chain = { edges: [], own: this.face(face), neighbour: isCurve ? this.face(neighbour) : undefined }));
        chain.edges.push({ start, end, facet: id, middle: nodes.length === 6 ? nodes[side + 3] : undefined });
      }
    }
    return [...chains.values()].flatMap(({ edges, own: face, neighbour }) => runsOf(edges).flatMap((run) => this.readRun(run, face, neighbour)));
  }

  /** One curve, from its first edge to its last. */
  private readRun(run: readonly MeshEdge[], own: CadFace, neighbour: CadFace | undefined): FaceEdge[] {
    const corners = [...run.map(({ start }) => this.position(start)), this.position(run[run.length - 1].end)];
    const drawnEdges = run.map((edge) => ({ facet: edge.facet, drawn: this.drawnEdge(edge) }));
    const asDrawn = drawnEdges.map((edge) => ({ ...edge, exact: edge.drawn, stray: 0 }));
    if (!neighbour || own.isPolygon || neighbour.isPolygon || (own.flat && neighbour.flat)) return asDrawn;

    const flat = own.flat ?? neighbour.flat;
    const cylinder = own.cylinder ?? neighbour.cylinder;
    if (cylinder && flat && Math.abs(dot(flat, cylinder.axis)) > ALONG_AXIS) {
      return drawnEdges.map((edge, index) => ({ ...edge, exact: cutThrough(cylinder, flat, corners[index], corners[index + 1]), stray: 0 }));
    }
    if (cylinder && flat) return drawnEdges.map((edge, index) => ({ ...edge, exact: straight(corners[index], corners[index + 1]), stray: 0 }));

    const isClosed = run.length > 2 && run[0].start === run[run.length - 1].end;
    const curve = smoothCurve(corners, isClosed);
    const isCircle = areOnOneCircle(isClosed ? corners.slice(0, -1) : corners);
    return drawnEdges.map(({ facet, drawn }, index) => {
      const guess = curve?.[index];
      const middle = mix(corners[index], corners[index + 1], 0.5);
      let exact = guess ?? drawn;
      if (cylinder) exact = exact.map((point) => ontoCylinder(point, cylinder));
      const top = exact[EDGE_STEPS / 2];
      const bulge = distance(top, middle);
      const isShown = distance(drawn[EDGE_STEPS / 2], top) < SHOWN * bulge;
      const stray = isCircle && !cylinder ? 0 : (isShown ? SHOWN_CURVE_DOUBT : CURVE_DOUBT) * bulge;
      return { facet, drawn, exact, stray, normal: cylinder ? radialAt(top, cylinder) : flat };
    });
  }

  private drawnEdge({ start, end, middle }: MeshEdge): Vec3[] {
    const [from, to] = [this.position(start), this.position(end)];
    if (middle === undefined) return straight(from, to);
    const between = this.position(middle);
    return steps((at) => [0, 1, 2].map((axis) => (1 - at) * (1 - 2 * at) * from[axis] + 4 * at * (1 - at) * between[axis] + at * (2 * at - 1) * to[axis]) as Vec3);
  }

  private edgeFacets(): Map<string, number[]> {
    if (this.facetsAtEdge) return this.facetsAtEdge;
    const facets = new Map<string, number[]>();
    for (const { id, nodes } of this.model.surfaceFacets) for (let side = 0; side < 3; side += 1) {
      const key = edgeKey(nodes[side], nodes[(side + 1) % 3]);
      const known = facets.get(key);
      if (known) known.push(id);
      else facets.set(key, [id]);
    }
    return (this.facetsAtEdge = facets);
  }
}

type MeshEdge = { start: number; end: number; middle: number | undefined; facet: number };

function edgeKey(one: number, other: number): string {
  return one < other ? `${one} ${other}` : `${other} ${one}`;
}

/** Puts edges in order, each run from corner to corner without a break. */
function runsOf(edges: readonly MeshEdge[]): MeshEdge[][] {
  const from = new Map<number, MeshEdge[]>();
  for (const edge of edges) {
    const known = from.get(edge.start);
    if (known) known.push(edge);
    else from.set(edge.start, [edge]);
  }
  const ends = new Set(edges.map(({ end }) => end));
  const left = new Set(edges);
  const runs: MeshEdge[][] = [];
  for (const first of [...edges.filter(({ start }) => !ends.has(start)), ...edges]) {
    if (!left.has(first)) continue;
    const run: MeshEdge[] = [];
    for (let edge: MeshEdge | undefined = first; edge; edge = from.get(edge.end)?.find((next) => left.has(next))) {
      run.push(edge);
      left.delete(edge);
    }
    runs.push(run);
  }
  return runs;
}

function steps(pointAt: (share: number) => Vec3): Vec3[] {
  return Array.from({ length: EDGE_STEPS + 1 }, (_, step) => pointAt(step / EDGE_STEPS));
}

function straight(from: Vec3, to: Vec3): Vec3[] {
  return steps((at) => mix(from, to, at));
}

/** The nearest point of a cylinder. */
export function ontoCylinder(point: ArrayLike<number>, cylinder: BearingCylinder): Vec3 {
  const { center, axis, radius } = cylinder;
  return along(along(center, axis, dot(subtract(point, center), axis)), radialAt(point, cylinder), radius);
}

export function radialAt(point: ArrayLike<number>, { center, axis }: BearingCylinder): Vec3 {
  const arm = subtract(point, center);
  return unit(along(arm, axis, -dot(arm, axis)));
}

/** Where a plane through both corners cuts a cylinder. */
function cutThrough({ center, axis, radius }: BearingCylinder, normal: Vec3, from: Vec3, to: Vec3): Vec3[] {
  const start = radialAt(from, { center, axis, radius } as BearingCylinder);
  const side = cross(axis, start);
  const arm = subtract(to, center);
  const turn = Math.atan2(dot(arm, side), dot(arm, start));
  return steps((at) => {
    const angle = at * turn;
    const point = along(along(center, start, radius * Math.cos(angle)), side, radius * Math.sin(angle));
    return along(point, axis, dot(subtract(mix(from, to, at), point), normal) / dot(axis, normal));
  });
}

/** Whether at least four points are on one circle. Any three are. */
function areOnOneCircle(points: readonly Vec3[]): boolean {
  if (points.length < 4) return false;
  // The three that are farthest apart tell it best.
  const farthestFrom = (point: Vec3) => points.reduce((best, other) => (distance(other, point) > distance(best, point) ? other : best));
  const first = farthestFrom(points[0]);
  const second = farthestFrom(first);
  const chord = unit(subtract(second, first));
  const offChord = (point: Vec3) => { const arm = subtract(point, first); return Math.hypot(...along(arm, chord, -dot(arm, chord))); };
  const third = points.reduce((best, point) => (offChord(point) > offChord(best) ? point : best));
  const size = distance(first, second);
  if (offChord(third) <= ON_SURFACE * size) return false;
  const [u, v] = [subtract(second, first), subtract(third, first)];
  const normal = unit(cross(u, v));
  const [uu, vv, uv] = [dot(u, u), dot(v, v), dot(u, v)];
  const determinant = 2 * (uu * vv - uv * uv);
  const center = along(along(first, u, vv * (uu - uv) / determinant), v, uu * (vv - uv) / determinant);
  const radius = distance(first, center);
  return points.every((point) => Math.abs(distance(point, center) - radius) <= ON_SURFACE * size && Math.abs(dot(subtract(point, center), normal)) <= ON_SURFACE * size);
}

/** A smooth curve through the corners, edge by edge: an arc where they are on a circle. Undefined when there are too few. */
function smoothCurve(corners: readonly Vec3[], isClosed: boolean): Vec3[][] | undefined {
  const count = corners.length - 1;
  if (count < 2 || (!isClosed && distance(corners[0], corners[count]) === 0)) return undefined;
  const chords = Array.from({ length: count }, (_, index) => ({ length: distance(corners[index], corners[index + 1]), direction: unit(subtract(corners[index + 1], corners[index])) }));
  const tangentBetween = (before: number, after: number) => unit(along(scaled(chords[before].direction, chords[after].length), chords[after].direction, chords[before].length));
  const tangents = corners.map((_, index) => {
    if (isClosed) return tangentBetween((index + count - 1) % count, index % count);
    return index > 0 && index < count ? tangentBetween(index - 1, index) : undefined;
  });
  // At a loose end the curve turns as much as at the other end of that edge.
  const mirrored = (tangent: Vec3, { direction }: { direction: Vec3 }) => along(scaled(tangent, -1), direction, 2 * dot(tangent, direction));
  tangents[0] ??= mirrored(tangents[1]!, chords[0]);
  tangents[count] ??= mirrored(tangents[count - 1]!, chords[count - 1]);
  return chords.map(({ length, direction }, index) => {
    const [start, end] = [corners[index], corners[index + 1]];
    const handle = (tangent: Vec3) => 2 * length / (3 * (1 + Math.max(0, dot(tangent, direction))));
    const [leaving, arriving] = [tangents[index]!, tangents[index + 1]!];
    const [first, second] = [along(start, leaving, handle(leaving)), along(end, arriving, -handle(arriving))];
    return steps((at) => {
      const [a, b, c, d] = [(1 - at) ** 3, 3 * at * (1 - at) ** 2, 3 * at ** 2 * (1 - at), at ** 3];
      return [0, 1, 2].map((axis) => a * start[axis] + b * first[axis] + c * second[axis] + d * end[axis]) as Vec3;
    });
  });
}

/** Six points that integrate a polynomial of degree four over a triangle: corner share, weight. */
const TRIANGLE_RULE = [[0.445948490915965, 0.223381589678011], [0.091576213509771, 0.109951743655322]] as const;

type FacetPoint = { weight: number; shape: number[]; alongB: number[]; alongC: number[] };
const facetPoints = new Map<string, FacetPoint[]>();

/** Points over a facet of three or six nodes cut into pieces, with its shape functions and their slopes. */
function pointsOnFacet(nodes: number, pieces: number): FacetPoint[] {
  const key = `${nodes} ${pieces}`;
  let points = facetPoints.get(key);
  if (points) return points;
  points = [];
  const addPiece = (row: number, column: number, side: 1 | -1) => {
    for (const [share, weight] of TRIANGLE_RULE) for (const [p, q] of [[share, share], [share, 1 - 2 * share], [1 - 2 * share, share]]) {
      const [b, c] = [(row + side * p) / pieces, (column + side * q) / pieces];
      const a = 1 - b - c;
      points!.push({
        weight: weight / (2 * pieces ** 2),
        shape: nodes === 6 ? [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), 4 * a * b, 4 * b * c, 4 * c * a] : [a, b, c],
        alongB: nodes === 6 ? [1 - 4 * a, 4 * b - 1, 0, 4 * (a - b), 4 * c, -4 * c] : [-1, 1, 0],
        alongC: nodes === 6 ? [1 - 4 * a, 0, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)] : [-1, 0, 1]
      });
    }
  };
  for (let row = 0; row < pieces; row += 1) for (let column = 0; column + row < pieces; column += 1) {
    addPiece(row, column, 1);
    if (row + column + 1 < pieces) addPiece(row + 1, column + 1, -1);
  }
  facetPoints.set(key, points);
  return points;
}

/** A facet moved straight out onto its cylinder, and what it passes on the way, positive on the side it faces. */
function patchOnCylinder(nodes: readonly Vec3[], cylinder: BearingCylinder): Patch & { layer: Pick<Layer, "volume" | "middle"> } {
  const { center, axis, radius } = cylinder;
  const directions = nodes.slice(0, 3).map((node) => radialAt(node, cylinder));
  const turn = Math.acos(Math.max(-1, Math.min(1, ...directions.map((direction, index) => dot(direction, directions[(index + 1) % 3])))));
  let [area, volume] = [0, 0];
  const moment: Vec3 = [0, 0, 0];
  const layerMoment: Vec3 = [0, 0, 0];
  const combine = (shares: readonly number[]) => [0, 1, 2].map((component) => shares.reduce((sum, share, local) => sum + share * nodes[local][component], 0)) as Vec3;
  for (const { weight, shape, alongB, alongC } of pointsOnFacet(nodes.length, Math.max(1, Math.ceil(turn / PIECE_TURN)))) {
    const point = combine(shape);
    const height = dot(subtract(point, center), axis);
    const reach = axisDistance(point, cylinder);
    const radial = radialAt(point, cylinder);
    const facing = weight * dot(cross(combine(alongB), combine(alongC)), radial);
    // On the way out, the area grows with the distance from the axis.
    const size = (facing * radius) / reach;
    const passed = (facing * (radius ** 2 - reach ** 2)) / (2 * reach);
    const depth = (2 / 3) * (radius ** 2 + radius * reach + reach ** 2) / (radius + reach);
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

function outwardSigns(model: NormalizedOpenFEAModel): Map<number, number> {
  const at = model.nodes.coordinates;
  const position = (node: number): Vec3 => [at[node * 3], at[node * 3 + 1], at[node * 3 + 2]];
  const ends: Array<{ end: number; first: number; size: number; connectivity: ArrayLike<number> }> = [];
  for (const { type, connectivity } of model.elementBlocks) {
    const [size, first] = [type === "Tet10" ? 10 : 4, ends[ends.length - 1]?.end ?? 0];
    ends.push({ end: first + connectivity.length / size, first, size, connectivity });
  }
  return new Map(model.surfaceFacets.map(({ id, element, nodes }) => {
    const block = ends.find(({ end }) => element < end);
    if (!block) return [id, 1];
    const corners = [0, 1, 2, 3].map((corner) => position(block.connectivity[(element - block.first) * block.size + corner]));
    const middle = [0, 1, 2].map((axis) => corners.reduce((sum, corner) => sum + corner[axis] / 4, 0)) as Vec3;
    const [a, b, c] = [0, 1, 2].map((corner) => position(nodes[corner]));
    return [id, dot(cross(subtract(b, a), subtract(c, a)), subtract(a, middle)) < 0 ? -1 : 1];
  }));
}

/** The vector area between a drawn edge and the true curve, seen the way the facet is wound, piece by piece with its middle. */
export function stripBeside({ drawn, exact }: FaceEdge): Array<{ area: Vec3; middle: Vec3 }> {
  if (drawn === exact) return [];
  return drawn.slice(1).map((_, step) => {
    const [a, b, c, d] = [exact[step], exact[step + 1], drawn[step + 1], drawn[step]];
    return { area: scaled(cross(subtract(c, a), subtract(d, b)), 0.5), middle: mix(mix(a, b, 0.5), mix(c, d, 0.5), 0.5) };
  });
}
