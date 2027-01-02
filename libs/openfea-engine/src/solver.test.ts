// What the solver hardly ever does, so the proof of the package cannot show it.
import { createArenaMesher } from "@openfea/cad";
import { trySolveOpenFeaCoreStudy, type LocalSolveResult } from "@openfea/core-adapter/solve";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "vitest";
import { setKernelMemoryBudget } from "@openfea/kernel/memory";
import type { StaticStudy } from "./api";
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
  expect(solveStudy(run, { ...mesh, warnings: [ofMesh] }, study).warnings).toEqual([ofMesh, { code: "solver", message: "Slower." }]);
});

test("stopping in the middle ends the solve, and the next one is whole", () => {
  let asked = 0;
  expect(() => solveStudy(trySolveOpenFeaCoreStudy, mesh, study, { shouldStop: () => ++asked > 1 })).toThrow(expect.objectContaining({ code: "stopped" }));
  expect(asked).toBe(2);
  expect(solveStudy(trySolveOpenFeaCoreStudy, mesh, study).summary.reactionForceN[2]).toBeCloseTo(1000, 3);
});
