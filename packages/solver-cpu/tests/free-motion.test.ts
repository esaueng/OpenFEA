import { assembleNodalLoadVector, type OpenFEAModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveStaticLinearTetLoadCases, solveStaticNonlinear } from "../src";
import { assembly } from "./bar-model";
import { structuredModel, structuredTetMesh, type Point, type SolidMapping } from "./structured-mesh";

type LoadJson = OpenFEAModelJson["loads"][number];

const [bore, joint, rim, height] = [50, 75, 100, 40];

/** A quarter ring, held by symmetry at its cut faces, with the coarse mesh of a small hole. */
function quarterRing({ inner = bore, outer = joint, arcs = 2, taper = 0, straightEnd = false, held = false }): OpenFEAModelJson {
  const mesh = structuredTetMesh({
    divisions: [2, arcs, 2],
    order: "Tet10",
    map: (u, v, w) => {
      const radius = inner * (1 + taper * w * (1 - u)) + (outer - inner) * u;
      const angle = v * Math.PI / 2;
      // Meshers straighten curved edges that would fold an element.
      const isMiddle = Math.abs(v * arcs - Math.round(v * arcs)) > 0.25;
      const reach = straightEnd && u === 0 && w === 1 && isMiddle ? radius * Math.cos(Math.PI / 4 / arcs) : radius;
      return [reach * Math.cos(angle), reach * Math.sin(angle), height * w];
    }
  });
  return structuredModel(mesh, {
    material: { youngModulus: 210_000, poissonRatio: 0.3, density: 7.85e-9, thermalExpansion: 1.2e-5 } as never,
    supports: [
      { nodes: mesh.nodesWhere(([, v]) => v === 1), components: ["x"] },
      { nodes: mesh.nodesWhere(([, v]) => v === 0), components: ["y"] },
      ...(held ? [{ nodes: mesh.nodesWhere(([u]) => u === 1), components: ["z" as const] }] : [])
    ],
    loads: []
  });
}

/** What both solvers make of the loads together. */
function outcomes(model: OpenFEAModelJson, loads: LoadJson[]) {
  const loaded = { ...model, loads, steps: [{ name: "static", type: "staticLinear" as const, boundaryConditions: model.boundaryConditions.map(({ name }) => name), loads: loads.map(({ name }) => name) }] };
  const boundaryConditions = loaded.boundaryConditions.map(({ name }) => name);
  const loadNames = loads.map(({ name }) => name);
  const linear = solveStaticLinearTetLoadCases(loaded, boundaryConditions, [{ id: "case", loadNames }]);
  return [linear.ok ? { ok: true as const, ...linear.cases[0]! } : linear, solveStaticNonlinear(loaded, { boundaryConditions, loads: loadNames })];
}

function expectAccepted(model: OpenFEAModelJson, loads: LoadJson[]): void {
  for (const outcome of outcomes(model, loads)) {
    if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
    // The point that keeps the part in place takes no force: it would bend the part there.
    const { reactionForce } = outcome.result;
    let [across, along] = [0, 0];
    for (let dof = 0; dof < reactionForce.length; dof += 3) {
      across = Math.max(across, Math.hypot(reactionForce[dof]!, reactionForce[dof + 1]!));
      along = Math.max(along, Math.abs(reactionForce[dof + 2]!));
    }
    expect(along).toBeLessThan(1e-5 * across);
  }
}

function expectRefused(model: OpenFEAModelJson, loads: LoadJson[]): void {
  expect(outcomes(model, loads).map((outcome) => (outcome.ok ? "accepted" : outcome.error.code))).toEqual(["singular-system", "unconstrained"]);
}

const pressure: LoadJson = { name: "pressure", type: "pressure", surfaceSet: "u0", pressure: 100 };
const pull = (name: string, surfaceSet: string, force: number): LoadJson => ({ name, type: "surfaceForce", surfaceSet, totalForce: [0, 0, force] });

