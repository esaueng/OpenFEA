/** A piece of a model that moves as one, with its middle and its typical distance from it. */
export type RigidPart = { center: ArrayLike<number>; radius: number };

/** One resisted displacement as a sum over parts: `factor` times that of `part` at `point`. */
export type RigidTerm = { part: number; point: ArrayLike<number>; factor: number };

/**
 * What supports and joints do against the rigid motions of separate parts.
 *
 * Each part has six unknowns: the displacement of its middle, then its
 * rotation times its radius. A point `p` moves by `t + r × (p - center) / radius`.
 */
export class RigidResistance {
  private readonly size: number;
  private readonly matrix: Float64Array;
  private readonly row: Float64Array;

  constructor(private readonly parts: readonly RigidPart[]) {
    this.size = parts.length * 6;
    this.matrix = new Float64Array(this.size * this.size);
    this.row = new Float64Array(this.size);
  }

  /** Adds the resistance to the displacement along `direction` summed over `terms`. */
  resist(terms: readonly RigidTerm[], direction: ArrayLike<number>, weight: number): void {
    const { matrix, row, size } = this;
    const touched = [...new Set(terms.map(({ part }) => part))];
    for (const part of touched) row.fill(0, part * 6, part * 6 + 6);
    for (const { part, point, factor } of terms) {
      const { center, radius } = this.parts[part];
      const arm = [0, 1, 2].map((axis) => (point[axis] - center[axis]) / radius);
      for (let axis = 0; axis < 3; axis += 1) {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
        row[part * 6 + axis] += factor * direction[axis];
        row[part * 6 + 3 + axis] += factor * (arm[next] * direction[last] - arm[last] * direction[next]);
      }
    }
    const unknowns = touched.flatMap((part) => Array.from({ length: 6 }, (_, k) => part * 6 + k));
    for (const i of unknowns) for (const j of unknowns) matrix[i * size + j] += weight * row[i] * row[j];
  }

  /** Motions on which the resistance stays below 1, by Cholesky with diagonal pivoting. */
  freeMotions(): Float64Array[] {
    const { matrix, size } = this;
    const order = Array.from({ length: size }, (_, index) => index);
    const rows: Float64Array[] = [];
    const left = Float64Array.from(order, (index) => matrix[index * size + index]);
    let rank = 0;
    for (; rank < size; rank += 1) {
      let best = rank;
      for (let index = rank + 1; index < size; index += 1) if (left[order[index]] > left[order[best]]) best = index;
      if (left[order[best]] <= 1) break;
      [order[rank], order[best]] = [order[best], order[rank]];
      const pivot = order[rank];
      const scale = Math.sqrt(left[pivot]);
      const factor = new Float64Array(size);
      for (const index of order.slice(rank)) {
        let value = matrix[pivot * size + index];
        for (const earlier of rows) value -= earlier[pivot] * earlier[index];
        factor[index] = index === pivot ? scale : value / scale;
        left[index] -= factor[index] ** 2;
      }
      rows.push(factor);
    }
    return order.slice(rank).map((free) => {
      const vector = new Float64Array(size);
      vector[free] = 1;
      for (let step = rank - 1; step >= 0; step -= 1) {
        let value = -rows[step][free];
        for (let later = step + 1; later < rank; later += 1) value -= rows[step][order[later]] * vector[order[later]];
        vector[order[step]] = value / rows[step][order[step]];
      }
      return vector;
    });
  }
}
