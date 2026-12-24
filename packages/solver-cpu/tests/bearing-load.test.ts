import { describe, expect, test } from "vitest";
import { solveHarmonicResponse, solveStaticLinearTet } from "../src";
import { gradedStations, near, relativeError, structuredModel, structuredTetMesh } from "./structured-mesh";

const [bore, rim, thickness, force] = [0.01, 0.03, 0.005, 10_000];

/**
 * A ring held at its rim, in plane strain, with a pin pressing its bore towards
 * +x with 10 kN. These values are for the whole ring. They come from the exact
 * solution of each Fourier harmonic of the cosine pressure, and a separate
 * finite element solution of high order agrees with them to 4e-8 for
 * displacements and energy and 7e-7 for stresses. See docs/validation/README.md.
 */
const EXACT = {
  displacementX: { 0: 5.72104561803e-6, 90: 1.20324624368e-6, 180: 1.21723310291e-7 },
  sidewaysAt90: 3.80346471599e-7,
  hoopStress: { 0: 25.3910050658e6, 45: 27.2850438016e6, 90: 49.9420147637e6, 135: 9.79738939281e6, 180: 0.659727026763e6 },
  peakPressure: 127.323954473516e6,
  strainEnergy: 28.244892022e-3
};

/** The half y > 0 with half the load; its symmetry plane takes the sideways part of the pressure. */
function solveHalfRing(order: "Tet4" | "Tet10", [radial, around, axial]: [number, number, number]) {
  const mesh = structuredTetMesh({
    divisions: [radial, around, axial],
    order,
    grading: [gradedStations(radial, 4), undefined, undefined],
    map: (u, v, w) => {
      const [radius, angle] = [bore + (rim - bore) * u, Math.PI * v];
      return [radius * Math.cos(angle), radius * Math.sin(angle), thickness * w];
    }
  });
  const solved = solveStaticLinearTet(structuredModel(mesh, {
    material: { youngModulus: 210e9, poissonRatio: 0.3 },
    supports: [
      { nodes: mesh.nodesWhere(([u]) => near(u, 1)), components: ["x", "y", "z"] },
      { nodes: mesh.nodesWhere(([, v]) => near(v, 0) || near(v, 1)), components: ["y"] },
      { nodes: mesh.nodesWhere(() => true), components: ["z"] }
    ],
    loads: [{ name: "pin", type: "bearingLoad", surfaceSet: "u0", totalForce: [force / 2, 0, 0] }]
  }), { method: "sparse", tolerance: 1e-10, maxIterations: 50_000, maxDofs: 100_000 });
  if (!solved.ok) throw new Error(solved.error.message);

  const { displacement, nodalStress } = solved.result;
  const mean = (degrees: number, value: (node: number) => number) => {
    const nodes = mesh.nodesWhere(([u, v]) => near(u, 0) && near(v, degrees / 180));
    return nodes.reduce((sum, node) => sum + value(node), 0) / nodes.length;
  };
  const hoop = (degrees: number) => {
    const [c, s] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return mean(degrees, (node) => s * s * nodalStress[node * 6]! + c * c * nodalStress[node * 6 + 1]! - 2 * s * c * nodalStress[node * 6 + 3]!);
  };
  const errors = <K extends Record<number, number>>(exact: K, value: (degrees: number) => number) =>
    Object.fromEntries(Object.entries(exact).map(([degrees, reference]) => [degrees, Math.abs(relativeError(value(Number(degrees)), reference))])) as { [D in keyof K]: number };
  return {
    solved,
    displacementX: errors(EXACT.displacementX, (degrees) => mean(degrees, (node) => displacement[node * 3]!)),
    sidewaysAt90: Math.abs(relativeError(mean(90, (node) => displacement[node * 3 + 1]!), EXACT.sidewaysAt90)),
    hoopStress: errors(EXACT.hoopStress, hoop),
    hoopAt180: hoop(180),
    energy: solved.diagnostics.stressErrorEstimate!.solutionEnergyNorm ** 2 / EXACT.strainEnergy - 1
  };
}

