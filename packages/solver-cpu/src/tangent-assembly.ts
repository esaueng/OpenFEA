import type { ContactForces } from "./contact";
import type { PreparedStaticLinearTetSystem } from "./solver";
import { withMirrorEntries, type CsrMatrix } from "./sparse";

type Pattern = Pick<CsrMatrix, "rowCount" | "rowPtr" | "colInd">;

/**
 * Tangent stiffness on the free unknowns. The pattern holds the structure and
 * every pair of nodes that contact can couple, so it never changes.
 */
export class TangentAssembly {
  private readonly pattern: CsrMatrix;
  private readonly structural: Float64Array;
  /** For each constraint, the block of every pair of its nodes. */
  private readonly blocks: Int32Array[];
  /** Nine positions in the pattern per block, -1 where a support removes the unknown. */
  private readonly positions: Int32Array;
  private readonly diagonal: Int32Array;
  private readonly unknownOf: Int32Array;

  /** `solid` is the pattern of the full element stiffness, needed when materials yield. */
  constructor(system: PreparedStaticLinearTetSystem, private readonly contact: ContactForces | undefined, solid?: Pattern) {
    const { free, dofs } = system;
    const base = withMirrorEntries(system.reducedStiffness);
    const unknownOf = new Int32Array(dofs).fill(-1);
    free.forEach((dof, unknown) => { unknownOf[dof] = unknown; });
    this.unknownOf = unknownOf;
    const blockOf = new Map<number, number>();
    const nodeCount = dofs / 3;
    this.blocks = (contact?.points.nodes ?? []).map((nodes) => {
      const blocks = new Int32Array(nodes.length * nodes.length);
      nodes.forEach((row, i) => nodes.forEach((column, j) => {
        const key = row * nodeCount + column;
        let block = blockOf.get(key);
        if (block === undefined) blockOf.set(key, (block = blockOf.size));
        blocks[i * nodes.length + j] = block;
      }));
      return blocks;
    });
    const added = new Map<number, number[]>();
    for (const key of blockOf.keys()) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        const unknownRow = unknownOf[row * 3 + i];
        if (unknownRow < 0) continue;
        let columns = added.get(unknownRow);
        if (!columns) added.set(unknownRow, (columns = []));
        for (let j = 0; j < 3; j += 1) if (unknownOf[column * 3 + j] >= 0) columns.push(unknownOf[column * 3 + j]);
      }
    }
    const rows = base.rowCount;
    const rowPtr = new Int32Array(rows + 1);
    const colInd: number[] = [];
    const structural: number[] = [];
    for (let row = 0; row < rows; row += 1) {
      const extra = added.get(row) ?? [];
      // Reduction drops entries that are zero while the material is elastic.
      if (solid) for (let entry = solid.rowPtr[free[row]]; entry < solid.rowPtr[free[row] + 1]; entry += 1) {
        const column = unknownOf[solid.colInd[entry]];
        if (column >= 0) extra.push(column);
      }
      extra.sort((left, right) => left - right);
      let next = 0;
      for (let entry = base.rowPtr[row]; entry <= base.rowPtr[row + 1]; entry += 1) {
        const column = entry < base.rowPtr[row + 1] ? base.colInd[entry] : rows;
        for (; next < extra.length && extra[next] <= column; next += 1) {
          const value = extra[next];
          if (value < column && value !== extra[next - 1]) {
            colInd.push(value);
            structural.push(0);
          }
        }
        if (column < rows) {
          colInd.push(column);
          structural.push(base.values[entry]);
        }
      }
      rowPtr[row + 1] = colInd.length;
    }
    this.structural = Float64Array.from(structural);
    this.pattern = { rowCount: rows, colCount: rows, rowPtr, colInd: Int32Array.from(colInd) as CsrMatrix["colInd"], values: new Float64Array(structural.length) };
    this.positions = new Int32Array(blockOf.size * 9).fill(-1);
    for (const [key, block] of blockOf) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const [r, c] = [unknownOf[row * 3 + i], unknownOf[column * 3 + j]];
          if (r >= 0 && c >= 0) this.positions[block * 9 + i * 3 + j] = this.find(r, c);
        }
      }
    }
    this.diagonal = Int32Array.from({ length: rows }, (_, row) => this.find(row, row));
  }

  /** Positions of a full matrix's entries in the pattern, -1 where a support removes the unknown. */
  locate({ rowCount, rowPtr, colInd }: Pattern): Int32Array {
    const positions = new Int32Array(rowPtr[rowCount]).fill(-1);
    for (let row = 0; row < rowCount; row += 1) {
      const unknown = this.unknownOf[row];
      if (unknown < 0) continue;
      for (let entry = rowPtr[row]; entry < rowPtr[row + 1]; entry += 1) {
        const column = this.unknownOf[colInd[entry]];
        if (column < 0) continue;
        positions[entry] = this.find(unknown, column);
        if (positions[entry] < 0) throw new Error("The tangent pattern misses an element entry.");
      }
    }
    return positions;
  }

  /** The tangent at `displacement`. `touching` counts contact points exactly at zero gap as closed. */
  matrix(displacement: Float64Array, options: {
    touching: boolean;
    proximal: number;
    softening?: { positions: Int32Array; change: Float64Array };
  }): CsrMatrix {
    const { values } = this.pattern;
    values.set(this.structural);
    options.softening?.positions.forEach((position, entry) => {
      if (position >= 0) values[position] += options.softening!.change[entry];
    });
    if (this.contact) this.addContact(this.contact, displacement, options.touching);
    if (options.proximal > 0) for (const position of this.diagonal) values[position] += options.proximal * this.structural[position];
    return this.pattern;
  }

  private addContact(contact: ContactForces, displacement: Float64Array, touching: boolean): void {
    const { values } = this.pattern;
    const { points } = contact;
    const relative = contact.relativeDisplacement(displacement);
    const tangent = new Float64Array(6);
    const component = [0, 1, 2, 1, 3, 4, 2, 4, 5];
    for (let point = 0; point < points.count; point += 1) {
      if (!contact.tangent(point, relative, touching, tangent)) continue;
      const weights = points.weights[point];
      const size = weights.length;
      const blocks = this.blocks[point];
      for (let i = 0; i < size; i += 1) {
        const rowWeight = points.area[point] * weights[i];
        for (let j = 0; j < size; j += 1) {
          const weight = rowWeight * weights[j];
          const block = blocks[i * size + j] * 9;
          for (let entry = 0; entry < 9; entry += 1) {
            const position = this.positions[block + entry];
            if (position >= 0) values[position] += weight * tangent[component[entry]];
          }
        }
      }
    }
  }

  private find(row: number, column: number): number {
    const { rowPtr, colInd } = this.pattern;
    let low = rowPtr[row];
    let high = rowPtr[row + 1] - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (colInd[middle] === column) return middle;
      if (colInd[middle] < column) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }
}
