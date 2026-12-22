// The shipped bracket has coarse elements around its bores, where curving the
// element edges onto the hole turns some of them inside out.
import { describe, expect, it } from "vitest";
import { bracketGeoScript, bracketGeometrySourceMetadata, type BracketGeometryDescriptor } from "./bracketGeo";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { meshGeoScriptToMshV2 } from "./wasmMesher";
import { enforceWasmMeshQualityGate } from "./meshQualityGate";

const SAMPLE_BRACKET: BracketGeometryDescriptor = {
  base: { length: 120, width: 34, height: 10 },
  upright: { height: 88, width: 18, thickness: 34 },
  gusset: { length: 40, height: 40, thickness: 12 },
  rib: { length: 40, height: 40, thickness: 12 },
  holes: [
    { center: [68, 17, 5], diameter: 12 },
    { center: [100, 17, 5], diameter: 12 },
    { center: [9, 17, 56], diameter: 10 }
  ]
};

describe("quadratic bracket mesh", () => {
  it.each([[12.5, 12], [7.5, 16], [5, 20], [3.5, 24]])("passes the quality gate at %s mm with %s points around each bore", { timeout: 180_000 }, async (meshSize, boreSegments) => {
    const meshed = await meshGeoScriptToMshV2(bracketGeoScript({ ...SAMPLE_BRACKET, meshSize, boreSegments }), { elementOrder: 2 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
    expect(() => enforceWasmMeshQualityGate(artifact, meshed.qualityMinSICN, "test")).not.toThrow();
    expect(artifact.elements.every((element) => element.type === "Tet10")).toBe(true);
    // Straightened edges are counted, so the mesh can say what it gave up.
    expect(meshed.elevation).toBeDefined();
    if (meshed.elevation === "partly_straight") expect(meshed.straightenedEdgeCount).toBeGreaterThan(0);
  });
});
