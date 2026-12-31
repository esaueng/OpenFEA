// The Model panel reports the Bracket Demo's volume and mass from
// bracketSolidVolumeMm3. Mesh the same descriptor with gmsh-wasm and check the
// analytic volume against the solved mesh, so the two cannot drift apart.
import { describe, expect, it } from "vitest";
import { bracketGeoScript, bracketGeometrySourceMetadata, bracketMeasure, bracketSolidVolumeMm3, type BracketGeometryDescriptor } from "./bracketGeo";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { bracketMeshEstimate, bracketSizeWithinNodeBudget, meshNodeBudget } from "./meshSizing";
import type { CoreVolumeMeshArtifact } from "./types";
import { meshGeoScriptToMshV2 } from "./wasmMesher";

// The shipped Bracket Demo descriptor (apps/openfea-web/src/bracketGeometryMigration.ts).
const SAMPLE_BRACKET: BracketGeometryDescriptor = {
  base: { length: 120, width: 34, height: 10 },
  upright: { height: 88, width: 18, thickness: 34 },
  gusset: { length: 40, height: 40, thickness: 12 },
  rib: { length: 40, height: 40, thickness: 12 },
  holes: [
    { center: [68, 17, 5], diameter: 12 },
    { center: [100, 17, 5], diameter: 12 },
    { center: [9, 17, 56], diameter: 10 }
  ],
  meshSize: 18
};

