import { describe, expect, it } from "vitest";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import type { CoreVolumeMeshArtifact } from "./types";
import { loadGmshWasm, readMesh } from "./wasmMesher";

/** Mesh a script and read it both ways: through the API, and as the msh 2.2 text gmsh writes. */
async function readBothWays(script: string, order: 1 | 2) {
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  try {
    gmsh.option.setNumber("General.Terminal", 0);
    gmsh.FS.writeFile("/model.geo", script);
    gmsh.open("/model.geo");
    gmsh.model.mesh.generate(3);
    gmsh.model.mesh.setOrder(order);
    gmsh.option.setNumber("Mesh.MshFileVersion", 2.2);
    gmsh.write("/out.msh");
    const options = { units: "mm" as const, sourceSelectionRefs: { base: { sourceFaceId: "face-base" } } };
    return {
      fromApi: parseGmshMeshToCoreVolumeMesh(readMesh(gmsh), options),
      fromText: parseGmshMeshToCoreVolumeMesh(gmsh.FS.readFile("/out.msh", { encoding: "utf8" }) as string, options)
    };
  } finally {
    gmsh.finalize();
  }
}

function topology({ elements, surfaceFacets, surfaceSets, metadata: { meshQuality, ...metadata } }: CoreVolumeMeshArtifact) {
  return {
    elements,
    surfaceSets,
    metadata,
    invertedElementCount: meshQuality.invertedElementCount,
    facets: surfaceFacets.map(({ id, element, elementFace, nodes, sourceFaceId }) => ({ id, element, elementFace, nodes, sourceFaceId }))
  };
}

const TWO_BONDED_BLOCKS = `
SetFactory("OpenCASCADE");
Mesh.CharacteristicLengthMax = 5;
Box(1) = {0, 0, 0, 20, 10, 5};
Cylinder(2) = {10, 5, 5, 0, 0, 10, 4};
BooleanFragments{ Volume{1}; Delete; }{ Volume{2}; Delete; }
Physical Volume("block", 1) = {1};
Physical Volume("post", 2) = {2};
base() = Surface In BoundingBox{-1, -1, -1, 21, 11, 1};
Physical Surface("base", 3) = {base()};
Physical Surface("outside", 4) = Surface{:};
`;

describe("reading a mesh through the gmsh API", { timeout: 60_000 }, () => {
  it.each([1, 2] as const)("gives what gmsh writes to a msh file, order %i", async (order) => {
    const { fromApi, fromText } = await readBothWays(TWO_BONDED_BLOCKS, order);
    expect(fromApi.metadata.physicalGroups.map(({ name }) => name)).toEqual(["base", "outside", "block", "post"]);
    expect(fromApi.surfaceFacets.some((facet) => facet.sourceFaceId === "face-base")).toBe(true);
    expect(topology(fromApi)).toEqual(topology(fromText));
    // The text rounds coordinates to 16 digits.
    fromApi.nodes.coordinates.forEach((value, index) => expect(value).toBeCloseTo(fromText.nodes.coordinates[index]!, 12));
  });

  it("reads every element of a model without physical groups", async () => {
    const { fromApi, fromText } = await readBothWays("SetFactory(\"OpenCASCADE\"); Mesh.CharacteristicLengthMax = 5; Box(1) = {0, 0, 0, 10, 10, 10};\n", 1);
    expect(fromApi.elements.length).toBeGreaterThan(0);
    expect(topology(fromApi)).toEqual(topology(fromText));
  });
});
