import { describe, expect, test } from "vitest";
import type { OpenFEAModelJson } from "@openfea/core";
import { solveStaticNonlinear, type NonlinearRequest } from "../src";
import { assembly, barModel } from "./bar-model";
import { near, structuredModel, structuredTetMesh } from "./structured-mesh";

const E = 210_000;
type Hardening = NonNullable<OpenFEAModelJson["materials"][number]["hardening"]>;

const withHardening = (model: OpenFEAModelJson, hardening: Hardening): OpenFEAModelJson =>
  ({ ...model, materials: model.materials.map((material) => ({ ...material, hardening })), steps: [] });

function solved(model: OpenFEAModelJson, change: Partial<NonlinearRequest> = {}) {
  const result = solveStaticNonlinear(model, {
    boundaryConditions: model.boundaryConditions.map(({ name }) => name),
    loads: model.loads.map(({ name }) => name),
    ...change
  });
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result;
}

describe("a bar pulled past yield", () => {
  const area = 100;
  const hardening: Hardening = [[0, 250], [0.01, 300], [0.05, 340]];
  const pulled = (stress: number, curve = hardening): OpenFEAModelJson => {
    const model = barModel({ size: [40, 10, 10], cells: [4, 2, 2] });
    const { coordinates } = model.nodes;
    const nodesWhere = (axis: number) => Array.from({ length: coordinates.length / 3 }, (_, node) => node).filter((node) => coordinates[node * 3 + axis] === 0);
    return withHardening({
      ...model,
      nodeSets: [...model.nodeSets, { name: "y0", nodes: nodesWhere(1) }, { name: "z0", nodes: nodesWhere(2) }],
      boundaryConditions: [
        { name: "x", type: "fixed", nodeSet: "leftNodes", components: ["x"] },
        { name: "y", type: "fixed", nodeSet: "y0", components: ["y"] },
        { name: "z", type: "fixed", nodeSet: "z0", components: ["z"] }
      ],
      loads: [{ name: "pull", type: "surfaceForce", surfaceSet: "right", totalForce: [stress * area, 0, 0] }]
    }, curve);
  };

  test.each([
    [200, 0],
    [280, 0.006],
    [320, 0.03]
  ])("stretches by the hardening curve at %d MPa", (stress, plastic) => {
    const { result, diagnostics } = solved(pulled(stress), { loadSteps: 4 });
    const end = Math.max(...result.displacement.filter((_, dof) => dof % 3 === 0));
    expect(end / (40 * (stress / E + plastic))).toBeCloseTo(1, 6);
    result.vonMises.forEach((value) => expect(value).toBeCloseTo(stress, 3));
    result.plasticStrain!.forEach((value) => expect(value).toBeCloseTo(plastic, 8));
    expect(diagnostics.nonlinear.loadFraction).toBe(1);
    expect(diagnostics.nonlinear.plasticity!.yieldedElements).toBe(plastic ? 4 * 2 * 2 * 6 : 0);
    expect(diagnostics.reactionBalance!.relativeError).toBeLessThan(1e-6);
    expect(diagnostics.stressErrorEstimate).toBeUndefined();
  });

  test("keeps the movement and the strain of every load step", () => {
    const { nonlinear } = solved(pulled(320), { loadSteps: 5 }).diagnostics;
    const byHand = [[64, 0], [128, 0], [192, 0], [256, 0.0012], [320, 0.03]];
    expect(nonlinear.loadSteps.map(({ loadFraction }) => Number(loadFraction.toFixed(9)))).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
    nonlinear.loadSteps.forEach(({ maxDisplacement, maxPlasticStrain }, step) => {
      const [stress, plastic] = byHand[step]!;
      // The bar also gets thinner, which moves its corner a little sideways.
      expect(maxDisplacement / (40 * (stress! / E + plastic!))).toBeGreaterThan(0.999999);
      expect(maxDisplacement / (40 * (stress! / E + plastic!))).toBeLessThan(1.06);
      expect(maxPlasticStrain).toBeCloseTo(plastic!, 8);
    });
  });

  test("passes on the largest strain in every element, after every load step", () => {
    // A bar that gets thinner towards its end is strained most there: 280 MPa on the first section, 320 on the last.
    const length = 40;
    const mesh = structuredTetMesh({ divisions: [8, 1, 1], order: "Tet10", map: (u, v, w) => [length * u, 10 * v * (1 - u / 8), 10 * w] });
    const model = withHardening(structuredModel(mesh, {
      material: { youngModulus: E, poissonRatio: 0, yieldStrength: 250 },
      supports: [
        { nodes: mesh.nodesWhere(([u]) => near(u, 0)), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
        { nodes: mesh.nodesWhere(([, , w]) => near(w, 0)), components: ["z"] }
      ],
      loads: [{ name: "pull", type: "surfaceForce", surfaceSet: "u1", totalForce: [280 * 100, 0, 0] }]
    }), hardening);
    const { result, diagnostics } = solved(model, { loadSteps: 4 });
    const { maxPlasticStrain, yieldedElements } = diagnostics.nonlinear.plasticity!;
    const steps = result.elementPlasticStrain!;
    expect(steps.map((strains) => Math.max(...strains))).toEqual(diagnostics.nonlinear.loadSteps.map(({ maxPlasticStrain: strain }) => strain));
    const last = steps.at(-1)!;
    expect(last).toHaveLength(mesh.connectivity.length / 10);
    expect(last.filter((strain) => strain > 0)).toHaveLength(yieldedElements);
    // By hand 0.6% on the first section and 3% on the last; a point inside an element reads a little less.
    expect(maxPlasticStrain).toBeGreaterThan(0.025);
    expect(maxPlasticStrain).toBeLessThan(0.03);
    // The second way: the averaged strain is highest at a node of that element.
    const elementIndex = last.indexOf(maxPlasticStrain);
    const nodes = mesh.connectivity.slice(elementIndex * 10, elementIndex * 10 + 10);
    expect(Math.max(...nodes.map((node) => mesh.coordinates[node * 3]!))).toBeCloseTo(length, 9);
    const highest = result.plasticStrain!.indexOf(Math.max(...result.plasticStrain!));
    expect(nodes).toContain(highest);
    // The elements are counted through all blocks.
    const [block] = model.elementBlocks;
    const half = block!.connectivity.length / 2;
    const inTwo = { ...model, elementBlocks: [{ ...block!, connectivity: block!.connectivity.slice(0, half) }, { ...block!, name: "outer", connectivity: block!.connectivity.slice(half) }] };
    solved(inTwo, { loadSteps: 4 }).result.elementPlasticStrain!.at(-1)!.forEach((strain, element) => expect(strain).toBeCloseTo(last[element]!, 9));
    expect(solved(pulled(200)).result.elementPlasticStrain!.flatMap((strains) => [...strains]).every((strain) => strain === 0)).toBe(true);
  });

  test("gives way at the strength of the material", () => {
    const { result, diagnostics } = solved(pulled(500));
    const { nonlinear } = diagnostics;
    expect(nonlinear.loadFraction).toBeLessThanOrEqual(340 / 500);
    expect(nonlinear.loadFraction).toBeGreaterThan(340 / 500 - 0.01);
    expect(nonlinear.warning).toMatch(/gives way at 6[78]/);
    expect(nonlinear.relativeResidual).toBeLessThanOrEqual(1e-8);
    expect(diagnostics.converged).toBe(false);
    // The last state that held is in balance with its own share of the load.
    result.vonMises.forEach((value) => expect(value / (500 * nonlinear.loadFraction)).toBeCloseTo(1, 6));
    expect(diagnostics.reactionBalance!.relativeError).toBeLessThan(1e-6);
  });

  test("gives way at the same stress on a support that moves", () => {
    const model = pulled(500);
    const moved: OpenFEAModelJson = {
      ...model,
      boundaryConditions: model.boundaryConditions.map((support) => support.name === "x" ? { name: "x", type: "prescribedDisplacement", nodeSet: "leftNodes", component: "x", value: 1 } : support)
    };
    const { result, diagnostics } = solved(moved);
    const { loadFraction } = diagnostics.nonlinear;
    expect(loadFraction).toBeLessThan(1);
    // The support has moved by the share that the loads have reached, so it only carries the bar along.
    for (const node of model.nodeSets.find(({ name }) => name === "leftNodes")!.nodes) expect(result.displacement[node * 3]).toBeCloseTo(loadFraction, 9);
    result.vonMises.forEach((value) => expect(value / (500 * loadFraction)).toBeCloseTo(1, 6));
    expect(diagnostics.reactionBalance!.relativeError).toBeLessThan(1e-6);
  });

  test("refuses linear elements and curves that soften", () => {
    const linear = withHardening({ ...barModel({ size: [40, 10, 10], cells: [1, 1, 1], order: "Tet4" }) }, hardening);
    expect(solveStaticNonlinear(linear, { boundaryConditions: [], loads: [] })).toMatchObject({ ok: false, error: { code: "plasticity-needs-tet10" } });
    const softening = solveStaticNonlinear(pulled(100, [[0, 250], [0.01, 200]]), { boundaryConditions: ["x", "y", "z"], loads: ["pull"] });
    expect(!softening.ok && softening.error.report?.errors.map(({ code }) => code)).toEqual(["invalid-hardening"]);
  });
});

test("every load step of a part that gives way is a state in balance", () => {
  const bar = barModel({ size: [100, 10, 10], cells: [10, 2, 2] });
  const { diagnostics } = solved(withHardening({
    ...bar,
    boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "leftNodes", components: ["x", "y", "z"] }],
    loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, -900] }]
  }, [[0, 250]]));
  const { loadSteps, loadFraction } = diagnostics.nonlinear;
  expect(loadFraction).toBeLessThan(1);
  expect(loadSteps.at(-1)!.loadFraction).toBe(loadFraction);
  // More load always moves it further, and past the collapse much further. A step that takes over the state before it is none.
  loadSteps.slice(1).forEach(({ maxDisplacement, iterations }, step) => {
    expect(maxDisplacement).toBeGreaterThan(loadSteps[step]!.maxDisplacement * 1.001);
    expect(iterations).toBeGreaterThan(0);
  });
});

