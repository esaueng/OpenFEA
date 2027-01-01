import type { MeshConnectionJson, OpenFEAModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveStaticLinearTet, solveStaticLinearTetLoadCases, solveStaticNonlinear } from "../src";
import { assembly, barModel, type BarOptions } from "./bar-model";
import { overhang, tilted, type Tilted } from "./contact-blocks";

const E = 210_000;
const AREA = 100;

/** Block "base." clamped at x = 0 and block "top." pushed against it from the right. */
function stack(change: { gap?: number; order?: BarOptions["order"]; poissonRatio?: number; topLength?: number; contact?: Partial<MeshConnectionJson> } = {}): OpenFEAModelJson {
  const part = { order: change.order, poissonRatio: change.poissonRatio ?? 0 };
  const model = assembly([
    { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 10, 10], cells: [2, 3, 3], ...part }) },
    { prefix: "top.", offset: [20 + (change.gap ?? 0), 0, 0], model: barModel({ size: [change.topLength ?? 20, 10, 10], cells: [2, 2, 2], ...part }) }
  ]);
  return {
    ...model,
    boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
    meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, ...change.contact }]
  };
}

function push(model: OpenFEAModelJson, totalForce: [number, number, number]): OpenFEAModelJson {
  return { ...model, loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce }] };
}

function solve(model: OpenFEAModelJson, loadSteps?: number) {
  return solveStaticNonlinear(model, { boundaryConditions: model.boundaryConditions.map(({ name }) => name), loads: model.loads.map(({ name }) => name), loadSteps });
}

function solved(model: OpenFEAModelJson, loadSteps?: number) {
  const result = solve(model, loadSteps);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result;
}

function meanOf(model: OpenFEAModelJson, nodeSet: string, values: Float64Array, component: number): number {
  const nodes = model.nodeSets.find((set) => set.name === nodeSet)!.nodes;
  return nodes.reduce((sum, node) => sum + values[node * 3 + component], 0) / nodes.length;
}