describe("a part that is free along its bore", () => {
  test("an axial traction on flat octagon sides balances the end force", () => {
    const mesh = structuredTetMesh({
      divisions: [2, 2, 2],
      order: "Tet10",
      map: (u, v, w) => {
        const radius = bore + (joint - bore) * u;
        const side = Math.min(1, Math.floor(2 * v));
        const t = 2 * v - side;
        const a = side * Math.PI / 4;
        const b = a + Math.PI / 4;
        return [radius * ((1 - t) * Math.cos(a) + t * Math.cos(b)), radius * ((1 - t) * Math.sin(a) + t * Math.sin(b)), height * w];
      }
    });
    const model = structuredModel(mesh, {
      material: { youngModulus: 210_000, poissonRatio: 0.3 },
      supports: [
        { nodes: mesh.nodesWhere(([, v]) => v === 1), components: ["x"] },
        { nodes: mesh.nodesWhere(([, v]) => v === 0), components: ["y"] }
      ],
      loads: []
    });
    const area = 4 * bore * Math.sin(Math.PI / 8) * height;
    const side: LoadJson = { name: "side", type: "surfaceTraction", surfaceSet: "u0", traction: [0, 0, 1] };
    expectAccepted(model, [side, pull("end", "w1", -area)]);
    expectRefused(model, [side, pull("end", "w1", -area * 1.01)]);
  });

  test("takes a pressure in it, also where the mesh makes its two ends differ", () => {
    expectAccepted(quarterRing({}), [pressure]);
    expectAccepted(quarterRing({ straightEnd: true }), [pressure]);
  });

  test("is pushed by the pressure on a slight taper", () => {
    expectRefused(quarterRing({ taper: 0.02 }), [pressure]);
    expectRefused(quarterRing({ taper: 0.02, straightEnd: true }), [pressure]);
  });

  test("takes loads that cancel, but no rest of them", () => {
    expectAccepted(quarterRing({}), [pressure, pull("up", "w1", 1000), pull("down", "w1", -1000)]);
    expectRefused(quarterRing({}), [pull("up", "w1", 1000), pull("down", "w1", -999.9)]);
  });

  test("is refused a push that heat would drown", () => {
    const heat: LoadJson = { name: "heat", type: "temperature", temperature: 200, referenceTemperature: 20 };
    expectAccepted(quarterRing({}), [pressure, heat]);
    expectRefused(quarterRing({}), [heat, pull("up", "w1", 1)]);
  });
});

describe("a loose sleeve in a held block", () => {
  const sleeve = (arcs: number): OpenFEAModelJson => {
    const parts = assembly([
      { prefix: "inner.", offset: [0, 0, 0], model: quarterRing({}) },
      { prefix: "outer.", offset: [0, 0, 0], model: quarterRing({ inner: joint, outer: rim, arcs, held: true, straightEnd: true }) }
    ]);
    const boundaryConditions: OpenFEAModelJson["boundaryConditions"] = parts.nodeSets.flatMap(({ name }) => {
      const [, prefix, index] = /^(.*\.)support-(\d)$/.exec(name) ?? [];
      return prefix ? [{ name, type: "fixed" as const, nodeSet: name, components: [(["x", "y", "z"] as const)[Number(index)]!] }] : [];
    });
    return { ...parts, boundaryConditions, meshConnections: [{ type: "contact", source: "inner.u1", target: "outer.u0" }] };
  };

  // Facets that do not match, some of them straight, once counted as holding it.
  test.each([2, 3])("lets the block carry its loads, and slides when it is pulled (%i facets around)", (arcs) => {
    const model = sleeve(arcs);
    const [linear] = outcomes(model, [pull("on the block", "outer.w1", 1000)]);
    expect(linear!.ok || linear!.error).toBe(true);
    const [across] = outcomes(model, [{ ...pressure, surfaceSet: "inner.u0" }]);
    expect(across!.ok || across!.error).toBe(true);
    expect(outcomes(model, [pull("on the sleeve", "inner.w1", 10)])[0]).toMatchObject({ ok: false, error: { code: "singular-system" } });
  });
});

type Shape = { map: SolidMapping; divisions: Point; order?: "Tet4" | "Tet10"; straightEdges?: boolean };

