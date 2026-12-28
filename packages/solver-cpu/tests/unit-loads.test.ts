import { describe, expect, test } from "vitest";
import type { LoadJson, OpenFEAModelJson } from "@openfea/core";
import { CORNER_STRESSES, solveStaticLinearTet, UnitLoads, type UnitField } from "../src";
import { assembly, barModel } from "./bar-model";
import { near, structuredModel, structuredTetMesh, type Point } from "./structured-mesh";

/** An eighth of a thick ring with curved edges, of steel and of a softer half, held at one end on an elastic bed. */
function ring(order: "Tet4" | "Tet10", { settles = false }: { settles?: boolean } = {}): OpenFEAModelJson {
  const mesh = structuredTetMesh({
    divisions: [2, 4, 2],
    order,
    map: (u, v, w) => [(0.04 + 0.02 * u) * Math.cos(v * Math.PI / 2), (0.04 + 0.02 * u) * Math.sin(v * Math.PI / 2), 0.03 * w]
  });
  const base = structuredModel(mesh, {
    material: { youngModulus: 210e9, poissonRatio: 0.3, density: 7850, yieldStrength: 250e6 },
    supports: [{ nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["x", "y", "z"] }],
    loads: []
  });
  const half = mesh.connectivity.length / 2;
  return {
    ...base,
    materials: [{ ...base.materials[0]!, thermalExpansion: 12e-6 }, { name: "soft", type: "isotropicLinearElastic", youngModulus: 70e9, poissonRatio: 0.34, density: 2700, yieldStrength: 95e6, thermalExpansion: 23e-6 }],
    elementBlocks: [
      { ...base.elementBlocks[0]!, name: "first", connectivity: mesh.connectivity.slice(0, half) },
      { ...base.elementBlocks[0]!, name: "second", material: "soft", connectivity: mesh.connectivity.slice(half) }
    ],
    nodeSets: [...base.nodeSets, { name: "settling", nodes: mesh.nodesWhere(([u, v, w]) => near(u, 1) && near(v, 1) && near(w, 0)) }],
    boundaryConditions: [
      ...base.boundaryConditions,
      { name: "bed", type: "elasticSupport", surfaceSet: "u1", normalStiffness: 5e10, tangentialStiffness: 1e10 },
      ...(settles ? [{ name: "settles", type: "prescribedDisplacement" as const, nodeSet: "settling", component: "z" as const, value: 4e-6 }] : [])
    ]
  };
}

const force = (name: string, totalForce: Point, surfaceSet = "v1"): LoadJson => ({ name, type: "surfaceForce", surfaceSet, totalForce });
const weight = (name: string, forceDensity: Point): LoadJson => ({ name, type: "bodyForceDensity", elementSet: "all", forceDensity });

/** The three axes that any direction of a load is made of. */
const axes = (make: (name: string, direction: Point) => LoadJson, name: string): LoadJson[] => [make(`${name}x`, [1, 0, 0]), make(`${name}y`, [0, 1, 0]), make(`${name}z`, [0, 0, 1])];

function heldBy({ boundaryConditions }: OpenFEAModelJson): string[] {
  return boundaryConditions.map(({ name }) => name);
}

/** The largest difference of two fields, relative to the largest value of the second. */
function difference(found: ArrayLike<number>, reference: ArrayLike<number>): number {
  expect(found.length).toBe(reference.length);
  let [largest, scale] = [0, 0];
  for (let index = 0; index < reference.length; index += 1) {
    largest = Math.max(largest, Math.abs(found[index]! - reference[index]!));
    scale = Math.max(scale, Math.abs(reference[index]!));
  }
  expect(scale).toBeGreaterThan(0);
  return largest / scale;
}