describe("contact that can separate", () => {
  test.each(["Tet4", "Tet10"] as const)("passes a uniform pressure between %s meshes that do not match", (order) => {
    const force = 10_000;
    const model = push(stack({ order }), [-force, 0, 0]);
    const { result, diagnostics } = solved(model);
    const contactPressure = result.contactPressure!;
    const [pair] = diagnostics.nonlinear.contact!.pairs;
    expect(meanOf(model, "top.rightNodes", result.displacement, 0)).toBeCloseTo(-(force * 40) / (E * AREA), 5);
    expect(Math.abs(pair.force[0])).toBeCloseTo(force, 2);
    expect(pair.areaInContact).toBeCloseTo(AREA, 6);
    expect(pair.maximumPressure).toBeCloseTo(force / AREA, 0);
    for (const node of model.nodeSets.find((set) => set.name === "base.rightNodes")!.nodes) {
      expect(contactPressure[node] / (force / AREA)).toBeCloseTo(1, 2);
    }
    expect(Math.max(...result.vonMises)).toBeCloseTo(force / AREA, 0);
    expect(diagnostics.nonlinear.warning).toBeUndefined();
    expect(diagnostics.reactionBalance!.relativeError).toBeLessThan(1e-6);
  });

  test("solves loads with factors as one load, never as a sum of results", () => {
    // Pulling alone lifts the block off; pressed harder than it is pulled, it stays.
    const stacked = { ...stack(), boundaryConditions: [...stack().boundaryConditions, { name: "guide", type: "fixed", nodeSet: "top.rightNodes", components: ["y", "z"] }] } as OpenFEAModelJson;
    const load = (name: string, force: number) => ({ name, type: "surfaceForce" as const, surfaceSet: "top.right", totalForce: [force, 0, 0] as [number, number, number] });
    const run = (model: OpenFEAModelJson, loads: Array<{ name: string; factor: number }>) => {
      const result = solveStaticNonlinear(model, { boundaryConditions: ["clamp", "guide"], loads });
      if (!result.ok) throw new Error(result.error.message);
      return result.result;
    };
    const combined = run({ ...stacked, loads: [load("press", -10_000), load("pull", 4_000)] }, [{ name: "press", factor: 1.5 }, { name: "pull", factor: 2 }]);
    const byHand = run({ ...stacked, loads: [load("both", -7_000)] }, [{ name: "both", factor: 1 }]);
    const highest = Math.max(...byHand.displacement.map(Math.abs));
    combined.displacement.forEach((value, dof) => expect(Math.abs(value - byHand.displacement[dof])).toBeLessThan(1e-6 * highest));
  });

  test("closes a gap before it carries load", () => {
    const model = push(stack({ gap: 0.05 }), [-10_000, 0, 0]);
    const { result, diagnostics } = solved(model);
    expect(meanOf(model, "top.rightNodes", result.displacement, 0)).toBeCloseTo(-0.05 - (10_000 * 40) / (E * AREA), 5);
    expect(diagnostics.nonlinear.contact!.pairs[0].maximumGap).toBeCloseTo(0, 4);
  });

  test("leaves no friction behind where the parts come apart", () => {
    const bar = barModel({ size: [40, 10, 10], cells: [4, 1, 1], poissonRatio: 0.3 });
    const model = assembly([{ prefix: "a.", offset: [0, 0, 0], model: bar }, { prefix: "b.", offset: [40, 0, 0], model: bar }]);
    const apart = (frictionCoefficient: number) => {
      const result = solveStaticNonlinear({
        ...model,
        boundaryConditions: [
          { name: "left", type: "fixed", nodeSet: "a.leftNodes", components: ["x", "y", "z"] },
          { name: "right", type: "fixed", nodeSet: "b.rightNodes", components: ["x", "y", "z"] }
        ],
        loads: [{ name: "pull", type: "surfaceForce", surfaceSet: "b.left", totalForce: [1_000, 100, 0] }],
        meshConnections: [{ type: "contact", source: "b.left", target: "a.right", separation: true, frictionCoefficient }]
      }, { boundaryConditions: ["left", "right"], loads: ["pull"], loadSteps: 1 });
      if (!result.ok) throw new Error(result.error.message);
      return result.diagnostics;
    };
    const rough = apart(0.3);
    const [pair] = rough.nonlinear.contact!.pairs;
    expect(pair).toMatchObject({ areaInContact: 0, maximumPressure: 0 });
    expect(Math.hypot(...pair.force)).toBeLessThan(1e-6);
    expect(rough.maxDisplacement / apart(0).maxDisplacement).toBeCloseTo(1, 9);
  });

  test("a small pair sheds its friction beside a pair under a large force", () => {
    const block = (length: number, youngModulus: number) => barModel({ size: [length, 10, 10], cells: [2, 2, 2], order: "Tet4", poissonRatio: 0.3, youngModulus });
    const model: OpenFEAModelJson = {
      ...assembly([
        { prefix: "base.", offset: [0, 0, 0], model: block(20, E) },
        { prefix: "top.", offset: [20, 0, 0], model: block(40, 5_000) },
        { prefix: "anvil.", offset: [-20, 0, 0], model: block(20, E) },
        { prefix: "press.", offset: [-40, 0, 0], model: block(20, E) }
      ]),
      boundaryConditions: [
        { name: "clamp", type: "fixed", nodeSet: "anvil.rightNodes", components: ["x", "y", "z"] },
        { name: "wall", type: "fixed", nodeSet: "top.rightNodes", components: ["x", "y", "z"] }
      ],
      loads: [
        { name: "base", type: "surfaceForce", surfaceSet: "base.right", totalForce: [94, -7, 43] },
        { name: "top", type: "surfaceForce", surfaceSet: "top.left", totalForce: [69, 51, -43] },
        { name: "press", type: "surfaceForce", surfaceSet: "press.left", totalForce: [40_000, 0, 0] }
      ],
      meshConnections: [
        { type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 1 },
        { type: "tie", source: "base.left", target: "anvil.right" },
        { type: "contact", source: "press.right", target: "anvil.left", separation: true, frictionCoefficient: 1 }
      ]
    };
    const [small, large] = solved(model).diagnostics.nonlinear.contact!.pairs;
    const [pressing, ...sideways] = small.force;
    expect(Math.hypot(...sideways)).toBeLessThan(Math.abs(pressing) + 0.4);
    expect(Math.abs(large.force[0])).toBeCloseTo(40_000, 0);
  });

  test.each([0, 0.3])("carries parts along without stress, friction %s", (frictionCoefficient) => {
    const model = stack({ poissonRatio: 0.3, contact: { frictionCoefficient } });
    for (const move of [[0.01, 0.05, 0], [0, 0.05, 0], [10, 3, -4]]) {
      const { result, diagnostics } = solved({
        ...model,
        boundaryConditions: [
          ...model.boundaryConditions,
          ...(["x", "y", "z"] as const).map((component, axis) => ({ name: component, type: "prescribedDisplacement" as const, nodeSet: "top.rightNodes", component, value: move[axis] }))
        ]
      });
      expect(Math.max(...result.vonMises)).toBeLessThan(1e-6);
      expect(diagnostics.nonlinear.warning).toBeUndefined();
      expect(diagnostics.maxDisplacement / Math.hypot(...move)).toBeCloseTo(1, 6);
    }
  });

  test("reports a part that nothing holds", () => {
    expect(solve(push(stack(), [1_000, 0, 0]))).toMatchObject({ ok: false, error: { code: "unconstrained" } });
  });

  test("reports a part that slides off slowly, whatever the size of the load", () => {
    for (const force of [1, 1_000]) {
      const model = push(stack({ order: "Tet10", topLength: 60 }), [0, 0, -force]);
      expect(solve(model)).toMatchObject({ ok: false, error: { code: "unconstrained" } });
    }
  });

  test("never blames only the mesh when friction cannot stop a part from tipping over", () => {
    const failed = solve(push(stack({ order: "Tet10", topLength: 60, contact: { frictionCoefficient: 0.3 } }), [0, 0, -1]));
    expect(failed.ok ? "solved" : failed.error.message).toMatch(/holds? (every part|it)/);
  });

  test("does not take the force on a sliver at the rim for a high pressure", () => {
    const highest = (size: number) => {
      const model = assembly([
        { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 12, 12], cells: [2, 6, 6] }) },
        { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [20, size, size], cells: [2, 3, 3] }) }
      ]);
      const { result, diagnostics } = solved(push({
        ...model,
        boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
        meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }]
      }, [-10_000, 0, 0]));
      const { maximumPressure, force } = diagnostics.nonlinear.contact!.pairs[0];
      expect(force[0]).toBeCloseTo(-10_000, 0);
      expect(Math.max(...result.contactPressure!)).toBeCloseTo(maximumPressure, 6);
      return maximumPressure;
    };
    // The rim of the smaller block ends right behind a row of nodes of the larger one.
    expect(highest(10.06) / highest(10)).toBeLessThan(1.5);
  });

  test("a sliver at the rim does not keep the passes going", () => {
    // The rim of the smaller block ends so close behind a row of nodes of the larger one that they hold 1.5 to 0.01% of their
    // surroundings. Each pass took away as small a part of their overlap, so there were 40 of them.
    for (const over of [0.06, 0.01, 0.002, 0.0005]) {
      const model = assembly([
        { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 12, 12], cells: [2, 6, 6], order: "Tet10" }) },
        { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [20, 10 + over, 10 + over], cells: [2, 3, 3], order: "Tet10" }) }
      ]);
      const { diagnostics } = solved(push({
        ...model,
        boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
        meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }]
      }, [-10_000, 0, 0]));
      const { augmentations, pairs: [pair] } = diagnostics.nonlinear.contact!;
      expect(augmentations, `${over} mm`).toBeLessThanOrEqual(6);
      expect(diagnostics.nonlinear.warning).toBeUndefined();
      expect(pair.force[0]).toBeCloseTo(-10_000, 0);
    }
  });

  // The rim of the block ends behind a row of nodes of the base. Too little stiffness there took 40 passes, and enough to hold each
  // of these points exactly kept the friction from settling.
  test.each([
    { over: 0.1, friction: 0.2, shear: 500, most: 10 },
    { over: 0.1, friction: 0.1, shear: 500, loadSteps: 4, most: 26 },
    { over: 0.3, friction: 0.2, shear: 0, most: 7 },
    { over: 0.05, friction: 0.2, shear: 500, order: "Tet10", most: 10 },
    { over: 1, friction: 0.5, shear: 500, order: "Tet10", high: true, most: 10 }
  ] as Array<{ over: number; friction: number; shear: number; order?: BarOptions["order"]; loadSteps?: number; high?: boolean; most: number }>)("friction settles beside a rim: %o", ({ over, friction, shear, order, loadSteps, high, most }) => {
    const model = assembly([
      { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 12, 12], cells: [2, 3, 3], order }) },
      { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [20, 8 + over, high ? 8 + over : 12], cells: [2, 2, 2], order }) }
    ]);
    const { result, diagnostics } = solved(push({
      ...model,
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: friction }]
    }, [-10_000, shear, 0]), loadSteps);
    const { augmentations, pairs: [{ force, maximumPressure }] } = diagnostics.nonlinear.contact!;
    expect(diagnostics.nonlinear.warning).toBeUndefined();
    expect(augmentations).toBeLessThanOrEqual(most);
    expect(force[0]).toBeCloseTo(-10_000, 0);
    expect(force[1]).toBeCloseTo(shear, 0);
    // The mean is 10,000 N on the face of the block. Two points that held against each other once had thousands of times that.
    expect(maximumPressure).toBeLessThan(6 * 10_000 / ((8 + over) * (high ? 8 + over : 12)));
    expect(Math.max(...result.contactPressure!)).toBeCloseTo(maximumPressure, 6);
  });

  // The upper block ends behind the row of nodes at 8 mm, and the shear presses it down there. The rows further out, which the rim cuts
  // off, hold it: with 5% of their surroundings as with 15%. Joined to the row at 8 mm they let it tip, or move up to eight times as far.
  const SHEARED: Array<[order: "Tet4" | "Tet10", shear: number, widths: Array<[width: number, displacement: number]>]> = [
    ["Tet4", 1900, [[8.5, 0.070242], [8.62, 0.06946], [8.63245, 0.069398], [8.63246, 0.069398], [8.7, 0.069011], [8.88, 0.068185], [8.89, 0.068146], [8.9, 0.068108], [8.91, 0.068076], [9, 0.06777], [9.5, 0.066982], [9.99, 0.067465], [10, 0.067485]]],
    ["Tet4", 1950, [[8.3, 0.074847], [8.5, 0.073067], [8.62, 0.072223], [8.63245, 0.072141], [8.63246, 0.072141], [8.7, 0.071735], [8.88, 0.070841], [8.89, 0.070797], [8.9, 0.070775], [8.91, 0.07073], [9, 0.070382], [9.5, 0.069461], [9.99, 0.069865], [10, 0.069888]]],
    ["Tet10", 1900, [[8.5, 0.15683], [8.62, 0.15286], [8.63245, 0.152509], [8.63246, 0.152509], [8.7, 0.150634], [8.88, 0.146249], [8.89, 0.146029], [8.9, 0.14582], [8.91, 0.145604], [9, 0.143753], [9.5, 0.135969], [9.99, 0.131396], [10, 0.131333]]],
    ["Tet10", 1950, [[8.3, 0.178363], [8.5, 0.166959], [8.62, 0.162095], [8.63245, 0.161648], [8.63246, 0.161647], [8.7, 0.159355], [8.88, 0.154162], [8.89, 0.153904], [8.9, 0.153649], [8.91, 0.153397], [9, 0.151237], [9.5, 0.14181], [9.99, 0.136484], [10, 0.136416]]]
  ];
  const sheared = (order: "Tet4" | "Tet10", width: number, shear: number) => {
    const model = overhang({ width, base: 6, friction: 0.4, shear, order });
    return { model, ...solved(model, 1) };
  };
  test.each(SHEARED.flatMap(([order, shear, widths]) => widths.map(([width, displacement]) => ({ order, shear, width, displacement }))))("the points that the rim cuts off hold a block against shear: %o", ({ order, shear, width, displacement }) => {
    const { diagnostics } = sheared(order, width, shear);
    const { augmentations, pairs: [{ force }] } = diagnostics.nonlinear.contact!;
    expect(diagnostics.nonlinear.warning).toBeUndefined();
    expect(augmentations).toBeLessThanOrEqual(12);
    // What these blocks gave when such points had as little stiffness as area, which took up to 39 passes.
    expect(Math.abs(diagnostics.maxDisplacement / displacement - 1)).toBeLessThan(0.001);
    expect(force[1]).toBeCloseTo(shear, 0);
  });

  test.each((["Tet4", "Tet10"] as const).flatMap((order) => [1900, 1950].flatMap((shear) => [8.1, 8.5, 9, 9.5].map((from) => ({ order, shear, from })))))("the displacement under shear changes steadily with the width of a block: %o", ({ order, shear, from }) => {
    let last: number | undefined;
    for (let step = 0; step <= 5; step += 1) {
      const width = from + 0.1 * step - (from === 9.5 ? 0.01 : 0);
      const { maxDisplacement, nonlinear } = sheared(order, width, shear).diagnostics;
      expect(nonlinear.warning, `${width} mm`).toBeUndefined();
      if (last !== undefined) {
        // With linear elements it grows again a little from 9.5 mm on, also with as little stiffness as area.
        expect(maxDisplacement / last, `${width} mm`).toBeLessThan(order === "Tet4" ? 1.01 : 1);
        expect(maxDisplacement / last, `${width} mm`).toBeGreaterThan(order === "Tet4" ? 0.97 : 0.94);
      }
      last = maxDisplacement;
    }
  });

  // The resultant lies at these parts of half the width from the middle of the upper block. Displacements are what these blocks gave
  // when a point that the rim cuts off had as little stiffness as area.
  test.each([
    { angle: 0, width: 8.5, order: "Tet10", cells: 2, base: 6, friction: 0.4, at: [0.85, 0], displacement: 0.0956426 },
    { angle: 0, width: 8.5, order: "Tet10", cells: 2, base: 6, friction: 0.4, at: [0, 0.85], displacement: 0.0956426 },
    { angle: 0.3, width: 8.5, order: "Tet4", cells: 2, base: 3, friction: 0.4, at: [0, 0.85], displacement: 0.0537913 },
    { angle: 0.3, width: 8.5, order: "Tet10", cells: 1, base: 3, friction: 0.4, at: [0.6, 0.6], displacement: 0.0750865 },
    { angle: 0.3, width: 8.5, order: "Tet10", cells: 2, base: 3, friction: 0.4, at: [0, 0.85], displacement: 0.1157477 },
    { angle: 0.3, width: 8.1, order: "Tet10", cells: 2, base: 3, friction: 0.4, at: [0.6, 0.6], displacement: 0.0971471 },
    { angle: 0, width: 8.5, order: "Tet10", cells: 3, base: 6, friction: 0, at: [0.85, 0], displacement: 0.0879698 },
    { angle: 0.3, width: 8.5, order: "Tet4", cells: 2, base: 3, friction: 0, at: [0, 0.85], displacement: 0.0404503 },
    { angle: 0.3, width: 8.5, order: "Tet10", cells: 2, base: 3, friction: 0, at: [0.6, 0.6], displacement: 0.0846075 }
  ] as Array<Tilted & { displacement: number }>)("a contact holds a block that is about to tip: %o", ({ displacement, ...block }) => {
    const { diagnostics } = solved(tilted(block), 1);
    expect(diagnostics.nonlinear.warning).toBeUndefined();
    expect(diagnostics.nonlinear.contact!.augmentations).toBeLessThanOrEqual(18);
    expect(Math.abs(diagnostics.maxDisplacement / displacement - 1)).toBeLessThan(0.006);
    expect(diagnostics.nonlinear.contact!.pairs[0].force[0]).toBeCloseTo(-10_000, 0);
  });

  test("shows the pressure beside a rim although a sliver holds the force there", () => {
    const { model, result } = sheared("Tet10", 8.6, 1900);
    const { coordinates } = model.nodes;
    const row = (y: number) => {
      const nodes = model.nodeSets.find((set) => set.name === "base.rightNodes")!.nodes.filter((node) => Math.abs(coordinates[3 * node + 1] - y) < 1e-9 && coordinates[3 * node + 2] > 1 && coordinates[3 * node + 2] < 11);
      return nodes.reduce((sum, node) => sum + result.contactPressure![node], 0) / nodes.length;
    };
    // A fine mesh has 387 MPa at 8 mm. Nearly all of it is held by the next row, which the block hardly reaches, and 0 MPa were shown.
    expect(row(8)).toBeGreaterThan(300);
    expect(row(8)).toBeLessThan(500);
    expect(row(6)).toBeLessThan(row(8));
  });

  /** The same mesh with its nodes and the facets of its surfaces in another order. `now` has the new number of each node. */
  const reordered = (model: OpenFEAModelJson) => {
    const count = model.nodes.coordinates.length / 3;
    let stride = Math.floor(count * 0.382);
    const divisor = (left: number, right: number): number => (right ? divisor(right, left % right) : left);
    while (divisor(stride, count) !== 1) stride += 1;
    const now = Array.from({ length: count }, (_, node) => (node * stride + 5) % count);
    const coordinates = new Array<number>(3 * count);
    now.forEach((to, from) => { for (let axis = 0; axis < 3; axis += 1) coordinates[3 * to + axis] = model.nodes.coordinates[3 * from + axis]; });
    return {
      now,
      model: {
        ...model,
        nodes: { ...model.nodes, coordinates },
        elementBlocks: model.elementBlocks.map((block) => ({ ...block, connectivity: block.connectivity.map((node) => now[node]) })),
        nodeSets: model.nodeSets.map((set) => ({ ...set, nodes: set.nodes.map((node) => now[node]) })),
        surfaceFacets: model.surfaceFacets!.map((facet) => ({ ...facet, nodes: facet.nodes.map((node) => now[node]) })),
        surfaceSets: model.surfaceSets!.map((set) => ({ ...set, facets: [...set.facets].reverse() }))
      } as OpenFEAModelJson
    };
  };

  // Many points that the rim cuts off have the same share of their surroundings but for rounding. Which of them passed its force to the
  // other depended on that, and the highest pressure jumped by up to 7%.
  test.each((["Tet4", "Tet10"] as const).flatMap((order) => [8.6, 9.2, 9.35, 10.6].map((width) => ({ order, width }))))("the pressure of a block does not depend on rounding: %o", ({ order, width }) => {
    const { model, result, diagnostics } = sheared(order, width, 1900);
    const peak = diagnostics.nonlinear.contact!.pairs[0].maximumPressure;
    for (const change of [-1e-8, 1e-8, 1e-7]) {
      const other = sheared(order, width + change, 1900);
      expect(Math.abs(other.diagnostics.nonlinear.contact!.pairs[0].maximumPressure / peak - 1), `${change} mm`).toBeLessThan(1e-5);
      other.result.contactPressure!.forEach((pressure, node) => expect(Math.abs(pressure - result.contactPressure![node])).toBeLessThan(1e-5 * peak));
    }
    const { now, model: same } = reordered(model);
    const other = solved(same, 1);
    expect(Math.abs(other.diagnostics.nonlinear.contact!.pairs[0].maximumPressure / peak - 1)).toBeLessThan(1e-5);
    now.forEach((to, from) => expect(Math.abs(other.result.contactPressure![to] - result.contactPressure![from])).toBeLessThan(1e-5 * peak));
  });

  test("matches Hertz pressure under a crowned punch", () => {
    // Plane strain, half of the width by symmetry at y = 0.
    const [radius, force, poissonRatio] = [100, 400, 0.3];
    const block = (towards: "left" | "right") => barModel({
      size: [10, 10, 0.4],
      cells: [8, 16, 1],
      poissonRatio,
      // Smaller elements towards the centre of the contact.
      place: (x, y, z) => [towards === "left" ? 10 * (x / 10) ** 2 : 10 * (1 - (1 - x / 10) ** 2), 10 * (y / 10) ** 2, z]
    });
    const punch = block("left");
    const { coordinates } = punch.nodes;
    for (let index = 0; index < coordinates.length; index += 3) {
      coordinates[index] += (1 - coordinates[index] / 10) * coordinates[index + 1] ** 2 / (2 * radius);
    }
    const model = assembly([
      { prefix: "base.", offset: [0, 0, 0], model: block("right") },
      { prefix: "top.", offset: [10, 0, 0], model: punch }
    ]);
    const count = model.nodes.coordinates.length / 3;
    const nodes = Array.from({ length: count }, (_, node) => node);
    const contact = solveStaticNonlinear({
      ...model,
      nodeSets: [...model.nodeSets, { name: "all", nodes }, { name: "middle", nodes: nodes.filter((node) => model.nodes.coordinates[node * 3 + 1] === 0) }],
      boundaryConditions: [
        { name: "ground", type: "fixed", nodeSet: "base.leftNodes", components: ["x"] },
        { name: "plane strain", type: "fixed", nodeSet: "all", components: ["z"] },
        { name: "symmetry", type: "fixed", nodeSet: "middle", components: ["y"] }
      ],
      loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce: [-force, 0, 0] }],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }]
    }, { boundaryConditions: ["ground", "plane strain", "symmetry"], loads: ["push"] });
    if (!contact.ok) throw new Error(contact.error.message);
    const contactModulus = E / (2 * (1 - poissonRatio ** 2));
    const lineLoad = (2 * force) / 0.4;
    const hertz = Math.sqrt((lineLoad * contactModulus) / (Math.PI * radius));
    const [pair] = contact.diagnostics.nonlinear.contact!.pairs;
    expect(pair.maximumPressure / hertz).toBeGreaterThan(0.97);
    expect(pair.maximumPressure / hertz).toBeLessThan(1.03);
    const halfWidth = Math.sqrt((4 * lineLoad * radius) / (Math.PI * contactModulus));
    expect(pair.areaInContact / (halfWidth * 0.4)).toBeCloseTo(1, 1);
  });

  test("lets a cantilever lift off its prop but not sink into it", () => {
    const beam = barModel({ size: [100, 10, 5], cells: [10, 2, 1] });
    const prop = barModel({ size: [10, 10, 5], cells: [1, 1, 1] });
    const model = assembly([{ prefix: "base.", offset: [0, 0, 0], model: beam }, { prefix: "prop.", offset: [90, 0, -5], model: prop }]);
    const onPlane = (set: string, part: OpenFEAModelJson, first: number, height: number) => ({
      name: set,
      facets: part.surfaceFacets!.flatMap((facet, index) => facet.nodes.every((node) => Math.abs(part.nodes.coordinates[node * 3 + 2] - height) < 1e-9) ? [first + index] : [])
    });
    const propStart = beam.surfaceFacets!.length;
    const propNodes = beam.nodes.coordinates.length / 3;
    const propped = (force: number): OpenFEAModelJson => ({
      ...model,
      surfaceSets: [...model.surfaceSets!, onPlane("underside", beam, 0, 0), onPlane("prop top", prop, propStart, 5)],
      nodeSets: [...model.nodeSets, { name: "ground", nodes: Array.from({ length: prop.nodes.coordinates.length / 3 }, (_, node) => propNodes + node).filter((node) => model.nodes.coordinates[node * 3 + 2] === -5) }],
      boundaryConditions: [
        { name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] },
        { name: "ground", type: "fixed", nodeSet: "ground", components: ["x", "y", "z"] }
      ],
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "base.right", totalForce: [0, 0, force] }],
      meshConnections: [{ type: "contact", source: "underside", target: "prop top", separation: true }]
    });
    const run = (force: number) => {
      const result = solveStaticNonlinear(propped(force), { boundaryConditions: ["clamp", "ground"], loads: ["tip"] });
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const free = solveStaticLinearTet({
      ...beam,
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 100] }],
      steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["tip"] }]
    }, { method: "sparse" });
    if (!free.ok) throw new Error(free.error.message);
    const up = run(100);
    const freeTip = meanOf(propped(100), "base.rightNodes", free.result.displacement, 2);
    expect(meanOf(propped(100), "base.rightNodes", up.result.displacement, 2)).toBeCloseTo(freeTip, 6);
    expect(up.diagnostics.nonlinear.contact!.pairs[0].areaInContact).toBe(0);
    const down = run(-100);
    expect(Math.abs(meanOf(propped(-100), "base.rightNodes", down.result.displacement, 2))).toBeLessThan(0.02 * freeTip);
    expect(Math.abs(down.diagnostics.nonlinear.contact!.pairs[0].force[2])).toBeGreaterThan(95);
  });

  test("friction holds a sideways load up to its limit", () => {
    const loaded = (sideways: number) => push(stack({ topLength: 4, contact: { frictionCoefficient: 0.4 } }), [-10_000, 0, sideways]);
    const held = solved(loaded(3_000));
    const [pair] = held.diagnostics.nonlinear.contact!.pairs;
    expect(Math.abs(pair.force[2])).toBeCloseTo(3_000, 0);
    expect(pair.slidingFraction).toBeLessThan(1);
    // The pressure carries what pushes and friction what goes sideways.
    [10_000, 0, 0].forEach((expected, axis) => expect(Math.abs(pair.normalForce[axis])).toBeCloseTo(expected, 0));
    [0, 0, 3_000].forEach((expected, axis) => expect(Math.abs(pair.frictionForce![axis])).toBeCloseTo(expected, 0));
    pair.force.forEach((total, axis) => expect(pair.normalForce[axis] + pair.frictionForce![axis]).toBeCloseTo(total, 6));
    expect(solve(loaded(4_400))).toMatchObject({ ok: false, error: { code: "unconstrained" } });
    expect(solve({ ...loaded(3_000), meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }] }))
      .toMatchObject({ ok: false, error: { code: "unconstrained" } });
  });

  test("friction holds up to the same limit however many steps the load takes", () => {
    const loaded = (sideways: number) => push(stack({ topLength: 4, contact: { frictionCoefficient: 0.4 } }), [-10_000, 0, sideways]);
    const { maxDisplacement } = solved(loaded(3_600)).diagnostics;
    for (const steps of [2, 10]) {
      expect(solved(loaded(3_600), steps).diagnostics.maxDisplacement / maxDisplacement).toBeCloseTo(1, 2);
      expect(solve(loaded(4_400), steps)).toMatchObject({ ok: false, error: { code: "unconstrained" } });
    }
  });

  test("settles where friction and pressure push each other to and fro", () => {
    const parts = assembly([
      { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 10, 10], cells: [2, 2, 2], order: "Tet10", poissonRatio: 0 }) },
      { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [40, 10, 10], cells: [2, 2, 2], order: "Tet10", poissonRatio: 0, youngModulus: 5_000 }) }
    ]);
    const { diagnostics } = solved({
      ...parts,
      boundaryConditions: [
        { name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] },
        { name: "wall", type: "fixed", nodeSet: "top.rightNodes", components: ["x", "y", "z"] }
      ],
      loads: [
        { name: "base", type: "surfaceForce", surfaceSet: "base.right", totalForce: [620, -710, 648] },
        { name: "top", type: "surfaceForce", surfaceSet: "top.left", totalForce: [-268, -793, 527] }
      ],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.6 }]
    });
    expect(diagnostics.nonlinear.warning).toBeUndefined();
    expect(diagnostics.nonlinear.contact!.augmentations).toBeLessThan(30);
  });

  test.each([1, 10])("reports a part that tips off in %s load steps instead of a result far away", (loadSteps) => {
    const model = push(stack({ topLength: 40, poissonRatio: 0.3, contact: { frictionCoefficient: 0.3 } }), [-1_000, 200, 100]);
    expect(solve(model, loadSteps)).toMatchObject({ ok: false, error: { code: "unconstrained" } });
  });

  test("reports a small part that slides off a large one under a tiny load", () => {
    const model: OpenFEAModelJson = {
      ...assembly([
        { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [200, 1_000, 1_000], cells: [2, 4, 4], order: "Tet4" }) },
        { prefix: "top.", offset: [200, 500, 500], model: barModel({ size: [4, 10, 10], cells: [2, 2, 2], order: "Tet4" }) }
      ]),
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.3 }]
    };
    expect(solve(push(model, [-1e-3, 0.48e-3, 0.36e-3]))).toMatchObject({ ok: false, error: { code: "unconstrained" } });
  });

  test.each([1, 10])("finds the friction that holds a part between two contacts in %s load steps", (loadSteps) => {
    const block = (length: number, cells: [number, number, number], youngModulus = E) => barModel({ size: [length, 10, 10], cells, order: "Tet4", poissonRatio: 0, youngModulus });
    const model: OpenFEAModelJson = {
      ...assembly([
        { prefix: "pad.", offset: [0, 0, 0], model: block(20, [2, 2, 2], 1) },
        { prefix: "mid.", offset: [20, 0, 0], model: block(10, [2, 3, 3]) },
        { prefix: "ram.", offset: [30, 0, 0], model: block(10, [2, 2, 2]) }
      ]),
      boundaryConditions: [
        { name: "clamp", type: "fixed", nodeSet: "pad.leftNodes", components: ["x", "y", "z"] },
        ...(["x", "y", "z"] as const).map((component, axis) => ({ name: `ram-${component}`, type: "prescribedDisplacement" as const, nodeSet: "ram.rightNodes", component, value: [-0.003, 0, 0][axis] }))
      ],
      loads: [
        { name: "mid", type: "surfaceForce", surfaceSet: "mid.right", totalForce: [0, 0, 0.01] },
        { name: "pad", type: "surfaceForce", surfaceSet: "pad.right", totalForce: [0, 0.008, 0.0085] }
      ],
      meshConnections: [
        { type: "contact", source: "mid.left", target: "pad.right", separation: true, frictionCoefficient: 0.1 },
        { type: "contact", source: "ram.left", target: "mid.right", separation: true, frictionCoefficient: 1 }
      ]
    };
    const { maxDisplacement, nonlinear } = solved(model, loadSteps).diagnostics;
    expect(nonlinear.warning).toBeUndefined();
    expect(maxDisplacement).toBeCloseTo(0.01005, 4);
  });

  test("settles where friction and pressure build each other up", () => {
    const strut = barModel({ size: [40, 10, 10], cells: [4, 2, 2], order: "Tet10", poissonRatio: 0.3, place: (x, y, z) => [x, y, z + 0.5 * x] });
    const model: OpenFEAModelJson = {
      ...assembly([
        { prefix: "base.", offset: [0, -5, -10], model: barModel({ size: [10, 20, 30], cells: [1, 3, 4], order: "Tet10", poissonRatio: 0.3 }) },
        { prefix: "top.", offset: [10, 0, 0], model: strut }
      ]),
      boundaryConditions: (["x", "y", "z"] as const).flatMap((component, axis) => [
        { name: `base-${component}`, type: "prescribedDisplacement" as const, nodeSet: "base.leftNodes", component, value: [0, 0, 0.2][axis] },
        { name: `top-${component}`, type: "prescribedDisplacement" as const, nodeSet: "top.rightNodes", component, value: [-0.01, 0, 0][axis] }
      ]),
      loads: [],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.5 }]
    };
    const { warning, contact } = solved(model).diagnostics.nonlinear;
    expect(warning).toBeUndefined();
    const [pressing, ...sideways] = contact!.pairs[0].force;
    expect(Math.hypot(...sideways) / Math.abs(pressing)).toBeCloseTo(0.5, 2);
  });

  test("friction does not depend on a softer part elsewhere", () => {
    const block = (length: number, youngModulus = E) => barModel({ size: [length, 10, 10], cells: [2, 2, 2], poissonRatio: 0.3, youngModulus });
    const friction = (softer?: number) => {
      const model: OpenFEAModelJson = {
        ...assembly([
          { prefix: "base.", offset: [0, 0, 0], model: block(20) },
          { prefix: "top.", offset: [20, 0, 0], model: block(10) },
          ...(softer ? [{ prefix: "soft.", offset: [-10, 0, 0] as [number, number, number], model: block(10, softer) }] : [])
        ]),
        boundaryConditions: [
          { name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] },
          { name: "slide", type: "prescribedDisplacement", nodeSet: "top.rightNodes", component: "z", value: 0.01 }
        ],
        meshConnections: [
          { type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.5 },
          ...(softer ? [{ type: "tie" as const, source: "soft.right", target: "base.left" }] : [])
        ]
      };
      const pushed = push(model, [-10_000, 0, 0]);
      if (softer) pushed.loads.push({ name: "soft", type: "surfaceForce", surfaceSet: "soft.left", totalForce: [20 * softer, 0, 0] });
      return solved(pushed).diagnostics.nonlinear.contact!.pairs[0].force[2];
    };
    expect(friction(500) / friction()).toBeCloseTo(1, 3);
  });

  test("a part that slides as a whole slides over its whole contact", () => {
    const model = push(stack({ topLength: 10, poissonRatio: 0.3, contact: { frictionCoefficient: 0.1 } }), [-10_000, 0, 0]);
    const [pair] = solved({ ...model, boundaryConditions: [
      ...model.boundaryConditions,
      { name: "slide", type: "prescribedDisplacement", nodeSet: "top.rightNodes", component: "z", value: 1 }
    ] }).diagnostics.nonlinear.contact!.pairs;
    expect(Math.abs(pair.force[2])).toBeCloseTo(1_000, 0);
    expect(pair.slidingFraction).toBeCloseTo(1, 6);
  });

  test("the linear solvers refuse a contact they would hold together", () => {
    const model = push(stack(), [-1_000, 0, 0]);
    expect(solveStaticLinearTetLoadCases(model, ["clamp"], [{ id: "case", loadNames: ["push"] }])).toMatchObject({ ok: false, error: { code: "nonlinear-contact" } });
    const step = { name: "static", type: "staticLinear" as const, boundaryConditions: ["clamp"], loads: ["push"] };
    for (const method of ["sparse", "dense"] as const) {
      expect(solveStaticLinearTet({ ...model, steps: [step] }, { method })).toMatchObject({ ok: false, error: { code: "nonlinear-contact" } });
    }
  });
});
