import { describe, expect, test } from "vitest";
import type { Mesh, SolveLimits } from "./api";
import { estimateSolve, LEAST_NODES } from "./estimate";

const meshWith = (unknowns: number) => ({ nodesMm: new Float64Array(unknowns) }) as Mesh;
const GIB = 2 ** 30;

describe("the estimate", () => {
  test("grows with the unknowns, also where the solver changes its method", () => {
    const sizes = Array.from({ length: 400 }, (_, at) => 2_499 * (at + 1));
    const bytes = sizes.map((unknowns) => estimateSolve(meshWith(unknowns)).memoryBytes);
    expect(bytes.every((value, at) => !at || value > bytes[at - 1]!)).toBe(true);
  });

  // What whole processes of Node took, less the 0.1 GB that Node takes by itself.
  test.each([[110_694, 0.6e9], [243_603, 1.2e9], [480_369, 2.4e9]])("is near what %i unknowns took", (unknowns, measured) => {
    const { memoryBytes } = estimateSolve(meshWith(unknowns));
    expect(memoryBytes / measured).toBeGreaterThan(0.95);
    expect(memoryBytes / measured).toBeLessThan(1.4);
  });

  test("says what would fit", () => {
    for (const limits of [{ maxUnknowns: 90_000 }, { maxMemoryBytes: GIB / 2 }, { maxUnknowns: 90_000, maxMemoryBytes: GIB / 4 }]) {
      const { fits, limit } = estimateSolve(meshWith(240_000), limits);
      expect(fits).toBe(false);
      expect(limit.sizeFactor).toBeGreaterThan(1);
      expect(estimateSolve(meshWith(3 * limit.maxNodes), limits).fits).toBe(true);
      expect(estimateSolve(meshWith(3 * limit.maxNodes + 3), limits).fits).toBe(false);
    }
  });

  test("says so if not even one element would fit", () => {
    const mostNodes = (limits: SolveLimits) => estimateSolve(meshWith(300), limits).limit.maxNodes;
    expect(mostNodes({ maxUnknowns: 3 * LEAST_NODES })).toBe(LEAST_NODES);
    expect(mostNodes({ maxUnknowns: 3 * LEAST_NODES - 1 })).toBe(0);
    expect(mostNodes({ maxMemoryBytes: 1 })).toBe(0);
  });

  test("has the limits of the README by default", () => {
    expect(estimateSolve(meshWith(300_000))).toMatchObject({ fits: true, limit: { maxUnknowns: 300_000, maxMemoryBytes: 2 * GIB, maxNodes: 100_000, sizeFactor: 1 } });
    expect(estimateSolve(meshWith(300_003)).fits).toBe(false);
    expect(estimateSolve(meshWith(3), { maxUnknowns: 5_000_000, maxMemoryBytes: 64 * GIB }).limit.maxUnknowns).toBe(1_000_000);
  });

  test("refuses limits that make no sense", () => {
    for (const limits of [{ maxUnknowns: Number.NaN }, { maxMemoryBytes: 0 }, { maxUnknowns: "9" as never }]) {
      expect(() => estimateSolve(meshWith(3), limits)).toThrow(expect.objectContaining({ code: "invalid-solve-options" }));
    }
  });
});
