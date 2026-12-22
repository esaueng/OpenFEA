import { describe, expect, it } from "vitest";
import { coreMeshModelFromVolumeMesh, UNASSIGNED_MATERIAL_NAME } from "./coreModelFromMesh";
import { coreModelOnMesh, faceSelection, studyFixture } from "./testStudy";
import type { CoreVolumeMeshArtifact } from "./types";

describe("coreMeshModelFromVolumeMesh", () => {
  it("returns the mesh alone, with nothing a study has to supply", () => {
    const artifact = singleTetArtifact();
    const model = coreMeshModelFromVolumeMesh(artifact);
    expect(model).toMatchObject({ materials: [], nodeSets: [], boundaryConditions: [], loads: [], steps: [] });
    expect(model.elementBlocks).toEqual([{ name: "solid", type: "Tet4", material: UNASSIGNED_MATERIAL_NAME, connectivity: [0, 1, 2, 3] }]);
    expect(model.surfaceSets).toEqual(artifact.surfaceSets);
    expect(model.surfaceFacets).toEqual(artifact.surfaceFacets);
    expect(model.meshProvenance).toMatchObject({ meshSource: "actual_volume_mesh" });
    // A copy: later edits to the model must not reach the artifact.
    model.surfaceFacets![0]!.nodes = [];
    expect(artifact.surfaceFacets[0]!.nodes).toHaveLength(3);
  });

  it("makes one block per body and moves every facet's owner with its element", () => {
    const artifact = twoTetAssemblyArtifact();
    artifact.elements = [
      { ...artifact.elements[0]!, physicalName: "body:b" },
      { ...artifact.elements[1]!, physicalName: "body:a" },
      { type: "Tet4", connectivity: [8, 9, 10, 11], physicalName: "body:b" }
    ];
    artifact.nodes.coordinates.push(...singleTetArtifact().nodes.coordinates.map((value) => value + 1));
    artifact.surfaceFacets.push({ id: 8, element: 2, elementFace: 0, nodes: [9, 10, 11] });
    artifact.metadata.connectedComponentCount = 3;
    const model = coreMeshModelFromVolumeMesh(artifact);
    expect(model.elementBlocks.map((block) => [block.name, block.connectivity])).toEqual([
      ["body:b", [0, 1, 2, 3, 8, 9, 10, 11]],
      ["body:a", [4, 5, 6, 7]]
    ]);
    const ownerNodes = (facetId: number) => {
      const element = model.surfaceFacets!.find((facet) => facet.id === facetId)!.element!;
      return model.elementBlocks.flatMap((block) => block.connectivity).slice(element * 4, element * 4 + 4);
    };
    expect(ownerNodes(0)).toEqual([0, 1, 2, 3]);
    expect(ownerNodes(4)).toEqual([4, 5, 6, 7]);
    expect(ownerNodes(8)).toEqual([8, 9, 10, 11]);
    expect(model.elementSets).toEqual([
      { name: "allElements", elements: [0, 1, 2] },
      { name: "body:b", elements: [0, 1] },
      { name: "body:a", elements: [2] }
    ]);
  });

  it("refuses a mesh whose stored piece count does not match its connectivity", () => {
    const artifact = twoTetAssemblyArtifact();
    artifact.metadata.connectedComponentCount = 1;
    expect(() => coreMeshModelFromVolumeMesh(artifact)).toThrow(/reported 1 components, but connectivity contains 2/);
  });
});

