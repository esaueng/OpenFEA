// The app's own cad.wasm on every fixture with bodies that touch: one mesh, with the same nodes and triangles on both sides of each common wall.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as fixtures from "../../openfea-mesh-intake/src/stepFixtures";
import { createCadReader, type CadReader, type MeshStepOptions, type SolidMesh } from "./index";

let reader: CadReader;
beforeAll(async () => {
  reader = await createCadReader(readFileSync(new URL("./generated/cad.wasm", import.meta.url)));
});

const shared = async (step: Promise<string>, options: Omit<MeshStepOptions, "bodies">) => {
  const content = new TextEncoder().encode(await step);
  return { mesh: reader.meshStep(content, { ...options, bodies: { share: true } }), facesIn: reader.readStep(content, { chordRatio: 0.0001, angle: 0.12 }).map(({ faceOffsets }) => faceOffsets.length - 1) };
};

type Point = [number, number, number];
const less = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Area of the four flat triangles between the six nodes of each, and the volume between them and the origin. */
function measure({ coordinates }: SolidMesh, triangles: readonly number[][]) {
  const at = (node: number) => [...coordinates.subarray(3 * node, 3 * node + 3)] as Point;
  let [area, volume] = [0, 0];
  const flat = triangles.flatMap((nodes) => [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]].map((corners) => corners.map((corner) => at(nodes[corner]!)) as [Point, Point, Point]));
  for (const [a, b, c] of flat) {
    area += Math.hypot(...cross(less(b, a), less(c, a))) / 2;
    volume += dot(a, cross(b, c)) / 6;
  }
  return { area, volume };
}

const rows = (values: Uint32Array, width: number, first = 0, count = values.length / width - first) =>
  Array.from({ length: count }, (_, row) => [...values.subarray(width * (first + row), width * (first + row + 1))]);
const named = (nodes: readonly number[]) => [...nodes].sort((left, right) => left - right).join(" ");
/** The sides of a ten-node element, with the middles of 01, 12, 20, 03, 13 and 23 after its corners. */
const SIDES = [[0, 1, 2, 4, 5, 6], [0, 1, 3, 4, 8, 7], [1, 2, 3, 5, 9, 8], [2, 0, 3, 6, 7, 9]];

/** What has to hold for every answer, from its arrays alone. Returns the volume of each body. */
function check(mesh: SolidMesh, facesIn: number[]): number[] {
  const { bodies, walls, tetBodies, sources } = mesh as Required<SolidMesh>;
  const nodeCount = mesh.coordinates.length / 3;
  expect(new Set(mesh.tets).size).toBe(nodeCount);
  // No node is there twice, which would only look like a common one.
  const places = new Set(Array.from({ length: nodeCount }, (_, node) => [...mesh.coordinates.subarray(3 * node, 3 * node + 3)].map((value) => Math.round(value * 1e3)).join(" ")));
  expect(places.size).toBe(nodeCount);
  const elements = rows(mesh.tets, 10);
  let [tet, triangle, face] = [0, 0, 0];
  const volumes = bodies.map((body, place) => {
    const number = body.bodies[0]!;
    const own = elements.slice(tet, tet + body.tets);
    expect([...tetBodies.subarray(tet, tet + body.tets)].every((of) => of === number)).toBe(true);
    expect(new Set(own.flat()).size).toBe(body.nodes);
    // Its elements end where its triangles are, those outside and those on a wall, each with six nodes.
    const open = new Set<string>();
    for (const element of own) for (const side of SIDES) {
      const name = named(side.map((corner) => element[corner]!));
      if (!open.delete(name)) open.add(name);
    }
    const outside = rows(mesh.triangles, 6, triangle, body.triangles);
    const common = walls.filter((wall) => wall.bodies.includes(number)).flatMap((wall) => {
      const seen = rows(mesh.triangles, 6, wall.first, wall.triangles);
      return wall.bodies[0] === number ? seen : seen.map(([a, b, c, ab, bc, ca]) => [a, c, b, ca, bc, ab] as number[]);
    });
    expect([...outside, ...common].map(named).sort()).toEqual([...open].sort());
    // Every face keeps its number in the file. One that is a wall all over has no triangles outside.
    const on = [...mesh.faces.subarray(triangle, triangle + body.triangles)].map((of) => sources[of]!);
    expect(on.every((faces) => faces.length === 1 && faces[0]! >= face && faces[0]! < face + facesIn[place]!)).toBe(true);
    const onWalls = walls.flatMap((wall) => wall.bodies.flatMap((of, side) => (of === number ? wall.faces[side]! : [])));
    expect([...new Set([...on.flat(), ...onWalls])].sort((left, right) => left - right)).toEqual(Array.from({ length: facesIn[place]! }, (_, of) => face + of));
    tet += body.tets;
    triangle += body.triangles;
    face += facesIn[place]!;
    return measure(mesh, [...outside, ...common]).volume;
  });
  for (const wall of walls) {
    expect(wall.first).toBe(triangle);
    for (const of of mesh.faces.subarray(triangle, triangle + wall.triangles)) expect(sources[of]).toEqual(wall.faces.flat().sort((left, right) => left - right));
    triangle += wall.triangles;
  }
  expect([10 * tet, 6 * triangle, triangle]).toEqual([mesh.tets.length, mesh.triangles.length, mesh.faces.length]);
  expect(mesh.minSicn).toBeGreaterThan(0.05);
  return volumes;
}

