// What the solver hardly ever does, so the proof of the package cannot show it.
import { createArenaMesher } from "@openfea/cad";
import { trySolveOpenFeaCoreStudy, type LocalSolveResult } from "@openfea/core-adapter/solve";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "vitest";
import { setKernelMemoryBudget } from "@openfea/kernel/memory";
import type { Mesh, StaticStudy } from "./api";
import { checksumOf } from "./checksum";
import { EngineError } from "./errors";
import { meshBody } from "./mesher";
import { solveStudy } from "./solver";

const file = (path: string) => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));
const { meshArena } = await createArenaMesher(file("packages/engine/lib/mesher.wasm"));
const mesh = meshBody(meshArena, { arena: file("libs/openfea-mesher/qualification/bodies/beam-mm.arena.json"), unit: "mm" }, { sizeMm: 20 });
const study: StaticStudy = {
  type: "static",
  material: { youngsModulusMPa: 200_000, poissonsRatio: 0.29, yieldStrengthMPa: 250 },
  supports: [{ type: "fixed", faces: [4] }],
  loads: [{ type: "force", faces: [5], forceN: [0, 0, -1000] }]
};

type Run = typeof trySolveOpenFeaCoreStudy;
const failing = (code: string | undefined, reason = "odd") => (() => ({ ok: false, code, reason })) as unknown as Run;
const throwing = (error: unknown): Run => () => { throw error; };
/** The real solve, with something changed in its result. */
const spoiled = (spoil: (result: LocalSolveResult) => void): Run => (input) => {
  const outcome = trySolveOpenFeaCoreStudy(input);
  if (outcome.ok) spoil(outcome.result as LocalSolveResult);
  return outcome;
};

function errorOf(run: Run): EngineError {
  try {
    solveStudy(run, mesh, study);
  } catch (error) {
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).message).toMatch(/^[A-Z].*\.$/);
    return error as EngineError;
  }
  throw new Error("There is a result.");
}

afterAll(() => setKernelMemoryBudget(Infinity));

describe("a solve that fails", () => {
  test.each([
    ["singular-system", "unheld"],
    ["cg-not-converged", "not-converged"],
    ["out-of-memory", "not-enough-memory"],
    ["factor-exceeds-memory", "not-enough-memory"],
    ["toString", "solver-fault"],
    [undefined, "solver-fault"]
  ])("with %s is %s", (code, expected) => {
    expect(errorOf(failing(code))).toMatchObject({ code: expected, details: { cause: expect.stringContaining("odd") } });
  });

  test("without the memory it asked for says how much that was", () => {
    const error = errorOf(throwing(new RangeError("Array buffer allocation failed")));
    expect(error).toMatchObject({ code: "not-enough-memory", details: { unknowns: mesh.nodesMm.length } });
    expect(error.details.memoryBytes).toBeGreaterThan(0);
  });

  test("by a trap is a fault", () => {
    expect(errorOf(throwing(new WebAssembly.RuntimeError("unreachable")))).toMatchObject({ code: "solver-fault", details: { cause: "unreachable" } });
  });
});

describe("a result that is not one", () => {
  test("because it only converged in part", () => {
    const run = spoiled(({ summary }) => Object.assign(summary, { diagnostics: [{ id: "partial-convergence", severity: "warning", source: "solver", message: "Not there yet." }] }));
    expect(errorOf(run)).toMatchObject({ code: "not-converged", details: { cause: "Not there yet." } });
  });

  test("because a number is missing or is none", () => {
    expect(errorOf(spoiled(({ fields }) => (fields.find(({ type }) => type === "displacement")!.vectors![3] = [0, Number.NaN, 0]))).code).toBe("solver-fault");
    expect(errorOf(spoiled((result) => (result.fields = result.fields.filter(({ type }) => type !== "stress")))).code).toBe("solver-fault");
  });

  test("because its surface is not that of the mesh", () => {
    expect(errorOf(spoiled(({ surfaceMesh }) => (surfaceMesh as { triangles: unknown[] }).triangles.splice(0, 4))).code).toBe("solver-fault");
  });
});

test("other notes of the solver are passed on, after those of the mesh", () => {
  const run = spoiled(({ summary }) => Object.assign(summary, { diagnostics: [{ id: "iterative", severity: "warning", source: "solver", message: "Slower." }] }));
  const ofMesh = { code: "low-quality", message: "Flat." } as const;
  const warned = { ...mesh, warnings: [ofMesh] };
  expect(solveStudy(run, { ...warned, checksum: checksumOf(warned) }, study).warnings).toEqual([ofMesh, { code: "solver", message: "Slower." }]);
});

