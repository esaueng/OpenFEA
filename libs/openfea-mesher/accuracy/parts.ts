/** The parts of the cases: how each is meshed, held, loaded and read. */
import type { OpenFEAModelJson, SolverSurfaceMesh, SurfaceFacetJson } from "@openfea/core";
import type { Study } from "@openfea/schema";
import { validationBenchmark, type ValidationBenchmarkId } from "../../../apps/openfea-web/src/validation/benchmarkRegistry";
import { sectionAverage } from "../../../apps/openfea-web/src/validation/surfaceSection";
import { meshArena, type BodyMesh, type MeshSizes } from "./mesher";
import { bodyNamed, faceId, intake, mmPerUnit, requireFaces, requireSame, solve, steelStudy, uploadedPart, withMaterials, type Acting, type Body, type Point, type Solved } from "./solve";
import type { Measured, Reading } from "./sizes";
import { ALUMINUM, cantilever, plateWithHole, STEEL, thickPipe } from "./theory";

/** What the app itself allows this result to be off, in percent. */
export function appTolerance(benchmark: ValidationBenchmarkId, metric: string): number {
  const tolerance = validationBenchmark(benchmark).releaseBaseline.metrics.find(({ id }) => id === metric)?.tolerancePercent;
  if (tolerance === undefined) throw new Error(`The app has no tolerance for ${metric} of ${benchmark}.`);
  return tolerance;
}

/** Something put wrong on purpose, for `faults.accuracy.ts`. */
export type Fault = { study?: (study: Study) => Study; model?: (model: OpenFEAModelJson) => OpenFEAModelJson; result?: (result: Solved) => Solved };

/** A part, how it is meshed, and the material of each of its bodies if they are not all of steel. */
export type Part = { body: Pick<Body, "units" | "box" | "faces">; mesh: (sizes: MeshSizes) => BodyMesh; materials?: readonly string[] };

const partNamed = (name: string): Part => ({ body: bodyNamed(name), mesh: (sizes) => meshArena(name, sizes) });

/** `sizes` in mm. The part is meshed in its own unit. */
function solved({ body, mesh: meshed, materials }: Part, sizes: MeshSizes, study: Study, acting: Acting, fault: Fault = {}) {
  const unit = mmPerUnit(body.units);
  const mesh = meshed({
    size: sizes.size / unit,
    minSize: sizes.minSize / unit,
    elementsPerCircle: sizes.elementsPerCircle,
    faceSizes: sizes.faceSizes?.map(({ face, size }) => ({ face, size: size / unit }))
  });
  const artifact = intake(mesh, unit, Boolean(materials));
  requireFaces(artifact, body.faces, unit);
  const [x0, y0, z0, x1, y1, z1] = body.box;
  const part = uploadedPart([(x1 - x0) * unit, (y1 - y0) * unit, (z1 - z0) * unit]);
  const own = materials ? withMaterials(study, materials) : study;
  const result = solve(fault.study?.(own) ?? own, part, artifact, acting, fault.model);
  return {
    ...(fault.result?.(result) ?? result),
    nodes: artifact.metadata.nodeCount,
    facetsOn: (face: number) => artifact.surfaceFacets.filter(({ sourceFaceId }) => sourceFaceId === faceId(face))
  };
}

const faceNamed = (part: string | Part, name: string) => (typeof part === "string" ? bodyNamed(part) : part.body).faces.findIndex((face) => face.name.endsWith(name));

const reaction = ({ summary }: Solved, force: number): Reading => (
  { quantity: "Reaction", value: summary.reactionForce, units: "N", reference: force, tolerance: appTolerance("cantilever-static", "reaction") }
);

const EVERY_WAY = ["x", "y", "z"] as const;

/** Fraction of its size within which a node counts as on a flat face, as in the app. */
const ON_FACE = 1e-6;
/** Fraction of the radius within which a node counts as on the wall of the hole, as in the app. */
const HOLE_WALL_BAND = 0.02;

