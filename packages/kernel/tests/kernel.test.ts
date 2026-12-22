import { Worker } from "node:worker_threads";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createKernel, createKernelSync, InvalidElementError, KernelMemoryError, KernelStoppedError, KernelTrapError, type Kernel, type SpawnKernelHelper, type SymmetricCsr } from "../src/index";

/** Seven-point Laplacian on an n³ grid, times `shift` added to the diagonal. */
function laplacian(n: number, shift = 0): SymmetricCsr {
  const rows = n ** 3;
  const rowPtr = new Int32Array(rows + 1);
  const colInd: number[] = [];
  const values: number[] = [];
  const id = (i: number, j: number, k: number) => (k * n + j) * n + i;
  for (let k = 0; k < n; k += 1) {
    for (let j = 0; j < n; j += 1) {
      for (let i = 0; i < n; i += 1) {
        const entries: Array<[number, number]> = [[id(i, j, k), 6 + shift]];
        if (i > 0) entries.push([id(i - 1, j, k), -1]);
        if (i < n - 1) entries.push([id(i + 1, j, k), -1]);
        if (j > 0) entries.push([id(i, j - 1, k), -1]);
        if (j < n - 1) entries.push([id(i, j + 1, k), -1]);
        if (k > 0) entries.push([id(i, j, k - 1), -1]);
        if (k < n - 1) entries.push([id(i, j, k + 1), -1]);
        entries.sort((a, b) => a[0] - b[0]);
        for (const [column, value] of entries) {
          colInd.push(column);
          values.push(value);
        }
        rowPtr[id(i, j, k) + 1] = colInd.length;
      }
    }
  }
  return { rowCount: rows, rowPtr, colInd: Int32Array.from(colInd), values: Float64Array.from(values) };
}

/** Exact eigenvalues of `laplacian(n)`, ascending. */
function laplacianEigenvalues(n: number): number[] {
  const axis = Array.from({ length: n }, (_, i) => 2 - 2 * Math.cos(((i + 1) * Math.PI) / (n + 1)));
  return axis.flatMap((a) => axis.flatMap((b) => axis.map((c) => a + b + c))).sort((a, b) => a - b);
}

function multiply(matrix: SymmetricCsr, x: Float64Array): Float64Array {
  const out = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      out[row] += matrix.values[entry] * x[matrix.colInd[entry]];
    }
  }
  return out;
}

const spawnHelper: SpawnKernelHelper = (start) => {
  const worker = new Worker(new URL("./helperThread.mjs", import.meta.url));
  worker.postMessage(start);
  return { terminate: () => void worker.terminate() };
};

describe("sparse factorization", () => {
  const matrix = laplacian(14);
  const expected = Float64Array.from({ length: matrix.rowCount }, (_, i) => Math.sin(i) + 2);
  const rhs = multiply(matrix, expected);

  it("solves to rounding level and reports the plan", () => {
    const kernel = createKernelSync();
    const factor = kernel.analyze(matrix);
    expect(factor.plan.factorEntries).toBeGreaterThan(matrix.values.length / 2);
    expect(factor.plan.factorBytes).toBeGreaterThanOrEqual(factor.plan.factorEntries * 8);
    expect(factor.factorize()).toMatchObject({ negativePivots: 0, perturbedPivots: 0 });
    const { solution, relativeResidual, backwardError } = factor.solveRefined(rhs);
    expect(relativeResidual).toBeLessThan(1e-14);
    expect(backwardError).toBeLessThan(1e-15);
    solution.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThan(1e-12));
    factor.dispose();
  });

  it("refactors new values on the same pattern", () => {
    const factor = createKernelSync().analyze(matrix);
    factor.factorize();
    const doubled = matrix.values.map((value) => value * 2);
    factor.factorize(doubled);
    const [half] = factor.solve([rhs]);
    half.forEach((value, index) => expect(Math.abs(value - expected[index] / 2)).toBeLessThan(1e-12));
  });

  it("counts eigenvalues below a shift", () => {
    const eigenvalues = laplacianEigenvalues(8);
    const shift = (eigenvalues[9] + eigenvalues[10]) / 2;
    const below = eigenvalues.filter((value) => value < shift).length;
    const info = createKernelSync().analyze(laplacian(8, -shift)).factorize();
    expect(info.negativePivots).toBe(below);
  });

  it("reports a singular matrix instead of returning a silent answer", () => {
    // Pure Neumann Laplacian on a line: constant vectors are in the null space.
    const n = 20;
    const rowPtr = Int32Array.from({ length: n + 1 }, (_, i) => (i === 0 ? 0 : i === n ? 3 * n - 2 : 3 * i - 1));
    const colInd: number[] = [];
    const values: number[] = [];
    for (let row = 0; row < n; row += 1) {
      if (row > 0) { colInd.push(row - 1); values.push(-1); }
      colInd.push(row);
      values.push(row === 0 || row === n - 1 ? 1 : 2);
      if (row < n - 1) { colInd.push(row + 1); values.push(-1); }
    }
    const factor = createKernelSync().analyze({ rowCount: n, rowPtr, colInd: Int32Array.from(colInd), values: Float64Array.from(values) });
    const info = factor.factorize();
    expect(info.perturbedPivots).toBe(1);
    expect(info.firstPerturbedUnknown).toBeGreaterThanOrEqual(0);
  });

  it("reports progress and stops on request", () => {
    const factor = createKernelSync().analyze(laplacian(24));
    const fractions: number[] = [];
    factor.factorize(undefined, (fraction) => { fractions.push(fraction); });
    expect(fractions.length).toBeGreaterThan(0);
    expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
    expect(fractions.at(-1)).toBeLessThanOrEqual(1);
    expect(() => factor.factorize(undefined, () => true)).toThrow(KernelStoppedError);
    // A stopped factorization must not be used, but the plan can be run again.
    expect(() => factor.solve([new Float64Array(24 ** 3)])).toThrow(/factorize/);
    expect(factor.factorize().perturbedPivots).toBe(0);
  });

  it("refuses to solve before factoring and after disposal", () => {
    const kernel = createKernelSync();
    const factor = kernel.analyze(matrix);
    expect(() => factor.solve([rhs])).toThrow(/factorize/);
    kernel.dispose();
    expect(() => factor.factorize()).toThrow(/disposed/);
  });
});

