import { describe, expect, test } from "vitest";
import type { BodyGravityLoadJson, DynamicLinearStepJson } from "../src/model-json";
import { extractBoundarySurfaceFacets } from "../src/mesh";
import { MAX_MODE_COUNT } from "../src/model-json";
import { preflightCoreModel, validateModelJson } from "../src/validation";
import { createSingleTetModel, createTwoTetModel } from "./fixtures";

describe("validateModelJson", () => {
  test("accepts a valid single-tet model", () => {
    expect(validateModelJson(createSingleTetModel())).toEqual({
      ok: true,
      errors: [],
      warnings: []
    });
  });

  test("validates elastic-support boundary conditions (plan 036 R1.5)", () => {
    const base = createSingleTetModel();
    const surfaceFacets = extractBoundarySurfaceFacets(base);
    const withElastic = (condition: Record<string, unknown>, stepType: "staticLinear" | "steadyStateThermal" = "staticLinear") => ({
      ...base,
      schemaVersion: "0.4.0" as const,
      surfaceFacets,
      surfaceSets: [{ name: "base", facets: [surfaceFacets[0]!.id] }],
      boundaryConditions: [{ name: "foundation", type: "elasticSupport", surfaceSet: "base", normalStiffness: 1e8, tangentialStiffness: 5e7, ...condition }],
      steps: [stepType === "staticLinear"
        ? { name: "static", type: "staticLinear", boundaryConditions: ["foundation"], loads: base.loads.map((load) => load.name) }
        : { name: "thermal", type: "steadyStateThermal", boundaryConditions: ["foundation"], loads: [] }]
    });
    expect(validateModelJson(withElastic({})).ok).toBe(true);
    expect(validateModelJson(withElastic({ tangentialStiffness: 0 })).ok).toBe(true);
    const codes = (model: unknown) => validateModelJson(model).errors.map((error) => error.code);
    expect(codes(withElastic({ normalStiffness: 0, tangentialStiffness: 0 }))).toContain("invalid-elastic-support-stiffness");
    expect(codes(withElastic({ normalStiffness: -1 }))).toContain("invalid-elastic-support-stiffness");
    expect(codes(withElastic({ surfaceSet: "missing" }))).toContain("missing-surface-set-reference");
    expect(codes(withElastic({}, "steadyStateThermal"))).toContain("elastic-support-thermal-step");
  });

  test("accepts a valid two-tet model", () => {
    expect(validateModelJson(createTwoTetModel()).ok).toBe(true);
  });

  test("rejects invalid schema and schemaVersion", () => {
    const model = { ...createSingleTetModel(), schema: "wrong", schemaVersion: "9" };
    const report = validateModelJson(model);

    expect(report.ok).toBe(false);
    expect(report.errors.map((issue) => issue.code)).toEqual([
      "invalid-schema",
      "invalid-schema-version"
    ]);
  });

  test("rejects invalid node coordinates", () => {
    const model = createSingleTetModel();
    model.nodes.coordinates = [0, 0, 0, Number.NaN];

    const report = validateModelJson(model);

    expect(report.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["invalid-node-coordinate-length", "invalid-node-coordinate"])
    );
  });

  test("rejects invalid materials and duplicate material names", () => {
    const model = createSingleTetModel();
    model.materials = [
      {
        name: "steel",
        type: "isotropicLinearElastic",
        youngModulus: -1,
        poissonRatio: 0.5
      },
      {
        name: "steel",
        type: "isotropicLinearElastic",
        youngModulus: 1,
        poissonRatio: 0.3
      }
    ];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("invalid-young-modulus");
    expect(codes).toContain("invalid-poisson-ratio");
    expect(codes).toContain("duplicate-material-name");
  });

  test("rejects invalid Tet4 connectivity", () => {
    const model = createSingleTetModel();
    model.elementBlocks[0].connectivity = [0, 1, 1, 8, 2];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("invalid-connectivity-length");
    expect(codes).toContain("duplicate-tet-node");
    expect(codes).toContain("node-index-out-of-range");
  });

  test("rejects oversized or duplicate surface-facet interpolation nodes", () => {
    const model = createSingleTetModel();
    const facets = extractBoundarySurfaceFacets(model);
    const first = facets[0]!;
    model.surfaceFacets = [{ ...first, nodes: [...first.nodes, first.nodes[0]!] }];
    const codes = validateModelJson(model).errors.map((issue) => issue.code);
    expect(codes).toContain("invalid-surface-facet-nodes");
    const duplicateModel = createSingleTetModel();
    duplicateModel.surfaceFacets = [{ ...first, nodes: [first.nodes[0]!, first.nodes[1]!, first.nodes[0]!] }];
    expect(validateModelJson(duplicateModel).errors.map((issue) => issue.code)).toContain("duplicate-surface-facet-node");
  });

  test("rejects non-integer Tet4 connectivity and missing materials", () => {
    const model = createSingleTetModel();
    model.elementBlocks[0].material = "missing";
    model.elementBlocks[0].connectivity = [0, 1, 2, 1.5];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("missing-material-reference");
    expect(codes).toContain("node-index-not-integer");
  });

  test("rejects invalid node sets and element sets", () => {
    const model = createSingleTetModel();
    model.nodeSets = [{ name: "badNodes", nodes: [0, 0, 99] }];
    model.elementSets = [{ name: "badElements", elements: [0, 0, 9] }];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("duplicate-node-set-index");
    expect(codes).toContain("node-set-index-out-of-range");
    expect(codes).toContain("duplicate-element-set-index");
    expect(codes).toContain("element-set-index-out-of-range");
  });

  test("rejects invalid boundary conditions", () => {
    const model = createSingleTetModel();
    model.boundaryConditions = [
      {
        name: "badFixed",
        type: "fixed",
        nodeSet: "missingNodes",
        components: ["x", "q"]
      },
      {
        name: "badValue",
        type: "prescribedDisplacement",
        nodeSet: "fixedNodes",
        component: "z",
        value: Number.POSITIVE_INFINITY
      }
    ];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("missing-node-set-reference");
    expect(codes).toContain("invalid-component");
    expect(codes).toContain("invalid-prescribed-displacement-value");
  });

  test("rejects thermal features declared under pre-0.4 schema versions", () => {
    const model = createSingleTetModel();
    model.schemaVersion = "0.1.0";
    model.materials[0] = { ...model.materials[0]!, thermalConductivity: 45 };
    model.boundaryConditions = [{ name: "temperature", type: "prescribedTemperature", nodeSet: "fixedNodes", value: 20 }];
    model.loads = [{ name: "flux", type: "surfaceHeatFlux", surfaceSet: "loadedSurface", flux: 100 }];
    model.steps = [{ name: "thermal", type: "steadyStateThermal", boundaryConditions: ["temperature"], loads: ["flux"] }];

    const report = validateModelJson(model);
    expect(report.ok).toBe(false);
    expect(report.errors.filter((issue) => issue.code === "thermal-feature-requires-schema-0.4.0")).toHaveLength(3);
  });

  test("accepts fixed boundary conditions that resolve nodes from a surface set", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      surfaceFacets: [
        {
          id: 10,
          element: 0,
          elementFace: 3,
          nodes: [0, 2, 1],
          area: 0.5,
          normal: [0, 0, 1],
          center: [1 / 3, 1 / 3, 0]
        }
      ],
      surfaceSets: [{ name: "fixedFace", facets: [10] }],
      boundaryConditions: [
        {
          name: "fixedSupport",
          type: "fixed",
          surfaceSet: "fixedFace",
          components: ["x", "y", "z"]
        }
      ],
      steps: [
        {
          name: "loadStep",
          type: "staticLinear",
          boundaryConditions: ["fixedSupport"],
          loads: ["tipLoad"]
        }
      ]
    };

    expect(validateModelJson(model).ok).toBe(true);
  });

  test("rejects fixed boundary conditions with both or neither nodeSet and surfaceSet", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      surfaceFacets: [
        {
          id: 10,
          element: 0,
          elementFace: 3,
          nodes: [0, 2, 1],
          area: 0.5,
          normal: [0, 0, 1],
          center: [1 / 3, 1 / 3, 0]
        }
      ],
      surfaceSets: [{ name: "fixedFace", facets: [10] }],
      boundaryConditions: [
        {
          name: "badBoth",
          type: "fixed",
          nodeSet: "fixedNodes",
          surfaceSet: "fixedFace",
          components: ["x", "y", "z"]
        },
        {
          name: "badNeither",
          type: "fixed",
          components: ["x", "y", "z"]
        },
        {
          name: "badMissingSurface",
          type: "fixed",
          surfaceSet: "missingFace",
          components: ["x", "y", "z"]
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("exclusive-boundary-selection");
    expect(codes).toContain("missing-boundary-selection");
    expect(codes).toContain("missing-surface-set-reference");
  });

  test("rejects invalid loads", () => {
    const model = createSingleTetModel();
    model.loads = [
      {
        name: "badLoad",
        type: "nodalForce",
        nodeSet: "missingNodes",
        vector: [0, Number.NaN, 1]
      }
    ];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("missing-node-set-reference");
    expect(codes).toContain("invalid-load-vector");
  });

  test("rejects invalid static step references", () => {
    const model = createSingleTetModel();
    model.steps = [
      {
        name: "badStep",
        type: "staticLinear",
        boundaryConditions: ["missingBc"],
        loads: ["missingLoad"]
      }
    ];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("missing-boundary-condition-reference");
    expect(codes).toContain("missing-load-reference");
  });

  test("rejects a zero pressure direction instead of permitting a silent zero load", () => {
    const model = createSingleTetModel();
    model.surfaceFacets = extractBoundarySurfaceFacets(model);
    model.surfaceSets = [{ name: "face", facets: model.surfaceFacets.map((facet) => facet.id) }];
    model.loads = [{
      name: "pressurePush",
      type: "pressure",
      surfaceSet: "face",
      pressure: 100,
      direction: [0, 0, 0]
    }];
    model.steps = [{
      name: "loadStep",
      type: "staticLinear",
      boundaryConditions: ["fixedSupport", "settlement"],
      loads: ["pressurePush"]
    }];

    const report = validateModelJson(model);

    expect(report.ok).toBe(false);
    expect(report.errors.map((issue) => issue.code)).toContain("zero-pressure-direction");
  });

  test("accepts v0.2.0 models with surface loads and dynamic steps", () => {
    const dynamicStep: DynamicLinearStepJson = {
      name: "transient",
      type: "dynamicLinear",
      boundaryConditions: ["fixedSupport"],
      loads: ["surfacePush", "pressurePush"],
      startTime: 0,
      endTime: 0.1,
      timeStep: 0.01,
      outputInterval: 0.02,
      loadProfile: "quasi_static",
      dampingRatio: 0.02
    };
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      materials: [
        {
          ...createSingleTetModel().materials[0],
          density: 7850
        }
      ],
      surfaceFacets: [
        {
          id: 10,
          element: 0,
          elementFace: 0,
          nodes: [1, 2, 3],
          area: Math.sqrt(3) / 2,
          normal: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
          center: [1 / 3, 1 / 3, 1 / 3],
          sourceFaceId: "base"
        }
      ],
      surfaceSets: [
        {
          name: "baseFace",
          facets: [10]
        }
      ],
      loads: [
        ...createSingleTetModel().loads,
        {
          name: "surfacePush",
          type: "surfaceForce",
          surfaceSet: "baseFace",
          totalForce: [0, 0, -25]
        },
        {
          name: "pressurePush",
          type: "pressure",
          surfaceSet: "baseFace",
          pressure: 100,
          direction: [0, 0, -1]
        }
      ],
      steps: [
        ...createSingleTetModel().steps,
        dynamicStep
      ],
      coordinateSystem: {
        solverUnits: "m-N-s-Pa",
        renderCoordinateSpace: "display_model"
      },
      meshProvenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-sparse-tet",
        resultSource: "computed",
        meshSource: "actual_volume_mesh"
      }
    };

    expect(validateModelJson(model).ok).toBe(true);
  });

  test("accepts a bodyGravity load referenced by a static step", () => {
    const gravity: BodyGravityLoadJson = {
      name: "gravity",
      type: "bodyGravity",
      acceleration: [0, 0, -9.81]
    };
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      loads: [gravity],
      steps: [
        {
          name: "gravityStep",
          type: "staticLinear",
          boundaryConditions: ["fixedSupport"],
          loads: ["gravity"]
        }
      ]
    };

    expect(validateModelJson(model).ok).toBe(true);
  });

  test("accepts schema 0.3 advanced load primitives on supported steps", () => {
    const model = createSingleTetModel();
    model.schemaVersion = "0.3.0";
    model.materials = [{ ...model.materials[0], density: 7850 }];
    model.elementSets = [{ name: "body", elements: [0] }];
    model.surfaceFacets = extractBoundarySurfaceFacets(model);
    model.surfaceSets = [
      { name: "faceA", facets: [0] },
      { name: "faceB", facets: [1] }
    ];
    model.loads = [
      { name: "traction", type: "surfaceTraction", surfaceSet: "faceA", traction: [1000, 0, 0] },
      { name: "bodyForce", type: "bodyForceDensity", elementSet: "body", forceDensity: [0, 0, -100] },
      { name: "remote", type: "remoteForce", surfaceSet: "faceA", totalForce: [10, 0, 0], remotePoint: [0, 0, 2] },
      { name: "preload", type: "equivalentBoltPreload", surfaceSetA: "faceA", surfaceSetB: "faceB", axis: [0, 0, 1], preloadForce: 500 }
    ];
    model.steps = [
      {
        name: "static",
        type: "staticLinear",
        boundaryConditions: ["fixedSupport"],
        loads: ["traction", "bodyForce", "remote", "preload"]
      },
      {
        name: "dynamic",
        type: "dynamicLinear",
        boundaryConditions: ["fixedSupport"],
        loads: ["traction", "bodyForce", "remote"],
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.01,
        outputInterval: 0.02,
        loadProfile: "ramp"
      }
    ];

    expect(validateModelJson(model).ok).toBe(true);
  });

  test("requires schema 0.3 for advanced loads and rejects dynamic bolt preload", () => {
    const model = createSingleTetModel();
    model.schemaVersion = "0.2.0";
    model.surfaceFacets = extractBoundarySurfaceFacets(model);
    model.surfaceSets = [
      { name: "faceA", facets: [0] },
      { name: "faceB", facets: [1] }
    ];
    model.loads = [{
      name: "preload",
      type: "equivalentBoltPreload",
      surfaceSetA: "faceA",
      surfaceSetB: "faceB",
      axis: [0, 0, 1],
      preloadForce: 500
    }];
    model.steps = [{
      name: "dynamic",
      type: "dynamicLinear",
      boundaryConditions: ["fixedSupport"],
      loads: ["preload"],
      startTime: 0,
      endTime: 0.1,
      timeStep: 0.01,
      outputInterval: 0.02,
      loadProfile: "step"
    }];

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("advanced-load-requires-schema-0.3.0");
    expect(codes).toContain("bolt-preload-static-only");
  });

  test("normalizes legacy v0.1.0 models while validation still accepts them", () => {
    const report = validateModelJson(createSingleTetModel());

    expect(report.ok).toBe(true);
  });

  test("accepts canonical half_sine dynamic load profiles", () => {
    const model = createSingleTetModel();
    model.materials = [{ ...model.materials[0], density: 7850 }];
    model.steps = [
      {
        name: "transient",
        type: "dynamicLinear",
        boundaryConditions: ["fixedSupport"],
        loads: ["tipLoad"],
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.01,
        outputInterval: 0.02,
        loadProfile: "half_sine"
      }
    ];

    const report = validateModelJson(model);

    expect(report.ok).toBe(true);
  });

  test("rejects empty node and surface sets", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      nodeSets: [{ name: "emptyNodes", nodes: [] }],
      surfaceFacets: [
        {
          id: 1,
          element: 0,
          elementFace: 0,
          nodes: [0, 1, 2]
        }
      ],
      surfaceSets: [{ name: "emptySurface", facets: [] }]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("empty-node-set");
    expect(codes).toContain("empty-surface-set");
  });

  test("rejects orphan surface facets and missing surface load references", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      surfaceFacets: [
        {
          id: 1,
          element: 99,
          elementFace: 0,
          nodes: [0, 1, 2]
        }
      ],
      surfaceSets: [{ name: "badSurface", facets: [1, 2] }],
      loads: [
        {
          name: "badSurfaceForce",
          type: "surfaceForce",
          surfaceSet: "missingSurface",
          totalForce: [0, 0, -1]
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("surface-facet-element-out-of-range");
    expect(codes).toContain("surface-set-facet-missing");
    expect(codes).toContain("missing-surface-set-reference");
  });

  test("rejects surface facet node indices outside the mesh node range", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      surfaceFacets: [
        {
          id: 1,
          element: 0,
          elementFace: 0,
          nodes: [0, 1, 99]
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("surface-facet-node-out-of-range");
  });

  test("rejects invalid dynamic step time ranges and intervals", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      materials: [
        {
          ...createSingleTetModel().materials[0],
          density: 7850
        }
      ],
      steps: [
        {
          name: "badTransient",
          type: "dynamicLinear",
          boundaryConditions: ["fixedSupport"],
          loads: ["tipLoad"],
          startTime: 1,
          endTime: 1,
          timeStep: 0,
          outputInterval: -1,
          loadProfile: "step"
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("invalid-dynamic-time-range");
    expect(codes).toContain("invalid-dynamic-time-step");
    expect(codes).toContain("invalid-dynamic-output-interval");
  });

  test("rejects invalid coordinate render spaces", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      coordinateSystem: {
        solverUnits: "m-N-s-Pa",
        renderCoordinateSpace: "cad"
      }
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("invalid-render-coordinate-space");
  });

  test("rejects disconnected bodies without mesh connection metadata", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      nodes: {
        coordinates: [
          ...createSingleTetModel().nodes.coordinates,
          10, 0, 0,
          11, 0, 0,
          10, 1, 0,
          10, 0, 1
        ]
      },
      elementBlocks: [
        {
          name: "solid",
          type: "Tet4",
          material: "steel",
          connectivity: [0, 1, 2, 3, 4, 5, 6, 7]
        }
      ],
      elementSets: [{ name: "allElements", elements: [0, 1] }]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("disconnected-bodies-without-connections");

    const surfaceFacets = extractBoundarySurfaceFacets(model);
    const sourceFacet = surfaceFacets.find((facet) => facet.element === 0)!;
    const targetFacet = surfaceFacets.find((facet) => facet.element === 1)!;
    const withTie = {
      ...model,
      surfaceFacets,
      surfaceSets: [
        { name: "bodyAInterface", facets: [sourceFacet.id] },
        { name: "bodyBInterface", facets: [targetFacet.id] }
      ],
      meshConnections: [{ type: "tie" as const, source: "bodyAInterface", target: "bodyBInterface" }]
    };
    expect(validateModelJson(withTie).ok).toBe(true);

    const withUnappliedFuse = {
      ...withTie,
      meshConnections: [{ type: "fuse" as const, source: "bodyAInterface", target: "bodyBInterface" }]
    };
    const fuseCodes = validateModelJson(withUnappliedFuse).errors.map((issue) => issue.code);
    expect(fuseCodes).toContain("unapplied-fuse-connection");
    expect(fuseCodes).toContain("disconnected-bodies-without-connections");
  });

  test("accepts valid Tet10 connectivity but rejects invalid Tet10 connectivity length", () => {
    const tet10 = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      nodes: {
        coordinates: [
          ...createSingleTetModel().nodes.coordinates,
          0.5, 0, 0,
          0.5, 0.5, 0,
          0, 0.5, 0,
          0, 0, 0.5,
          0.5, 0, 0.5,
          0, 0.5, 0.5
        ]
      },
      elementBlocks: [
        {
          name: "tet10",
          type: "Tet10",
          material: "steel",
          connectivity: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        }
      ]
    };

    const invalidTet10 = {
      ...tet10,
      elementBlocks: [
        {
          name: "tet10",
          type: "Tet10",
          material: "steel",
          connectivity: [0, 1, 2, 3, 4, 5, 6, 7, 8]
        }
      ]
    };

    const unsupported = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      elementBlocks: [
        {
          name: "hex",
          type: "Hex8",
          material: "steel",
          connectivity: [0, 1, 2, 3, 0, 1, 2, 3]
        }
      ]
    };

    expect(validateModelJson(tet10).ok).toBe(true);
    expect(validateModelJson(invalidTet10).errors.map((issue) => issue.code)).toContain(
      "invalid-connectivity-length"
    );
    expect(validateModelJson(unsupported).errors.map((issue) => issue.code)).toContain(
      "unsupported-element-type"
    );
  });

  test("rejects production display proxy and dynamic models without density", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      meshProvenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-sparse-tet",
        resultSource: "computed",
        meshSource: "display_bounds_proxy"
      },
      steps: [
        {
          name: "transient",
          type: "dynamicLinear",
          boundaryConditions: ["fixedSupport"],
          loads: ["tipLoad"],
          startTime: 0,
          endTime: 0.1,
          timeStep: 0.01,
          outputInterval: 0.01,
          loadProfile: "ramp"
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("display-bounds-proxy-not-production");
    expect(codes).toContain("missing-dynamic-material-density");
  });

  test("rejects surface facets that do not match their referenced element face", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      surfaceFacets: [
        {
          id: 1,
          element: 0,
          elementFace: 0,
          nodes: [0, 1, 2]
        }
      ]
    };

    const codes = validateModelJson(model).errors.map((issue) => issue.code);

    expect(codes).toContain("surface-facet-node-not-on-element-face");
  });

  test("preflight reports topology, surface mapping, and force balance readiness", () => {
    const model = createSingleTetModel();
    const report = preflightCoreModel(model, { stepIndex: 0 });

    expect(report.ok).toBe(true);
    expect(report.diagnostics.connectedComponentCount).toBe(1);
    expect(report.diagnostics.orphanNodeCount).toBe(0);
    expect(report.diagnostics.surfaceFacetCount).toBeGreaterThan(0);
    expect(report.diagnostics.fixedNodeCount).toBeGreaterThan(0);
    expect(report.diagnostics.loadNodeCount).toBeGreaterThan(0);
    expect(report.diagnostics.totalLoadVectorN).toEqual([0, 0, -100]);
  });

  test("preflight accepts multiple supports that each map to their own surface set", () => {
    // Two fixed supports on two different faces: each support's nodes fit its
    // own surface selection, but their union fits no single surface set. The
    // check must be per support, or any model with more than one support fails
    // with "Production supports must map to a non-empty surface set".
    const base = createSingleTetModel();
    const facets = extractBoundarySurfaceFacets(base);
    const faceA = facets.find((facet) => [...facet.nodes].sort().join(",") === "0,1,2")!;
    const faceB = facets.find((facet) => [...facet.nodes].sort().join(",") === "0,1,3")!;
    const model = {
      ...base,
      schemaVersion: "0.2.0",
      surfaceFacets: facets,
      surfaceSets: [
        { name: "supportFaceA", facets: [faceA.id] },
        { name: "supportFaceB", facets: [faceB.id] },
        { name: "loadFace", facets: [faceA.id] }
      ],
      nodeSets: [
        { name: "fixedNodesA", nodes: [2] },
        { name: "fixedNodesB", nodes: [3] },
        { name: "loadNodes", nodes: [1] }
      ],
      boundaryConditions: [
        { name: "fixedSupport0", type: "fixed" as const, nodeSet: "fixedNodesA", components: ["x", "y", "z"] as ["x", "y", "z"] },
        { name: "fixedSupport1", type: "fixed" as const, nodeSet: "fixedNodesB", components: ["x", "y", "z"] as ["x", "y", "z"] }
      ],
      loads: [
        { name: "appliedForce0", type: "surfaceForce" as const, surfaceSet: "loadFace", totalForce: [0, 0, -100] as [number, number, number] }
      ],
      steps: [
        { name: "loadStep", type: "staticLinear" as const, boundaryConditions: ["fixedSupport0", "fixedSupport1"], loads: ["appliedForce0"] }
      ]
    };

    const report = preflightCoreModel(model, { requireSurfaceSelections: true });

    expect(report.errors.map((issue) => issue.code)).not.toContain("missing-support-surface-set");
    // A support whose nodes escape every surface selection must still fail.
    const escaped = {
      ...model,
      nodeSets: model.nodeSets.map((set) => (set.name === "fixedNodesB" ? { ...set, nodes: [2, 3] } : set))
    };
    const escapedReport = preflightCoreModel(escaped, { requireSurfaceSelections: true });
    expect(escapedReport.errors.map((issue) => issue.code)).toContain("missing-support-surface-set");
  });

  test("preflight rejects orphan nodes and missing production surface selections", () => {
    const model = {
      ...createSingleTetModel(),
      schemaVersion: "0.2.0",
      nodes: {
        coordinates: [...createSingleTetModel().nodes.coordinates, 9, 9, 9]
      },
      surfaceSets: [],
      loads: [
        {
          name: "tipLoad",
          type: "nodalForce",
          nodeSet: "freeNodes",
          vector: [0, 0, -100]
        }
      ]
    };

    const report = preflightCoreModel(model, { requireSurfaceSelections: true });

    expect(report.ok).toBe(false);
    expect(report.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "orphan-nodes",
        "missing-support-surface-set",
        "missing-load-surface-set"
      ])
    );
  });

  test("accepts schema 0.3 modal steps without loads and enforces inertial inputs", () => {
    const base = createSingleTetModel();
    const modal = {
      ...base,
      schemaVersion: "0.3.0" as const,
      materials: base.materials.map((material) => ({ ...material, density: 7850 })),
      loads: [],
      steps: [{
        name: "modes",
        type: "modal" as const,
        boundaryConditions: base.boundaryConditions.map((condition) => condition.name),
        modeCount: 6
      }]
    };
    expect(validateModelJson(modal).ok).toBe(true);
    expect(preflightCoreModel(modal).errors.map((issue) => issue.code)).not.toContain("missing-step-loads");

    const missingDensity = { ...modal, materials: base.materials };
    expect(preflightCoreModel(missingDensity).errors.map((issue) => issue.code)).toContain("missing-inertial-material-density");
    const invalidCount = { ...modal, steps: [{ ...modal.steps[0], modeCount: MAX_MODE_COUNT + 1 }] };
    expect(validateModelJson(invalidCount).errors.map((issue) => issue.code)).toContain("invalid-modal-mode-count");
  });

  test("validates convection and temperature loads", () => {
    const base = createSingleTetModel();
    const facets = extractBoundarySurfaceFacets(base);
    const film = { name: "film", type: "convection" as const, surfaceSet: "skin", coefficient: 25, ambientTemperature: 20 };
    const thermal = {
      ...base,
      schemaVersion: "0.4.0" as const,
      materials: base.materials.map((material) => ({ ...material, thermalConductivity: 50 })),
      surfaceFacets: facets,
      surfaceSets: [{ name: "skin", facets: facets.map((facet) => facet.id) }],
      boundaryConditions: [film],
      loads: [],
      steps: [{ name: "heat", type: "steadyStateThermal" as const, boundaryConditions: ["film"], loads: [] }]
    };
    const codes = (model: unknown) => validateModelJson(model).errors.map((issue) => issue.code);
    expect(codes(thermal)).toEqual([]);
    expect(preflightCoreModel(thermal, { requireSurfaceSelections: true }).errors).toEqual([]);
    expect(codes({ ...thermal, schemaVersion: "0.3.0" })).toContain("thermal-feature-requires-schema-0.4.0");
    expect(codes({ ...thermal, boundaryConditions: [{ ...film, coefficient: 0, ambientTemperature: NaN }] }))
      .toEqual(["invalid-convection-coefficient", "invalid-ambient-temperature"]);
    expect(codes({ ...thermal, steps: [{ name: "s", type: "staticLinear", boundaryConditions: ["film"], loads: [] }] })).toContain("convection-structural-step");

    const heated = {
      ...base,
      schemaVersion: "0.4.0" as const,
      materials: base.materials.map((material) => ({ ...material, thermalExpansion: 1.2e-5 })),
      loads: [{ name: "heat", type: "temperature" as const, temperature: 80, referenceTemperature: 20 }],
      steps: [{ name: "static", type: "staticLinear" as const, boundaryConditions: base.boundaryConditions.map(({ name }) => name), loads: ["heat"] }]
    };
    expect(codes(heated)).toEqual([]);
    expect(codes({ ...heated, materials: base.materials })).toEqual(["missing-thermal-expansion"]);
    expect(codes({ ...heated, loads: [{ ...heated.loads[0], temperature: [1, 2] }] })).toEqual(["invalid-temperature"]);
  });
});
