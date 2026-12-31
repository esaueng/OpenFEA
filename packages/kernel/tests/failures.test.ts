import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createKernel, createKernelSync, KernelFaultError, KernelInputError, KernelMemoryError, KernelTrapError,
  type Kernel, type SparseFactor, type SymmetricCsr
} from "../src/index";
import { laplacian, multiply, spawnHelper } from "./support";

afterEach(() => vi.unstubAllGlobals());

const matrix = laplacian(8);
const { rowCount } = matrix;
const ones = new Float64Array(rowCount).fill(1);

function factored(kernel: Kernel, of: SymmetricCsr = matrix): SparseFactor {
  const factor = kernel.analyze(of);
  factor.factorize();
  return factor;
}

function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown.");
}

/** Only the entries that `keep` accepts. */
function filtered({ rowPtr, colInd, values }: SymmetricCsr, keep: (row: number, column: number) => boolean): SymmetricCsr {
  const rows = rowPtr.length - 1;
  const kept: Array<[column: number, value: number]> = [];
  const pointers = new Int32Array(rows + 1);
  for (let row = 0; row < rows; row += 1) {
    for (let entry = rowPtr[row]; entry < rowPtr[row + 1]; entry += 1) if (keep(row, colInd[entry])) kept.push([colInd[entry], values[entry]]);
    pointers[row + 1] = kept.length;
  }
  return { rowCount: rows, rowPtr: pointers, colInd: Int32Array.from(kept, ([column]) => column), values: Float64Array.from(kept, ([, value]) => value) };
}

describe("numbers that are not finite", () => {
  it.each([NaN, Infinity, -Infinity])("a load of %d has no small residual", (bad) => {
    const load = ones.slice();
    load[7] = bad;
    const { relativeResidual, backwardError } = factored(createKernelSync()).solveRefined(load);
    expect(relativeResidual).toBeNaN();
    expect(backwardError).toBeNaN();
  });

  it.each([NaN, Infinity])("a matrix with %d is refused, in either triangle", (bad) => {
    const kernel = createKernelSync();
    const factor = kernel.analyze(matrix);
    for (let entry = 0; entry < 12; entry += 1) {
      const values = matrix.values.slice();
      values[entry] = bad;
      const error = thrownBy(() => factor.factorize(values));
      expect(error).toBeInstanceOf(KernelInputError);
      expect(error).toMatchObject({ problem: "not-finite" });
    }
    expect(factor.factorize(matrix.values).perturbedPivots).toBe(0);
  });

  it("an eigenvalue problem with NaN is refused", () => {
    const factor = factored(createKernelSync());
    const operator = ones.slice();
    operator[3] = NaN;
    const values = matrix.values.slice();
    values[0] = NaN;
    for (const request of [{ operator }, { operator: { ...matrix, values } }, { operator: ones, innerProduct: { ...matrix, values } }]) {
      expect(thrownBy(() => factor.eigen({ ...request, count: 2 }))).toMatchObject({ name: "KernelInputError", problem: "not-finite" });
    }
    expect(factor.eigen({ operator: ones, count: 2 }).convergedCount).toBe(2);
  });
});

describe("arrays of the wrong length", () => {
  it("are refused by every call that takes them", () => {
    const kernel = createKernelSync();
    const factor = factored(kernel);
    // Fills the memory that a short array would leave as it was.
    factor.solve([ones.map((value) => value * 1e6)]);
    const { rowPtr, colInd, values } = matrix;
    const calls: Array<() => unknown> = [
      ...[3, rowCount - 1, rowCount + 1].flatMap((length) => [
        () => factor.solveRefined(new Float64Array(length)),
        () => factor.solve([ones, new Float64Array(length)]),
        () => factor.eigen({ operator: new Float64Array(length), count: 2 }),
        () => kernel.analyze(matrix, new Int32Array(length))
      ]),
      () => factor.factorize(values.subarray(1)),
      () => factor.eigen({ operator: laplacian(7), count: 2 }),
      () => factor.eigen({ operator: ones, innerProduct: laplacian(9), count: 2 }),
      () => factor.eigen({ operator: ones, count: 2.5 }),
      () => factor.eigen({ operator: ones, count: -1 }),
      () => kernel.analyze({ ...matrix, rowPtr: rowPtr.subarray(0, rowCount) }),
      () => kernel.analyze({ ...matrix, colInd: colInd.subarray(1) }),
      () => kernel.analyze({ ...matrix, values: values.subarray(1) })
    ];
    for (const call of calls) expect(thrownBy(call)).toMatchObject({ name: "KernelInputError", problem: "malformed" });
    expect(factor.solveRefined(ones).backwardError).toBeLessThan(1e-15);
  });

  it("may be longer where a matrix ends before its arrays do", () => {
    const padded = { ...matrix, colInd: Int32Array.from([...matrix.colInd, 9_999]), values: Float64Array.from([...matrix.values, NaN]) };
    expect(factored(createKernelSync(), padded).solveRefined(ones).solution).toEqual(factored(createKernelSync()).solveRefined(ones).solution);
  });
});

