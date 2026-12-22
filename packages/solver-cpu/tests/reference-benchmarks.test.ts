import { describe, expect, test } from "vitest";
import type { OpenFEAModelJson } from "@openfea/core";
import { solveStaticLinearTet, type CpuSolverOptions } from "../src";
import { gradedStations, near, relativeError, structuredModel, structuredTetMesh, type Point, type SolidMapping, type StructuredTetMesh } from "./structured-mesh";

const STEEL = { youngModulus: 210e9, poissonRatio: 0.3 };
const OPTIONS: CpuSolverOptions = { method: "sparse", tolerance: 1e-10, maxIterations: 50_000, maxDofs: 100_000 };

function solve(model: OpenFEAModelJson, options = OPTIONS) {
  const solved = solveStaticLinearTet(model, options);
  if (!solved.ok) throw new Error(solved.error.message);
  return solved;
}

const stressAt = (nodalStress: Float64Array, node: number) => nodalStress.subarray(node * 6, node * 6 + 6);

/** The one node at the given parametric coordinates. */
function nodeAt(mesh: StructuredTetMesh, u: number, v: number, w: number): number {
  const nodes = mesh.nodesWhere((at) => near(at[0], u) && near(at[1], v) && near(at[2], w));
  if (nodes.length !== 1) throw new Error(`Expected one node at (${u}, ${v}, ${w}), found ${nodes.length}.`);
  return nodes[0]!;
}

describe("constant-stress patch test on distorted Tet10 meshes", () => {
  const stress = [120e6, -40e6, 75e6, 30e6, -22e6, 15e6];
  const rows = [
    [stress[0]!, stress[3]!, stress[5]!],
    [stress[3]!, stress[1]!, stress[4]!],
    [stress[5]!, stress[4]!, stress[2]!]
  ];
  /** A 2 × 1 × 1.5 m block whose interior points move by up to 10% of its size. */
  const distorted: SolidMapping = (u, v, w) => {
    const bubble = 0.1 * 64 * u * (1 - u) * v * (1 - v) * w * (1 - w);
    return [
      2 * (u + bubble * Math.sin(7 * v + 3 * w)),
      v + bubble * Math.cos(5 * u + 4 * w),
      1.5 * (w + bubble * Math.sin(6 * u - 5 * v))
    ];
  };

  function solvePatch(straightEdges: boolean) {
    // 3 × 3 × 3 cells, 162 Tet10, 1,023 free DOFs.
    const mesh = structuredTetMesh({ divisions: [3, 3, 3], order: "Tet10", map: distorted, straightEdges });
    const faces = [["u0", 0, -1], ["u1", 0, 1], ["v0", 1, -1], ["v1", 1, 1], ["w0", 2, -1], ["w1", 2, 1]] as const;
    const model = structuredModel(mesh, {
      material: STEEL,
      // Six restraints that stop rigid motion and nothing else.
      supports: [
        { nodes: [nodeAt(mesh, 0, 0, 0)], components: ["x", "y", "z"] },
        { nodes: [nodeAt(mesh, 1, 0, 0)], components: ["y", "z"] },
        { nodes: [nodeAt(mesh, 0, 1, 0)], components: ["z"] }
      ],
      loads: faces.map(([surfaceSet, axis, side]) => ({
        name: surfaceSet,
        type: "surfaceTraction",
        surfaceSet,
        traction: rows.map((row) => row[axis]! * side) as Point
      }))
    });
    const solved = solve(model, { ...OPTIONS, tolerance: 1e-13 });
    const error = (values: Float64Array) => values.reduce((worst, value, index) => Math.max(worst, Math.abs(value - stress[index % 6]!)), 0) / 120e6;
    return { solved, elementError: error(solved.result.stress), nodalError: error(solved.result.nodalStress) };
  }

  test("reproduces the stress to rounding with straight edges", () => {
    const { solved, elementError, nodalError } = solvePatch(true);
    // Measured 8e-14 and 3e-13 of the largest component.
    expect(elementError).toBeLessThan(1e-10);
    expect(nodalError).toBeLessThan(1e-10);
    expect(solved.diagnostics.stressErrorEstimate!.relativeErrorPercent).toBeLessThan(1e-8);
    // The tractions balance, so the supports carry nothing: measured 2e-6 N against tractions of up to 1.8e8 N a face.
    expect(solved.result.reactionForce.every((value) => Math.abs(value) < 1e-2)).toBe(true);
  });

  test("stays within half a percent with strongly curved interior edges", () => {
    // The four-point rule does not integrate the cubic terms that curved edges
    // add, so this patch is approximate: measured 0.30% and 0.35%.
    const { elementError, nodalError } = solvePatch(false);
    expect(elementError).toBeLessThan(0.005);
    expect(nodalError).toBeLessThan(0.005);
  });
});

