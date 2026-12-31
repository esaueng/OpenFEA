/** The parts of the cases: how each is meshed, held, loaded and read. */
import type { SolverSurfaceMesh } from "@openfea/core";
import type { Study } from "@openfea/schema";
import { validationBenchmark, type ValidationBenchmarkId } from "../../../apps/openfea-web/src/validation/benchmarkRegistry";
import { sectionAverage } from "../../../apps/openfea-web/src/validation/surfaceSection";
import { meshArena, type MeshSizes } from "./mesher";
import { bodyNamed, intake, mmPerUnit, requireFaces, solve, steelStudy, uploadedPart, type Point, type Solved } from "./solve";
import type { Measured, Reading } from "./sizes";
import { cantilever, plateWithHole, thickPipe } from "./theory";

/** What the app itself allows this result to be off, in percent. */
export function appTolerance(benchmark: ValidationBenchmarkId, metric: string): number {
  const tolerance = validationBenchmark(benchmark).releaseBaseline.metrics.find(({ id }) => id === metric)?.tolerancePercent;
  if (tolerance === undefined) throw new Error(`The app has no tolerance for ${metric} of ${benchmark}.`);
  return tolerance;
}

/** `sizes` in mm. The part is meshed in its own unit. */
function solved(name: string, sizes: MeshSizes, study: Study): Solved & { nodes: number } {
  const body = bodyNamed(name);
  const unit = mmPerUnit(body.units);
  const mesh = meshArena(name, { size: sizes.size / unit, minSize: sizes.minSize / unit, elementsPerCircle: sizes.elementsPerCircle });
  const artifact = intake(mesh, unit);
  requireFaces(artifact, body.faces, unit);
  const [x0, y0, z0, x1, y1, z1] = body.box;
  return { nodes: artifact.metadata.nodeCount, ...solve(study, uploadedPart([(x1 - x0) * unit, (y1 - y0) * unit, (z1 - z0) * unit]), artifact) };
}

const faceNamed = (body: string, name: string) => bodyNamed(body).faces.findIndex((face) => face.name.endsWith(name));

const reaction = ({ summary }: Solved, force: number): Reading => (
  { quantity: "Reaction", value: summary.reactionForce, units: "N", reference: force, tolerance: appTolerance("cantilever-static", "reaction") }
);

/** Fraction of its size within which a node counts as on a flat face, as in the app. */
const ON_FACE = 1e-6;
/** Fraction of the radius within which a node counts as on the wall of the hole, as in the app. */
const HOLE_WALL_BAND = 0.02;

function requireFullLine(length: number, expected: number): void {
  if (!(Math.abs(length / expected - 1) < 0.05)) throw new Error(`The stress was read along ${length} mm instead of ${expected} mm.`);
}

/**
 * A square bar along x, clamped at x = 0 and pushed down at the other end. It
 * is read as the app reads `cantilever-static`: the largest displacement, and
 * the bending stress across the top face at mid-span.
 */
export function measureBeam(name: string, { length, side, force }: { length: number; side: number; force: number }, size: number): Measured {
  const result = solved(name, { size, minSize: 0, elementsPerCircle: 0 }, steelStudy(
    [{ type: "fixed", face: faceNamed(name, "x-min") }],
    { type: "force", face: faceNamed(name, "x-max"), parameters: { value: force, units: "N", direction: [0, 0, -1] } }
  ));
  const theory = cantilever({ length, side, force });
  const top = sectionAverage(result.surface, (node) => result.stressAt(node)[0]!, length / 2000, ([, , z]) => Math.abs(z * 1000 - side) < ON_FACE * side);
  requireFullLine(top.length * 1000, side);
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      { quantity: "Tip displacement", value: result.summary.maxDisplacement, units: "mm", reference: theory.tip, tolerance: appTolerance("cantilever-static", "tip-displacement"), margin: 0.1 },
      { quantity: "Bending stress", value: top.average, units: "MPa", reference: theory.bendingAt(length / 2), tolerance: appTolerance("cantilever-static", "bending-stress"), margin: 0.25 },
      reaction(result, force)
    ]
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

/**
 * How much the error in Kt may grow on a finer mesh. Heywood's fit is not the
 * limit of this part: with 80 elements around the hole Kt of
 * `validation-plate` settles 1.4% above it, on two meshes with 12,136 and
 * 48,079 nodes. (Howland's solution is 0.4% above the fit to begin with.) So
 * an error near zero on a coarser mesh is chance, and has to grow to that.
 */
const KT_MARGIN = 1.5;

/** A plate along x, clamped at x = 0 and pulled at the other end, read as the app reads `plate-with-hole`. */
export function measurePlate(name: string, { length, width, thickness, hole, force }: { length: number; width: number; thickness: number; hole: number; force: number }, factor: number): Measured {
  const result = solved(name, plateSizes(hole, factor), steelStudy(
    [{ type: "fixed", face: faceNamed(name, "x-min") }],
    { type: "force", face: faceNamed(name, "x-max"), parameters: { value: force, units: "N", direction: [1, 0, 0] } }
  ));
  const theory = plateWithHole({ width, thickness, hole, force });
  const radius = hole / 2;
  const edge = sectionAverage(result.surface, (node) => result.stressAt(node)[0]!, length / 2000, ([x, y]) =>
    Math.abs(Math.hypot(x * 1000 - length / 2, y * 1000 - width / 2) - radius) < HOLE_WALL_BAND * radius);
  requireFullLine(edge.length * 1000, 2 * thickness);
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      { quantity: "Net-section Kt", value: edge.average / theory.netStress, units: "", reference: theory.kt, tolerance: appTolerance("plate-with-hole", "kt"), margin: KT_MARGIN },
      reaction(result, force)
    ]
  };
}