/** A quarter of a tube of any shape, held at its cut faces. */
function quarterOf({ map, divisions, order = "Tet10", straightEdges = false }: Shape): OpenFEAModelJson {
  const mesh = structuredTetMesh({ map, divisions, order, straightEdges });
  return structuredModel(mesh, {
    material: { youngModulus: 210_000, poissonRatio: 0.3, density: 7.85e-9 },
    supports: [{ nodes: mesh.nodesWhere(([, v]) => v === 1), components: ["x"] }, { nodes: mesh.nodesWhere(([, v]) => v === 0), components: ["y"] }],
    loads: []
  });
}

const tube = (inner: number, outer: number, { aspect = 1, top = (_x: number, _y: number) => height } = {}): SolidMapping => (u, v, w) => {
  const [radius, angle] = [inner + (outer - inner) * u, v * Math.PI / 2];
  const [x, y] = [radius * Math.cos(angle), aspect * radius * Math.sin(angle)];
  return [x, y, w * top(x, y)];
};
const MESHES = [{ order: "Tet4" }, { order: "Tet10", straightEdges: true }, { order: "Tet10" }] as const;

describe("what a coarse mesh leaves open does not hide a push", () => {
  test.each(MESHES)("the weight of a thin pipe ($order, straight: $straightEdges)", (mesh) => {
    const gravity: LoadJson = { name: "gravity", type: "bodyGravity", acceleration: [0, 0, -9810] };
    for (const arcs of [2, 3, 4]) expectRefused(quarterOf({ map: tube(50, 52), divisions: [1, arcs, 3], ...mesh }), [gravity]);
  });

  test.each(MESHES)("a pressure on one end ($order, straight: $straightEdges)", (mesh) => {
    const onEnd: LoadJson = { name: "end", type: "pressure", surfaceSet: "w0", pressure: 100 };
    for (const arcs of [2, 3, 4]) for (const aspect of [1, 0.6]) expectRefused(quarterOf({ map: tube(50, 52, { aspect }), divisions: [1, arcs, 3], ...mesh }), [onEnd]);
  });

  test("a pressure on one end of a ring with one element around a quarter", () => {
    expectRefused(quarterOf({ map: tube(50, 75), divisions: [1, 1, 1] }), [{ name: "end", type: "pressure", surfaceSet: "w0", pressure: 100 }]);
  });
});

test.each(MESHES)("a bore that is cut at an angle, or by another hole, is not pushed by the pressure in it ($order, straight: $straightEdges)", (mesh) => {
  const tops = [(x: number) => 60 + x, (x: number) => 60 + x / 2, (x: number) => 60 + 1.7 * x, (_x: number, y: number) => 200 - Math.sqrt(90 ** 2 - y ** 2), (_x: number, y: number) => 200 - Math.sqrt(150 ** 2 - y ** 2)];
  for (const top of tops) for (const arcs of [2, 3, 4]) expectAccepted(quarterOf({ map: tube(bore, joint, { top }), divisions: [2, arcs, 2], ...mesh }), [pressure]);
});

/** One body in another that is held, touching at the given faces. */
function fitted(inner: OpenFEAModelJson, outer: OpenFEAModelJson, change: Partial<OpenFEAModelJson> = {}): OpenFEAModelJson {
  const parts = assembly([{ prefix: "inner.", offset: [0, 0, 0], model: inner }, { prefix: "outer.", offset: [0, 0, 0], model: outer }]);
  const nodeSets = [...parts.nodeSets, { name: "all of outer", nodes: Array.from({ length: outer.nodes.coordinates.length / 3 }, (_, node) => node + inner.nodes.coordinates.length / 3) }];
  return { ...parts, nodeSets, boundaryConditions: [{ name: "held", type: "fixed", nodeSet: "all of outer", components: ["x", "y", "z"] }], meshConnections: [{ type: "contact", source: "inner.u1", target: "outer.u0" }], ...change };
}

const linearOutcome = (model: OpenFEAModelJson, loads: LoadJson[]) => { const [outcome] = outcomes(model, loads); return outcome!.ok ? "accepted" : outcome!.error.code; };