describe("cantilever under self-weight", () => {
  // Without lateral contraction a clamped end does not disturb beam theory.
  const [length, side, density, gravity, youngModulus] = [1, 0.1, 7850, 9.81, 210e9];
  const weightPerLength = density * gravity * side ** 2;
  const inertia = side ** 4 / 12;
  const tipDeflection = weightPerLength * length ** 4 / (8 * youngModulus * inertia)
    + weightPerLength * length ** 2 / (2 * (5 / 6) * (youngModulus / 2) * side ** 2);
  const midspanStress = weightPerLength * (length / 2) ** 2 / 2 * (side / 2) / inertia;

  function solveCantilever(order: "Tet4" | "Tet10", along: number, across: number) {
    const mesh = structuredTetMesh({ divisions: [along, across, across], order, map: (u, v, w) => [length * u, side * v, side * w] });
    const solved = solve(structuredModel(mesh, {
      material: { youngModulus, poissonRatio: 0, density },
      supports: [{ nodes: mesh.nodesWhere(([u]) => near(u, 0)), components: ["x", "y", "z"] }],
      loads: [{ name: "self-weight", type: "bodyGravity", acceleration: [0, 0, -gravity] }]
    }));
    const tip = mesh.nodesWhere(([u]) => near(u, 1));
    const deflection = tip.reduce((sum, node) => sum - solved.result.displacement[node * 3 + 2]!, 0) / tip.length;
    const top = nodeAt(mesh, 0.5, 0.5, 1);
    expect(relativeError(solved.diagnostics.reactionBalance!.reaction[2], weightPerLength * length)).toBeCloseTo(0, 8);
    return {
      deflectionError: relativeError(deflection, tipDeflection),
      stressError: relativeError(stressAt(solved.result.nodalStress, top)[0]!, midspanStress),
      estimate: solved.diagnostics.stressErrorEstimate!.relativeErrorPercent
    };
  }

  test("Tet10 matches Timoshenko beam theory", () => {
    // 10 × 2 × 2 cells (1,575 DOFs): deflection -0.09%, stress +3.7%, estimate 3.0%.
    const coarse = solveCantilever("Tet10", 10, 2);
    expect(Math.abs(coarse.deflectionError)).toBeLessThan(0.002);
    expect(Math.abs(coarse.stressError)).toBeLessThan(0.05);
    // 20 × 4 × 4 cells (9,963 DOFs): deflection -0.01%, stress +0.7%, estimate 0.8%.
    const fine = solveCantilever("Tet10", 20, 4);
    expect(Math.abs(fine.deflectionError)).toBeLessThan(0.0005);
    expect(Math.abs(fine.stressError)).toBeLessThan(0.01);
    expect(fine.estimate).toBeLessThan(coarse.estimate / 2);
  });

  test("Tet4 converges from the stiff side, and its error estimate says it is coarse", () => {
    // Constant-strain elements lock in bending: -65%, -33% and -11% for
    // 10 × 2 × 2, 20 × 4 × 4 and 40 × 8 × 8 cells, estimate 61%, 49% and 31%.
    const errors = [[10, 2], [20, 4], [40, 8]].map(([along, across]) => solveCantilever("Tet4", along!, across!));
    expect(errors.every(({ deflectionError }) => deflectionError < 0)).toBe(true);
    expect(errors[1]!.deflectionError / errors[0]!.deflectionError).toBeLessThan(0.55);
    expect(errors[2]!.deflectionError / errors[1]!.deflectionError).toBeLessThan(0.4);
    expect(Math.abs(errors[2]!.deflectionError)).toBeLessThan(0.12);
    expect(errors[2]!.estimate).toBeGreaterThan(25);
    expect(errors[2]!.estimate).toBeLessThan(errors[1]!.estimate);
  });
});