describe("a study on a parsed mesh", () => {
  const faces = [faceSelection("bottom", "step-face-4"), faceSelection("load", "step-face-9")];
  const fixedBottom = { id: "fixed", type: "fixed", selectionRef: "bottom", parameters: {}, status: "complete" };

  it("lets two supports share one face", () => {
    const model = coreModelOnMesh(singleTetArtifact(), studyFixture({
      namedSelections: [faceSelection("fs-a", "step-face-4"), faceSelection("fs-b", "step-face-4"), faceSelection("load", "step-face-9")],
      constraints: [{ ...fixedBottom, selectionRef: "fs-a" }, { ...fixedBottom, id: "fixed-2", selectionRef: "fs-b" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "load", parameters: { value: 5, units: "N", direction: [0, 0, -1] }, status: "complete" }]
    }));
    expect(model.surfaceSets).toEqual(expect.arrayContaining([
      { name: "fs-a", facets: [3] },
      { name: "fs-b", facets: [3] },
      { name: "load", facets: [2] }
    ]));
    expect(model.boundaryConditions).toHaveLength(2);
    expect(new Set(model.nodeSets.map((set) => set.name)).size).toBe(2);
    for (const nodeSet of model.nodeSets) expect(nodeSet.nodes).toEqual([0, 1, 2]);
  });

  it("accepts separate bodies only when ties or contacts join every piece", () => {
    const artifact = twoTetAssemblyArtifact();
    const study = (contacts: unknown[]) => studyFixture({
      namedSelections: [
        faceSelection("support", "body-a-support"),
        faceSelection("load", "body-b-load"),
        faceSelection("interface-a", "body-a-interface"),
        faceSelection("interface-b", "body-b-interface")
      ],
      constraints: [{ ...fixedBottom, selectionRef: "support" }],
      loads: [{ id: "force", type: "force", selectionRef: "load", parameters: { value: 10, units: "N", direction: [1, 0, 0] }, status: "complete" }],
      contacts
    });
    const tie = { id: "tie", type: "tie", source: "interface-a", target: "interface-b", searchTolerance: 0.01 };
    expect(coreModelOnMesh(artifact, study([tie])).meshConnections).toEqual([
      { type: "tie", source: "interface-a", target: "interface-b", searchTolerance: 0.01 }
    ]);
    expect(() => coreModelOnMesh(artifact, study([{ ...tie, target: "support" }]))).toThrow(/^Tie 1: both sides lie on the same body/);
    expect(() => coreModelOnMesh(artifact, study([{ ...tie, target: "missing-face" }]))).toThrow(/^Tie 1: the mesh has no surface for "missing-face"/);
    expect(() => coreModelOnMesh(artifact, study([]))).toThrow(/connected or explicitly joined assembly/);
  });

  it("carries traction and body force to the meshed surfaces and elements", () => {
    const model = coreModelOnMesh(singleTetArtifact(), studyFixture({
      namedSelections: [...faces, { id: "body", name: "Body", entityType: "body", geometryRefs: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }], fingerprint: "body" }],
      constraints: [fixedBottom],
      loads: [
        { id: "traction", type: "surface_traction", selectionRef: "load", parameters: { value: 2, units: "kPa", direction: [1, 0, 0] }, status: "complete" },
        { id: "body-force", type: "volume_force", selectionRef: "body", parameters: { value: 3, units: "kN/m^3", direction: [0, 1, 0] }, status: "complete" }
      ]
    }));
    expect(model.loads).toEqual([
      { name: "surfaceTraction0", type: "surfaceTraction", surfaceSet: "load", traction: [2000, 0, 0] },
      { name: "bodyForceDensity1", type: "bodyForceDensity", elementSet: "allElements", forceDensity: [0, 3000, 0] }
    ]);
  });

  it("emits pressure in the mesh's solver stress unit (Pa for m, MPa for mm)", () => {
    for (const { value, units, pascals } of [
      { value: 250, units: "Pa", pascals: 250 },
      { value: 2, units: "kPa", pascals: 2_000 },
      { value: 1.5, units: "MPa", pascals: 1_500_000 },
      { value: 10, units: "psi", pascals: 68_947.57293168 }
    ]) {
      const pressureOn = (artifact: CoreVolumeMeshArtifact) => {
        const [load] = coreModelOnMesh(artifact, studyFixture({
          namedSelections: faces,
          constraints: [fixedBottom],
          loads: [{ id: "pressure", type: "pressure", selectionRef: "load", parameters: { value, units, direction: [0, 1, 0] }, status: "complete" }]
        })).loads;
        if (load?.type !== "pressure") throw new Error(`Expected a pressure load for ${units}.`);
        return load.pressure;
      };
      expect(pressureOn(singleTetArtifact())).toBeCloseTo(pascals, 6);
      expect(pressureOn(singleTetArtifactMm())).toBeCloseTo(pascals / 1_000_000, 9);
    }
  });
});