function requireFullLine(length: number, expected: number): void {
  if (!(Math.abs(length / expected - 1) < 0.01)) throw new Error(`The stress was read along ${length} mm instead of ${expected} mm.`);
}

/**
 * How much the error of the tip may grow on a finer mesh where the bar is of two
 * materials. The theory of beams lets each piece get narrower and wider as it
 * likes, and the wall between them does not. So the theory is not the limit: the
 * tip settles 0.3% above it (0.25% with 52,093 nodes, 0.26% with 78,976), and an
 * error near zero on a coarser mesh is chance, and has to grow to that.
 */
const TWO_MATERIALS_MARGIN = 0.3;

/**
 * A square bar along x, clamped at x = 0 and pushed down at the other end. It
 * is read as the app reads `cantilever-static`: the largest displacement, and
 * the bending stress across the top face at mid-span.
 */
export function measureBeam(named: string | Part, { length, side, force, pieces }: Parameters<typeof cantilever>[0], size: number, fault?: Fault): Measured {
  const part = typeof named === "string" ? partNamed(named) : named;
  const result = solved(part, { size, minSize: 0, elementsPerCircle: 0 }, steelStudy(
    [{ type: "fixed", face: faceNamed(part, "x-min") }],
    { type: "force", face: faceNamed(part, "x-max"), parameters: { value: force, units: "N", direction: [0, 0, -1] } }
  ), {
    load: { area: side ** 2, center: [length, side / 2, side / 2], force: [0, 0, -force] },
    supports: [{ area: side ** 2, center: [0, side / 2, side / 2], components: EVERY_WAY }]
  }, fault);
  const theory = cantilever({ length, side, force, pieces });
  const top = sectionAverage(result.surface, (node) => result.stressAt(node)[0]!, length / 2000, ([, , z]) => Math.abs(z * 1000 - side) < ON_FACE * side);
  requireFullLine(top.length * 1000, side);
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      { quantity: "Tip displacement", value: result.summary.maxDisplacement, units: "mm", reference: theory.tip, tolerance: appTolerance("cantilever-static", "tip-displacement"), margin: pieces ? TWO_MATERIALS_MARGIN : 0.1 },
      { quantity: "Bending stress", value: top.average, units: "MPa", reference: theory.bendingAt(length / 2), tolerance: appTolerance("cantilever-static", "bending-stress"), margin: 0.25 },
      reaction(result, force)
    ]
  };
}

/** Faces of a box of the kernel that writes the STEP files, in their order. */
const BOX_FACES = ["x-min", "x-max", "y-min", "y-max", "z-min", "z-max"] as const;

/** The faces on the outside of a bar whose file has it in two bodies, by hand: all but the two between them. */
function facesOfTwo(lengths: readonly [number, number], side: number) {
  return lengths.flatMap((own, body) => BOX_FACES.flatMap((name, face) => {
    if (name === (body ? "x-min" : "x-max")) return [];
    const start = body ? lengths[0] : 0;
    const half = side / 2;
    const center: Point = name === "x-min" ? [start, half, half] : name === "x-max" ? [start + own, half, half] : [start + own / 2, half, half];
    if (!name.startsWith("x")) center[name.startsWith("y") ? 1 : 2] = name.endsWith("min") ? 0 : side;
    return [{ source: body * BOX_FACES.length + face, type: "plane", name, center, area: (name.startsWith("x") ? side : own) * side }];
  }));
}

/** The faces between them: x-max of the first body and x-min of the second. */
const BETWEEN = [1, BOX_FACES.length] as const;

/** A square bar along x whose file has it in two bodies, `lengths` long, that only touch. `join` joins them before it meshes them. */
export function joinedBar(join: (sizes: MeshSizes) => BodyMesh, lengths: readonly [number, number], side: number): Part {
  const length = lengths[0] + lengths[1];
  const left = facesOfTwo(lengths, side);
  return {
    body: { units: "mm", box: [0, 0, 0, length, side, side], faces: left },
    mesh: (sizes) => {
      const mesh = join(sizes);
      requireSame("The mesh is on other faces of the file", mesh.sources!.map(String), left.map(({ source }) => String(source)));
      requireSame("The bodies were not joined to one", mesh.bodies!.map(({ bodies }) => String(bodies)), ["0,1"]);
      requireSame("Other faces are gone", mesh.hiddenFaces!.map(String), BETWEEN.map(String));
      return mesh;
    }
  };
}