const wallAreas = (mesh: SolidMesh) => mesh.walls!.map((wall) => measure(mesh, rows(mesh.triangles, 6, wall.first, wall.triangles)).area);

// The name, the part, a size, the faces of each wall with its area, and the volumes, worked out by hand from the dimensions.
const PI = Math.PI;
const touching: Array<[string, () => Promise<string>, number, Array<[[number, number], number]>, number[]]> = [
  ["bars end to end", fixtures.generateSeriesBarsStep, 5, [[[1, 6], 400]], [24_000, 16_000]],
  ["a T-bar", fixtures.generateTouchingTBarStep, 6, [[[0, 8], 200]], [32_000 - 160 * PI, 6_000]],
  ["a strip on a plate", fixtures.generateStripOnPlateStep, 5, [[[5, 10], 400]], [40_000, 4_000]],
  ["plates that lap by 5 mm", () => fixtures.generateLappedPlatesStep(5), 5, [[[5, 10], 200]], [16_000, 16_000]],
  ["plates that lap by 20 mm", () => fixtures.generateLappedPlatesStep(20), 5, [[[5, 10], 800]], [16_000, 16_000]],
  ["wedges on a diagonal", fixtures.generateDiagonalWedgesStep, 4, [[[2, 5], 400 * Math.SQRT2]], [8_000, 8_000]],
  ["a pin in its hole", () => fixtures.generatePinInBlockStep(), 4, [[[6, 7], 200 * PI]], [32_000 - 500 * PI, 1_000 * PI]],
  ["a pin with a step", fixtures.generateSteppedPinStep, 4, [[[6, 9], 32 * PI], [[7, 12], 20 * PI], [[8, 11], 1.56 * PI]], [32_000 - 35.6 * PI, 53.4 * PI]],
  ["a pin with a head above the block", fixtures.generateHeadedPinStep, 4, [[[6, 7], 240 * PI]], [32_000 - 720 * PI, 1_436 * PI]]
];

/** The ten shape functions of an element at a place in it, and how they change along the last three of its four coordinates. */
function shape(b: number, c: number, d: number) {
  const a = 1 - b - c - d;
  const value = [a * (2 * a - 1), b * (2 * b - 1), c * (2 * c - 1), d * (2 * d - 1), 4 * a * b, 4 * b * c, 4 * c * a, 4 * a * d, 4 * b * d, 4 * c * d];
  const change = [
    [1 - 4 * a, 4 * b - 1, 0, 0, 4 * (a - b), 4 * c, -4 * c, -4 * d, 4 * d, 0],
    [1 - 4 * a, 0, 4 * c - 1, 0, -4 * b, 4 * b, 4 * (a - c), -4 * d, 0, 4 * d],
    [1 - 4 * a, 0, 0, 4 * d - 1, -4 * b, 0, -4 * c, 4 * (a - d), 4 * b, 4 * c]
  ];
  return { value, change };
}

/** Least of the four coordinates of a place in a curved element, found with Newton's method: more than zero strictly inside. */
function within(nodes: readonly Point[], place: Point) {
  const sum = (weights: readonly number[]) => weights.reduce<Point>((all, weight, node) => [0, 1, 2].map((axis) => all[axis]! + weight * (nodes[node]![axis]! - place[axis]!)) as Point, [0, 0, 0]);
  let [b, c, d] = [0.25, 0.25, 0.25];
  for (let round = 0; round < 10; round++) {
    const { value, change } = shape(b, c, d);
    const [off, x, y, z] = [sum(value), ...change.map((weights) => less(sum(weights), sum(Array<number>(10).fill(0))))] as [Point, Point, Point, Point];
    const all = dot(x, cross(y, z));
    b -= dot(off, cross(y, z)) / all;
    c -= dot(x, cross(off, z)) / all;
    d -= dot(x, cross(y, off)) / all;
  }
  return Math.hypot(...sum(shape(b, c, d).value)) < 1e-9 ? Math.min(1 - b - c - d, b, c, d) : -1;
}

