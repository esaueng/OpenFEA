import { expect, test } from "vitest";
import { sharedKernel } from "../src/linear-system";
import { solveWithNearbyFactor } from "../src/nearby-factor";
import type { CsrMatrix } from "../src/sparse";

const SIZE = 600;

/** A full matrix, whose factor takes much longer than a solution: a diagonal of 1 to 2 and a smooth part. */
function matrixWith(change: (row: number, column: number) => number): CsrMatrix {
  const values = new Float64Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row += 1) for (let column = 0; column < SIZE; column += 1) {
    values[row * SIZE + column] = (row === column ? 1 + row / SIZE : 0) + Math.exp(-Math.abs(row - column) / 50) + change(row, column);
  }
  return {
    rowCount: SIZE,
    colCount: SIZE,
    rowPtr: Int32Array.from({ length: SIZE + 1 }, (_, row) => row * SIZE) as CsrMatrix["rowPtr"],
    colInd: Int32Array.from({ length: SIZE * SIZE }, (_, entry) => entry % SIZE) as CsrMatrix["colInd"],
    values
  };
}

const load = Float64Array.from({ length: SIZE }, (_, row) => Math.sin(row));
const unbalanced = ({ values }: CsrMatrix, solution: Float64Array) =>
  Math.hypot(...load.map((force, row) => force - solution.reduce((sum, moved, column) => sum + values[row * SIZE + column] * moved, 0))) / Math.hypot(...load);

test("an earlier factor solves a matrix in which a few points changed, and gives up where that does not pay", () => {
  const before = matrixWith(() => 0);
  const factor = sharedKernel().analyze(before);
  try {
    factor.factorize(before.values);
    const same = solveWithNearbyFactor(before, factor, load)!;
    expect(unbalanced(before, same)).toBeLessThan(1e-12);
    // Three points close.
    const closed = matrixWith((row, column) => (row === column && row % 200 === 7 ? 1e6 : 0));
    expect(unbalanced(closed, solveWithNearbyFactor(closed, factor, load)!)).toBeLessThan(1e-3);
    // All change, each by another factor.
    const other = matrixWith((row, column) => (row === column ? 10 ** (row % 7) : 0));
    expect(solveWithNearbyFactor(other, factor, load)).toBeUndefined();
    // Nothing holds the last one any more.
    const free = matrixWith(() => 0);
    for (let at = 0; at < SIZE; at += 1) free.values[at * SIZE + SIZE - 1] = free.values[(SIZE - 1) * SIZE + at] = 0;
    expect(solveWithNearbyFactor(free, factor, load)).toBeUndefined();
  } finally {
    factor.dispose();
  }
});