describe("the shape of a joint", () => {
  test("a bulge holds a sleeve also when its mesh is one element high", () => {
    const bulged = (inner: number, outer: number, side: 0 | 1, by: number): SolidMapping => (u, v, w) => {
      const radius = inner + (outer - inner) * u + (side ? u : 1 - u) * by * 4 * w * (1 - w);
      return [radius * Math.cos(v * Math.PI / 2), radius * Math.sin(v * Math.PI / 2), height * w];
    };
    for (const by of [0, 1, 3]) for (const high of [1, 2]) {
      const model = fitted(quarterOf({ map: bulged(bore, joint, 1, by), divisions: [2, 3, high] }), quarterOf({ map: bulged(joint, rim, 0, by), divisions: [2, 3, high] }));
      model.boundaryConditions.push(...["x", "y"].map((axis, index) => ({ name: `cut ${axis}`, type: "fixed" as const, nodeSet: `inner.support-${index}`, components: [axis as "x"] })));
      expect(linearOutcome(model, [pull("pull", "inner.w1", 1000)])).toBe(by ? "accepted" : "singular-system");
    }
  });

  /** A quarter of a round bar whose last sector is cut flat, or the same shape around it. */
  test.each([30, 40])("a flat side of a shaft stops its turn, and not its slide (%i degrees)", (half) => {
    const flat = (half * Math.PI) / 180;
    // Around the bar: the flat side is the first of the divisions, drawn straight.
    const count = 8;
    const at = (v: number): [number, number] => {
      const share = v * count;
      if (share <= 1) return [Math.cos(flat), Math.sin(flat) * (2 * share - 1)];
      const angle = flat + (2 * Math.PI - 2 * flat) * (share - 1) / (count - 1);
      return [Math.cos(angle), Math.sin(angle)];
    };
    const around = (inner: number, outer: number): SolidMapping => (u, v, w) => { const [x, y] = at(v); const radius = inner + (outer - inner) * u; return [radius * x, radius * y, 20 * w]; };
    const make = (inner: number, outer: number) => {
      const model = quarterOf({ map: around(inner, outer), divisions: [1, count, 2] });
      // The mesh of a CAD part has a surface for each face, beside the selection of both.
      const isOnFlat = (nodes: readonly number[]) => nodes.every((node) => model.nodes.coordinates[node * 3]! > 0.999 * inner * Math.cos(flat));
      const facets = new Map(model.surfaceFacets!.map((facet) => [facet.id, facet.nodes]));
      const sets = model.surfaceSets!.flatMap(({ name, facets: ids }) => (name === "u0" || name === "u1" ? [{ name: `${name} flat`, facets: ids.filter((id) => isOnFlat(facets.get(id)!)) }, { name: `${name} arc`, facets: ids.filter((id) => !isOnFlat(facets.get(id)!)) }] : []));
      return { model, sets };
    };
    const [shaft, hole] = [make(5, 10), make(10, 20)];
    const twist: LoadJson[] = [1, -1].map((side): LoadJson => ({ name: `side ${side}`, type: "remoteForce", surfaceSet: "inner.w1", totalForce: [0, 100 * side, 0], remotePoint: [5 * side, 0, 20] }));
    for (const hasFaces of [true, false]) {
      const withSets = ({ model, sets }: typeof shaft) => ({ ...model, surfaceSets: [...model.surfaceSets!, ...(hasFaces ? sets : [])] });
      const model = fitted(withSets(shaft), withSets(hole));
      expect(linearOutcome(model, [pull("pull", "inner.w1", 100)])).toBe("singular-system");
      expect(linearOutcome({ ...model, nodeSets: [...model.nodeSets, { name: "end", nodes: shaft.model.nodes.coordinates.flatMap((z, index) => (index % 3 === 2 && z === 0 ? [(index - 2) / 3] : [])) }], boundaryConditions: [...model.boundaryConditions, { name: "end", type: "fixed", nodeSet: "end", components: ["z"] }] }, twist)).toBe("accepted");
    }
  });

  test("a pin beside the middle of a wider hole slides along it", () => {
    for (const shift of [0, 0.05, 0.2, 0.5]) for (const arcs of [2, 3]) {
      const sleeve = quarterRing({ outer: joint - shift });
      const model = fitted({ ...sleeve, nodes: { coordinates: sleeve.nodes.coordinates.map((value, dof) => value + (dof % 3 === 0 ? shift : 0)) } }, quarterRing({ inner: joint, outer: rim, arcs, straightEnd: true }));
      expect(linearOutcome(model, [pull("pull", "inner.w1", 1000)])).toBe("singular-system");
    }
  });
});