describe("eigensolver", () => {
  it("finds the lowest modes including repeated ones", () => {
    const n = 9;
    const matrix = laplacian(n);
    const factor = createKernelSync().analyze(matrix);
    factor.factorize();
    const count = 11;
    const unit = new Float64Array(matrix.rowCount).fill(1);
    const result = factor.eigen({ operator: unit, count, tolerance: 1e-10 });
    expect(result.convergedCount).toBe(count);
    const exact = laplacianEigenvalues(n);
    result.values.forEach((theta, index) => expect(1 / theta / exact[index]).toBeCloseTo(1, 9));
  });

  it("solves a generalized problem in the inner product of the factored matrix", () => {
    // A⁻¹B with a smooth indefinite B, as in linear buckling under bending.
    const matrix = laplacian(9);
    const factor = createKernelSync().analyze(matrix);
    factor.factorize();
    const operator = Float64Array.from({ length: matrix.rowCount }, (_, i) => (i % 9) - 3.5);
    const result = factor.eigen({ operator, innerProduct: matrix, count: 3, tolerance: 1e-9 });
    expect(result.convergedCount).toBe(3);
    result.vectors.forEach((vector, mode) => {
      const left = vector.map((value, i) => value * operator[i]);
      const right = multiply(matrix, vector);
      const error = Math.hypot(...left.map((value, i) => value - result.values[mode] * right[i]));
      expect(error / Math.hypot(...left)).toBeLessThan(1e-6);
    });
  });
});

describe("threads", () => {
  let kernel: Kernel | undefined;
  afterAll(() => kernel?.dispose());

  it("returns the single-threaded bits", async () => {
    kernel = await createKernel({ threads: 3, spawnHelper, helperTimeoutMs: 20_000 });
    expect(kernel.threadCount).toBe(3);
    const matrix = laplacian(20);
    const rhs = Float64Array.from({ length: matrix.rowCount }, (_, i) => (i % 5) - 2);
    const solve = (owner: Kernel) => {
      const factor = owner.analyze(matrix);
      factor.factorize();
      const { solution } = factor.solveRefined(rhs);
      factor.dispose();
      return solution;
    };
    expect(solve(kernel)).toEqual(solve(createKernelSync()));
  });

  it("falls back to one thread when helpers never start", async () => {
    const fallback = await createKernel({ threads: 2, spawnHelper: () => ({ terminate: () => undefined }), helperTimeoutMs: 20 });
    expect(fallback.threadCount).toBe(1);
  });
});

