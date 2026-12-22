import { describe, expect, test } from "vitest";
import type { OpenFEAModelJson, SurfaceFacetJson, SurfaceSetJson } from "../src";
import {
  assembleNodalLoadVector,
  assembleNodalLoadVectorWithDiagnostics
} from "../src/loads";
import { extractBoundarySurfaceFacets, tet10Volume } from "../src/mesh";
import { elevateTet4MeshToTet10 } from "../src/mesh-elevate";
import { normalizeModelJson } from "../src/normalize";

const coordinates = [
  0, 0, 0,
  1, 0, 0,
  0, 1, 0,
  0, 0, 1
];

function baseModel(): OpenFEAModelJson {
  const model: OpenFEAModelJson = {
    schema: "opencae.model",
    schemaVersion: "0.2.0",
    nodes: { coordinates },
    materials: [
      {
        name: "steel",
        type: "isotropicLinearElastic",
        youngModulus: 210e9,
        poissonRatio: 0.3,
        density: 12
      }
    ],
    elementBlocks: [{ name: "solid", type: "Tet4", material: "steel", connectivity: [0, 1, 2, 3] }],
    nodeSets: [{ name: "tip", nodes: [1] }],
    elementSets: [{ name: "all", elements: [0] }],
    surfaceFacets: [],
    surfaceSets: [],
    boundaryConditions: [],
    loads: [],
    steps: []
  };
  model.surfaceFacets = extractBoundarySurfaceFacets(model);
  model.surfaceSets = [{ name: "sloped", facets: [0] }];
  return model;
}

