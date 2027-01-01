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

  it("meshes several bodies apart, and says that it can not join them", () => {
    const pin = file("../../openfea-mesh-intake/fixtures/pin-in-block.step");
    const mesh = reader.meshStep(pin, { size: 6, bodies: {} });
    expect(mesh.sources).toEqual(mesh.sources!.map((_, face) => [face]));
    const one = reader.meshStep(pin, { size: 6, bodies: { only: [1] } });
    expect(one.sources!.length).toBeLessThan(mesh.sources!.length);
    expect(nodesIn(one)).toBeLessThan(nodesIn(mesh));
    for (const fuse of ["touching", [[0, 1]]] as const) {
      expect(() => reader.meshStep(pin, { size: 6, bodies: { fuse } }))
        .toThrow(expect.objectContaining({ code: "no-joining", message: "this build of the mesher can not join bodies, only mesh them apart" }));
    }
    expect(() => reader.meshStep(pin, { size: 6 })).toThrow(expect.objectContaining({ code: "unsupported" }));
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
