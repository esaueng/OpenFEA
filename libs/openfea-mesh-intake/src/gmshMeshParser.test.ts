import { describe, expect, it, vi } from "vitest";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";

describe("Gmsh mesh quality parsing", () => {
  it("computes volume extrema without passing the full element array to Math.min or Math.max", () => {
    const originalMin = Math.min;
    const originalMax = Math.max;
    const minSpy = vi.spyOn(Math, "min").mockImplementation((...values: number[]) => {
      if (values.length > 2) throw new RangeError("simulated JavaScript argument limit");
      return originalMin(...values);
    });
    const maxSpy = vi.spyOn(Math, "max").mockImplementation((...values: number[]) => {
      if (values.length > 2) throw new RangeError("simulated JavaScript argument limit");
      return originalMax(...values);
    });

    let artifact: ReturnType<typeof parseGmshMeshToCoreVolumeMesh> | undefined;
    try {
      artifact = parseGmshMeshToCoreVolumeMesh(threeTetMesh(), { units: "m" });
    } finally {
      minSpy.mockRestore();
      maxSpy.mockRestore();
    }

    expect(artifact?.metadata.meshQuality).toEqual({
      minTetVolume: 1 / 6,
      maxTetVolume: 27 / 6,
      invertedElementCount: 0
    });
  });

  it("keeps one facet per boundary triangle that several physical groups share", () => {
    // msh 2.2 repeats a triangle once per physical group, so a union by face id
    // would otherwise count its area, and any load on it, twice.
    const artifact = parseGmshMeshToCoreVolumeMesh(twoTetMsh(["1 2 2 10 1 1 2 3", "2 2 2 11 1 1 2 3", "3 2 2 11 2 1 2 4"]), {
      units: "m",
      sourceSelectionRefs: { bottom: { sourceFaceId: "face-bottom" }, base: { sourceFaceId: "face-base" } }
    });

    expect(artifact.surfaceFacets).toHaveLength(2);
    expect(artifact.metadata.surfaceFacetCount).toBe(2);
    expect(artifact.surfaceSets).toEqual([{ name: "bottom", facets: [0] }, { name: "base", facets: [0, 1] }]);
    expect(artifact.surfaceFacets.map((facet) => facet.sourceFaceId)).toEqual(["face-bottom", "face-base"]);
  });

  it("drops triangles buried between two tetrahedra", () => {
    // Nodes 2 3 4 span the face both tetrahedra share (a conformal body interface).
    const artifact = parseGmshMeshToCoreVolumeMesh(twoTetMsh(["1 2 2 10 1 1 2 3", "2 2 2 11 2 2 3 4"]), { units: "m" });
    expect(artifact.surfaceFacets).toHaveLength(1);
    expect(artifact.surfaceSets.map((set) => set.name)).toEqual(["bottom"]);
  });

  it("orients facets outward whatever the triangle winding in the file", () => {
    for (const nodes of ["1 2 3", "1 3 2"]) {
      const artifact = parseGmshMeshToCoreVolumeMesh(twoTetMsh([`1 2 2 10 1 ${nodes}`]), { units: "m" });
      const [x, y, z] = artifact.surfaceFacets[0]!.normal!;
      expect([x + 0, y + 0, z]).toEqual([0, 0, -1]);
    }
  });
});

/** Tetrahedra (1 2 3 4) and (2 3 4 5) sharing face 2 3 4; triangle 1 2 3 lies on z = 0. */
function twoTetMsh(triangles: string[]): string {
  return [
    "$MeshFormat", "2.2 0 8", "$EndMeshFormat",
    "$PhysicalNames", "3", '2 10 "bottom"', '2 11 "base"', '3 1 "solid"', "$EndPhysicalNames",
    "$Nodes", "5", "1 0 0 0", "2 1 0 0", "3 0 1 0", "4 0 0 1", "5 1 1 1", "$EndNodes",
    "$Elements", String(triangles.length + 2), ...triangles, "90 4 2 1 1 1 2 3 4", "91 4 2 1 1 2 3 4 5", "$EndElements"
  ].join("\n");
}

function threeTetMesh(): string {
  return `$MeshFormat
2.2 0 8
$EndMeshFormat
$Nodes
12
1 0 0 0
2 1 0 0
3 0 1 0
4 0 0 1
5 10 0 0
6 12 0 0
7 10 2 0
8 10 0 2
9 20 0 0
10 23 0 0
11 20 3 0
12 20 0 3
$EndNodes
$Elements
3
1 4 0 1 2 3 4
2 4 0 5 6 7 8
3 4 0 9 10 11 12
$EndElements`;
}