/** The same mesh with the nodes joined that lie on each other, such as where a ring closes. */
function closed(model: OpenFEAModelJson): OpenFEAModelJson {
  const at = model.nodes.coordinates;
  const known = new Map<string, number>();
  const coordinates: number[] = [];
  const joined = Array.from({ length: at.length / 3 }, (_, node) => {
    const key = [0, 1, 2].map((axis) => Math.round(at[node * 3 + axis]! * 1e6) || 0).join(" ");
    if (!known.has(key)) { known.set(key, coordinates.length / 3); coordinates.push(...at.slice(node * 3, node * 3 + 3)); }
    return known.get(key)!;
  });
  return {
    ...model, nodes: { coordinates }, nodeSets: [], boundaryConditions: [],
    elementBlocks: model.elementBlocks.map((block) => ({ ...block, connectivity: block.connectivity.map((node) => joined[node]!) })),
    surfaceFacets: model.surfaceFacets!.map(({ id, element, elementFace, nodes }) => ({ id, element, elementFace, nodes: nodes.map((node) => joined[node]!) }))
  };
}

type RingShape = { radius: number; hole: number; beside?: number; around: number; skew?: number; twist?: number; taper?: number; top?: (x: number, y: number) => number };

/**
 * A ring around z whose hole can lie beside its middle, with its nodes unevenly
 * spaced around when it is skewed. Its mesh is twisted, outside as far as asked:
 * with all corners on straight lines along it, it would be a bar with flat sides.
 */
function ring({ radius, hole, beside = 0, around, skew = 0, twist = 1, taper = 0, top = () => height }: RingShape, mesh: Partial<Shape>): OpenFEAModelJson {
  return closed(quarterOf({
    divisions: [1, around, 2], ...mesh,
    map: (u, v, w) => {
      const angle = 2 * Math.PI * v + skew * Math.sin(2 * Math.PI * v) + skew * Math.sin(4 * Math.PI * v + 1) / 2 - skew * Math.sin(1) / 2 + (((1 - u) / 10 + twist * u) * w * Math.PI) / (2 * around);
      const [x, y] = [(1 - u) * (beside + hole * (1 - taper * w) * Math.cos(angle)) + u * radius * Math.cos(angle), ((1 - u) * hole * (1 - taper * w) + u * radius) * Math.sin(angle)];
      return [x, y, w * top(x, y)];
    }
  }));
}