/** {@link singleTetArtifact} in mm-N-s-MPa solver units (coordinates x1000). */
function singleTetArtifactMm(): CoreVolumeMeshArtifact {
  const artifact = singleTetArtifact();
  return {
    ...artifact,
    nodes: { coordinates: artifact.nodes.coordinates.map((value) => value * 1000) },
    surfaceFacets: artifact.surfaceFacets.map((facet) => ({
      ...facet,
      center: facet.center ? [facet.center[0] * 1000, facet.center[1] * 1000, facet.center[2] * 1000] : facet.center
    })),
    coordinateSystem: { solverUnits: "mm-N-s-MPa", renderCoordinateSpace: "solver" },
    metadata: { ...artifact.metadata, units: "mm" }
  };
}

/** One positive-volume Tet4 in meters with canonical face facets (TET_CORNER_FACES order). */
function singleTetArtifact(): CoreVolumeMeshArtifact {
  return {
    nodes: {
      coordinates: [0, 0, 0, 0.04, 0, 0, 0, 0.04, 0, 0, 0, 0.04]
    },
    elements: [{ type: "Tet4", connectivity: [0, 1, 2, 3] }],
    surfaceFacets: [
      { id: 0, element: 0, elementFace: 0, nodes: [1, 2, 3], center: [0.0133, 0.0133, 0.0133], normal: [0.577, 0.577, 0.577] },
      { id: 1, element: 0, elementFace: 1, nodes: [0, 3, 2], center: [0, 0.0133, 0.0133], normal: [-1, 0, 0] },
      { id: 2, element: 0, elementFace: 2, nodes: [0, 1, 3], center: [0.0133, 0, 0.0133], normal: [0, -1, 0], sourceFaceId: "step-face-9" },
      { id: 3, element: 0, elementFace: 3, nodes: [0, 2, 1], center: [0.0133, 0.0133, 0], normal: [0, 0, -1], sourceFaceId: "step-face-4" }
    ],
    surfaceSets: [
      { name: "surface_bottom", facets: [3] },
      { name: "surface_load", facets: [2] }
    ],
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
    metadata: {
      source: "gmsh",
      nodeCount: 4,
      elementCount: 1,
      surfaceFacetCount: 4,
      physicalGroups: [],
      connectedComponentCount: 1,
      meshQuality: { minTetVolume: 1e-8, maxTetVolume: 1e-8, invertedElementCount: 0 },
      diagnostics: [],
      units: "m"
    }
  };
}

function twoTetAssemblyArtifact(): CoreVolumeMeshArtifact {
  const first = singleTetArtifact();
  const secondOffset = first.nodes.coordinates.map((value, index) => value + (index % 3 === 0 ? 0.05 : 0));
  return {
    ...first,
    nodes: { coordinates: [...first.nodes.coordinates, ...secondOffset] },
    elements: [
      first.elements[0]!,
      { type: "Tet4", connectivity: [4, 5, 6, 7] }
    ],
    surfaceFacets: [
      ...first.surfaceFacets.map((facet) => ({
        ...facet,
        ...(facet.id === 0 ? { sourceFaceId: "body-a-interface" } : {}),
        ...(facet.id === 3 ? { sourceFaceId: "body-a-support" } : {})
      })),
      ...first.surfaceFacets.map((facet) => ({
        ...facet,
        id: facet.id + 4,
        element: 1,
        nodes: facet.nodes.map((node) => node + 4),
        center: facet.center ? [facet.center[0] + 0.05, facet.center[1], facet.center[2]] as [number, number, number] : undefined,
        ...(facet.id === 1 ? { sourceFaceId: "body-b-interface" } : {}),
        ...(facet.id === 2 ? { sourceFaceId: "body-b-load" } : {})
      }))
    ],
    surfaceSets: [
      { name: "surface_interface_a", facets: [0] },
      { name: "surface_support_a", facets: [3] },
      { name: "surface_interface_b", facets: [5] },
      { name: "surface_load_b", facets: [6] }
    ],
    metadata: {
      ...first.metadata,
      nodeCount: 8,
      elementCount: 2,
      surfaceFacetCount: 8,
      connectedComponentCount: 2
    }
  };
}