describe("a broken matrix pattern", () => {
  it.each([5_000, rowCount, -1])("with column %d is refused", (column) => {
    const colInd = matrix.colInd.slice();
    colInd[3] = column;
    const kernel = createKernelSync();
    expect(() => kernel.analyze({ ...matrix, colInd })).toThrow(new KernelInputError("malformed", `Matrix row 0 has an entry in column ${column}, outside the ${rowCount} columns.`));
    expect(() => factored(kernel).eigen({ operator: { ...matrix, colInd }, count: 1 })).toThrow(KernelInputError);
    expect(kernel.usable).toBe(true);
  });

  it("with rows out of order is refused", () => {
    const rowPtr = matrix.rowPtr.slice();
    rowPtr[6] = rowPtr[8];
    expect(() => createKernelSync().analyze({ ...matrix, rowPtr })).toThrow("The entries of matrix row 6 are out of order.");
  });

  it("with one triangle, or one entry without its mirror image, is refused", () => {
    const kernel = createKernelSync();
    for (const keep of [
      (row: number, column: number) => column >= row,
      (row: number, column: number) => column <= row,
      (row: number, column: number) => row !== 100 || column !== 101
    ]) expect(() => kernel.analyze(filtered(matrix, keep))).toThrow(/The matrix is not symmetric/);
    expect(() => kernel.analyze(filtered(matrix, (row, column) => row !== 100 || column !== 101)))
      .toThrow("the node of unknown 101 is coupled to that of unknown 100, but not the other way round");
    expect(kernel.usable).toBe(true);
  });

  it("does not include entries left out inside a coupled pair of nodes", () => {
    const nodeOf = Int32Array.from({ length: rowCount }, (_, unknown) => unknown >> 1);
    // Unknowns 100 and 103 are the nodes 50 and 51, coupled by 101 and 102 too.
    const spare = filtered(matrix, (row, column) => row !== 100 || column !== 100);
    expect(createKernelSync().analyze(spare, nodeOf).plan.supernodes).toBeGreaterThan(0);
  });

  it("does not leave memory behind", () => {
    const kernel = createKernelSync();
    const oneSided = filtered(laplacian(20), (row, column) => column >= row);
    const flat = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const softening = {
      coordinates: new Float64Array(300_000),
      blocks: [{ nodesPerElement: 4 as const, connectivity: Uint32Array.of(0, 1, 2, 3), elasticity: new Float64Array(36), hardening: [[0, 2], [1, 1]] as const }]
    };
    softening.coordinates.set(flat);
    const attempt = () => {
      expect(() => kernel.analyze(oneSided)).toThrow(KernelInputError);
      expect(() => kernel.createSolid(softening)).toThrow(/hardening curve/);
    };
    attempt();
    const before = kernel.memoryBytes;
    for (let round = 0; round < 20; round += 1) attempt();
    expect(kernel.memoryBytes).toBe(before);
  });
});

/** Makes the next factorization look up an unknown that does not exist, as a bug might. */
function corrupt(kernel: Kernel, factor: SparseFactor, entry: number, entries: number): void {
  kernel.u32(kernel.raw.matrix_columns((factor as unknown as { matrix: number }).matrix), entries)[entry] = 123_456_789;
}

describe("a fault of the compiled code", () => {
  it("is told apart from a lack of memory, with its place in the sources", () => {
    const kernel = createKernelSync();
    const factor = kernel.analyze(matrix);
    corrupt(kernel, factor, 5, matrix.values.length);
    const error = thrownBy(() => factor.factorize()) as KernelFaultError;
    expect(error).toBeInstanceOf(KernelFaultError);
    expect(error.detail).toMatch(/^index out of bounds: the len is 512 but the index is 123456789 \(src\/factor\.rs:\d+\)$/);
    expect(error.message).toContain("a fault in OpenFEA, not in your setup");
    expect(error.message).toContain(error.detail);
    expect(error.cause).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(kernel.usable).toBe(false);
  });

  it("is recognised without a panic too", () => {
    const kernel = createKernelSync();
    const error = thrownBy(() => kernel.raw.ldlt_stats(0x7fff_fff0, 0));
    expect(error).toBeInstanceOf(KernelFaultError);
    expect((error as KernelFaultError).detail).toMatch(/out of bounds/);
  });

  it("is not claimed when memory runs out", () => {
    for (const nodes of [2 ** 27, 2 ** 30]) {
      const kernel = createKernelSync();
      kernel.raw.kernel_alloc(2 ** 31 - 16);
      const error = thrownBy(() => kernel.raw.solid_new(nodes));
      expect(error).toBeInstanceOf(KernelTrapError);
      expect((error as Error).message).toBe("The numerical kernel ran out of memory.");
    }
  });

  it("on a helper thread ends the call instead of leaving it waiting", async () => {
    const large = laplacian(16);
    for (let part = 1; part < 8; part += 1) {
      const kernel = await createKernel({ threads: 4, spawnHelper, helperTimeoutMs: 20_000 });
      expect(kernel.threadCount).toBe(4);
      const factor = kernel.analyze(large);
      corrupt(kernel, factor, Math.floor((large.values.length * part) / 8), large.values.length);
      const error = thrownBy(() => factor.factorize());
      expect(error).toBeInstanceOf(KernelFaultError);
      expect((error as KernelFaultError).detail).toContain("the index is 123456789 (src/factor.rs:");
      expect(kernel.usable).toBe(false);
    }
  }, 60_000);
});