/** What the two bodies of `sharedBar` are made of, as the app and as theory have it. */
export const TWO_MATERIALS = { ids: ["mat-steel", "mat-aluminum-6061"], values: [STEEL, ALUMINUM] } as const;

/**
 * The same bar, still of two bodies, which have the same nodes where they touch.
 * It goes to the solver as it is: only the triangles on the outside are its surface.
 */
export function sharedBar(share: (sizes: MeshSizes) => BodyMesh, lengths: readonly [number, number], side: number, materials?: readonly string[]): Part {
  const length = lengths[0] + lengths[1];
  const left = facesOfTwo(lengths, side);
  return {
    body: { units: "mm", box: [0, 0, 0, length, side, side], faces: left },
    materials,
    mesh: (sizes) => {
      const mesh = share(sizes);
      requireSame("The bodies are not two", mesh.bodies!.map(({ bodies }) => String(bodies)), ["0", "1"]);
      requireSame("They touch on other faces", mesh.walls!.map(({ faces }) => String(faces)), [String(BETWEEN)]);
      const outside = mesh.walls![0]!.first;
      // The mesher names a list of faces for each triangle, and here every one is a single face of the file.
      const places = mesh.sources!.map((of) => left.findIndex(({ source }) => String(source) === String(of)));
      return { ...mesh, triangles: mesh.triangles.subarray(0, 6 * outside), faces: mesh.faces.subarray(0, outside).map((tag) => places[tag]!) };
    }
  };
}

/**
 * The sizes that the app's `plate-with-hole` gives Gmsh for its hole of 15 mm:
 * 1.5 mm on the wall of the hole, growing to 6 mm, and none below 1.2 mm.
 * Another plate gets them in proportion to its hole.
 */
export const plateSizes = (hole: number, factor: number): MeshSizes => ({
  size: (factor * 6 * hole) / 15,
  minSize: (factor * 1.2 * hole) / 15,
  elementsPerCircle: (Math.PI * 15) / 1.5 / factor
});

/** The same size on the wall of the hole, asked for on that face. Its curvature alone would make the elements there 3.9 mm. */
export const plateFaceSizes = (name: string, hole: number, factor: number): MeshSizes => ({
  size: (factor * 6 * hole) / 15,
  minSize: 0,
  elementsPerCircle: 0,
  faceSizes: [{ face: faceNamed(name, "hole.face.bore"), size: (factor * 1.5 * hole) / 15 }]
});

/**
 * How much the error in Kt may grow on a finer mesh. Heywood's fit is not the
 * limit of this part: with 80 elements around the hole Kt of
 * `validation-plate` settles 1.4% above it, on two meshes with 12,136 and
 * 48,079 nodes. (Howland's solution is 0.4% above the fit to begin with.) So
 * an error near zero on a coarser mesh is chance, and has to grow to that.
 */
const KT_MARGIN = 1.5;

/**
 * How much of a peak a mesh can miss, in percent of `peak`. Stress is linear in
 * an element, and the best straight line through a curve with second derivative
 * `bend` misses its end by h² bend / 12 over a length h, the size of the
 * elements there.
 */
const missedPeak = (size: number, bend: number, peak: number) => ((100 / peak) * size ** 2 * bend) / 12;

/**
 * Tolerance of Kt on one side of the hole, in percent. The app only judges the
 * mean of both sides, where chance partly cancels. On one side it can not be
 * asked for more than that, nor for more than the elements can show: from the
 * hole outwards the stress of Kirsch, S (1 + a²/r² / 2 + 3 a⁴/r⁴ / 2) with its
 * peak of 3 S, has a second derivative of 33 S / a² at the wall.
 */