describe("assembleNodalLoadVector", () => {
  test("assembles nodal force loads with matching total force", () => {
    const model = baseModel();
    model.loads = [{ name: "tipLoad", type: "nodalForce", nodeSet: "tip", vector: [1, 2, 3] }];

    const vector = assembleNodalLoadVector(model, ["tipLoad"]);

    expect(sumVector(vector)).toEqual([1, 2, 3]);
    expect(nodeForce(vector, 1)).toEqual([1, 2, 3]);
  });

  test("distributes surfaceForce by facet area while preserving requested total force", () => {
    const model = baseModel();
    model.loads = [{ name: "push", type: "surfaceForce", surfaceSet: "sloped", totalForce: [3, 6, 9] }];

    const { force, vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["push"]);

    expect(force).toBe(vector);
    expectApproxVector(sumVector(vector), [3, 6, 9]);
    expectApproxVector(diagnostics.totalAppliedForce, [3, 6, 9]);
    expect(diagnostics.totalAppliedForceMagnitude).toBeCloseTo(Math.hypot(3, 6, 9));
    expect(diagnostics.perLoad).toBe(diagnostics.loads);
    expect(diagnostics.perLoad[0]).toMatchObject({
      name: "push",
      type: "surfaceForce",
      surfaceArea: Math.sqrt(3) / 2,
      selectedArea: Math.sqrt(3) / 2,
      totalAppliedForceMagnitude: Math.hypot(3, 6, 9)
    });
    expect(diagnostics.perLoad[0]?.loadCentroid).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  test("assembles explicit-direction pressure as pressure times area times direction", () => {
    const model = baseModel();
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "sloped", pressure: 10, direction: [0, 0, -1] }];

    const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["pressure"]);

    expectApproxVector(sumVector(vector), [0, 0, -5 * Math.sqrt(3)]);
    expect(diagnostics.perLoad[0].surfaceArea).toBeCloseTo(Math.sqrt(3) / 2);
    expect(diagnostics.perLoad[0].selectedArea).toBeCloseTo(Math.sqrt(3) / 2);
  });

  test("pushes positive pressure into the material when no direction is given", () => {
    const model = baseModel();
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "sloped", pressure: 10 }];

    const vector = assembleNodalLoadVector(model, ["pressure"]);

    expectApproxVector(sumVector(vector), [-5, -5, -5]);
  });

  test("finds the inward side from the owning element, not from the facet's winding or stored normal", () => {
    const model = baseModel();
    const facet = model.surfaceFacets![0]!;
    model.surfaceFacets![0] = { ...facet, nodes: [facet.nodes[0]!, facet.nodes[2]!, facet.nodes[1]!], normal: facet.normal!.map((value) => -value) as [number, number, number] };
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "sloped", pressure: 10 }];

    expectApproxVector(sumVector(assembleNodalLoadVector(model, ["pressure"])), [-5, -5, -5]);
  });

  test("uniform pressure on a closed curved Tet10 is self-equilibrated and does the work -p dV", () => {
    const model = tet10Model();
    // Moving the midside node of edge (1,2) by d adds (dx + dy) / 6 to the volume of the unit element.
    model.nodes.coordinates[5 * 3] = 0.6;
    model.nodes.coordinates[5 * 3 + 1] = 0.6;
    const volume = 1 / 6 + (0.1 + 0.1) / 6;
    model.surfaceFacets = extractBoundarySurfaceFacets(model);
    model.surfaceSets = [{ name: "skin", facets: [0, 1, 2, 3] }];
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "skin", pressure: 7 }];

    const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["pressure"]);

    expect(diagnostics.errors).toEqual([]);
    for (const value of sumVector(vector)) expect(value).toBeCloseTo(0, 12);
    for (const value of momentAboutOrigin(model.nodes.coordinates, vector)) expect(value).toBeCloseTo(0, 12);
    // Virtual work of a uniform expansion u = x, for which dV = 3 V.
    const work = vector.reduce((sum, force, dof) => sum + force * model.nodes.coordinates[dof]!, 0);
    expect(work).toBeCloseTo(-7 * 3 * volume, 12);
  });

  test("integrates surface loads over the true area of curved Tri6 facets", () => {
    const radius = 2;
    const height = 3;
    const model = cylinderStripModel(radius, height, 4);
    const trueArea = Math.PI / 2 * radius * height;
    model.loads = [
      { name: "traction", type: "surfaceTraction", surfaceSet: "bore", traction: [0, 0, 5] },
      { name: "directed", type: "pressure", surfaceSet: "bore", pressure: 5, direction: [0, 0, 1] },
      { name: "pressure", type: "pressure", surfaceSet: "bore", pressure: 5 }
    ];
    // At 22.5 degrees per facet the quadratic arcs miss 2.5e-5 of the area; flat corner triangles miss 6.4e-3.
    const areaTolerance = 5e-5;

    const traction = assembleNodalLoadVectorWithDiagnostics(model, ["traction"]);
    expect(traction.diagnostics.errors).toEqual([]);
    expect(Math.abs(traction.diagnostics.perLoad[0]!.surfaceArea! / trueArea - 1)).toBeLessThan(areaTolerance);
    expect(Math.abs(sumVector(traction.vector)[2] / (5 * trueArea) - 1)).toBeLessThan(areaTolerance);
    const directed = assembleNodalLoadVector(model, ["directed"]);
    expect(Math.abs(sumVector(directed)[2] / (5 * trueArea) - 1)).toBeLessThan(areaTolerance);

    // True pressure is radial at every node, with the projected-area resultant.
    const pressure = assembleNodalLoadVector(model, ["pressure"]);
    expectApproxVector(sumVector(pressure), [-5 * radius * height, -5 * radius * height, 0]);
    let radial = 0;
    for (let node = 0; node < model.nodes.coordinates.length / 3; node += 1) {
      const angle = Math.atan2(model.nodes.coordinates[node * 3 + 1]!, model.nodes.coordinates[node * 3]!);
      const [fx, fy] = nodeForce(pressure, node);
      radial += fx * Math.cos(angle) + fy * Math.sin(angle);
    }
    expect(Math.abs(radial / (-5 * trueArea) - 1)).toBeLessThan(1e-4);
  });

  test("assembles bodyGravity from material density and Tet4 volume", () => {
    const model = baseModel();
    model.loads = [{ name: "gravity", type: "bodyGravity", acceleration: [0, 0, -9.81] }];

    const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["gravity"]);

    expect(diagnostics.perLoad[0].mass).toBeCloseTo(2);
    expectApproxVector(sumVector(vector), [0, 0, -19.62]);
    expectApproxVector(diagnostics.totalAppliedForce, [0, 0, -19.62]);
  });

  test("assembles bodyGravity on Tet10 with the consistent weights", () => {
    const model = baseModel();
    const elevated = elevateTet4MeshToTet10({ coordinates, elements: [[0, 1, 2, 3]] });
    model.nodes = { coordinates: elevated.coordinates };
    model.elementBlocks = [{ name: "solid", type: "Tet10", material: "steel", connectivity: elevated.elements[0]! as number[] }];
    model.surfaceFacets = extractBoundarySurfaceFacets(model);
    model.loads = [{ name: "gravity", type: "bodyGravity", acceleration: [0, 0, -9.81] }];
    // The solver assembles the normalized model, whose connectivity is a Uint32Array.
    const normalized = normalizeModelJson(model);
    if (!normalized.ok) throw new Error("model did not normalize");

    for (const input of [model, normalized.model]) {
      const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(input, ["gravity"]);

      expect(diagnostics.errors).toEqual([]);
      expectApproxVector(sumVector(vector), [0, 0, -19.62]);
      expectApproxVector(diagnostics.totalAppliedForce, [0, 0, -19.62]);
      for (const node of [0, 1, 2, 3]) expect(nodeForce(vector, node)[2]).toBeCloseTo(-19.62 * (-1 / 20), 10);
      for (const node of [4, 5, 6, 7, 8, 9]) expect(nodeForce(vector, node)[2]).toBeCloseTo(-19.62 / 5, 10);
    }
  });

  test("normalizes a non-unit pressure direction instead of scaling the load", () => {
    const model = baseModel();
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "sloped", pressure: 10, direction: [0, 0, -2] }];

    const { vector, diagnostics } = assembleNodalLoadVectorWithDiagnostics(model, ["pressure"]);

    expect(diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(vector), [0, 0, -5 * Math.sqrt(3)]);
  });

  test("rejects a zero pressure direction with a load error instead of a silent zero load", () => {
    const model = baseModel();
    model.loads = [{ name: "pressure", type: "pressure", surfaceSet: "sloped", pressure: 10, direction: [0, 0, 0] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["pressure"]);

    expect(result.diagnostics.errors).toContainEqual(
      expect.objectContaining({ code: "zero-pressure-direction", loadName: "pressure" })
    );
    expect(sumVector(result.vector)).toEqual([0, 0, 0]);
  });

  test("fails clearly when a surface load references a missing surface set", () => {
    const model = baseModel();
    model.loads = [{ name: "push", type: "surfaceForce", surfaceSet: "missing", totalForce: [1, 0, 0] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["push"]);

    expect(result.diagnostics.errors).toContainEqual(
      expect.objectContaining({ code: "missing-surface-set", loadName: "push" })
    );
    expect(() => assembleNodalLoadVector(model, ["push"])).toThrow(/missing surface set/i);
  });

  test("fails clearly when a selected surface has zero area", () => {
    const model = baseModel();
    const zeroFacet: SurfaceFacetJson = {
      id: 99,
      element: 0,
      elementFace: 0,
      nodes: [0, 1, 2],
      area: 0,
      normal: [0, 0, 1],
      center: [0, 0, 0]
    };
    const zeroSet: SurfaceSetJson = { name: "zero", facets: [99] };
    model.surfaceFacets = [zeroFacet];
    model.surfaceSets = [zeroSet];
    model.loads = [{ name: "push", type: "surfaceForce", surfaceSet: "zero", totalForce: [1, 0, 0] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["push"]);

    expect(result.diagnostics.errors).toContainEqual(
      expect.objectContaining({ code: "zero-surface-area", loadName: "push" })
    );
    expect(() => assembleNodalLoadVector(model, ["push"])).toThrow(/zero surface area/i);
  });

  test("integrates uniform surface traction and uses the consistent Tri6 load vector", () => {
    const model = tet10Model();
    model.surfaceFacets = [{
      id: 40,
      element: 0,
      elementFace: 3,
      nodes: [0, 1, 2, 4, 5, 6],
      area: 0.5,
      normal: [0, 0, 1],
      center: [1 / 3, 1 / 3, 0]
    }];
    model.surfaceSets = [{ name: "quadraticFace", facets: [40] }];
    model.loads = [{ name: "traction", type: "surfaceTraction", surfaceSet: "quadraticFace", traction: [20, -4, 8] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["traction"]);

    expect(result.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(result.vector), [10, -2, 4]);
    for (const node of [0, 1, 2]) expectApproxVector(nodeForce(result.vector, node), [0, 0, 0]);
    for (const node of [4, 5, 6]) expectApproxVector(nodeForce(result.vector, node), [10 / 3, -2 / 3, 4 / 3]);
    expect(result.diagnostics.perLoad).toHaveLength(1);
    expect(result.diagnostics.perLoad[0]).toMatchObject({
      distribution: "consistent_surface",
      surfaceArea: 0.5
    });
  });

  test("integrates Tet4 body-force density with exact resultant conservation", () => {
    const model = baseModel();
    model.schemaVersion = "0.3.0";
    model.loads = [{ name: "body", type: "bodyForceDensity", elementSet: "all", forceDensity: [12, -6, 3] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["body"]);

    expect(result.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(result.vector), [2, -1, 0.5]);
    for (const node of [0, 1, 2, 3]) expectApproxVector(nodeForce(result.vector, node), [0.5, -0.25, 0.125]);
    expect(result.diagnostics.perLoad[0]).toMatchObject({ volume: 1 / 6, distribution: "consistent_volume" });
  });

  test("does the exact virtual work of a Tet10 body force on every quadratic field", () => {
    const model = tet10Model();
    model.loads = [{ name: "body", type: "bodyForceDensity", elementSet: "all", forceDensity: [0, 0, 60] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["body"]);

    expect(result.diagnostics.errors).toEqual([]);
    expect(tet10Volume(model.nodes.coordinates, model.elementBlocks[0].connectivity)).toBeCloseTo(1 / 6, 12);
    expectApproxVector(sumVector(result.vector), [0, 0, 10]);
    for (const node of [0, 1, 2, 3]) expect(nodeForce(result.vector, node)[2]).toBeCloseTo(-10 / 20, 12);
    for (const node of [4, 5, 6, 7, 8, 9]) expect(nodeForce(result.vector, node)[2]).toBeCloseTo(10 / 5, 12);
    // Integrals of 1, x, x² and xy over the unit element are 1/6, 1/24, 1/60 and 1/120.
    const workOf = (field: (x: number, y: number) => number) => Array.from({ length: 10 }, (_, node) =>
      nodeForce(result.vector, node)[2] * field(model.nodes.coordinates[node * 3]!, model.nodes.coordinates[node * 3 + 1]!)
    ).reduce((sum, value) => sum + value, 0);
    expect(workOf((x) => x)).toBeCloseTo(60 / 24, 12);
    expect(workOf((x) => x * x)).toBeCloseTo(60 / 60, 12);
    expect(workOf((x, y) => x * y)).toBeCloseTo(60 / 120, 12);
  });

  test("distributes a remote force as an equilibrated six-component wrench", () => {
    const model = baseModel();
    model.schemaVersion = "0.3.0";
    model.loads = [{
      name: "remote",
      type: "remoteForce",
      surfaceSet: "sloped",
      totalForce: [4, -3, 7],
      remotePoint: [2, -1, 3]
    }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["remote"]);

    expect(result.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(result.vector), [4, -3, 7]);
    expectApproxVector(momentAboutOrigin(model.nodes.coordinates, result.vector), [2, -2, -2]);
    expect(result.diagnostics.perLoad[0]).toMatchObject({
      distribution: "area_weighted_minimum_norm",
      forceBalanceError: expect.any(Number),
      momentBalanceError: expect.any(Number)
    });
    expect(result.diagnostics.perLoad[0].forceBalanceError).toBeLessThan(1e-10);
    expect(result.diagnostics.perLoad[0].momentBalanceError).toBeLessThan(1e-10);
  });

  test("keeps remote-wrench equilibrium decisions invariant between m and mm geometry", () => {
    const meterModel = baseModel();
    meterModel.schemaVersion = "0.3.0";
    meterModel.loads = [{
      name: "remote",
      type: "remoteForce",
      surfaceSet: "sloped",
      totalForce: [4, -3, 7],
      remotePoint: [2, -1, 3]
    }];
    const millimeterModel = scaleModelGeometry(meterModel, 1000);

    const meter = assembleNodalLoadVectorWithDiagnostics(meterModel, ["remote"]);
    const millimeter = assembleNodalLoadVectorWithDiagnostics(millimeterModel, ["remote"]);
    expect(meter.diagnostics.errors).toEqual([]);
    expect(millimeter.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(meter.vector), sumVector(millimeter.vector));
    const meterMoment = momentAboutOrigin(meterModel.nodes.coordinates, meter.vector);
    const millimeterMomentInMeters = momentAboutOrigin(millimeterModel.nodes.coordinates, millimeter.vector).map((value) => value / 1000) as [number, number, number];
    expectApproxVector(millimeterMomentInMeters, meterMoment);
    expect(millimeter.diagnostics.perLoad[0].forceBalanceError).toBeCloseTo(meter.diagnostics.perLoad[0].forceBalanceError ?? 0, 12);
    expect(millimeter.diagnostics.perLoad[0].momentBalanceError).toBeCloseTo(meter.diagnostics.perLoad[0].momentBalanceError ?? 0, 12);
  });

  test("rejects rank-deficient remote-force selections", () => {
    const model = baseModel();
    model.schemaVersion = "0.3.0";
    model.surfaceFacets = [{
      id: 7,
      element: 0,
      elementFace: 0,
      nodes: [0, 1, 1],
      area: 1,
      normal: [0, 0, 1],
      center: [0.5, 0, 0]
    }];
    model.surfaceSets = [{ name: "line", facets: [7] }];
    model.loads = [{ name: "remote", type: "remoteForce", surfaceSet: "line", totalForce: [1, 0, 0], remotePoint: [0, 1, 0] }];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["remote"]);

    expect(result.diagnostics.errors).toContainEqual(expect.objectContaining({
      code: "degenerate-remote-selection",
      loadName: "remote"
    }));
  });

  test("assembles an equilibrated bonded-linear bolt preload pair", () => {
    const model = boltModel();

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["preload"]);

    expect(result.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(result.vector), [0, 0, 0]);
    expectApproxVector(momentAboutOrigin(model.nodes.coordinates, result.vector), [0, 0, 0]);
    expect(result.diagnostics.perLoad[0]).toMatchObject({
      distribution: "bonded_linear_preload",
      approximation: expect.stringMatching(/without contact, slip, or fastener stiffness/i)
    });
  });

  test("keeps bolt-preload equilibrium decisions invariant between m and mm geometry", () => {
    const meterModel = boltModel();
    const millimeterModel = scaleModelGeometry(meterModel, 1000);
    const meter = assembleNodalLoadVectorWithDiagnostics(meterModel, ["preload"]);
    const millimeter = assembleNodalLoadVectorWithDiagnostics(millimeterModel, ["preload"]);
    expect(meter.diagnostics.errors).toEqual([]);
    expect(millimeter.diagnostics.errors).toEqual([]);
    expectApproxVector(sumVector(meter.vector), [0, 0, 0]);
    expectApproxVector(sumVector(millimeter.vector), [0, 0, 0]);
    expect(millimeter.diagnostics.perLoad[0].forceBalanceError).toBeCloseTo(meter.diagnostics.perLoad[0].forceBalanceError ?? 0, 12);
    expect(millimeter.diagnostics.perLoad[0].momentBalanceError).toBeCloseTo(meter.diagnostics.perLoad[0].momentBalanceError ?? 0, 12);
  });

  test("rejects a bolt preload when face normals are not opposed", () => {
    const model = boltModel();
    model.surfaceFacets![1]!.normal = [0, 0, -1];

    const result = assembleNodalLoadVectorWithDiagnostics(model, ["preload"]);

    expect(result.diagnostics.errors).toContainEqual(expect.objectContaining({
      code: "bolt-preload-normals-not-opposed",
      loadName: "preload"
    }));
  });
});

function tet10Model(): OpenFEAModelJson {
  const model = baseModel();
  model.schemaVersion = "0.3.0";
  model.nodes.coordinates = [
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
    0.5, 0, 0,
    0.5, 0.5, 0,
    0, 0.5, 0,
    0, 0, 0.5,
    0.5, 0, 0.5,
    0, 0.5, 0.5
  ];
  model.elementBlocks = [{
    name: "solid",
    type: "Tet10",
    material: "steel",
    connectivity: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  }];
  model.elementSets = [{ name: "all", elements: [0] }];
  model.surfaceFacets = [];
  model.surfaceSets = [];
  return model;
}

/** Tri6 facets on a quarter cylinder about z, midside nodes on the circle, outward winding. */
function cylinderStripModel(radius: number, height: number, divisions: number): OpenFEAModelJson {
  const model = baseModel();
  const nodes: number[] = [];
  const at = (i: number, k: number) => i * 3 + k;
  for (let i = 0; i <= 2 * divisions; i += 1) {
    const angle = (i / (2 * divisions)) * (Math.PI / 2);
    for (let k = 0; k <= 2; k += 1) nodes.push(radius * Math.cos(angle), radius * Math.sin(angle), (k / 2) * height);
  }
  model.nodes = { coordinates: nodes };
  model.surfaceFacets = [];
  for (let i = 0; i < 2 * divisions; i += 2) {
    model.surfaceFacets.push(
      { id: i, element: 0, elementFace: 0, nodes: [at(i, 0), at(i + 2, 0), at(i + 2, 2), at(i + 1, 0), at(i + 2, 1), at(i + 1, 1)] },
      { id: i + 1, element: 0, elementFace: 0, nodes: [at(i, 0), at(i + 2, 2), at(i, 2), at(i + 1, 1), at(i + 1, 2), at(i, 1)] }
    );
  }
  model.surfaceSets = [{ name: "bore", facets: model.surfaceFacets.map((facet) => facet.id) }];
  return model;
}

function boltModel(): OpenFEAModelJson {
  return {
    ...baseModel(),
    schemaVersion: "0.3.0",
    nodes: {
      coordinates: [
        0, 0, 0,
        1, 0, 0,
        0, 1, 0,
        0, 0, 1,
        1, 0, 1,
        0, 1, 1,
        0, 0, 0.5
      ]
    },
    elementBlocks: [
      { name: "lower", type: "Tet4", material: "steel", connectivity: [0, 1, 2, 6] },
      { name: "upper", type: "Tet4", material: "steel", connectivity: [3, 4, 5, 6] }
    ],
    elementSets: [{ name: "all", elements: [0, 1] }],
    surfaceFacets: [
      { id: 20, element: 0, elementFace: 0, nodes: [0, 1, 2], area: 0.5, normal: [0, 0, -1], center: [1 / 3, 1 / 3, 0] },
      { id: 21, element: 1, elementFace: 0, nodes: [3, 4, 5], area: 0.5, normal: [0, 0, 1], center: [1 / 3, 1 / 3, 1] }
    ],
    surfaceSets: [
      { name: "lowerFace", facets: [20] },
      { name: "upperFace", facets: [21] }
    ],
    loads: [{
      name: "preload",
      type: "equivalentBoltPreload",
      surfaceSetA: "lowerFace",
      surfaceSetB: "upperFace",
      axis: [0, 0, 1],
      preloadForce: 900
    }]
  };
}

function scaleModelGeometry(source: OpenFEAModelJson, scale: number): OpenFEAModelJson {
  const model = JSON.parse(JSON.stringify(source)) as OpenFEAModelJson;
  model.nodes.coordinates = model.nodes.coordinates.map((value) => value * scale);
  model.surfaceFacets = model.surfaceFacets?.map((facet) => ({
    ...facet,
    ...(facet.area === undefined ? {} : { area: facet.area * scale * scale }),
    ...(facet.center === undefined ? {} : { center: facet.center.map((value) => value * scale) as [number, number, number] })
  }));
  model.loads = model.loads.map((load) => load.type === "remoteForce"
    ? { ...load, remotePoint: load.remotePoint.map((value) => value * scale) as [number, number, number] }
    : load);
  return model;
}

function nodeForce(vector: Float64Array, node: number): [number, number, number] {
  return [vector[node * 3], vector[node * 3 + 1], vector[node * 3 + 2]];
}

function sumVector(vector: Float64Array): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let index = 0; index < vector.length; index += 3) {
    sum[0] += vector[index];
    sum[1] += vector[index + 1];
    sum[2] += vector[index + 2];
  }
  return sum;
}

function momentAboutOrigin(coordinates: number[], vector: Float64Array): [number, number, number] {
  const moment: [number, number, number] = [0, 0, 0];
  for (let node = 0; node < coordinates.length / 3; node += 1) {
    const x = coordinates[node * 3];
    const y = coordinates[node * 3 + 1];
    const z = coordinates[node * 3 + 2];
    const fx = vector[node * 3];
    const fy = vector[node * 3 + 1];
    const fz = vector[node * 3 + 2];
    moment[0] += y * fz - z * fy;
    moment[1] += z * fx - x * fz;
    moment[2] += x * fy - y * fx;
  }
  return moment;
}

function expectApproxVector(actual: [number, number, number], expected: [number, number, number]): void {
  expect(actual[0]).toBeCloseTo(expected[0]);
  expect(actual[1]).toBeCloseTo(expected[1]);
  expect(actual[2]).toBeCloseTo(expected[2]);
}
