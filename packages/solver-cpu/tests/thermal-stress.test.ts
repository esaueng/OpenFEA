import { describe, expect, test } from "vitest";
import type { LoadJson, OpenFEAModelJson } from "@openfea/core";
import {
  combineStaticLinearTetResults,
  prepareStaticLinearTetSystem,
  solveLinearBuckling,
  solvePreparedStaticLoadCase,
  solveStaticNonlinear,
  solveStaticLinearTet,
  solveSteadyStateThermal
} from "../src";
import { assembly, barModel, type BarOptions } from "./bar-model";
import { gradedStations, near, structuredModel, structuredTetMesh } from "./structured-mesh";

const E = 210_000;
const EXPANSION = 1.2e-5;

const heat = (temperature: number | number[], referenceTemperature = 20): LoadJson => ({ name: "heat", type: "temperature", temperature, referenceTemperature });

function heated(model: OpenFEAModelJson, load: LoadJson = heat(120)): OpenFEAModelJson {
  return {
    ...model,
    materials: model.materials.map((material) => ({ ...material, thermalExpansion: EXPANSION })),
    loads: [load],
    steps: [{ name: "static", type: "staticLinear", boundaryConditions: model.boundaryConditions.map(({ name }) => name), loads: [load.name] }]
  };
}

function solve(model: OpenFEAModelJson) {
  const solved = solveStaticLinearTet(model, { method: "sparse" });
  if (!solved.ok) throw new Error(`${solved.error.code}: ${solved.error.message}`);
  return solved;
}

/** A bar whose sides are free and whose ends can be held along x alone. */
function slidingBar(ends: Array<"leftNodes" | "rightNodes">, change: Partial<BarOptions> = {}): OpenFEAModelJson {
  const model = barModel({ size: [40, 10, 10], cells: [4, 2, 2], ...change });
  const at = (x: number, y: number, z: number) => {
    const { coordinates } = model.nodes;
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      if (Math.hypot(coordinates[node * 3] - x, coordinates[node * 3 + 1] - y, coordinates[node * 3 + 2] - z) < 1e-9) return node;
    }
    throw new Error("No node there.");
  };
  return {
    ...model,
    nodeSets: [...model.nodeSets, { name: "corner", nodes: [at(0, 0, 0)] }, { name: "edge", nodes: [at(0, 10, 0)] }],
    boundaryConditions: [
      ...ends.map((nodeSet) => ({ name: nodeSet, type: "fixed" as const, nodeSet, components: ["x" as const] })),
      { name: "corner", type: "fixed", nodeSet: "corner", components: ["y", "z"] },
      { name: "edge", type: "fixed", nodeSet: "edge", components: ["z"] }
    ]
  };
}

describe.each(["Tet4", "Tet10"] as const)("thermal strain in %s elements", (order) => {
  test("expands a free part without stress", () => {
    const model = heated(slidingBar(["leftNodes"], { order }));
    const { result, diagnostics } = solve(model);
    const { coordinates } = model.nodes;
    result.displacement.forEach((value, dof) => expect(value).toBeCloseTo(EXPANSION * 100 * coordinates[dof], 10));
    // Von Mises stress alone would not notice a uniform pressure.
    expect(Math.max(...result.stress.map(Math.abs), ...result.nodalStress.map(Math.abs))).toBeLessThan(1e-6);
    expect(diagnostics.stressErrorEstimate!.relativeErrorPercent).toBeLessThan(1e-9);
  });

  test("compresses a bar between rigid walls by E α ΔT", () => {
    const { result } = solve(heated(slidingBar(["leftNodes", "rightNodes"], { order })));
    for (let element = 0; element < result.vonMises.length; element += 1) {
      expect(result.stress[element * 6]).toBeCloseTo(-E * EXPANSION * 100, 6);
      expect(Math.abs(result.stress[element * 6 + 1])).toBeLessThan(1e-6);
    }
  });
});