const vonMisesOf = (field: UnitField) => Float64Array.from({ length: field.cornerStress.length / CORNER_STRESSES }, (_, corner) => {
  const [xy, yz, ...shear] = field.cornerStress.subarray(corner * CORNER_STRESSES, (corner + 1) * CORNER_STRESSES);
  return Math.sqrt((xy! ** 2 + yz! ** 2 + (xy! + yz!) ** 2) / 2 + 3 * shear.reduce((sum, value) => sum + value ** 2, 0));
});

/** Adds up unit loads and compares with a solve of the loads as they are, in the units of a result. */
function compare(model: OpenFEAModelJson, unitLoads: LoadJson[], factors: number[], loads: LoadJson[]) {
  const held = heldBy(model);
  const units = { ...model, loads: unitLoads };
  const created = UnitLoads.create(units, held);
  if (!created.ok) throw new Error(created.error.message);
  const fieldOf = (solved: ReturnType<UnitLoads["solve"]>) => {
    if (!solved.ok) throw new Error(solved.error.message);
    return solved.field;
  };
  const base = created.loads.base();
  const fields = unitLoads.map(({ name }) => fieldOf(created.loads.solve([name])));
  const terms = [...fields.map((field, index) => ({ field, factor: factors[index]! })), ...(base ? [{ field: fieldOf(base), factor: 1 }] : [])];
  const added = Object.fromEntries((["displacement", "cornerStress", "surfaceStress"] as const).map((key) => [
    key, terms[0]!.field[key].map((_, index) => terms.reduce((sum, { field, factor }) => sum + factor * field[key][index]!, 0))
  ])) as UnitField;

  const direct = solveStaticLinearTet({ ...model, loads, steps: [{ name: "static", type: "staticLinear", boundaryConditions: held, loads: loads.map(({ name }) => name) }] }, { method: "sparse" });
  if (!direct.ok) throw new Error(direct.error.message);
  const { coreResult, displacement } = direct.result;
  const field = (id: string) => coreResult!.fields.find((candidate) => candidate.id === id)!;
  const corners = vonMisesOf(added);
  const perElement = corners.length / field("stress-von-mises-element").values.length;
  created.loads.dispose();
  return {
    hasBase: base !== undefined,
    surfaceNodes: created.loads.surfaceMesh.nodeMap,
    runNodes: coreResult!.surfaceMesh!.nodeMap,
    displacement: difference(added.displacement, displacement.map((value) => value * (model.coordinateSystem?.solverUnits === "mm-N-s-MPa" ? 1 : 1000))),
    elementPeaks: difference(field("stress-von-mises-element").values.map((_, element) => Math.max(...corners.subarray(element * perElement, (element + 1) * perElement))), field("stress-von-mises-element").values),
    surfaceStress: difference(added.surfaceStress, field("stress-surface").tensorValues!)
  };
}

const UP: Point = [0, 0, 1];
const TURNED: Point = [0.48, -0.6, 0.64];
const times = (vector: Point, factor: number) => vector.map((value) => value * factor) as Point;