function sideTolerance(factor: number): number {
  const hole = 15;
  return Math.max(appTolerance("plate-with-hole", "kt"), missedPeak(factor * 1.5, 33 / (hole / 2) ** 2, 3));
}

/** A plate along x, clamped at x = 0 and pulled at the other end, read as the app reads `plate-with-hole`, and on each side of the hole. */
export function measurePlate(name: string, { length, width, thickness, hole, force }: { length: number; width: number; thickness: number; hole: number; force: number }, factor: number, fault?: Fault, sizes = plateSizes(hole, factor)): Measured {
  const result = solved(partNamed(name), sizes, steelStudy(
    [{ type: "fixed", face: faceNamed(name, "x-min") }],
    { type: "force", face: faceNamed(name, "x-max"), parameters: { value: force, units: "N", direction: [1, 0, 0] } }
  ), {
    load: { area: width * thickness, center: [length, width / 2, thickness / 2], force: [force, 0, 0] },
    supports: [{ area: width * thickness, center: [0, width / 2, thickness / 2], components: EVERY_WAY }]
  }, fault);
  const theory = plateWithHole({ width, thickness, hole, force });
  const radius = hole / 2;
  const alongEdge = (onSide: (y: number) => boolean, expected: number) => {
    const edge = sectionAverage(result.surface, (node) => result.stressAt(node)[0]!, length / 2000, ([x, y]) =>
      onSide(y * 1000 - width / 2) && Math.abs(Math.hypot(x * 1000 - length / 2, y * 1000 - width / 2) - radius) < HOLE_WALL_BAND * radius);
    requireFullLine(edge.length * 1000, expected);
    return edge.average / theory.netStress;
  };
  const both = alongEdge(() => true, 2 * thickness);
  const sides = [alongEdge((y) => y < 0, thickness), alongEdge((y) => y > 0, thickness)];
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      { quantity: "Net-section Kt", value: both, units: "", reference: theory.kt, tolerance: appTolerance("plate-with-hole", "kt"), margin: KT_MARGIN },
      ...sides.map((value, side): Reading => ({ quantity: `Kt at y ${side ? "above" : "below"} the hole`, value, units: "", reference: theory.kt, tolerance: sideTolerance(factor), local: true })),
      reaction(result, force)
    ]
  };
}

const PIPE = { inner: 10, outer: 20, length: 60, pressure: 10 };
/** What the app gives this pipe with its medium preset, in mm and elements around a circle. */
const PIPE_SIZE = 4.12;
const PIPE_ELEMENTS_PER_CIRCLE = 10;

/**
 * Something has to keep the pipe from floating, and no face of it may be held
 * without changing the stress. So the outside rests on a bed so soft that it
 * takes about k b / E = 1e-6 of the load. One a thousand times softer gave the
 * same errors to 0.001%.
 */
const SOFT_BED_N_PER_M3 = 1e7;

/**
 * Tolerances of the pipe, in percent.
 *
 * The errors fall with the square of the size: hoop stress inside is 1.2% off
 * with elements 1.5 times larger, 0.5% at the size of the case and 0.2% with
 * elements 1.5 times smaller, and the displacement 0.33%, 0.10% and 0.03%. The
 * tolerances are between the first two, above the scatter of nearby meshes
 * (0.62% and 0.14%), so a pipe solved only as well as with those larger
 * elements fails.
 */
const HOOP_TOLERANCE = 1;
const OUTWARD_TOLERANCE = 0.3;

/**
 * The radial stress where the pressure acts is much further off, because its
 * second derivative there is 6 B / a⁴ (Lamé), and that is `missedPeak`.
 */
function radialTolerance(size: number): number {
  const { inner, outer, pressure } = PIPE;
  const b = (pressure * inner ** 2 * outer ** 2) / (outer ** 2 - inner ** 2);
  return missedPeak(size, (6 * b) / inner ** 4, pressure);
}