test("a linear temperature field leaves a free part without stress", () => {
  const mesh = structuredTetMesh({ divisions: [3, 2, 2], order: "Tet10", map: (u, v, w) => [0.04 * u, 0.01 * v, 0.01 * w] });
  const corner = (u: number, v: number, w: number) => mesh.nodesWhere((at) => near(at[0], u) && near(at[1], v) && near(at[2], w));
  const model = structuredModel(mesh, {
    material: { youngModulus: 210e9, poissonRatio: 0.3 },
    // Six restraints that stop rigid motion and nothing else.
    supports: [
      { nodes: corner(0, 0, 0), components: ["x", "y", "z"] },
      { nodes: corner(1, 0, 0), components: ["y", "z"] },
      { nodes: corner(0, 1, 0), components: ["z"] }
    ],
    loads: []
  });
  const field = mesh.parameters.map(([u, v, w]) => 20 + 300 * w - 80 * u + 40 * v);
  const resisted = 210e9 * EXPANSION * 300;
  expect(Math.max(...solve(heated(model, heat(field))).result.nodalStress.map(Math.abs))).toBeLessThan(1e-7 * resisted);
});

describe("heated thick cylinder", () => {
  // Steady conduction feeds the stress solve on the same mesh. Timoshenko and Goodier, plane strain.
  const [inner, outer, height] = [1, 2, 0.4];
  const [youngModulus, poissonRatio, hot] = [200e9, 0.3, 100];
  /** Largest relative error of the hoop stress over the bore and the outside. */
  function hoopError(level: number): number {
    const mesh = structuredTetMesh({
      divisions: [4 * level, 4 * level, level],
      order: "Tet10",
      grading: [gradedStations(4 * level, 2), undefined, undefined],
      map: (u, v, w) => {
        const radius = inner + (outer - inner) * u;
        return [radius * Math.cos((v * Math.PI) / 2), radius * Math.sin((v * Math.PI) / 2), height * w];
      }
    });
    const base = structuredModel(mesh, {
      material: { youngModulus, poissonRatio },
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
        { nodes: mesh.nodesWhere(([, , w]) => near(w, 0) || near(w, 1)), components: ["z"] }
      ],
      loads: []
    });
    const conduction = solveSteadyStateThermal({
      ...base,
      materials: [{ ...base.materials[0], thermalConductivity: 50 }],
      boundaryConditions: [
        { name: "bore", type: "prescribedTemperature", surfaceSet: "u0", value: hot },
        { name: "outside", type: "prescribedTemperature", surfaceSet: "u1", value: 0 }
      ],
      steps: [{ name: "heat", type: "steadyStateThermal", boundaryConditions: ["bore", "outside"], loads: [] }]
    });
    if (!conduction.ok) throw new Error(conduction.error.message);
    expect(conduction.diagnostics.energyBalanceRelativeError).toBeLessThan(1e-9);
    const { result } = solve(heated(base, heat(Array.from(conduction.result.temperature), 0)));

    const log = Math.log(outer / inner);
    const scale = (youngModulus * EXPANSION * hot) / (2 * (1 - poissonRatio) * log);
    const hoop = (radius: number) => scale * (1 - Math.log(outer / radius) - (inner ** 2 / (outer ** 2 - inner ** 2)) * (1 + outer ** 2 / radius ** 2) * log);
    let worst = 0;
    for (const [u, radius] of [[0, inner], [1, outer]]) {
      for (const node of mesh.nodesWhere(([at]) => near(at, u))) {
        const angle = (mesh.parameters[node][1] * Math.PI) / 2;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        const [xx, yy, , xy] = result.nodalStress.subarray(node * 6, node * 6 + 6);
        worst = Math.max(worst, Math.abs((xx * s * s + yy * c * c - 2 * xy * s * c) / hoop(radius) - 1));
      }
    }
    return worst;
  }

  test("converges to the closed-form hoop stress at the bore and the outside", () => {
    const [coarse, fine] = [hoopError(1), hoopError(3)];
    expect(fine).toBeLessThan(0.006);
    // Second order: three times finer should be nine times better.
    expect(coarse / fine).toBeGreaterThan(7);
  });
});