describe("thick cylinder under internal pressure (Lamé, plane strain)", () => {
  const [inner, outer, height, pressure] = [1, 2, 0.5, 10e6];
  const { youngModulus, poissonRatio } = STEEL;
  const ratio = inner ** 2 / (outer ** 2 - inner ** 2);
  const hoop = pressure * ratio * (1 + outer ** 2 / inner ** 2);
  const radialDisplacement = (1 + poissonRatio) / youngModulus * pressure * ratio * ((1 - 2 * poissonRatio) * inner + outer ** 2 / inner);
  /** Work of the pressure on the quarter bore: twice the exact strain energy. */
  const exactEnergy = pressure * radialDisplacement * inner * Math.PI / 2 * height;

  function solveCylinder(order: "Tet4" | "Tet10", divisions: Point) {
    const mesh = structuredTetMesh({
      divisions,
      order,
      grading: [gradedStations(divisions[0], 2), undefined, undefined],
      map: (u, v, w) => {
        const radius = inner + (outer - inner) * u;
        return [radius * Math.cos(v * Math.PI / 2), radius * Math.sin(v * Math.PI / 2), height * w];
      }
    });
    const solved = solve(structuredModel(mesh, {
      material: STEEL,
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
        { nodes: mesh.nodesWhere(([, , w]) => near(w, 0) || near(w, 1)), components: ["z"] }
      ],
      loads: [{ name: "bore", type: "pressure", surfaceSet: "u0", pressure }]
    }));
    const worst = { hoop: 0, radial: 0, displacement: 0 };
    for (const node of mesh.nodesWhere(([u]) => near(u, 0))) {
      const angle = mesh.parameters[node]![1] * Math.PI / 2;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const [xx, yy, , xy] = stressAt(solved.result.nodalStress, node) as unknown as number[];
      const nodeHoop = xx! * s * s + yy! * c * c - 2 * xy! * s * c;
      const nodeRadial = xx! * c * c + yy! * s * s + 2 * xy! * s * c;
      const moved = solved.result.displacement[node * 3]! * c + solved.result.displacement[node * 3 + 1]! * s;
      worst.hoop = Math.max(worst.hoop, Math.abs(relativeError(nodeHoop, hoop)));
      worst.radial = Math.max(worst.radial, Math.abs(relativeError(nodeRadial, -pressure)));
      worst.displacement = Math.max(worst.displacement, Math.abs(relativeError(moved, radialDisplacement)));
    }
    const estimate = solved.diagnostics.stressErrorEstimate!;
    const trueErrorPercent = 100 * Math.sqrt(1 - estimate.solutionEnergyNorm ** 2 / exactEnergy);
    return { ...worst, estimate: estimate.relativeErrorPercent, trueErrorPercent };
  }

  test("a positive pressure without a direction expands the bore by the exact amount", () => {
    // 8 × 12 × 2 cells, 1,152 curved Tet10, 6,375 DOFs. Worst bore node: hoop
    // stress 0.34%, radial stress 0.88%, displacement 0.016%.
    const fine = solveCylinder("Tet10", [8, 12, 2]);
    expect(fine.displacement).toBeLessThan(0.0005);
    expect(fine.hoop).toBeLessThan(0.005);
    expect(fine.radial).toBeLessThan(0.015);
    // 4 × 6 × 1 cells: 1.3% and 0.10%, so both fall by more than a factor of three.
    const coarse = solveCylinder("Tet10", [4, 6, 1]);
    expect(fine.hoop).toBeLessThan(coarse.hoop / 3);
    expect(fine.displacement).toBeLessThan(coarse.displacement / 3);
  });

  test.each([
    // Measured estimate and true error: 0.18% and 0.15%; 0.70% and 0.55%.
    ["Tet10", [8, 12, 2]],
    ["Tet10", [4, 6, 1]],
    // 9.7% and 10.9%; 17.9% and 20.9%.
    ["Tet4", [8, 12, 2]],
    ["Tet4", [4, 6, 1]]
  ] as Array<["Tet4" | "Tet10", Point]>)("the stress error estimate tracks the true energy error for %s %j", (order, divisions) => {
    const { estimate, trueErrorPercent } = solveCylinder(order, divisions);
    expect(estimate / trueErrorPercent).toBeGreaterThan(0.8);
    expect(estimate / trueErrorPercent).toBeLessThan(1.35);
  });
});

