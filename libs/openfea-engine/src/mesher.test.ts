// What the mesher of today hardly ever does, so the proof of the package cannot show it.
import { CadRefusal, createArenaMesher, type CadReader, type SolidMesh } from "@openfea/cad";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MeshOptions } from "./api";
import { EngineError } from "./errors";
import { meshBody } from "./mesher";

const file = (path: string) => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));
const beam = { arena: file("libs/openfea-mesher/qualification/bodies/beam-mm.arena.json"), unit: "mm" } as const;
const { meshArena } = await createArenaMesher(file("packages/engine/lib/mesher.wasm"));
const made = meshArena(beam.arena, { size: 20 });

/** A mesher that says what it is told to. */
const saying = (change: Partial<SolidMesh>): CadReader["meshArena"] => () => ({ ...made, ...change });
const throwing = (error: unknown): CadReader["meshArena"] => () => { throw error; };

function errorOf(mesher: CadReader["meshArena"], options: MeshOptions = { sizeMm: 20 }): EngineError {
  try {
    meshBody(mesher, beam, options);
  } catch (error) {
    expect(error).toBeInstanceOf(EngineError);
    return error as EngineError;
  }
  throw new Error("There is a mesh.");
}

afterEach(() => vi.restoreAllMocks());

describe("what the mesher refuses", () => {
  test.each([
    ["unreadable", "unreadable-body"],
    ["too-large", "mesh-too-large"],
    ["unmeshed", "mesh-failed"],
    ["stopped", "mesher-fault"],
    ["unsupported", "unsupported-body"]
  ] as const)("%s is %s", (code, expected) => {
    const error = errorOf(throwing(new CadRefusal(code as never, "the edge at 1.23456789 is odd.")));
    expect(error.code).toBe(expected);
    expect(error.message).toMatch(/^[A-Z].*\.$/);
    expect(error.message).not.toContain("1.23456789");
    expect(error.details.cause).toContain("1.23456789");
  });

  test("anything else is a fault", () => {
    expect(errorOf(throwing(new RangeError("odd")))).toMatchObject({ code: "mesher-fault", details: { cause: "odd" } });
  });

  test("a trap does not spoil the next mesh", async () => {
    const { Instance } = WebAssembly;
    let started = 0;
    vi.spyOn(WebAssembly, "Instance").mockImplementation(function (module, imports) {
      const { exports } = new Instance(module, imports);
      const trap = () => { throw new WebAssembly.RuntimeError("unreachable"); };
      return { exports: ++started === 1 ? { ...exports, cad_mesh_arena: trap } : exports };
    });
    const mesher = await createArenaMesher(file("packages/engine/lib/mesher.wasm"));
    expect(errorOf(mesher.meshArena)).toMatchObject({ code: "mesher-fault", details: { cause: "stopped: unreachable" } });
    expect(meshBody(mesher.meshArena, beam, { sizeMm: 20 }).elements).toEqual(made.tets);
    expect(started).toBe(2);
  });
});

describe("a mesh that cannot be used", () => {
  test("names the faces without a triangle", () => {
    const faces = made.faces.map((face) => (face === 2 || face === 4 ? 0 : face));
    expect(errorOf(saying({ faces }))).toMatchObject({ code: "face-not-meshed", message: expect.stringContaining("faces 2, 4"), details: { faces: [2, 4] } });
    expect(errorOf(throwing(new CadRefusal("unmeshed", "face 3 has no triangles")))).toMatchObject({ code: "face-not-meshed", details: { faces: [3] } });
  });

  test("has an element that is almost flat", () => {
    expect(errorOf(saying({ minSicn: 0.049 }))).toMatchObject({ code: "mesh-quality", details: { minSicn: 0.049, leastSicn: 0.05 } });
    expect(errorOf(saying({ minSicn: Number.NaN })).code).toBe("mesh-quality");
  });

  test("has a node without a place", () => {
    const coordinates = made.coordinates.slice();
    coordinates[7] = Number.NaN;
    expect(errorOf(saying({ coordinates })).code).toBe("mesher-fault");
  });
});

describe("what a mesh says about itself", () => {
  const warned = (change: Partial<SolidMesh>, options: MeshOptions = { sizeMm: 20 }, unit: "mm" | "inch" = "mm") => meshBody(saying(change), { ...beam, unit }, options);

  test("nothing, if there is nothing to say", () => {
    expect(warned({}).warnings).toEqual([]);
  });

  test("all lengths are in mm", () => {
    const mesh = warned({
      coarsening: { ...({} as NonNullable<SolidMesh["coarsening"]>), usedSize: 2 },
      straightened: [{ faces: [5, 1], at: [1, 2, 3], by: 0.1, length: 1 }],
      faceSizes: [{ face: 1, usedSize: 0.5, unused: null }, { face: 2, usedSize: null, unused: "not-finer" }] as SolidMesh["faceSizes"]
    }, { sizeMm: 25.4, faceSizes: [{ face: 1, sizeMm: 12.7 }, { face: 2, sizeMm: 30 }] }, "inch");
    expect(mesh.nodesMm[3]).toBe(made.coordinates[3]! * 25.4);
    expect(mesh.coarsened).toEqual({ requestedSizeMm: 25.4, usedSizeMm: 50.8 });
    expect(mesh.straightEdges).toEqual([{ faces: [5, 1], atMm: [25.4, 50.8, 3 * 25.4], offByMm: 0.1 * 25.4 }]);
    expect(mesh.faceSizes).toEqual([
      { face: 1, requestedSizeMm: 12.7, usedSizeMm: 12.7, unused: null },
      { face: 2, requestedSizeMm: 30, usedSizeMm: null, unused: "not-finer" }
    ]);
    expect(mesh.warnings.map(({ code, faces }) => [code, faces])).toEqual([["coarsened", undefined], ["straight-edges", [1, 5]], ["face-size-unused", [2]]]);
  });

  test("a stiff or flat mesh has a warning from a limit on", () => {
    const stretching = { factor: 4, twist: 0.02, walls: 0.01, panel: 0.5 } as NonNullable<SolidMesh["stretching"]>;
    expect(warned({ stretching })).toMatchObject({ stretched: { factor: 4, twist: 0.02, walls: 0.01, panel: 0.5 }, warnings: [] });
    expect(warned({ stretching: { ...stretching, twist: 0.05, walls: 0.07 } }).warnings.map(({ code }) => code)).toEqual(["stiff-mesh", "stiff-mesh"]);
    expect(warned({ minSicn: 0.19 }).warnings.map(({ code }) => code)).toEqual(["low-quality"]);
  });
});
