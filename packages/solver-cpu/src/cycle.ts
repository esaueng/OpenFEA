/**
 * Extremes of a quantity that varies once per cycle, given as the part in
 * phase with the load, p, and the part a quarter cycle behind it, q:
 * p cos θ + q sin θ.
 */

/** Largest length the vector reaches, and the angle at which it does. */
export function cyclicPeak(p: ArrayLike<number>, q: ArrayLike<number>): { length: number; angle: number } {
  const pp = dot(p, p);
  const qq = dot(q, q);
  const pq = dot(p, q);
  return { length: Math.sqrt(largestSquare(pp, qq, pq)), angle: Math.atan2(2 * pq, pp - qq) / 2 };
}

export function atAngle(p: Float64Array, q: Float64Array, angle: number): Float64Array {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return p.map((value, index) => value * cosine + q[index] * sine);
}

/** Largest von Mises stress of a tensor in [xx, yy, zz, xy, yz, xz] order. */
export function cyclicVonMises(p: ArrayLike<number>, q: ArrayLike<number>): number {
  return Math.sqrt(largestSquare(vonMisesProduct(p, p), vonMisesProduct(q, q), vonMisesProduct(p, q)));
}

/** Largest value of A cos²θ + 2B cosθ sinθ + C sin²θ over a cycle. */
function largestSquare(a: number, c: number, b: number): number {
  return Math.max(0, (a + c) / 2 + Math.hypot((a - c) / 2, b));
}

/** The bilinear form whose value for equal arguments is the squared von Mises stress. */
function vonMisesProduct(p: ArrayLike<number>, q: ArrayLike<number>): number {
  return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
    - 0.5 * (p[0] * q[1] + p[1] * q[0] + p[1] * q[2] + p[2] * q[1] + p[2] * q[0] + p[0] * q[2])
    + 3 * (p[3] * q[3] + p[4] * q[4] + p[5] * q[5]);
}

function dot(left: ArrayLike<number>, right: ArrayLike<number>): number {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * right[index];
  return sum;
}