/** How often a place on the boundary of one body is strictly inside an element of another. */
function overlaps(mesh: SolidMesh, steps = 6) {
  const at = (node: number) => [...mesh.coordinates.subarray(3 * node, 3 * node + 3)] as Point;
  const elements = rows(mesh.tets, 10).map((element, place) => {
    const nodes = element.map(at);
    const ends = [0, 1, 2].map((axis) => nodes.map((node) => node[axis]!));
    return { body: mesh.tetBodies![place]!, nodes, low: ends.map((all) => Math.min(...all)), high: ends.map((all) => Math.max(...all)) };
  });
  const owner = mesh.bodies!.flatMap((body) => Array<number>(body.triangles).fill(body.bodies[0]!));
  let count = 0;
  rows(mesh.triangles, 6, 0, owner.length).forEach((triangle, place) => {
    const nodes = triangle.map(at);
    const near = elements.filter(({ body, low, high }) => body !== owner[place] && [0, 1, 2].every((axis) => nodes.some((node) => node[axis]! > low[axis]! - 1) && nodes.some((node) => node[axis]! < high[axis]! + 1)));
    for (let i = 0; near.length && i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
      const { value } = shape(i / steps, j / steps, 0);
      const on = nodes.reduce<Point>((all, node, corner) => [0, 1, 2].map((axis) => all[axis]! + value[corner < 3 ? corner : corner + 1]! * node[axis]!) as Point, [0, 0, 0]);
      if (near.some((element) => on.every((value, axis) => value > element.low[axis]! && value < element.high[axis]!) && within(element.nodes, on) > 1e-7)) count += 1;
    }
  });
  return count;
}

