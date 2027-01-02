// The mesher in the committed WebAssembly, called as the app calls it.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createCadReader, type CadReader, type SolidMesh } from "./index";

const file = (path: string) => readFileSync(new URL(path, import.meta.url));
const box = file("../../openfea-mesh-intake/fixtures/box-with-bore.step");

let reader: CadReader;
beforeAll(async () => { reader = await createCadReader(file("./generated/cad.wasm")); }, 60_000);

const nodesIn = ({ coordinates }: SolidMesh) => coordinates.length / 3;

describe("the mesher in cad.wasm", () => {
  it("meshes a STEP file and gives every face its triangles", () => {
    const mesh = reader.meshStep(box, { size: 6, minSize: 2, elementsPerCircle: 9 });
    const faces = reader.readStep(box, { chordRatio: 0.0001, angle: 0.12 })[0]!.faceOffsets.length - 1;
    expect([...new Set(mesh.faces)].sort((left, right) => left - right)).toEqual(Array.from({ length: faces }, (_, face) => face));
    expect(mesh.tets.length % 10).toBe(0);
    expect(mesh.triangles).toHaveLength(6 * mesh.faces.length);
    expect(Math.max(...mesh.tets)).toBe(nodesIn(mesh) - 1);
    expect(mesh.minSicn).toBeGreaterThan(0.2);
    expect([mesh.coarsening, mesh.stretching, mesh.straightened]).toEqual([null, null, []]);
  });

  it("says by how much the elements are larger where the node limit asks for that", () => {
    const mesh = reader.meshStep(box, { size: 6, minSize: 2, elementsPerCircle: 9, maxNodes: 2_500 });
    expect(nodesIn(mesh)).toBeGreaterThan(500);
    expect(nodesIn(mesh)).toBeLessThanOrEqual(2_500);
    expect(mesh.coarsening).toMatchObject({ requestedSize: 6, maxNodes: 2_500 });
    expect(mesh.coarsening!.usedSize).toBeGreaterThan(6);
  });

  it("puts more elements around a circle when asked to", () => {
    const [few, many] = [8, 24].map((elementsPerCircle) => nodesIn(reader.meshStep(box, { size: 6, minSize: 0.5, elementsPerCircle })));
    expect(many).toBeGreaterThan(few!);
  });

  it("meshes a body of Remus as it is", () => {
    const body = file("../../openfea-mesher/qualification/bodies/validation-cantilever.arena.json");
    expect(nodesIn(reader.meshArena(body, { size: 9.16 }))).toBeGreaterThan(500);
    expect(reader.meshArena(body, { size: 9.16, faceSizes: [{ face: 0, size: 3 }] }).faceSizes).toMatchObject([{ face: 0, usedSize: 3 }]);
  });

  it("makes smaller elements on a single face, and says what became of each size", () => {
    const without = reader.meshStep(box, { size: 6, minSize: 1.2, elementsPerCircle: 9 });
    const finer = reader.meshStep(box, { size: 6, minSize: 1.2, elementsPerCircle: 9, faceSizes: [{ face: 0, size: 1.5 }, { face: 99, size: 1 }] });
    const trianglesOn = ({ faces }: SolidMesh, face: number) => faces.filter((of) => of === face).length;
    expect(trianglesOn(finer, 0)).toBeGreaterThan(4 * trianglesOn(without, 0));
    expect(without.faceSizes).toEqual([]);
    expect(finer.faceSizes).toMatchObject([{ face: 0, requestedSize: 1.5, usedSize: 1.5, unused: null }, { face: 99, requestedSize: 1, usedSize: null, unused: "no-such-face" }]);
    expect(finer.faceSizes[0]!.meanEdge).toBeLessThan(2);
  });

  it("meshes several bodies apart, or joined where asked", () => {
    const pin = file("../../openfea-mesh-intake/fixtures/pin-in-block.step");
    const mesh = reader.meshStep(pin, { size: 6, bodies: {} });
    expect(mesh.sources).toEqual(mesh.sources!.map((_, face) => [face]));
    const one = reader.meshStep(pin, { size: 6, bodies: { only: [1] } });
    expect(one.sources!.length).toBeLessThan(mesh.sources!.length);
    expect(nodesIn(one)).toBeLessThan(nodesIn(mesh));
    for (const fuse of ["touching", [[0, 1]]] as const) {
      const joined = reader.meshStep(pin, { size: 6, bodies: { fuse } });
      expect(joined.bodies!.map(({ bodies }) => bodies)).toEqual([[0, 1]]);
      // The wall between them is gone.
      expect(joined.hiddenFaces!.length).toBeGreaterThan(0);
    }
    expect(() => reader.meshStep(pin, { size: 6 })).toThrow(expect.objectContaining({ code: "unsupported" }));
  });

  it("says which body each element is in", () => {
    const pin = file("../../openfea-mesh-intake/fixtures/pin-in-block.step");
    const mesh = reader.meshStep(pin, { size: 6, bodies: {} });
    const { bodies, tetBodies, tets, triangles, faces, coordinates } = mesh;
    expect(bodies!.map((body) => [body.bodies, body.tets])).toEqual([[[0], 1_634], [[1], 546]]);
    expect([...tetBodies!]).toEqual(bodies!.flatMap((body) => Array<number>(body.tets).fill(body.bodies[0]!)));
    // It is the last array, so all of them end where the answer does.
    expect(tetBodies!.byteOffset + tetBodies!.byteLength).toBe(tetBodies!.buffer.byteLength);

    const facesIn = reader.readStep(pin, { chordRatio: 0.0001, angle: 0.12 }).map(({ faceOffsets }) => faceOffsets.length - 1);
    let [node, tet, triangle, face] = [0, 0, 0, 0];
    bodies!.forEach((body, place) => {
      // Each of its nodes is in an element of its own, and no other node is.
      const own = new Set(tets.subarray(10 * tet, 10 * (tet + body.tets)));
      expect([own.size, Math.min(...own), Math.max(...own)]).toEqual([body.nodes, node, node + body.nodes - 1]);
      expect([...triangles.subarray(6 * triangle, 6 * (triangle + body.triangles))].every((corner) => own.has(corner))).toBe(true);
      const on = [...new Set(faces.subarray(triangle, triangle + body.triangles))].flatMap((of) => mesh.sources![of]!);
      expect(on.sort((left, right) => left - right)).toEqual(Array.from({ length: facesIn[place]! }, (_, of) => face + of));
      expect([body.coarsening, body.stretching, body.straightened]).toEqual([null, null, []]);
      node += body.nodes;
      tet += body.tets;
      triangle += body.triangles;
      face += facesIn[place]!;
    });
    expect([3 * node, 10 * tet, triangle]).toEqual([coordinates.length, tets.length, faces.length]);
    expect(mesh.minSicn).toBe(Math.min(...bodies!.map(({ minSicn }) => minSicn)));
    expect(mesh.hiddenFaces).toEqual([]);

    // The number is that of the file, also where a body before it is left out.
    const one = reader.meshStep(pin, { size: 6, bodies: { only: [1] } });
    expect(one.bodies).toEqual([bodies![1]]);
    expect([...one.tetBodies!]).toEqual(Array(546).fill(1));
  });

  it("says nothing about bodies when it was not asked for them", () => {
    for (const faceSizes of [undefined, [{ face: 0, size: 1.5 }]]) {
      const mesh = reader.meshStep(box, { size: 6, faceSizes });
      for (const name of ["sources", "bodies", "tetBodies", "hiddenFaces"]) expect(mesh).not.toHaveProperty(name);
      expect(mesh.faces.byteOffset + mesh.faces.byteLength).toBe(mesh.faces.buffer.byteLength);
    }
  });

  it("refuses what it can not mesh, with a reason, and works on afterwards", () => {
    const refusal = (content: Uint8Array, size: number) => {
      try { reader.meshStep(content, { size }); } catch (error) { return (error as { code: string }).code; }
      return "none";
    };
    expect(refusal(new TextEncoder().encode("no STEP file"), 6)).toBe("unreadable");
    expect(refusal(box, Number.NaN)).toBe("unmeshed");
    expect(refusal(box, 6)).toBe("none");
  });
});
