import type { MeshConnectionJson, OpenFEAModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveStaticLinearTet, solveStaticLinearTetLoadCases, solveStaticNonlinear } from "../src";
import { assembly, barModel, type BarOptions } from "./bar-model";
import { structuredModel, structuredTetMesh } from "./structured-mesh";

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

function solve(model: OpenFEAModelJson) {
  return solveStaticNonlinear(model, { boundaryConditions: ["clamp"], loads: model.loads.map((load) => load.name) });
}

function solved(model: OpenFEAModelJson) {
  const result = solve(model);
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

  test("closes a gap before it carries load", () => {
    const model = push(stack({ gap: 0.05 }), [-10_000, 0, 0]);
    const { result, diagnostics } = solved(model);
    expect(meanOf(model, "top.rightNodes", result.displacement, 0)).toBeCloseTo(-0.05 - (10_000 * 40) / (E * AREA), 5);
    expect(diagnostics.nonlinear.contact!.pairs[0].maximumGap).toBeCloseTo(0, 4);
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
    expect(solve(loaded(4_400))).toMatchObject({ ok: false, error: { code: "unconstrained" } });
    expect(solve({ ...loaded(3_000), meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true }] }))
      .toMatchObject({ ok: false, error: { code: "unconstrained" } });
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

describe("contact between curved surfaces whose meshes do not match", () => {
  const [bore, joint, rim, height, pressure, poissonRatio] = [50, 75, 100, 5, 100, 0.3];
  // Lamé: the two rings act as one thick tube, held in plane strain.
  const factor = pressure * bore ** 2 / (rim ** 2 - bore ** 2);
  const jointDisplacement = (1 + poissonRatio) / E * factor * ((1 - 2 * poissonRatio) * joint + rim ** 2 / joint);
  const jointPressure = factor * (rim ** 2 / joint ** 2 - 1);

  /** A quarter ring with `arcs` elements around it, or the same count shifted by half an element. */
  function quarterRing(inner: number, outer: number, arcs: number, shifted: boolean): OpenFEAModelJson {
    const mesh = structuredTetMesh({
      divisions: [2, shifted ? arcs + 1 : arcs, 1],
      grading: [undefined, shifted ? [0, ...Array.from({ length: arcs }, (_, arc) => (arc + 0.5) / arcs), 1] : undefined, undefined],
      order: "Tet10",
      map: (u, v, w) => {
        const [radius, angle] = [inner + (outer - inner) * u, v * Math.PI / 2];
        return [radius * Math.cos(angle), radius * Math.sin(angle), height * w];
      }
    });
    return structuredModel(mesh, {
      material: { youngModulus: E, poissonRatio },
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => v === 1), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => v === 0), components: ["y"] },
        { nodes: mesh.nodesWhere(() => true), components: ["z"] }
      ],
      loads: []
    });
  }

  test.each([[8, 0.04, 0.2], [16, 0.02, 0.06]])("%i segments per circle carry the pressure of a solid tube", (segments, displacementTolerance, pressureTolerance) => {
    const parts = assembly([
      { prefix: "inner.", offset: [0, 0, 0], model: quarterRing(bore, joint, segments / 4, false) },
      { prefix: "outer.", offset: [0, 0, 0], model: quarterRing(joint, rim, segments / 4, true) }
    ]);
    const boundaryConditions = ["inner.", "outer."].flatMap((prefix) => (["x", "y", "z"] as const).map((component, index) => (
      { name: `${prefix}${component}`, type: "fixed" as const, nodeSet: `${prefix}support-${index}`, components: [component] }
    )));
    const model: OpenFEAModelJson = {
      ...parts,
      boundaryConditions,
      loads: [{ name: "pressure", type: "pressure", surfaceSet: "inner.u0", pressure }],
      meshConnections: [{ type: "contact", source: "inner.u1", target: "outer.u0", separation: true }]
    };
    const solved = solveStaticNonlinear(model, { boundaryConditions: boundaryConditions.map(({ name }) => name), loads: ["pressure"] });
    if (!solved.ok) throw new Error(solved.error.message);

    const pair = solved.diagnostics.nonlinear!.contact!.pairs[0]!;
    expect(pair.areaInContact / pair.totalArea).toBeCloseTo(1, 6);
    expect(Math.abs(pair.maximumPressure / jointPressure - 1)).toBeLessThan(pressureTolerance);
    const at = model.nodes.coordinates;
    const moved = solved.result.displacement;
    for (let node = 0; node < at.length / 3; node += 1) {
      const [x, y] = [at[node * 3]!, at[node * 3 + 1]!];
      const radius = Math.hypot(x, y);
      if (Math.abs(radius - joint) > 1e-6) continue;
      const outward = (moved[node * 3]! * x + moved[node * 3 + 1]! * y) / radius;
      expect(Math.abs(outward / jointDisplacement - 1)).toBeLessThan(displacementTolerance);
    }
  });
});
