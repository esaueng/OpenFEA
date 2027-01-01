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
    ["a clearance that is too small to keep", () => fixtures.generatePinInBlockStep(0.0005), /^bodies 1 and 2: they are (4\.9|5\.0)\de-4 apart at .*: up to 1\.60e-4 they would count as touching, and from 1\.60e-3 on as apart$/],
    ["bars that overlap", fixtures.generateOverlappingTBarStep, /^bodies 1 and 2: they overlap at /],
    ["a roller that touches along a line", fixtures.generateRollerOnPlateStep, /^bodies 1 and 2: they touch only along a line or at a point, at .* and have no wall in common there$/]
  ])("refuses %s", async (_name, step, message) => {
    await expect(shared(step(), { size: 5 })).rejects.toMatchObject({ code: "unsupported", message: expect.stringMatching(message) as string });
  });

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
});