test("load cases with and without heat combine to the direct solution", () => {
  const model = heated(slidingBar(["leftNodes", "rightNodes"]));
  const push: LoadJson = { name: "push", type: "bodyGravity", acceleration: [2e9, 1e9, 0] };
  const prepared = prepareStaticLinearTetSystem({ ...model, loads: [heat(120), push, { ...heat(220), name: "twice" }] }, model.boundaryConditions.map(({ name }) => name));
  if (!prepared.ok) throw new Error(prepared.error.message);
  const cases = [["heat"], ["push"], ["twice", "push"]].map((names) => {
    const solved = solvePreparedStaticLoadCase(prepared.system, names);
    if (!solved.ok) throw new Error(solved.error.message);
    return solved.result;
  });
  const combined = combineStaticLinearTetResults(prepared.system, [{ factor: 2, result: cases[0] }, { factor: 1, result: cases[1] }]);
  if (!combined.ok) throw new Error(combined.error.message);
  const largest = Math.max(...cases[2].stress.map(Math.abs));
  combined.result.nodalStress.forEach((value, index) => expect(Math.abs(value - cases[2].nodalStress[index])).toBeLessThan(1e-8 * largest));
});

test("a clamped column buckles at the temperature Euler gives", () => {
  const [length, width, thickness] = [200, 10, 6];
  const model = heated(barModel({ size: [length, width, thickness], cells: [20, 2, 2], poissonRatio: 0 }));
  const clamp = ["leftNodes", "rightNodes"].map((nodeSet) => ({ name: nodeSet, type: "fixed" as const, nodeSet, components: ["x" as const, "y" as const, "z" as const] }));
  const solved = solveLinearBuckling({ ...model, boundaryConditions: clamp, steps: [] }, { boundaryConditions: clamp.map(({ name }) => name), loads: ["heat"], modeCount: 1 });
  if (!solved.ok) throw new Error(solved.error.message);
  const critical = (4 * Math.PI ** 2 * thickness ** 2) / (12 * length ** 2 * EXPANSION);
  // Shear makes the real column slightly weaker.
  expect(solved.modes[0].loadFactor * 100 / critical).toBeGreaterThan(0.98);
  expect(solved.modes[0].loadFactor * 100 / critical).toBeLessThan(1.001);
});

test("a heated part closes a gap and then presses", () => {
  const block = barModel({ size: [20, 10, 10], cells: [2, 2, 2], poissonRatio: 0 });
  const gap = 0.01;
  const model = heated(assembly([{ prefix: "a.", offset: [0, 0, 0], model: block }, { prefix: "b.", offset: [20 + gap, 0, 0], model: block }]));
  const walls = ["a.leftNodes", "b.rightNodes"].map((nodeSet) => ({ name: nodeSet, type: "fixed" as const, nodeSet, components: ["x" as const, "y" as const, "z" as const] }));
  const solved = solveStaticNonlinear({
    ...model,
    boundaryConditions: walls,
    meshConnections: [{ type: "contact", source: "b.left", target: "a.right", separation: true }],
    steps: []
  }, { boundaryConditions: walls.map(({ name }) => name), loads: ["heat"] });
  if (!solved.ok) throw new Error(solved.error.message);
  const expected = -E * (EXPANSION * 100 - gap / 40);
  const middle = solved.result.stress.filter((_, index) => index % 6 === 0);
  // The clamped ends also resist sideways expansion, which ν = 0 keeps out of the axial stress.
  expect(middle.reduce((sum, value) => sum + value, 0) / middle.length / expected).toBeCloseTo(1, 3);
});

describe("temperature load validation", () => {
  test("needs a thermal expansion and one temperature per node", () => {
    const model = heated(slidingBar(["leftNodes"]));
    const without = { ...model, materials: model.materials.map(({ thermalExpansion: _, ...material }) => material) };
    const code = (input: OpenFEAModelJson) => {
      const solved = solveStaticLinearTet(input);
      return solved.ok ? undefined : solved.error.report?.errors.map((issue) => issue.code);
    };
    expect(code(without)).toEqual(["missing-thermal-expansion"]);
    expect(code({ ...model, loads: [heat([1, 2, 3])] })).toEqual(["invalid-temperature"]);
  });
});