const PIPE = { inner: 10, outer: 20, pressure: 10 };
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
 * The radial stress where the pressure acts is much further off, for a reason
 * that has a size. Stress is linear in an element, and the best straight line
 * through a curve with second derivative s misses its end by h² s / 12 over a
 * length h. Here s = 6 B / a⁴ (Lamé), and h is the size of the elements there.
 */
function radialTolerance(size: number): number {
  const { inner, outer, pressure } = PIPE;
  const b = (pressure * inner ** 2 * outer ** 2) / (outer ** 2 - inner ** 2);
  return ((100 / pressure) * size ** 2 * ((6 * b) / inner ** 4)) / 12;
}

/** A pipe along z with pressure inside. Rollers on both ends make the theory hold along all of it. */
export function measurePipe(factor: number): Measured {
  const name = "thick-pipe";
  const { inner, outer, pressure } = PIPE;
  const size = PIPE_SIZE * factor;
  const result = solved(name, { size, minSize: 0, elementsPerCircle: PIPE_ELEMENTS_PER_CIRCLE / factor }, steelStudy(
    [
      { type: "symmetry", face: faceNamed(name, "cap.start") },
      { type: "symmetry", face: faceNamed(name, "cap.end") },
      { type: "elastic_support", face: faceNamed(name, "operand.0.primitive.cylinder.face.wall"), parameters: { normalStiffness: SOFT_BED_N_PER_M3, tangentialStiffness: SOFT_BED_N_PER_M3 } }
    ],
    { type: "pressure", face: faceNamed(name, "operand.1.primitive.cylinder.face.wall"), parameters: { value: pressure, units: "MPa" } }
  ));
  const theory = thickPipe(PIPE);
  const radiusOf = ([x, y]: Readonly<Point>) => Math.hypot(x, y) * 1000;
  /** Hoop stress, radial stress and displacement outwards, averaged over the wall of this radius. */
  const onWall = (radius: number) => surfaceAverage(result.surface, (point) => Math.abs(radiusOf(point) - radius) < 1e-4 * radius, (node) => {
    const [x, y] = result.surface.nodes[node]!;
    const [cos, sin] = [x / Math.hypot(x, y), y / Math.hypot(x, y)];
    const [xx, yy, , xy] = result.stressAt(node) as [number, number, number, number];
    const [ux, uy] = result.displacementAt(node);
    return [
      xx * sin ** 2 + yy * cos ** 2 - 2 * xy * sin * cos,
      xx * cos ** 2 + yy * sin ** 2 + 2 * xy * sin * cos,
      ux * cos + uy * sin
    ];
  });
  const [inside, outside] = [onWall(inner), onWall(outer)] as [Point, Point];
  return {
    nodes: result.nodes,
    displacement: result.summary.maxDisplacement,
    readings: [
      { quantity: "Hoop stress inside", value: inside[0], units: "MPa", reference: theory.hoopAt(inner), tolerance: HOOP_TOLERANCE, margin: 0.1 },
      { quantity: "Hoop stress outside", value: outside[0], units: "MPa", reference: theory.hoopAt(outer), tolerance: HOOP_TOLERANCE, margin: 0.1 },
      { quantity: "Radial stress inside", value: inside[1], units: "MPa", reference: theory.radialAt(inner), tolerance: radialTolerance(size), margin: 0.1 },
      // Zero in theory, so it is held against the pressure.
      { quantity: "Radial stress outside", value: outside[1], units: "MPa", reference: theory.radialAt(outer), of: pressure, tolerance: HOOP_TOLERANCE, margin: 0.1 },
      { quantity: "Inner wall moves out", value: inside[2], units: "mm", reference: theory.outwardAt(inner), tolerance: OUTWARD_TOLERANCE, margin: 0.05 }
    ]
  };
}

/** Averages over the triangles whose corners are all on a face. */
function surfaceAverage(surface: SolverSurfaceMesh, onFace: (point: Point) => boolean, valuesAt: (node: number) => number[]): number[] {
  let total = 0;
  const sums: number[] = [];
  for (const triangle of surface.triangles) {
    const [a, b, c] = triangle.map((node) => surface.nodes[node]!) as [Point, Point, Point];
    if (![a, b, c].every(onFace)) continue;
    const [u, v] = [b, c].map((point) => point.map((value, axis) => value - a[axis]!)) as [Point, Point];
    const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    total += area;
    for (const node of triangle) valuesAt(node).forEach((value, index) => (sums[index] = (sums[index] ?? 0) + (value * area) / 3));
  }
  if (!(total > 0)) throw new Error("The solved surface has no triangle on the face.");
  return sums.map((sum) => sum / total);
}