describe("solid operators", () => {
  // Unit cube of six tetrahedra around the 0-6 diagonal.
  const coordinates = Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const connectivity = Uint32Array.from([0, 1, 2, 6, 0, 2, 3, 6, 0, 3, 7, 6, 0, 7, 4, 6, 0, 4, 5, 6, 0, 5, 1, 6]);
  const [young, poisson, expansion] = [210e3, 0.3, 1.2e-5];
  const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson));
  const mu = young / (2 * (1 + poisson));
  const elasticity = Array.from({ length: 36 }, (_, index) => {
    const [row, column] = [Math.floor(index / 6), index % 6];
    if (row < 3 && column < 3) return lambda + (row === column ? 2 * mu : 0);
    return row === column ? mu : 0;
  });
  const mesh = { coordinates, blocks: [{ nodesPerElement: 4 as const, connectivity, elasticity, thermalExpansion: expansion }] };

  it("reproduces uniaxial strain, free expansion and initial stress", () => {
    const solid = createKernelSync().createSolid(mesh);
    const stiffness = solid.stiffness();
    // Energy of u = ε·x in a unit cube is (λ + 2μ)ε².
    const stretch = coordinates.map((value, index) => (index % 3 === 0 ? value : 0));
    const energy = multiply(stiffness, stretch).reduce((sum, force, index) => sum + force * stretch[index], 0);
    expect(energy / (lambda + 2 * mu)).toBeCloseTo(1, 12);

    const heat = new Float64Array(8).fill(80);
    const load = solid.thermalLoad(heat);
    const free = coordinates.map((value) => value * expansion * 80);
    multiply(stiffness, free).forEach((force, index) => expect(force).toBeCloseTo(load[index], 8));

    // A rigid rotation rate about z does work σxx·θ² on the initial stress of `stretch`,
    // plus σyy from the lateral constraint.
    const geometric = solid.geometricStiffness(stretch);
    const rotation = coordinates.map((_, index) =>
      index % 3 === 0 ? -coordinates[index + 1] : index % 3 === 1 ? coordinates[index - 1] : 0
    );
    const work = multiply(geometric, rotation).reduce((sum, force, index) => sum + force * rotation[index], 0);
    expect(work / (lambda + 2 * mu + lambda)).toBeCloseTo(1, 12);
    solid.dispose();
  });

  it("names an inverted element and rejects bad connectivity", () => {
    const kernel = createKernelSync();
    const flipped = connectivity.slice();
    [flipped[12], flipped[13]] = [flipped[13], flipped[12]];
    const solid = kernel.createSolid({ ...mesh, blocks: [{ ...mesh.blocks[0], connectivity: flipped }] });
    expect(() => solid.stiffness()).toThrow(InvalidElementError);
    expect(() => solid.stiffness()).toThrow(/Element 3 /);
    const outside = connectivity.slice();
    outside[5] = 8;
    expect(() => kernel.createSolid({ ...mesh, blocks: [{ ...mesh.blocks[0], connectivity: outside }] })).toThrow(/missing node/);
  });
});

describe("memory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("works past 2 GiB, where addresses arrive as negative numbers", () => {
    const kernel = createKernelSync();
    const matrix = laplacian(8);
    const expected = Float64Array.from({ length: matrix.rowCount }, (_, i) => i + 1);
    // The block is never touched, so it costs address space and no memory.
    const solution = kernel.withScratch(2 ** 31 - 2 ** 20, () => {
      const factor = kernel.analyze(matrix);
      factor.factorize();
      return factor.solve([multiply(matrix, expected)])[0];
    });
    expect(kernel.memoryBytes).toBeGreaterThan(2 ** 31);
    solution.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThan(1e-10 * expected.length));
  });

  it("reports a refused allocation and stays usable", () => {
    const kernel = createKernelSync();
    const refused = () => kernel.withScratch(2 ** 31 - 16, () => kernel.withScratch(2 ** 31 - 16, () => undefined));
    expect(refused).toThrow(KernelMemoryError);
    expect(kernel.usable).toBe(true);
  });

  it("turns an abort in any call into an error and retires the kernel", () => {
    const kernel = createKernelSync();
    expect(() => kernel.raw.solid_new(2 ** 30)).toThrow(KernelTrapError);
    expect(kernel.usable).toBe(false);
  });

  // Helpers cannot report a failed allocation, so they must not make any: the caller would wait for them forever.
  it.each([250, 500, 1_000, 2_000])("a threaded factorization with %d kB left finishes or says that memory ran out", async (kilobytes) => {
    vi.stubGlobal("navigator", { deviceMemory: 1 });
    const kernel = await createKernel({ threads: 4, spawnHelper, helperTimeoutMs: 20_000 });
    expect(kernel.threadCount).toBe(4);
    const factor = kernel.analyze(laplacian(30));
    factor.factorize();
    const spare = kernel.raw.kernel_alloc(kilobytes * 1_000);
    for (let bytes = 2 ** 28; bytes >= 1_024;) {
      if (kernel.raw.kernel_alloc(bytes) === 0) bytes /= 2;
    }
    kernel.raw.kernel_free(spare, kilobytes * 1_000);
    let failure: unknown;
    try {
      factor.factorize();
    } catch (error) {
      failure = error;
    }
    if (failure !== undefined) expect(failure).toBeInstanceOf(KernelTrapError);
    expect(kernel.usable).toBe(failure === undefined);
    kernel.dispose();
  });

  it("leaves half of a small device to the page", async () => {
    vi.stubGlobal("navigator", { deviceMemory: 2 });
    expect(createKernelSync().maxMemoryBytes).toBe(2 ** 30);
    const threaded = await createKernel({ threads: 2, spawnHelper });
    expect(threaded.maxMemoryBytes).toBe(2 ** 30);
    threaded.dispose();
  });
});