describe("a mesh from a store", () => {
  const solve = (changed: Mesh) => solveStudy(trySolveOpenFeaCoreStudy, changed, study);
  /** The mesh with one number of one list changed. */
  const withNumber = (name: "nodesMm" | "elements" | "triangles" | "triangleFaces", at: number, value: number): Mesh => {
    const list = mesh[name].slice();
    list[at] = value;
    return { ...mesh, [name]: list };
  };

  test("is taken as it was, also with its fields in another order", () => {
    const turned = (value: object) => Object.fromEntries(Object.entries(value).reverse());
    const warning = { code: "low-quality", message: "Flat.", faces: [1] } as const;
    const made = { ...mesh, stretched: { factor: 2, twist: 0.01, walls: 0.02, panel: 0.5 }, warnings: [{ ...warning, faces: [1] }] };
    const stored = structuredClone({ ...turned(made), stretched: turned(made.stretched), warnings: [turned(warning)], checksum: checksumOf(made) }) as Mesh;
    expect(solve(stored).summary.stretched).toEqual(made.stretched);
  });

  test("is taken after a round trip through JSON, also with a minus zero", () => {
    const made = withNumber("nodesMm", mesh.nodesMm.indexOf(0), -0);
    const { nodesMm, elements, triangles, triangleFaces, ...rest } = { ...made, checksum: checksumOf(made) };
    const text = JSON.stringify({ ...rest, lists: [nodesMm, elements, triangles, triangleFaces].map((list) => Array.from(list)) });
    const { lists, ...read } = JSON.parse(text);
    const [nodes, ...others] = lists as number[][];
    const [readElements, readTriangles, readFaces] = others.map((list) => Uint32Array.from(list));
    const stored = { ...read, nodesMm: Float64Array.from(nodes!), elements: readElements, triangles: readTriangles, triangleFaces: readFaces } as Mesh;
    expect(Object.is(stored.nodesMm[mesh.nodesMm.indexOf(0)], 0)).toBe(true);
    expect(solve(stored).summary.reactionForceN[2]).toBeCloseTo(1000, 3);
  });

  test("is refused where it was handed over from, and taken where it went", () => {
    for (const name of ["nodesMm", "elements", "triangles", "triangleFaces"] as const) {
      const here = structuredClone(mesh);
      const there = structuredClone(here, { transfer: [here[name].buffer] });
      expect(() => solve(here)).toThrow(expect.objectContaining({ code: "wrong-mesh" }));
      expect(solve(there).summary.unknowns).toBe(mesh.nodesMm.length);
    }
  });

  // The first two are usable meshes, which only the checksum tells from the one that was made.
  test.each<[string, Mesh]>([
    ["a triangle on another face", withNumber("triangleFaces", mesh.triangleFaces.indexOf(5), 0)],
    ["a node that moved by the last digit", withNumber("nodesMm", 0, mesh.nodesMm[0]! + Number.EPSILON)],
    ["a node without a place", withNumber("nodesMm", 4, Number.NaN)],
    ["an element with a node that is not there", withNumber("elements", 3, mesh.nodesMm.length)],
    ["a triangle with a node that is not there", withNumber("triangles", 3, mesh.nodesMm.length)],
    ["fewer elements", { ...mesh, elements: mesh.elements.slice(10) }],
    ["figures that are no numbers", { ...mesh, stretched: { factor: Number.NaN, twist: Infinity, walls: 0, panel: 0 } }],
    ["no number where there was nothing", { ...mesh, stretched: Number.NaN as never }],
    ["another number of faces", { ...mesh, faceCount: 7 }],
    ["a warning that is gone", { ...mesh, warnings: undefined as never }],
    ["no checksum", { ...mesh, checksum: undefined as never }]
  ])("is refused with %s", (_, changed) => {
    expect(() => solve(changed)).toThrow(expect.objectContaining({ code: "wrong-mesh" }));
  });
});

test("stopping while the stresses are worked out ends the solve", () => {
  for (const when of [0, 1]) {
    let stop = false;
    const onProgress = ({ phase, done }: { phase: string; done: number }) => (stop ||= phase === "recover" && done === when);
    expect(() => solveStudy(trySolveOpenFeaCoreStudy, mesh, study, { onProgress, shouldStop: () => stop })).toThrow(expect.objectContaining({ code: "stopped" }));
  }
});

test("stopping in the middle ends the solve, and the next one is whole", () => {
  let asked = 0;
  expect(() => solveStudy(trySolveOpenFeaCoreStudy, mesh, study, { shouldStop: () => ++asked > 1 })).toThrow(expect.objectContaining({ code: "stopped" }));
  expect(asked).toBe(2);
  expect(solveStudy(trySolveOpenFeaCoreStudy, mesh, study).summary.reactionForceN[2]).toBeCloseTo(1000, 3);
});