/**
 * The wall is also read in parts, so that a fault in one place can not hide
 * behind one elsewhere: in 8 sectors around and 4 lengths along the axis. The
 * theory is the same in all of them, and so are the tolerances of the whole
 * wall. The narrowest part, a sector of the bore, is about two elements wide and
 * 15 long, enough to average over.
 */
const SECTORS = 8;
const LENGTHS = 4;

/** A pipe along z with pressure inside. Rollers on both ends make the theory hold along all of it. */
export function measurePipe(factor: number, fault?: Fault): Measured {
  const name = "thick-pipe";
  const { inner, outer, length, pressure } = PIPE;
  const size = PIPE_SIZE * factor;
  const [bore, outside] = ["operand.1.primitive.cylinder.face.wall", "operand.0.primitive.cylinder.face.wall"].map((face) => faceNamed(name, face)) as [number, number];
  const cap = Math.PI * (outer ** 2 - inner ** 2);
  const result = solved(partNamed(name), { size, minSize: 0, elementsPerCircle: PIPE_ELEMENTS_PER_CIRCLE / factor }, steelStudy(
    [
      { type: "symmetry", face: faceNamed(name, "cap.start") },
      { type: "symmetry", face: faceNamed(name, "cap.end") },
      { type: "elastic_support", face: outside, parameters: { normalStiffness: SOFT_BED_N_PER_M3, tangentialStiffness: SOFT_BED_N_PER_M3 } }
    ],
    { type: "pressure", face: bore, parameters: { value: pressure, units: "MPa" } }
  ), {
    load: { area: 2 * Math.PI * inner * length, center: [0, 0, length / 2], force: [0, 0, 0] },
    supports: [
      { area: cap, center: [0, 0, 0], components: ["z"] },
      { area: cap, center: [0, 0, length], components: ["z"] },
      { area: 2 * Math.PI * outer * length, center: [0, 0, length / 2] }
    ]
  }, fault);
  const theory = thickPipe(PIPE);
  /** Hoop stress, radial stress and displacement outwards. */
  const valuesAt = (node: number) => {
    const [x, y] = result.surface.nodes[node]!;
    const [cos, sin] = [x / Math.hypot(x, y), y / Math.hypot(x, y)];
    const [xx, yy, , xy] = result.stressAt(node) as [number, number, number, number];
    const [ux, uy] = result.displacementAt(node);
    return [
      xx * sin ** 2 + yy * cos ** 2 - 2 * xy * sin * cos,
      xx * cos ** 2 + yy * sin ** 2 + 2 * xy * sin * cos,
      ux * cos + uy * sin
    ];
  };
  const readWall = (radius: number, face: number) => {
    const wall = trianglesOn(result.surface, (point) => Math.abs(Math.hypot(point[0], point[1]) * 1000 - radius) < 1e-4 * radius, valuesAt);
    requireWholeWall(wall, result.surface.nodeMap, result.facetsOn(face), { radius, length, size });
    return {
      whole: averageOf(wall),
      parts: [
        ...split(wall, SECTORS, ([x, y]) => Math.atan2(y, x) / (2 * Math.PI) + 0.5),
        ...split(wall, LENGTHS, ([, , z]) => (z * 1000) / length)
      ].map(averageOf)
    };
  };
  const [boreWall, outerWall] = [readWall(inner, bore), readWall(outer, outside)];
  const readings = [
    { quantity: "Hoop stress inside", at: 0, wall: boreWall, units: "MPa", reference: theory.hoopAt(inner), tolerance: HOOP_TOLERANCE, margin: 0.1 },
    { quantity: "Hoop stress outside", at: 0, wall: outerWall, units: "MPa", reference: theory.hoopAt(outer), tolerance: HOOP_TOLERANCE, margin: 0.1 },
    { quantity: "Radial stress inside", at: 1, wall: boreWall, units: "MPa", reference: theory.radialAt(inner), tolerance: radialTolerance(size), margin: 0.1 },
    // Zero in theory, so it is held against the pressure.
    { quantity: "Radial stress outside", at: 1, wall: outerWall, units: "MPa", reference: theory.radialAt(outer), of: pressure, tolerance: HOOP_TOLERANCE, margin: 0.1 },
    { quantity: "Inner wall moves out", at: 2, wall: boreWall, units: "mm", reference: theory.outwardAt(inner), tolerance: OUTWARD_TOLERANCE, margin: 0.05 }
  ];
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      ...readings.map(({ at, wall, ...reading }): Reading => ({ ...reading, value: wall.whole[at]! })),
      ...readings.map(({ at, wall, margin: _margin, ...reading }): Reading => ({
        ...reading,
        quantity: `${reading.quantity}, worst part`,
        value: wall.parts.map((part) => part[at]!).reduce((worst, value) => (Math.abs(value - reading.reference) > Math.abs(worst - reading.reference) ? value : worst)),
        local: true
      }))
    ]
  };
}