/** Quarter of the NAFEMS elliptic plate: inner ellipse 2 × 1 m, outer ellipse 3.25 × 2.75 m. */
const ellipticPlate = (thickness: number): SolidMapping => (u, v, w) => {
  const angle = v * Math.PI / 2;
  return [(2 + 1.25 * u) * Math.cos(angle), (1 + 1.75 * u) * Math.sin(angle), thickness * w];
};

describe("NAFEMS elliptic plate benchmarks, solved as solids", () => {
  test("LE1: membrane stress at D is 92.7 MPa", () => {
    const solvePlate = (divisions: Point) => {
      const mesh = structuredTetMesh({
        divisions,
        order: "Tet10",
        map: ellipticPlate(0.1),
        grading: [gradedStations(divisions[0], 6), gradedStations(divisions[1], 4), undefined]
      });
      const solved = solve(structuredModel(mesh, {
        material: STEEL,
        supports: [
          { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
          { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
          // Holding the mid-plane leaves the thickness free, as in plane stress.
          { nodes: mesh.nodesWhere(([, , w]) => near(w, 0.5)), components: ["z"] }
        ],
        // 10 MPa pulling outward.
        loads: [{ name: "edge", type: "pressure", surfaceSet: "u1", pressure: -10e6 }]
      }));
      return relativeError(stressAt(solved.result.nodalStress, nodeAt(mesh, 0, 0, 0.5))[1]!, 92.7e6);
    };
    // 8 × 14 × 1 cells, 4,437 DOFs: 92.20 MPa, -0.54%.
    const coarse = solvePlate([8, 14, 1]);
    // 12 × 20 × 1 cells, 1,440 Tet10, 9,225 DOFs: 92.56 MPa, -0.16%.
    const fine = solvePlate([12, 20, 1]);
    expect(Math.abs(coarse)).toBeLessThan(0.01);
    expect(Math.abs(fine)).toBeLessThan(0.004);
  });

  test("LE10: bending stress at D on the loaded face is -5.38 MPa", () => {
    // 8 × 12 × 4 cells, 2,304 Tet10, 11,475 DOFs: -5.394 MPa, 0.26%.
    // 4 × 6 × 2 cells give 3.8% and 9 × 14 × 6 cells (21,489 DOFs) 0.06%.
    const mesh = structuredTetMesh({
      divisions: [8, 12, 4],
      order: "Tet10",
      map: ellipticPlate(0.6),
      grading: [gradedStations(8, 6), gradedStations(12, 4), [0, 0.25, 0.5, 0.5 + 0.5 / 1.3, 1]]
    });
    const solved = solve(structuredModel(mesh, {
      material: STEEL,
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
        { nodes: mesh.nodesWhere(([u]) => near(u, 1)), components: ["x", "y"] },
        { nodes: mesh.nodesWhere(([u, , w]) => near(u, 1) && near(w, 0.5)), components: ["z"] }
      ],
      loads: [{ name: "top", type: "pressure", surfaceSet: "w1", pressure: 1e6 }]
    }));
    expect(Math.abs(relativeError(stressAt(solved.result.nodalStress, nodeAt(mesh, 0, 0, 1))[1]!, -5.38e6))).toBeLessThan(0.01);
  });
});
