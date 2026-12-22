import { describe, expect, test } from "vitest";
import { solveLinearBuckling } from "../src/buckling";
import { barModel, type BarOptions } from "./bar-model";

const LENGTH = 200;
const WIDTH = 10;
const HEIGHT = 6;
const E = 210_000;
/** Second moments of area for bending in z and in y. */
const WEAK = (WIDTH * HEIGHT ** 3) / 12;
const STRONG = (HEIGHT * WIDTH ** 3) / 12;

function column(end: [number, number, number], change: Partial<BarOptions> = {}) {
  const model = barModel({ size: [LENGTH, WIDTH, HEIGHT], cells: [20, 2, 2], ...change });
  return { ...model, loads: [{ name: "end", type: "surfaceForce" as const, surfaceSet: "right", totalForce: end }] };
}

function buckle(end: [number, number, number], modeCount = 3, change: Partial<BarOptions> = {}) {
  const solved = solveLinearBuckling(column(end, change), { boundaryConditions: ["clamp"], loads: ["end"], modeCount });
  if (!solved.ok) throw new Error(solved.error.message);
  return solved;
}

describe("linear buckling", () => {
  test("matches Euler's clamped-free column in both planes and the third-order mode", () => {
    // Euler's theory leaves out the sideways strain the clamp prevents, which is zero for ν = 0.
    const solved = buckle([-1000, 0, 0], 3, { poissonRatio: 0 });
    const euler = (inertia: number, effectiveLength: number) => (Math.PI ** 2 * E * inertia) / effectiveLength ** 2 / 1000;
    const [first, second, third] = solved.modes.map((mode) => mode.loadFactor);
    expect(Math.abs(first / euler(WEAK, 2 * LENGTH) - 1)).toBeLessThan(1e-3);
    expect(Math.abs(second / euler(STRONG, 2 * LENGTH) - 1)).toBeLessThan(3e-3);
    expect(Math.abs(third / euler(WEAK, (2 * LENGTH) / 3) - 1)).toBeLessThan(1e-2);
    // Shear makes a real column slightly weaker than Euler's.
    expect(second).toBeLessThan(euler(STRONG, 2 * LENGTH));
    expect(solved.diagnostics.modeCountCheck).toMatchObject({ counted: 3, reported: 3 });
    expect(solved.diagnostics.warning).toBeUndefined();
    for (const mode of solved.modes) expect(mode.scaledResidual).toBeLessThan(1e-8);
    // The first mode bends in the weak direction, z.
    const tip = solved.modes[0].shape;
    let [y, z] = [0, 0];
    for (let node = 0; node < tip.length; node += 3) [y, z] = [Math.max(y, Math.abs(tip[node + 1])), Math.max(z, Math.abs(tip[node + 2]))];
    expect(z).toBeCloseTo(1, 3);
    expect(y).toBeLessThan(0.01);
  });

  test("scales inversely with the load", () => {
    const one = buckle([-1000, 0, 0], 1);
    const three = buckle([-3000, 0, 0], 1);
    expect(three.modes[0].loadFactor * 3).toBeCloseTo(one.modes[0].loadFactor, 6);
  });

  test("reports no buckling for a bar in tension", () => {
    const solved = buckle([1000, 0, 0], 2);
    expect(solved.modes).toHaveLength(0);
    expect(solved.diagnostics.warning).toContain("does not buckle");
  });

  test("finds lateral-torsional buckling of a deep, narrow cantilever", () => {
    // Prandtl: F = 4.013 √(E Iy · G J) / L² for a load through the centroid of the end.
    const [length, width, height] = [400, 2, 20];
    const inertia = (height * width ** 3) / 12;
    const torsion = ((height * width ** 3) / 3) * (1 - 0.63 * (width / height));
    const critical = (4.013 * Math.sqrt(E * inertia * (E / 2) * torsion)) / length ** 2;
    const [coarse, fine] = ([[40, 1, 2], [60, 1, 4]] as const).map((cells) => {
      const model = barModel({ size: [length, width, height], cells: [...cells], poissonRatio: 0 });
      const solved = solveLinearBuckling(
        { ...model, loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, -100] }] },
        { boundaryConditions: ["clamp"], loads: ["end"], modeCount: 1 }
      );
      if (!solved.ok) throw new Error(solved.error.message);
      return (solved.modes[0].loadFactor * 100) / critical;
    });
    // Approaches from above. The clamp also stops the root from warping, which
    // the formula leaves out; the gap falls to 1.7% at length 800.
    expect(fine).toBeGreaterThan(1);
    expect(fine).toBeLessThan(1.05);
    expect(fine).toBeLessThan(coarse);
  });

  test("refuses an unsupported part", () => {
    const model = column([-1000, 0, 0]);
    const solved = solveLinearBuckling(
      { ...model, boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "leftNodes", components: ["x"] }] },
      { boundaryConditions: ["clamp"], loads: ["end"], modeCount: 1 }
    );
    expect(solved).toMatchObject({ ok: false, error: { code: "insufficient-buckling-constraints" } });
  });
});