/** A flat triangle of the solved surface, its area in mm², and the mean of the values at its corners. */
type Triangle = { nodes: readonly number[]; area: number; center: Point; values: number[] };

/** The triangles whose corners are all on a face. */
function trianglesOn(surface: SolverSurfaceMesh, onFace: (point: Point) => boolean, valuesAt: (node: number) => number[]): Triangle[] {
  return surface.triangles.flatMap((nodes) => {
    const [a, b, c] = nodes.map((node) => surface.nodes[node]!) as [Point, Point, Point];
    if (![a, b, c].every(onFace)) return [];
    const [u, v] = [b, c].map((point) => point.map((value, axis) => value - a[axis]!)) as [Point, Point];
    const area = (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2) * 1e6;
    const values = nodes.map(valuesAt);
    return [{ nodes, area, center: a.map((value, axis) => (value + b[axis]! + c[axis]!) / 3) as Point, values: values[0]!.map((_value, index) => values.reduce((sum, at) => sum + at[index]! / 3, 0)) }];
  });
}

/**
 * Four flat triangles stand for each curved one of the mesh, between its
 * corners (0 to 2) and the middles of its edges (3 to 5). Each has to be read
 * once, and no other. A chord over the angle t is t² / 24 shorter than its arc. The edges
 * of the flat ones are half as long as the elements, which are up to about √2
 * longer than the size asked for, so up to t² / 12 of the area is lost.
 */
function requireWholeWall(wall: readonly Triangle[], nodeMap: readonly number[], facets: readonly SurfaceFacetJson[], { radius, length, size }: { radius: number; length: number; size: number }): void {
  const named = (nodes: readonly number[]) => [...nodes].sort((left, right) => left - right).join();
  requireSame(
    `The wall of radius ${radius} mm was read on other triangles than its own`,
    wall.map(({ nodes }) => named(nodes.map((node) => nodeMap[node]!))),
    facets.flatMap(({ nodes }) => [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]].map((corners) => named(corners.map((corner) => nodes[corner]!))))
  );
  const area = wall.reduce((sum, triangle) => sum + triangle.area, 0) / (2 * Math.PI * radius * length);
  const lost = (size / 2 / radius) ** 2 / 12;
  if (!(area > 1 - lost && area < 1 + 1e-6)) throw new Error(`The wall of radius ${radius} mm was read on ${area} of its area.`);
}

/** Into `count` parts by where the middle of a triangle is, from 0 to 1. */
function split(triangles: readonly Triangle[], count: number, place: (center: Point) => number): Triangle[][] {
  const parts = Array.from({ length: count }, (): Triangle[] => []);
  for (const triangle of triangles) parts[Math.min(count - 1, Math.floor(place(triangle.center) * count))]!.push(triangle);
  return parts;
}

function averageOf(triangles: readonly Triangle[]): number[] {
  if (!triangles.length) throw new Error("A part of the wall has no triangle.");
  const area = triangles.reduce((sum, triangle) => sum + triangle.area, 0);
  return triangles[0]!.values.map((_value, index) => triangles.reduce((sum, triangle) => sum + (triangle.values[index]! * triangle.area) / area, 0));
}