describe("bracket display faces", () => {
  it("gives every face the viewer shows its own mesh surface", { timeout: 180_000 }, async () => {
    const meshed = await meshGeoScriptToMshV2(bracketGeoScript(SAMPLE_BRACKET), { elementOrder: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
    const facets = new Map(artifact.surfaceFacets.map((facet) => [facet.id, facet]));
    const surface = (name: string) => {
      const own = artifact.surfaceSets.find((set) => set.name === name)!.facets.map((id) => facets.get(id)!);
      return { areaMm2: own.reduce((total, facet) => total + facet.area! * 1e6, 0), normals: own.map((facet) => facet.normal!) };
    };
    const ribFootprint = 40 * 12;
    // [area in mm^2, relative tolerance for polygonal bores, outward normal]
    const expected: Record<string, [number, number, [number, number, number]]> = {
      "face-base-bottom": [102 * 34 - ribFootprint - 2 * Math.PI * 36, 0.01, [0, 0, 1]],
      "face-base-end": [34 * 10, 1e-9, [1, 0, 0]],
      "face-base-heel": [34 * 10, 1e-9, [-1, 0, 0]],
      "face-base-front": [120 * 10, 1e-9, [0, -1, 0]],
      "face-base-back": [120 * 10, 1e-9, [0, 1, 0]],
      "face-upright-front": [18 * 78 - Math.PI * 25, 0.01, [0, -1, 0]],
      "face-upright-back": [18 * 78 - Math.PI * 25, 0.01, [0, 1, 0]],
      "face-upright-left": [34 * 78, 1e-9, [-1, 0, 0]],
      "face-upright-right": [34 * 78 - ribFootprint, 1e-9, [1, 0, 0]],
      "face-web-front": [40 * 40 / 2, 1e-9, [0, -1, 0]],
      "face-web-back": [40 * 40 / 2, 1e-9, [0, 1, 0]],
      "face-rib-side": [12 * Math.hypot(40, 40), 1e-9, [Math.SQRT1_2, 0, Math.SQRT1_2]]
    };
    for (const [name, [area, tolerance, normal]] of Object.entries(expected)) {
      const { areaMm2, normals } = surface(name);
      expect(Math.abs(areaMm2 / area - 1), name).toBeLessThan(tolerance);
      for (const facetNormal of normals) expect(facetNormal[0] * normal[0] + facetNormal[1] * normal[1] + facetNormal[2] * normal[2], name).toBeCloseTo(1, 9);
    }
    expect(Math.abs(surface("face-upright-hole").areaMm2 / (Math.PI * 10 * 34) - 1)).toBeLessThan(0.1);
    for (const hole of ["face-base-hole-1", "face-base-hole-2"]) expect(Math.abs(surface(hole).areaMm2 / (Math.PI * 12 * 10) - 1), hole).toBeLessThan(0.1);
    // Together the faces are the whole surface of the part, each part of it once.
    const named = artifact.surfaceSets.filter((set) => /^(face-|fixed_support$|load_surface$)/.test(set.name)).flatMap((set) => set.facets);
    expect(new Set(named).size).toBe(artifact.surfaceFacets.length);
    expect(named).toHaveLength(artifact.surfaceFacets.length);
  });

  it("finds the sloped face of a full-width brace on a part without holes", { timeout: 180_000 }, async () => {
    const meshed = await meshGeoScriptToMshV2(bracketGeoScript(), { elementOrder: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
    const own = new Set(artifact.surfaceSets.find((set) => set.name === "face-rib-side")!.facets);
    const areaMm2 = artifact.surfaceFacets.filter((facet) => own.has(facet.id)).reduce((total, facet) => total + facet.area! * 1e6, 0);
    expect(areaMm2 / (34 * Math.hypot(72, 58))).toBeCloseTo(1, 9);
  });
});

describe("bracket solid volume", () => {
  it("sums base, upright and rib, minus the bores", () => {
    const expected = 120 * 34 * 10 + 18 * 34 * 78 + (40 * 40 / 2) * 12 - 2 * Math.PI * 36 * 10 - Math.PI * 25 * 34;
    expect(bracketSolidVolumeMm3(SAMPLE_BRACKET)).toBeCloseTo(expected, 6);
    expect(bracketSolidVolumeMm3(SAMPLE_BRACKET)).toBeCloseTo(93_203.7, 1);
  });

  it("matches the default descriptor's wedge solid without bores", () => {
    expect(bracketSolidVolumeMm3()).toBeCloseTo(120 * 34 * 10 + 18 * 34 * 78 + (72 * 58 / 2) * 34, 6);
  });

  it("matches the volume of the mesh gmsh-wasm builds from the same descriptor", { timeout: 180_000 }, async () => {
    const meshed = await meshGeoScriptToMshV2(bracketGeoScript(SAMPLE_BRACKET), { elementOrder: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, {
      units: "mm",
      sourceSelectionRefs: bracketGeometrySourceMetadata(),
      diagnostics: ["bracket volume check"]
    });
    const meshVolumeMm3 = meshVolumeM3(artifact) * 1e9;
    // Faceted bores remove slightly less material than true cylinders.
    expect(meshVolumeMm3 / bracketSolidVolumeMm3(SAMPLE_BRACKET)).toBeGreaterThan(0.995);
    expect(meshVolumeMm3 / bracketSolidVolumeMm3(SAMPLE_BRACKET)).toBeLessThan(1.01);
  });
});

describe("bracket mesh estimate", () => {
  it("says before meshing about how many nodes gmsh makes, and how large the surface is", { timeout: 180_000 }, async () => {
    for (const size of [18, 12, 8, 6, 3]) {
      const meshed = await meshGeoScriptToMshV2(bracketGeoScript({ ...SAMPLE_BRACKET, meshSize: size }), { elementOrder: 1 });
      const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
      const ratio = bracketMeshEstimate(SAMPLE_BRACKET, size).tet4Nodes / artifact.metadata.nodeCount;
      expect(ratio, `${size} mm`).toBeGreaterThan(0.75);
      expect(ratio, `${size} mm`).toBeLessThan(1.25);
      const meshArea = artifact.surfaceFacets.reduce((total, facet) => total + facet.area! * 1e6, 0);
      expect(meshArea / bracketMeasure(SAMPLE_BRACKET).surfaceArea, `${size} mm`).toBeCloseTo(1, 2);
    }
  });

  it("uses larger elements where the size needs more nodes than the budget", () => {
    expect(bracketSizeWithinNodeBudget(SAMPLE_BRACKET, 3, 2, "multigrid")).toMatchObject({ size: 3 });
    const { size, requestedNodes, maxNodes } = bracketSizeWithinNodeBudget(SAMPLE_BRACKET, 0.3, 2, "multigrid");
    expect(maxNodes).toBe(meshNodeBudget(bracketMeasure(SAMPLE_BRACKET), "multigrid"));
    expect(requestedNodes).toBeGreaterThan(maxNodes);
    expect(size).toBeGreaterThan(0.3);
    const nodes = bracketMeshEstimate(SAMPLE_BRACKET, size).tet10Nodes;
    expect(nodes).toBeLessThan(maxNodes);
    expect(nodes).toBeGreaterThan(0.7 * maxNodes);
  });
});

function meshVolumeM3(artifact: CoreVolumeMeshArtifact): number {
  const xyz = artifact.nodes.coordinates;
  let volume = 0;
  for (const element of artifact.elements) {
    const [a, b, c, d] = element.connectivity as [number, number, number, number];
    const bx = xyz[b * 3]! - xyz[a * 3]!, by = xyz[b * 3 + 1]! - xyz[a * 3 + 1]!, bz = xyz[b * 3 + 2]! - xyz[a * 3 + 2]!;
    const cx = xyz[c * 3]! - xyz[a * 3]!, cy = xyz[c * 3 + 1]! - xyz[a * 3 + 1]!, cz = xyz[c * 3 + 2]! - xyz[a * 3 + 2]!;
    const dx = xyz[d * 3]! - xyz[a * 3]!, dy = xyz[d * 3 + 1]! - xyz[a * 3 + 1]!, dz = xyz[d * 3 + 2]! - xyz[a * 3 + 2]!;
    volume += (bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx)) / 6;
  }
  return volume;
}