test("no stress exceeds the strength of a bent bar without hardening", () => {
  const strength = 276;
  const size = 24;
  const bar = barModel({ size: [180, size, size], cells: [12, 2, 2] });
  // The plastic hinge of a square section carries strength × size³ / 4.
  const collapse = (strength * size ** 3) / 4 / 180;
  const model = withHardening({
    ...bar,
    boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "leftNodes", components: ["x", "y", "z"] }],
    loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, -1.3 * collapse] }]
  }, [[0, strength]]);
  const { result, diagnostics } = solved(model);
  expect(diagnostics.nonlinear.plasticity!.maxPlasticStrain).toBeGreaterThan(0.005);
  for (const values of [result.vonMises, result.vonMisesPeak!, result.nodalVonMises]) expect(Math.max(...values)).toBeLessThanOrEqual(strength * (1 + 1e-6));
  expect(Math.max(...result.nodalVonMises)).toBeGreaterThan(0.95 * strength);
  expect(Math.max(...result.plasticStrain!)).toBeLessThanOrEqual(diagnostics.nonlinear.plasticity!.maxPlasticStrain);
});

describe("thick cylinder under internal pressure, perfectly plastic", () => {
  // Hill, plane strain; von Mises through the plane-strain yield stress. de Souza Neto, Peric and Owen, section 7.5.1.
  const [inner, outer, youngModulus, poissonRatio, yieldStress] = [0.1, 0.2, 210e9, 0.3, 0.24e9];
  const planeYield = (2 * yieldStress) / Math.sqrt(3);
  const collapse = planeYield * Math.log(outer / inner);
  const cylinder = (pressure: number) => {
    const mesh = structuredTetMesh({
      divisions: [6, 6, 1],
      order: "Tet10",
      map: (u, v, w) => {
        const radius = inner + (outer - inner) * u;
        return [radius * Math.cos((v * Math.PI) / 2), radius * Math.sin((v * Math.PI) / 2), 0.02 * w];
      }
    });
    const model = withHardening(structuredModel(mesh, {
      material: { youngModulus, poissonRatio },
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
        { nodes: mesh.nodesWhere(([, , w]) => near(w, 0) || near(w, 1)), components: ["z"] }
      ],
      loads: [{ name: "pressure", type: "pressure", surfaceSet: "u0", pressure }]
    }), [[0, yieldStress]]);
    return { mesh, model };
  };

  test("spreads the plastic zone as Hill found", () => {
    const pressure = 0.18e9;
    const { mesh, model } = cylinder(pressure);
    const { result } = solved(model);
    // Radius of the plastic zone from p / Y = ln(c / a) + (1 − c² / b²) / 2.
    let [low, high] = [inner, outer];
    while (high - low > 1e-12) {
      const middle = (low + high) / 2;
      if (planeYield * (Math.log(middle / inner) + (1 - (middle / outer) ** 2) / 2) < pressure) low = middle;
      else high = middle;
    }
    const outside = (planeYield * low ** 2 * (1 - poissonRatio ** 2)) / (youngModulus * outer);
    const nodes = mesh.nodesWhere(([u]) => near(u, 1));
    const mean = nodes.reduce((sum, node) => sum + Math.hypot(result.displacement[node * 3], result.displacement[node * 3 + 1]), 0) / nodes.length;
    expect(Math.abs(mean / outside - 1)).toBeLessThan(0.01);
  });

  test("bursts at the limit pressure", () => {
    const { diagnostics } = solved(cylinder(0.25e9).model);
    expect((diagnostics.nonlinear.loadFraction * 0.25e9) / collapse).toBeGreaterThan(0.98);
    expect((diagnostics.nonlinear.loadFraction * 0.25e9) / collapse).toBeLessThan(1.02);
  });
});

