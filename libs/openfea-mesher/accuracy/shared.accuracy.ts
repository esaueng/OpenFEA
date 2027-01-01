/** Two bodies with the same nodes where they touch have to bend like one bar, also where they are of two materials. */
import { describe, expect, test } from "vitest";
import { generateSeriesBarsStep } from "../../openfea-mesh-intake/src/stepFixtures";
import { meshStep, type BodyMesh, type MeshSizes } from "./mesher";
import { measureBeam, sharedBar, TWO_MATERIALS } from "./parts";
import { outside, sizes } from "./sizes";

// A bar of 100 x 20 x 20 mm that its file has in two bodies, 60 and 40 mm long.
const file = new TextEncoder().encode(await generateSeriesBarsStep());
const LENGTHS = [60, 40] as const;
const BAR = { length: 100, side: 20, force: 500 };
const SIZE = 5.2;
const PIECES = LENGTHS.map((length, body) => ({ length, ...TWO_MATERIALS.values[body]! }));
const share = (asked: MeshSizes): BodyMesh => meshStep(file, asked, { share: true });

const ofSteel = sharedBar(share, LENGTHS, BAR.side);
sizes("two bars with one wall", `${SIZE}`, (factor) => measureBeam(ofSteel, BAR, SIZE * factor));

const ofTwo = sharedBar(share, LENGTHS, BAR.side, TWO_MATERIALS.ids);
sizes("two bars of steel and aluminum with one wall", `${SIZE}`, (factor) => measureBeam(ofTwo, { ...BAR, pieces: PIECES }, SIZE * factor));

describe("a fault in the bar of two materials", () => {
  test("the materials the other way round", () => {
    const turned = sharedBar(share, LENGTHS, BAR.side, [...TWO_MATERIALS.ids].reverse());
    expect(outside(measureBeam(turned, { ...BAR, pieces: PIECES }, SIZE)).some((line) => line.startsWith("Tip displacement"))).toBe(true);
  });

  test("bodies that only lie at each other, each with nodes of its own", () => {
    const apart = sharedBar((asked) => {
      const mesh = meshStep(file, asked, { share: true });
      // The second body gets nodes of its own on the wall, in the same places.
      const first = new Set(mesh.tets.subarray(0, 10 * mesh.bodies![0]!.tets));
      const added: number[] = [];
      const names = new Map<number, number>();
      const own = (node: number) => {
        if (!first.has(node)) return node;
        if (!names.has(node)) {
          names.set(node, mesh.coordinates.length / 3 + names.size);
          added.push(...mesh.coordinates.subarray(3 * node, 3 * node + 3));
        }
        return names.get(node)!;
      };
      const tets = mesh.tets.map((node, at) => (mesh.tetBodies![Math.floor(at / 10)] ? own(node) : node));
      const triangles = mesh.triangles.map((node, at) => (Math.floor(at / 6) >= mesh.bodies![0]!.triangles && Math.floor(at / 6) < mesh.walls![0]!.first ? own(node) : node));
      return { ...mesh, tets, triangles, coordinates: Float64Array.from([...mesh.coordinates, ...added]) };
    }, LENGTHS, BAR.side);
    expect(() => measureBeam(apart, BAR, SIZE)).toThrow("The mesh has 2 separate pieces.");
  });
});
