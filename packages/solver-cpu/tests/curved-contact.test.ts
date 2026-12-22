import type { OpenFEAModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveLinearBuckling, solveModalLinearTet, solveStaticLinearTetLoadCases, solveStaticNonlinear } from "../src";
import { assembly } from "./bar-model";
import { structuredModel, structuredTetMesh } from "./structured-mesh";

const E = 210_000;
const poissonRatio = 0.3;
const [bore, joint, rim, height] = [50, 75, 100, 40];

type LoadJson = OpenFEAModelJson["loads"][number];

type RingOptions = {
  /** Elements around the quarter ring; `shifted` moves their edges by half an element. */
  arcs: number;
  shifted?: boolean;
  /** Tilts the edges along the ring, so that facets no longer line up with its axis. */
  skew?: number;
  /** Growth of the radius per unit of height, at the joint. */
  taper?: number;
  held: "plane strain" | "outside" | "sides only";
};

/** A quarter of a ring from one radius to another, with its cut faces held by symmetry. */
function quarterRing(inner: number, outer: number, { arcs, shifted, skew = 0, taper = 0, held }: RingOptions): OpenFEAModelJson {
  const mesh = structuredTetMesh({
    divisions: [2, shifted ? arcs + 1 : arcs, 2],
    grading: [undefined, shifted ? [0, ...Array.from({ length: arcs }, (_, arc) => (arc + 0.5) / arcs), 1] : undefined, undefined],
    order: "Tet10",
    map: (u, v, w) => {
      const radius = inner + (outer - inner) * u + taper * height * w * (inner === joint ? 1 - u : u);
      const angle = (v + skew * Math.sin(Math.PI * v) * (w - 0.5)) * Math.PI / 2;
      return [radius * Math.cos(angle), radius * Math.sin(angle), height * w];
    }
  });
  return structuredModel(mesh, {
    material: { youngModulus: E, poissonRatio, density: 7.85e-9 },
    supports: [
      { nodes: mesh.nodesWhere(([, v]) => v === 1), components: ["x"] },
      { nodes: mesh.nodesWhere(([, v]) => v === 0), components: ["y"] },
      ...(held === "plane strain" ? [{ nodes: mesh.nodesWhere(() => true), components: ["z" as const] }] : []),
      ...(held === "outside" ? [{ nodes: mesh.nodesWhere(([u]) => u === 1), components: ["z" as const] }] : [])
    ],
    loads: []
  });
}

/** Two rings that touch at the joint, with the loads on the inner one. */
function rings(inner: RingOptions, outer: RingOptions, load: LoadJson, separation: boolean): OpenFEAModelJson {
  const parts = assembly([
    { prefix: "inner.", offset: [0, 0, 0], model: quarterRing(bore, joint, inner) },
    { prefix: "outer.", offset: [0, 0, 0], model: quarterRing(joint, rim, outer) }
  ]);
  const boundaryConditions: OpenFEAModelJson["boundaryConditions"] = parts.nodeSets.flatMap(({ name }) => {
    const [, prefix, index] = /^(.*\.)support-(\d)$/.exec(name) ?? [];
    return prefix ? [{ name, type: "fixed" as const, nodeSet: name, components: [(["x", "y", "z"] as const)[Number(index)]!] }] : [];
  });
  return {
    ...parts,
    boundaryConditions,
    loads: [load],
    meshConnections: [{ type: "contact", source: "inner.u1", target: "outer.u0", ...(separation ? { separation } : {}) }],
    steps: [{ name: "static", type: "staticLinear", boundaryConditions: boundaryConditions.map(({ name }) => name), loads: [load.name] }]
  };
}

const PRESSURE = 100;
const outwardPressure: LoadJson = { name: "load", type: "pressure", surfaceSet: "inner.u0", pressure: PRESSURE };
const alongTheAxis: LoadJson = { name: "load", type: "surfaceForce", surfaceSet: "inner.w1", totalForce: [0, 0, 1000] };

function solve(model: OpenFEAModelJson) {
  const boundaryConditions = model.boundaryConditions.map(({ name }) => name);
  if (model.meshConnections![0]!.separation) return solveStaticNonlinear(model, { boundaryConditions, loads: ["load"] });
  const batch = solveStaticLinearTetLoadCases(model, boundaryConditions, [{ id: "case", loadNames: ["load"] }]);
  return batch.ok ? { ok: true as const, ...batch.cases[0]! } : batch;
}

function solved(model: OpenFEAModelJson) {
  const outcome = solve(model);
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome;
}

/** Outward displacement of every node at the joint. */
function jointDisplacements(model: OpenFEAModelJson, displacement: Float64Array): number[] {
  const at = model.nodes.coordinates;
  return Array.from({ length: at.length / 3 }, (_, node) => node).flatMap((node) => {
    const [x, y] = [at[node * 3]!, at[node * 3 + 1]!];
    const radius = Math.hypot(x, y);
    return Math.abs(radius - joint) < 1e-6 ? [(displacement[node * 3]! * x + displacement[node * 3 + 1]! * y) / radius] : [];
  });
}