describe("pin-loaded ring (exact plane-strain series)", () => {
  test("Tet10 matches the exact displacements, bore stress and strain energy", () => {
    // 5,733 DOFs. Measured: displacement at most 0.094%, hoop stress 0.60%,
    // 0.55%, 7.8% and 0.84% at 0°, 45°, 90° and 135°. At 90° the exact hoop
    // stress has a kink, where the pressure starts, which nodal averages round off.
    const fine = solveHalfRing("Tet10", [6, 24, 1]);
    for (const error of Object.values(fine.displacementX)) expect(error).toBeLessThan(0.0015);
    expect(fine.sidewaysAt90).toBeLessThan(0.001);
    for (const degrees of [0, 45, 135] as const) expect(fine.hoopStress[degrees]).toBeLessThan(0.012);
    expect(fine.hoopStress[90]).toBeLessThan(0.1);
    expect(Math.abs(fine.hoopAt180 - EXACT.hoopStress[180])).toBeLessThan(0.01e6);
    expect(Math.abs(fine.energy)).toBeLessThan(0.001);

    // 1,575 DOFs: displacement errors fall by seven or more and hoop stress errors
    // by three or more, except at the kink, where they halve.
    const coarse = solveHalfRing("Tet10", [3, 12, 1]);
    for (const degrees of [0, 90, 180] as const) expect(fine.displacementX[degrees]).toBeLessThan(coarse.displacementX[degrees] / 5);
    for (const degrees of [0, 45, 135] as const) expect(fine.hoopStress[degrees]).toBeLessThan(coarse.hoopStress[degrees] / 2.5);
    expect(fine.hoopStress[90]).toBeLessThan(coarse.hoopStress[90] / 1.8);
  });

  test("Tet4 converges to it from the stiff side", () => {
    // Measured strain energy -4.3% and -1.2%.
    const [coarse, fine] = [solveHalfRing("Tet4", [5, 20, 1]), solveHalfRing("Tet4", [10, 40, 2])];
    expect(coarse!.energy).toBeLessThan(fine!.energy);
    expect(fine!.energy).toBeLessThan(0);
    expect(fine!.energy).toBeGreaterThan(-0.03);
    expect(fine!.displacementX[0]).toBeLessThan(0.03);
  });

  test("the rim takes the load and the symmetry plane the sideways push, and the solver reports both", () => {
    const { solved } = solveHalfRing("Tet10", [3, 12, 1]);
    const { reactionBalance, loadAssembly } = solved.diagnostics;
    const bearing = loadAssembly!.perLoad[0]!.bearing!;

    expect(reactionBalance!.reaction[0]).toBeCloseTo(-force / 2, 6);
    expect(reactionBalance!.reaction[1]).toBeCloseTo(-bearing.sidewaysForce![1], 6);
    // ∫ cosθ sinθ / ∫ cos²θ over the loaded quarter turn.
    expect(bearing.sidewaysForce![1] / (force / 2)).toBeCloseTo(2 / Math.PI, 5);
    expect(relativeError(bearing.peakPressure, EXACT.peakPressure)).toBeCloseTo(0, 4);
  });

  test("refuses to let the pin swing, which would pull on the hole", () => {
    const mesh = structuredTetMesh({ divisions: [2, 8, 1], order: "Tet4", map: (u, v, w) => [(bore + (rim - bore) * u) * Math.cos(Math.PI * v), (bore + (rim - bore) * u) * Math.sin(Math.PI * v), thickness * w] });
    const model = structuredModel(mesh, {
      material: { youngModulus: 210e9, poissonRatio: 0.3, density: 7_850 },
      supports: [{ nodes: mesh.nodesWhere(([u]) => near(u, 1)), components: ["x", "y", "z"] }],
      loads: [{ name: "pin", type: "bearingLoad", surfaceSet: "u0", totalForce: [0, force, 0] }, { name: "end", type: "surfaceForce", surfaceSet: "u0", totalForce: [0, force, 0] }]
    });
    const swinging = (load: string) => solveHarmonicResponse(model, { boundaryConditions: model.steps[0]!.boundaryConditions, loads: [load], minimumHz: 0, maximumHz: 100, dampingRatio: 0.02, pointCount: 3 });

    expect(swinging("pin")).toMatchObject({ ok: false, error: { code: "unsupported-model", message: expect.stringContaining("pin is a bearing load, which can only push") } });
    expect(swinging("end")).toMatchObject({ ok: true });
  });
});