describe.each(["Tet4", "Tet10"] as const)("unit loads added up on %s elements equal a solve", (order) => {
  const push = axes((name, direction) => force(name, direction), "push");
  test.each<[string, LoadJson[], number[], LoadJson[], { settles?: boolean }?]>([
    ["one load", push, [0, 0, 900], [force("push", times(UP, 900))]],
    ["a turned load", push, times(TURNED, 1_400), [force("push", times(TURNED, 1_400))]],
    [
      "two loads",
      [...push, { name: "bore", type: "pressure", surfaceSet: "u0", pressure: 1 }],
      [...times(TURNED, -700), 3e6],
      [force("push", times(TURNED, -700)), { name: "bore", type: "pressure", surfaceSet: "u0", pressure: 3e6 }]
    ],
    ["own weight beside a load", [...push, ...axes(weight, "weight")], [0, 0, 20, ...times(TURNED, 77e3)], [force("push", [0, 0, 20]), weight("weight", times(TURNED, 77e3))]],
    ["a load beside a support that is moved", push, times(TURNED, 1_400), [force("push", times(TURNED, 1_400))], { settles: true }],
    [
      "a change of temperature, a bearing load and a remote force",
      [
        { name: "warm", type: "temperature", temperature: 21, referenceTemperature: 20 },
        { name: "pin", type: "bearingLoad", surfaceSet: "u0", totalForce: [0.6, 0.8, 0] },
        ...axes((name, totalForce) => ({ name, type: "remoteForce", surfaceSet: "v1", totalForce, remotePoint: [0, 0.05, 0.2] }), "remote")
      ],
      [35, 5_000, ...times(TURNED, 60)],
      [
        { name: "warm", type: "temperature", temperature: 55, referenceTemperature: 20 },
        { name: "pin", type: "bearingLoad", surfaceSet: "u0", totalForce: [3_000, 4_000, 0] },
        { name: "remote", type: "remoteForce", surfaceSet: "v1", totalForce: times(TURNED, 60), remotePoint: [0, 0.05, 0.2] }
      ]
    ]
  ])("%s", (_name, unitLoads, factors, loads, options) => {
    const found = compare(ring(order, options), unitLoads, factors, loads);
    expect(found.hasBase).toBe(options?.settles === true);
    expect(found.surfaceNodes).toEqual(found.runNodes);
    // Measured: at most 7e-14. A thin plate of 100,000 unknowns has 3e-11.
    expect(found.displacement).toBeLessThan(1e-10);
    expect(found.elementPeaks).toBeLessThan(1e-10);
    expect(found.surfaceStress).toBeLessThan(1e-10);
  });
});

describe("unit loads", () => {
  test("equal a solve in millimetres where bodies of their own mesh are tied", () => {
    const part = (cells: number) => barModel({ size: [20, 10, 10], cells: [2, cells, cells] });
    const parts = assembly([{ prefix: "base.", offset: [0, 0, 0], model: part(2) }, { prefix: "top.", offset: [20, 0, 0], model: part(3) }]);
    const model: OpenFEAModelJson = {
      ...parts,
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      meshConnections: [{ type: "tie", source: "top.left", target: "base.right" }]
    };
    const pull = (name: string, direction: Point) => force(name, direction, "top.right");
    const found = compare(model, axes(pull, "pull"), times(TURNED, 500), [pull("pull", times(TURNED, 500))]);
    expect(Math.max(found.displacement, found.elementPeaks, found.surfaceStress)).toBeLessThan(1e-9);
  });

  test("take loads of another model of the same mesh, and refuse those of another mesh", () => {
    const model = ring("Tet10");
    const created = UnitLoads.create({ ...model, loads: [force("one", UP)] }, heldBy(model));
    if (!created.ok) throw new Error(created.error.message);
    const [one, other] = [created.loads.solve(["one"]), created.loads.solve(["later"], { ...model, loads: [force("later", times(UP, 2))] })];
    if (!one.ok || !other.ok) throw new Error("not solved");
    expect(difference(other.field.displacement, one.field.displacement.map((value) => 2 * value))).toBeLessThan(1e-12);
    expect(created.loads.solve(["one"], { ...ring("Tet4"), loads: [force("one", UP)] })).toMatchObject({ ok: false, error: { code: "other-mesh" } });
    created.loads.dispose();
  });

  test("are refused where loads may only balance together, and past the size asked for", () => {
    const model = { ...ring("Tet10"), loads: [force("one", UP)] };
    const loose = { ...model, boundaryConditions: model.boundaryConditions.map((condition) => (condition.type === "fixed" ? { ...condition, components: ["z" as const] } : condition)).filter(({ type }) => type === "fixed") };
    expect(UnitLoads.create(loose, heldBy(loose))).toMatchObject({ ok: false, error: { code: "singular-system" } });
    expect(UnitLoads.create(model, heldBy(model), { maxDofs: 30 })).toMatchObject({ ok: false, error: { code: "max-dofs-exceeded" } });
  });
});
