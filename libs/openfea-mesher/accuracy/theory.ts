/**
 * What theory says about the parts. Lengths in mm, forces in N, stresses in MPa.
 */

/** `mat-steel` of the app, which every case but the 100k one uses. */
export const STEEL = { youngModulus: 200_000, poissonRatio: 0.29 };
/** `mat-aluminum-6061` of the app. */
export const ALUMINUM = { youngModulus: 68_900, poissonRatio: 0.33 };

/**
 * A square bar clamped at x = 0 with a force across it at x = length.
 * Timoshenko: deflection F L³ / (3 E I) + F L / (κ G A) with κ = 5/6 and
 * G = E / (2 (1 + ν)); bending stress F (L − x) c / I at the surface.
 *
 * Of a bar in pieces of other materials each adds its part of both terms: the
 * first is F ∫ (L − x)² dx / (E I) over the piece. The stress is the same.
 */
export function cantilever({ length, side, force, pieces = [{ length, ...STEEL }] }: { length: number; side: number; force: number; pieces?: readonly { length: number; youngModulus: number; poissonRatio: number }[] }) {
  const inertia = side ** 4 / 12;
  let [tip, left] = [0, length];
  for (const piece of pieces) {
    const shearModulus = piece.youngModulus / (2 * (1 + piece.poissonRatio));
    tip += (force * (left ** 3 - (left - piece.length) ** 3)) / (3 * piece.youngModulus * inertia) + (force * piece.length) / ((5 / 6) * shearModulus * side ** 2);
    left -= piece.length;
  }
  return {
    tip,
    bendingAt: (x: number) => (force * (length - x) * (side / 2)) / inertia
  };
}

/**
 * A flat bar with a round hole in the middle, pulled along its length.
 * Heywood's fit for the largest stress over the mean stress of the net section:
 * Kt = 2 + (1 − d / W)³.
 */
export function plateWithHole({ width, thickness, hole, force }: { width: number; thickness: number; hole: number; force: number }) {
  return { kt: 2 + (1 - hole / width) ** 3, netStress: force / ((width - hole) * thickness) };
}

/**
 * A thick pipe with pressure p inside and both ends held along the axis (plane
 * strain). Lamé, with A = p a² / (b² − a²) and B = A b²:
 * hoop A + B / r², radial A − B / r², and the wall moves outwards by
 * (1 + ν) / E · ((1 − 2ν) A r + B / r).
 */
export function thickPipe({ inner, outer, pressure }: { inner: number; outer: number; pressure: number }) {
  const { youngModulus, poissonRatio } = STEEL;
  const a = (pressure * inner ** 2) / (outer ** 2 - inner ** 2);
  const b = a * outer ** 2;
  return {
    hoopAt: (r: number) => a + b / r ** 2,
    radialAt: (r: number) => a - b / r ** 2,
    outwardAt: (r: number) => ((1 + poissonRatio) / youngModulus) * ((1 - 2 * poissonRatio) * a * r + b / r)
  };
}