describe("an exception from onProgress", () => {
  class HostError extends Error {}
  const fail = () => { throw new HostError("closed"); };

  it.each([1, 3])("reaches the caller of a factorization and leaves the kernel intact, %d threads", async (threads) => {
    const kernel = await createKernel({ threads, spawnHelper, helperTimeoutMs: 20_000 });
    expect(kernel.threadCount).toBe(threads);
    const large = laplacian(24);
    const load = Float64Array.from({ length: large.rowCount }, (_, i) => (i % 5) - 2);
    const factor = kernel.analyze(large);
    let calls = 0;
    for (let round = 0; round < 10; round += 1) expect(() => factor.factorize(undefined, () => { calls += 1; fail(); })).toThrow(HostError);
    expect(calls).toBe(10);
    expect(() => factor.solve([load])).toThrow(/factorize/);
    factor.factorize();
    expect(factor.solveRefined(load).solution).toEqual(factored(createKernelSync(), large).solveRefined(load).solution);
    kernel.dispose();
  });

  it.each([1, 3])("may come any number of times, %d threads", async (threads) => {
    const kernel = await createKernel({ threads, spawnHelper, helperTimeoutMs: 20_000 });
    const factor = factored(kernel);
    // Each one used to cost the kernel a piece of its stack, until none was left.
    for (let round = 0; round < 3_000; round += 1) {
      if (!(thrownBy(() => factor.eigen({ operator: ones, count: 1, onProgress: fail })) instanceof HostError)) throw new Error(`round ${round}`);
    }
    expect(factor.eigen({ operator: ones, count: 1 }).convergedCount).toBe(1);
    kernel.dispose();
  });
});

describe("threads", () => {
  it("name the same vanished pivot, whatever their number", async () => {
    // Bodies that nothing holds: every one of them has one vanished pivot.
    const [size, bodies] = [8, 40];
    const one = laplacian(size);
    const entries = one.values.length;
    const floating: SymmetricCsr = {
      rowCount: rowCount * bodies,
      rowPtr: Int32Array.from({ length: rowCount * bodies + 1 }, (_, row) => Math.floor(row / rowCount) * entries + one.rowPtr[row % rowCount]),
      colInd: Int32Array.from({ length: entries * bodies }, (_, entry) => Math.floor(entry / entries) * rowCount + one.colInd[entry % entries]),
      values: Float64Array.from({ length: entries * bodies }, (_, entry) => one.values[entry % entries])
    };
    const held = multiply(floating, new Float64Array(floating.rowCount).fill(1));
    for (let row = 0; row < floating.rowCount; row += 1) {
      for (let entry = floating.rowPtr[row]; entry < floating.rowPtr[row + 1]; entry += 1) if (floating.colInd[entry] === row) floating.values[entry] -= held[row];
    }
    const found = [];
    for (const threads of [1, 2, 4]) {
      const kernel = await createKernel({ threads, spawnHelper, helperTimeoutMs: 20_000 });
      expect(kernel.threadCount).toBe(threads);
      found.push(kernel.analyze(floating).factorize());
      kernel.dispose();
    }
    expect(found[0].perturbedPivots).toBe(bodies);
    expect(found[0].firstPerturbedUnknown).toBeLessThan(rowCount);
    expect(found[1]).toEqual(found[0]);
    expect(found[2]).toEqual(found[0]);
  });
});

describe("an eigensolution that outgrows the memory", () => {
  it("says so and leaves the kernel usable", () => {
    const kernel = createKernelSync();
    const large = laplacian(14);
    const factor = factored(kernel, large);
    const request = { operator: new Float64Array(large.rowCount).fill(1), count: 40 };
    const [expected] = factor.eigen(request).values;
    const spare = kernel.raw.kernel_alloc(1.5e6);
    for (let bytes = 2 ** 30; bytes >= 1_024;) if (kernel.raw.kernel_alloc(bytes) === 0) bytes /= 2;
    kernel.raw.kernel_free(spare, 1.5e6);
    expect(() => factor.eigen(request)).toThrow(KernelMemoryError);
    expect(kernel.usable).toBe(true);
    // The first modes need less than what is left.
    expect(factor.eigen({ ...request, count: 1, maxBasis: 24, tolerance: 1e-3 }).values[0] / expected).toBeCloseTo(1, 3);
  });
});