describe("contact between curved surfaces whose meshes do not match", () => {
  // Lamé: the two rings act as one thick tube, held in plane strain.
  const factor = PRESSURE * bore ** 2 / (rim ** 2 - bore ** 2);
  const expectedDisplacement = (1 + poissonRatio) / E * factor * ((1 - 2 * poissonRatio) * joint + rim ** 2 / joint);
  const expectedPressure = factor * (rim ** 2 / joint ** 2 - 1);

  function expectSolidTube(model: OpenFEAModelJson, displacementTolerance: number, pressureTolerance: number): void {
    const outcome = solved(model);
    if (!("nonlinear" in outcome.diagnostics)) throw new Error("Expected a contact solution.");
    const pair = outcome.diagnostics.nonlinear.contact!.pairs[0]!;
    expect(pair.areaInContact / pair.totalArea).toBeCloseTo(1, 6);
    expect(Math.abs(pair.maximumPressure / expectedPressure - 1)).toBeLessThan(pressureTolerance);
    for (const outward of jointDisplacements(model, outcome.result.displacement)) expect(Math.abs(outward / expectedDisplacement - 1)).toBeLessThan(displacementTolerance);
  }

  test.each([[8, 0.04, 0.2], [16, 0.02, 0.07]])("%i segments per circle carry the pressure of a solid tube", (segments, displacementTolerance, pressureTolerance) => {
    const ring = { arcs: segments / 4, held: "plane strain" } as const;
    expectSolidTube(rings(ring, { ...ring, shifted: true }, outwardPressure, true), displacementTolerance, pressureTolerance);
  });

  test("an edge the mesher kept straight is not a press fit", () => {
    const ring = { arcs: 4, held: "plane strain" } as const;
    const model = rings(ring, { ...ring, shifted: true }, outwardPressure, true);
    const coordinates = [...model.nodes.coordinates];
    const facets = new Map(model.surfaceFacets!.map((facet) => [facet.id, facet.nodes]));
    const onJoint = model.surfaceSets!.find(({ name }) => name === "outer.u0")!.facets.map((id) => facets.get(id)!);
    // The edge of the outer ring that bulges most, in the middle of the joint.
    const sides = onJoint.flatMap((nodes) => [0, 1, 2].map((side) => ({ ends: [nodes[side]!, nodes[(side + 1) % 3]!], middle: nodes[side + 3]! })));
    const middleOf = (ends: number[], axis: number) => (coordinates[ends[0]! * 3 + axis]! + coordinates[ends[1]! * 3 + axis]!) / 2;
    const bulge = ({ ends, middle }: (typeof sides)[number]) => Math.hypot(...[0, 1, 2].map((axis) => coordinates[middle * 3 + axis]! - middleOf(ends, axis)));
    const straightened = sides.filter(({ middle }) => coordinates[middle * 3 + 2] === height / 2).sort((a, b) => bulge(b) - bulge(a))[0]!;
    expect(bulge(straightened)).toBeGreaterThan(1);
    for (let axis = 0; axis < 3; axis += 1) coordinates[straightened.middle * 3 + axis] = middleOf(straightened.ends, axis);

    expectSolidTube({ ...model, nodes: { coordinates } }, 0.1, 0.35);
  });
});

describe("a sleeve that can slide along its joint", () => {
  const sleeve = { arcs: 3, skew: 0.15, held: "sides only" } as const;
  const housing = { arcs: 4, skew: -0.1, held: "outside" } as const;

  test.each([false, true])("is refused when the load pushes it out (may open: %s)", (separation) => {
    expect(solve(rings(sleeve, housing, alongTheAxis, separation))).toMatchObject({ ok: false, error: { code: separation ? "unconstrained" : "singular-system" } });
  });

  test.each([false, true])("stays where it is under pressure, with a warning (may open: %s)", (separation) => {
    const model = rings(sleeve, housing, outwardPressure, separation);
    const { result, diagnostics } = solved(model);
    expect(diagnostics.unconstrainedMotionWarning).toContain("free to move");
    const outward = jointDisplacements(model, result.displacement);
    const largest = Math.max(...outward);
    expect(Math.min(...outward)).toBeGreaterThan(0.9 * largest);
    // The sleeve gets shorter as it is squeezed, but does not travel.
    const along = result.displacement.filter((_, dof) => dof % 3 === 2 && dof < model.nodes.coordinates.length);
    expect(Math.max(...along.map(Math.abs))).toBeLessThan(largest);
  });

  test("is refused for vibration and buckling, which need every part held", () => {
    const model = rings(sleeve, housing, outwardPressure, false);
    const boundaryConditions = model.boundaryConditions.map(({ name }) => name);
    expect(solveModalLinearTet({ ...model, steps: [{ name: "modal", type: "modal", boundaryConditions, modeCount: 1 }] })).toMatchObject({ ok: false, error: { code: "insufficient-modal-constraints" } });
    expect(solveLinearBuckling(model, { boundaryConditions, loads: ["load"], modeCount: 1 })).toMatchObject({ ok: false, error: { code: "insufficient-buckling-constraints" } });
  });

  test("is held by a slight taper", () => {
    const taper = 0.03;
    const { diagnostics } = solved(rings({ ...sleeve, taper }, { ...housing, taper }, alongTheAxis, false));
    expect(diagnostics.unconstrainedMotionWarning).toBeUndefined();
  });
});
