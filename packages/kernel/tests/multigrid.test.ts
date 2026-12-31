import { describe, expect, it } from "vitest";
import {
  createKernel, createKernelSync, KernelInputError, KernelMemoryError, KernelStoppedError, MultigridUnsuitableError,
  type Kernel, type NodeLayout
} from "../src/index";
import { laplacian, multiply, spawnHelper } from "./support";

const SIDE = 24;
const matrix = laplacian(SIDE);
const { rowCount } = matrix;
const unknowns = Int32Array.from({ length: rowCount }, (_, node) => node);
const coordinates = Float64Array.from({ length: rowCount * 3 }, (_, index) => Math.floor(Math.floor(index / 3) / SIDE ** (index % 3)) % SIDE);
/** One temperature per point of the grid. */
const nodes: NodeLayout = { fields: 1, unknowns, coordinates };
const expected = Float64Array.from({ length: rowCount }, (_, i) => Math.sin(i) + 2);
const load = multiply(matrix, expected);

describe("multigrid", () => {
  it("agrees with the factorization", () => {
    const multigrid = createKernelSync().createMultigrid(matrix, nodes);
    expect(multigrid.unknowns).toBe(rowCount);
    expect(multigrid.levels).toBeGreaterThan(1);
    expect(multigrid.minPivotRatio).toBeGreaterThan(1e-3);
    const { solution, iterations, relativeResidual, backwardError, converged } = multigrid.solve(load);
    expect(converged).toBe(true);
    expect(iterations).toBeLessThan(20);
    expect(relativeResidual).toBeLessThan(1e-10);
    expect(backwardError).toBeLessThan(1e-10);
    solution.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThan(1e-8));
  });

  it("solves again to another tolerance, and for no load at all", () => {
    const multigrid = createKernelSync().createMultigrid(matrix, nodes);
    const [loose, tight] = [1e-3, 1e-12].map((tolerance) => multigrid.solve(load, { tolerance }));
    expect(loose.iterations).toBeLessThan(tight.iterations);
    expect(tight.relativeResidual).toBeLessThan(1e-12);
    expect(multigrid.solve(new Float64Array(rowCount))).toMatchObject({ iterations: 0, relativeResidual: 0, converged: true });
  });

  it("says so when it runs out of iterations", () => {
    const result = createKernelSync().createMultigrid(matrix, nodes).solve(load, { maxIterations: 2 });
    expect(result).toMatchObject({ iterations: 2, converged: false });
    expect(result.relativeResidual).toBeGreaterThan(1e-10);
  });

  it("returns the single-threaded bits with several threads", async () => {
    const kernel = await createKernel({ threads: 3, spawnHelper, helperTimeoutMs: 20_000 });
    expect(kernel.threadCount).toBe(3);
    const solve = (owner: Kernel) => owner.createMultigrid(matrix, nodes).solve(load);
    expect(solve(kernel)).toEqual(solve(createKernelSync()));
    kernel.dispose();
  });

  it("reports progress and stops on request, while preparing and while solving", () => {
    const kernel = createKernelSync();
    const fractions: number[] = [];
    const multigrid = kernel.createMultigrid(matrix, nodes, (fraction) => { fractions.push(fraction); });
    expect(fractions.length).toBeGreaterThan(0);
    const solving: number[] = [];
    const whole = multigrid.solve(load, { onProgress: (fraction) => { solving.push(fraction); } });
    expect(solving.length).toBe(whole.iterations);
    expect(solving).toEqual([...solving].sort((a, b) => a - b));
    for (const fraction of [...fractions, ...solving]) expect(fraction >= 0 && fraction <= 1).toBe(true);

    expect(() => kernel.createMultigrid(matrix, nodes, () => true)).toThrow(KernelStoppedError);
    expect(() => multigrid.solve(load, { onProgress: () => true })).toThrow(KernelStoppedError);
    const mine = new Error("the page went away");
    expect(() => multigrid.solve(load, { onProgress: () => { throw mine; } })).toThrow(mine);
    expect(multigrid.solve(load)).toEqual(whole);
  });

  it("refuses arrays that do not fit, and stays usable", () => {
    const kernel = createKernelSync();
    const none = new Int32Array(rowCount * 2).fill(-1);
    const edited = (array: Int32Array, at: number, ...values: number[]) => { const copy = array.slice(); copy.set(values, at); return copy; };
    const broken: Array<Partial<NodeLayout>> = [
      { fields: 2 as 3 },
      { unknowns: unknowns.subarray(1) },
      { unknowns: edited(unknowns, 5, 6) },
      { unknowns: edited(unknowns, 5, rowCount) },
      { unknowns: edited(unknowns, 5, -1) },
      { coordinates: coordinates.subarray(1) },
      { coordinates: coordinates.subarray(3) },
      { ends: none.subarray(2) },
      { ends: edited(none, 10, 3, rowCount) },
      { ends: edited(none, 10, 3) },
      // The end of an edge that is itself the middle of one.
      { ends: edited(edited(none, 10, 3, 4), 6, 0, 1) }
    ];
    for (const part of broken) expect(() => kernel.createMultigrid(matrix, { ...nodes, ...part })).toThrow(expect.objectContaining({ name: "KernelInputError", problem: "malformed" }));
    const multigrid = kernel.createMultigrid(matrix, nodes);
    expect(() => multigrid.solve(load.subarray(1))).toThrow(KernelInputError);
    for (const tolerance of [0, 1, NaN]) expect(() => multigrid.solve(load, { tolerance })).toThrow(KernelInputError);
    expect(multigrid.solve(load).converged).toBe(true);
  });

  it("refuses matrices it cannot help with", () => {
    const kernel = createKernelSync();
    const small = laplacian(8);
    const few = { ...nodes, unknowns: unknowns.subarray(0, small.rowCount), coordinates: coordinates.subarray(0, small.rowCount * 3) };
    expect(() => kernel.createMultigrid(small, few)).toThrow(MultigridUnsuitableError);
    expect(() => kernel.createMultigrid({ ...matrix, values: matrix.values.map((value) => -value) }, nodes)).toThrow(MultigridUnsuitableError);
    // The diagonal is positive, and only smooth temperatures have a negative energy.
    const indefinite = kernel.createMultigrid(laplacian(SIDE, -0.1), nodes);
    expect(indefinite.minPivotRatio).toBe(0);
    expect(kernel.createMultigrid(matrix, nodes).solve(load).converged).toBe(true);
  });

  it("does not claim a solution for numbers that are not finite", () => {
    const kernel = createKernelSync();
    const values = matrix.values.slice();
    values[1_000] = NaN;
    expect(() => kernel.createMultigrid({ ...matrix, values }, nodes)).toThrow();
    const bad = load.slice();
    bad[7] = Infinity;
    const outcome = (() => { try { return kernel.createMultigrid(matrix, nodes).solve(bad).converged; } catch { return false; } })();
    expect(outcome).toBe(false);
    expect(kernel.usable).toBe(true);
  });

  it("gives its memory back, also when it is stopped", () => {
    const kernel = createKernelSync();
    const once = () => {
      expect(() => kernel.createMultigrid(matrix, nodes, () => true)).toThrow(KernelStoppedError);
      const multigrid = kernel.createMultigrid(matrix, nodes);
      multigrid.solve(load);
      multigrid.dispose();
      multigrid.dispose();
      expect(() => multigrid.solve(load)).toThrow(/disposed/);
    };
    once();
    const { memoryBytes } = kernel;
    for (let round = 0; round < 20; round += 1) once();
    expect(kernel.memoryBytes).toBe(memoryBytes);
  });

  it("says when the memory is not enough, and leaves the kernel usable", () => {
    const kernel = createKernelSync();
    const spare = kernel.raw.kernel_alloc(4e6);
    for (let bytes = 2 ** 30; bytes >= 1_024;) if (kernel.raw.kernel_alloc(bytes) === 0) bytes /= 2;
    kernel.raw.kernel_free(spare, 4e6);
    expect(() => kernel.createMultigrid(matrix, nodes)).toThrow(KernelMemoryError);
    expect(kernel.usable).toBe(true);
  });
});