describe.each(MESHES)("a ring that can turn ($order, straight: $straightEdges)", (mesh) => {
  /** Held along one line of its outside, like a door. */
  const hinged = (model: OpenFEAModelJson, radius: number): OpenFEAModelJson => {
    const at = model.nodes.coordinates;
    const nodes = Array.from({ length: at.length / 3 }, (_, node) => node).filter((node) => Math.hypot(at[node * 3]! - radius, at[node * 3 + 1]!) < 1e-6);
    return { ...model, nodeSets: [{ name: "hinge", nodes }], boundaryConditions: [{ name: "hinge", type: "fixed", nodeSet: "hinge", components: ["x", "y", "z"] }] };
  };
  const weight = (acceleration: Point): LoadJson => ({ name: "weight", type: "bodyGravity", acceleration });

  test("swings under its own weight, however thin it is", () => {
    for (const [hole, beside] of [[90, 5], [60, 20], [95, 0]] as const) for (const around of [8, 12, 16]) {
      const model = hinged(ring({ radius: 100, hole, beside, around, skew: 0.1, twist: 0 }, mesh), 100);
      expectRefused(model, [weight([0, -9810, 0])]);
      // It hangs from its hinge: the mesh is uneven, and the part is not.
      expect(linearOutcome(model, [weight([9810, 0, 0])])).toBe("accepted");
    }
  });

  test("hangs from its hinge in balance on the coarsest mesh, also with a hole that is no cylinder", () => {
    const shapes = [{ hole: 40, around: 6 }, { hole: 50, around: 6 }, { hole: 80, around: 8, skew: 0.15 }, { hole: 80, taper: 0.3, around: 8, skew: 0.15 }, { hole: 80, taper: 0.3, around: 6, skew: 0.1 }];
    for (const shape of shapes) {
      const model = ring({ radius: 100, twist: 0, ...shape }, mesh);
      expect(linearOutcome(hinged(model, 100), [weight([9810, 0, 0])])).toBe("accepted");
      expect(linearOutcome(hinged(model, 100), [weight([0, -9810, 0])])).toBe("singular-system");
    }
  });

  test("is not turned by a force across the rim of a thin plate", () => {
    for (const thickness of [2, 5]) for (const skew of [0.05, 0.12, -0.1]) for (const twist of [0.25, 0.5]) {
      const model = ring({ radius: 100, hole: 50, around: 12, skew, twist, top: () => thickness }, mesh);
      const held: OpenFEAModelJson = { ...hinged(model, 100), boundaryConditions: [{ name: "hinge", type: "fixed", nodeSet: "hinge", components: ["x", "y"] }, { name: "floor", type: "elasticSupport", surfaceSet: "w0", normalStiffness: 1000, tangentialStiffness: 0 }] };
      const across = (totalForce: Point): LoadJson => ({ name: "across", type: "surfaceForce", surfaceSet: "u1", totalForce });
      expect(linearOutcome(held, [across([1000, 0, 0])])).toBe("accepted");
      expect(linearOutcome(held, [across([0, 1000, 0])])).toBe("singular-system");
    }
  });

  test("is not turned by a force through its axis on a face with a curved rim", () => {
    const saddle = (across: number) => (_x: number, y: number) => 60 + across - Math.sqrt(across ** 2 - y ** 2);
    for (const across of [110, 130, 260]) for (const around of [7, 9, 12]) for (const skew of [0, 0.1]) {
      const model = ring({ radius: 100, hole: 50, around, skew, top: saddle(across) }, mesh);
      const seated: OpenFEAModelJson = { ...model, boundaryConditions: [{ name: "seat", type: "elasticSupport", surfaceSet: "u1", normalStiffness: 1000, tangentialStiffness: 0 }, { name: "floor", type: "elasticSupport", surfaceSet: "w0", normalStiffness: 1000, tangentialStiffness: 0 }] };
      for (const surfaceSet of ["u0", "w1"]) {
        expect(linearOutcome(seated, [{ name: "across", type: "surfaceForce", surfaceSet, totalForce: [1000, 0, 0] }])).toBe("accepted");
      }
      expect(linearOutcome(seated, [{ name: "beside", type: "remoteForce", surfaceSet: "w1", totalForce: [1000, 0, 0], remotePoint: [0, 5, 60] }])).toBe("singular-system");
    }
  });
});

test("a pressure pushes a thin curved wall outwards also where its facets lean far from their corners", () => {
  for (const [inner, arcs] of [[97, 3], [95, 2], [90, 1], [68, 1]] as const) {
    const model = quarterOf({ map: (u, v, w) => tube(inner, 100)(u, v, w * 87 / height), divisions: [1, arcs, 1] });
    const vector = assembleNodalLoadVector({ ...model, loads: [{ ...pressure, pressure: 1 }] }, ["pressure"]);
    for (const axis of [0, 1]) expect(vector.reduce((sum, value, dof) => sum + (dof % 3 === axis ? value : 0), 0) / (inner * 87)).toBeCloseTo(1, 2);
  }
});