/** The file with both bodies somewhere else: their placements are at the origin. */
const moved = (step: string, x: string) => {
  const out = step.replace(/(#(?:16|20) = CARTESIAN_POINT\('',\()0\.,/g, `$1${x},`);
  expect(out.length - step.length).toBe(2 * (x.length - 2));
  return out;
};

describe("bodies that share the nodes where they touch", () => {
  it.each(touching)("%s", async (_name, step, size, walls, volumes) => {
    for (const factor of [1, 2]) {
      const { mesh, facesIn } = await shared(step(), { size: size * factor });
      const found = check(mesh, facesIn);
      expect(mesh.walls!.map(({ bodies, faces }) => [bodies, faces])).toEqual(walls.map(([[first, second]]) => [[0, 1], [[first], [second]]]));
      // Flat triangles cut the corners of a round wall.
      const off = Number.isInteger(volumes[0]) ? 1e-9 : 0.025;
      wallAreas(mesh).forEach((area, wall) => expect(Math.abs(area / walls[wall]![1] - 1)).toBeLessThan(off));
      volumes.forEach((volume, body) => expect(Math.abs(found[body]! / volume - 1)).toBeLessThan(off));
      expect([mesh.coarsening, mesh.stretching, mesh.straightened, mesh.hiddenFaces]).toEqual([null, null, [], []]);
    }
  }, 30_000);

  it("leaves bodies apart that do not touch", async () => {
    const { mesh, facesIn } = await shared(fixtures.generateDisjointBarsStep(), { size: 5 });
    check(mesh, facesIn);
    expect(mesh.walls).toEqual([]);
    // Nothing of it is there without the option.
    const content = new TextEncoder().encode(await fixtures.generateSeriesBarsStep());
    for (const bodies of [{}, { share: false }]) expect(reader.meshStep(content, { size: 5, bodies })).not.toHaveProperty("walls");
  });

  // The pin is 40 mm long: up to 0.00016 mm it touches, and from 0.0016 mm on it is apart.
  it.each([[0, 1], [0.0001, 1], [0.002, 0], [0.1, 0]])("meshes a pin with a clearance of %f mm", async (clearance, count) => {
    const { mesh, facesIn } = await shared(fixtures.generatePinInBlockStep(clearance), { size: 6 });
    expect(mesh.walls).toHaveLength(count);
    if (!clearance) check(mesh, facesIn);
  });

  it.each([
    ["a clearance that is too small to keep", () => fixtures.generatePinInBlockStep(0.0005), /^bodies 1 and 2: they are (4\.[89]|5\.0)\de-4 apart at .*: up to 1\.60e-4 they would count as touching, and from 1\.60e-3 on as apart$/],
    ["bars that overlap", fixtures.generateOverlappingTBarStep, /^bodies 1 and 2: they overlap at /]
  ])("refuses %s", async (_name, step, message) => {
    await expect(shared(step(), { size: 5 })).rejects.toMatchObject({ code: expect.stringMatching(/^(unsupported|overlap)$/) as string, message: expect.stringMatching(message) as string });
  });

  it("names the place where a roller only touches a plate, and does not connect them there", async () => {
    for (const size of [5, 10]) {
      const { mesh } = await shared(fixtures.generateRollerOnPlateStep(), { size });
      expect(mesh.walls).toEqual([]);
      expect(mesh.lines).toHaveLength(1);
      expect(mesh.lines![0]!.bodies).toEqual([0, 1]);
      const bodyOf = new Map<number, number>();
      rows(mesh.tets, 10).forEach((element, place) => element.forEach((node) => {
        expect(bodyOf.get(node) ?? mesh.tetBodies![place]).toBe(mesh.tetBodies![place]);
        bodyOf.set(node, mesh.tetBodies![place]!);
      }));
      expect(new Set(bodyOf.values())).toEqual(new Set([0, 1]));
    }
  });

  // The halves of the pin meet in other places than those of the clamp, and a spline does not say that it is round.
  it.each([3, 6, 12])("finds the wall of a pin and a clamp that are written with splines, at %f mm", async (size) => {
    const { mesh, facesIn } = await shared(fixtures.generateSplinePinStep(), { size });
    const [clamp, pin] = check(mesh, facesIn);
    expect(mesh.lines).toBeUndefined();
    // The slit takes this angle of the round wall on each side.
    const round = PI - Math.asin(0.6);
    expect(Math.abs(wallAreas(mesh).reduce((sum, area) => sum + area) / (2 * round * 5 * 20) - 1)).toBeLessThan(0.025);
    expect(Math.abs(pin! / (1_000 * PI) - 1)).toBeLessThan(0.025);
    expect(Math.abs(clamp! / (20 * (1_600 - 25 * round - 3 * 4 - 6 * 16)) - 1)).toBeLessThan(0.01);
  }, 30_000);

  it("has one node limit for all bodies, and refines both sides of a wall", async () => {
    const free = (await shared(fixtures.generateSeriesBarsStep(), { size: 5 })).mesh;
    const maxNodes = Math.round(free.coordinates.length / 6);
    const fewer = await shared(fixtures.generateSeriesBarsStep(), { size: 5, maxNodes });
    check(fewer.mesh, fewer.facesIn);
    expect(fewer.mesh.coordinates.length / 3).toBeLessThanOrEqual(maxNodes);
    expect(fewer.mesh.coarsening).toMatchObject({ requestedSize: 5, maxNodes });
    // A size on the end of one bar is also one for the other.
    for (const face of [1, 6]) {
      const finer = await shared(fixtures.generateSeriesBarsStep(), { size: 5, faceSizes: [{ face, size: 2 }] });
      check(finer.mesh, finer.facesIn);
      expect(finer.mesh.faceSizes).toMatchObject([{ face, usedSize: 2, unused: null }]);
      expect(finer.mesh.walls![0]!.triangles).toBeGreaterThan(4 * free.walls![0]!.triangles);
      finer.mesh.bodies!.forEach((body, place) => expect(body.tets).toBeGreaterThan(1.5 * free.bodies![place]!.tets));
    }
  });

  // Large elements are further off a round face than such a gap is wide.
  it.each([
    [5, 0.002, { size: 20 }],
    [5, 0.002, { size: 6, elementsPerCircle: 8 }],
    [10, 0.01, { size: 6, elementsPerCircle: 8 }],
    [5, 0.2, { size: 20 }]
  ])("keeps the elements of a pin out of those of its hole: bore %f mm, clearance %f mm, %j", async (bore, clearance, options) => {
    const { mesh, facesIn } = await shared(fixtures.generatePinInBlockStep(clearance, bore), options);
    check(mesh, facesIn);
    expect(mesh.walls).toEqual([]);
    expect(overlaps(mesh)).toBe(0);
  }, 30_000);

  it("refuses a small gap when there is no room for the nodes it takes", async () => {
    const step = fixtures.generatePinInBlockStep(0.002, 10);
    await expect(shared(step, { size: 20, maxNodes: 1_000 })).rejects.toMatchObject({
      code: "unmeshed",
      message: expect.stringMatching(/^bodies 1 and 2: .*too coarse/) as string
    });
  }, 30_000);

  // Rounding may take an answer away far from the origin, but never give another one.
  it.each([
    ["touching", 0, 1],
    ["unclear", 0.0005, null],
    ["apart", 0.002, 0]
  ])("does not take one for another far from the origin: %s", async (_name, clearance, count) => {
    const step = await fixtures.generatePinInBlockStep(clearance);
    for (const x of ["0.", "1000000.", "1000000000.", "2000000000.", "1000000000000."]) {
      const answer = await shared(Promise.resolve(moved(step, x)), { size: 6 }).then(({ mesh }) => mesh.walls!.length, (error: { message: string }) => error.message);
      if (x === "1000000000000.") expect(answer).toMatch(/^too far from the origin to tell what touches: places are only known to 1\.78e-3 there$/);
      else if (count === null) expect(answer).toMatch(/would count as touching/);
      else expect(answer).toBe(count);
    }
  }, 30_000);
});
