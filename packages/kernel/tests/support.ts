import { Worker } from "node:worker_threads";
import type { SpawnKernelHelper, SymmetricCsr } from "../src/index";

/** Seven-point Laplacian on an n³ grid, times `shift` added to the diagonal. */
export function laplacian(n: number, shift = 0): SymmetricCsr {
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

export function multiply(matrix: SymmetricCsr, x: Float64Array): Float64Array {
  const out = new Float64Array(matrix.rowCount);
  for (let row = 0; row < matrix.rowCount; row += 1) {
    for (let entry = matrix.rowPtr[row]; entry < matrix.rowPtr[row + 1]; entry += 1) {
      out[row] += matrix.values[entry] * x[matrix.colInd[entry]];
    }
  }
  return out;
}

export const spawnHelper: SpawnKernelHelper = (start) => {
  const worker = new Worker(new URL("./helperThread.mjs", import.meta.url));
  worker.postMessage(start);
  return { terminate: () => void worker.terminate() };
};