test("yielding and contact settle in one solve", () => {
  const block = barModel({ size: [20, 10, 10], cells: [2, 2, 2], poissonRatio: 0 });
  const other = barModel({ size: [20, 10, 10], cells: [2, 3, 3], poissonRatio: 0 });
  const joined = assembly([{ prefix: "base.", offset: [0, 0, 0], model: other }, { prefix: "top.", offset: [20.05, 0, 0], model: block }]);
  const { coordinates } = joined.nodes;
  const flat = (axis: number) => Array.from({ length: coordinates.length / 3 }, (_, node) => node).filter((node) => coordinates[node * 3 + axis] === 0);
  const model = withHardening({
    ...joined,
    nodeSets: [...joined.nodeSets, { name: "y0", nodes: flat(1) }, { name: "z0", nodes: flat(2) }],
    boundaryConditions: [
      { name: "x", type: "fixed", nodeSet: "base.leftNodes", components: ["x"] },
      { name: "y", type: "fixed", nodeSet: "y0", components: ["y"] },
      { name: "z", type: "fixed", nodeSet: "z0", components: ["z"] }
    ],
    meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }],
    loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce: [-28_000, 0, 0] }]
  }, [[0, 250], [0.01, 300]]);
  const { result, diagnostics } = solved(model);
  const right = model.nodeSets.find(({ name }) => name === "top.rightNodes")!.nodes;
  const moved = right.reduce((sum, node) => sum + result.displacement[node * 3], 0) / right.length;
  expect(moved / -(0.05 + 40 * (280 / E + 0.006))).toBeCloseTo(1, 3);
  expect(Math.abs(diagnostics.nonlinear.contact!.pairs[0].force[0]) / 28_000).toBeCloseTo(1, 4);
  expect(diagnostics.nonlinear.warning).toBeUndefined();
});
