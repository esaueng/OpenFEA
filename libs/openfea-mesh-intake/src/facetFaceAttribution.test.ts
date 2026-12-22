// Facet -> B-rep face attribution tests (plan A-M3 stage 4) on the real
// pipeline: occt-import-js tessellates the checked-in STEP fixture,
// gmsh-wasm volume-meshes the same file, and the attribution must bridge the
// two OCCT sessions geometrically (surface tags are NOT assumed to match).
//
// Acceptance gate: a study's supports and loads reach the whole faces they
// name, through the stamped ids alone.
import { readFileSync } from "node:fs";
import type { OpenFEAModelJson } from "@openfea/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  attributeFacetsToStepFaces,
  buildStepAttributionTessellation,
  type FacetAttributionReport,
  type StepAttributionTessellation
} from "./facetFaceAttribution";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { generateSmallBossStep, generateStripOnPlateStep } from "./stepFixtures";
import { coreModelOnMesh, faceSelection, studyFixture } from "./testStudy";
import { meshStepToMshV2 } from "./wasmMesher";
import type { CoreVolumeMeshArtifact } from "./types";

const fixtureUrl = new URL("../fixtures/box-with-bore.step", import.meta.url);
const DIMS = { x: 60, y: 40, z: 20, boreDiameter: 12 };

type OcctFaceInfo = {
  faceId: string;
  area: number;
  centroid: [number, number, number];
  avgNormal: [number, number, number];
  /** |area-weighted normal sum| / area: ~1 planar, << 1 for closed curved faces. */
  normalCoherence: number;
};

let tessellation: StepAttributionTessellation;
let occtFaces: OcctFaceInfo[];
let artifact: CoreVolumeMeshArtifact;
let report: FacetAttributionReport;

beforeAll(async () => {
  const stepBytes = readFileSync(fixtureUrl);

  tessellation = await tessellate(new Uint8Array(stepBytes));
  occtFaces = faceInfos(tessellation);

  // Volume mesh of the SAME file via gmsh-wasm.
  const meshed = await meshStepToMshV2(stepBytes.toString("utf8"), { elementOrder: 2, meshSizeMm: 6 });
  artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm", diagnostics: ["A-M3 attribution test"] });

  report = attributeFacetsToStepFaces(artifact, tessellation);
}, 240_000);

describe("buildStepAttributionTessellation", () => {
  it("flattens the fixture into 7 faces with contiguous triangle ownership", () => {
    expect(tessellation.faceIds).toHaveLength(7);
    expect(tessellation.triangleFaceIndex.length).toBe(tessellation.indices.length / 3);
    const counts = new Map<number, number>();
    for (const faceIndex of tessellation.triangleFaceIndex) {
      counts.set(faceIndex, (counts.get(faceIndex) ?? 0) + 1);
    }
    expect(counts.size).toBe(7);
  });

  it("rejects mismatched explicit faceIds", () => {
    expect(() => buildStepAttributionTessellation(
      [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], brepFaces: [{ first: 0, last: 0 }] }],
      { faceIds: ["a", "b"] }
    )).toThrow(/faceIds length/);
  });
});

describe("attributeFacetsToStepFaces (whole-set voting)", () => {
  it("stamps sourceFaceId on every facet of every gmsh surface set", () => {
    expect(report.sets.length).toBeGreaterThanOrEqual(7);
    expect(report.attributedSetCount).toBe(report.sets.length);
    expect(report.attributedFacetCount).toBe(artifact.surfaceFacets.length);
    expect(artifact.surfaceFacets.every((facet) => typeof facet.sourceFaceId === "string")).toBe(true);
  });

  it("votes unanimously within each surface set on this clean fixture", () => {
    for (const set of report.sets) {
      expect(set.faceId, `set ${set.surfaceSet}`).not.toBeNull();
      expect(set.agreement, `set ${set.surfaceSet} agreement`).toBeGreaterThanOrEqual(0.9);
    }
  });

  it("assigns geometrically correct faces (fixed -X side and bore cylinder)", () => {
    const minusXFace = occtFaces.find((face) => face.avgNormal[0] < -0.99)!;
    expect(minusXFace).toBeDefined();
    const minusXFacets = artifact.surfaceFacets.filter((facet) => facet.sourceFaceId === minusXFace.faceId);
    expect(minusXFacets.length).toBeGreaterThan(0);
    for (const facet of minusXFacets) {
      expect(facet.center?.[0]).toBeCloseTo(0, 4); // x = 0 plane, meters
    }

    const boreFace = occtFaces.reduce((best, face) => (face.normalCoherence < best.normalCoherence ? face : best));
    const boreFacets = artifact.surfaceFacets.filter((facet) => facet.sourceFaceId === boreFace.faceId);
    expect(boreFacets.length).toBeGreaterThan(0);
    const radius = (DIMS.boreDiameter / 2) * 1e-3;
    for (const facet of boreFacets) {
      const dx = facet.center![0] - DIMS.x / 2 * 1e-3;
      const dy = facet.center![1] - DIMS.y / 2 * 1e-3;
      // Facet centroids of a tessellated cylinder sit slightly inside r.
      expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(radius * 1.02);
      expect(Math.hypot(dx, dy)).toBeGreaterThan(radius * 0.85);
    }
  });
});

describe("faces a coarse mesh covers with two triangles", () => {
  it("attributes every side of a small boss", { timeout: 240_000 }, async () => {
    const step = await generateSmallBossStep(2);
    const bossTessellation = await tessellate(new TextEncoder().encode(step));
    const meshed = await meshStepToMshV2(step, { elementOrder: 1, meshSizeMm: 18 });
    const bossArtifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    const bossReport = attributeFacetsToStepFaces(bossArtifact, bossTessellation);

    // The premise: this mesh really has two-triangle faces.
    expect(Math.min(...bossReport.sets.map((set) => set.facetCount))).toBe(2);
    expect(bossReport.sets.filter((set) => !set.faceId)).toEqual([]);

    const areaByFace = new Map<string, number>();
    for (const facet of bossArtifact.surfaceFacets) {
      areaByFace.set(facet.sourceFaceId!, (areaByFace.get(facet.sourceFaceId!) ?? 0) + facet.area! * 1e6);
    }
    for (const face of faceInfos(bossTessellation)) {
      expect(areaByFace.get(face.faceId), face.faceId).toBeCloseTo(face.area, 6);
    }
  });
});

describe("studies on an attributed mesh", () => {
  const studyOn = (support: string, load: string) => studyFixture({
    namedSelections: [faceSelection("support", support), faceSelection("load", load)],
    constraints: [{ id: "fixed", type: "fixed", selectionRef: "support", parameters: {}, status: "complete" }],
    loads: [{ id: "force", type: "force", selectionRef: "load", parameters: { value: 1, direction: [0, 0, -1] }, status: "complete" }]
  });
  const areaOf = (volumeMesh: CoreVolumeMeshArtifact, model: OpenFEAModelJson, setName: string) => {
    const facets = new Set(model.surfaceSets!.find((set) => set.name === setName)!.facets);
    return volumeMesh.surfaceFacets.filter((facet) => facets.has(facet.id)).reduce((total, facet) => total + facet.area! * 1e6, 0);
  };

  it("applies supports and loads to the whole faces they name", () => {
    const supportFace = occtFaces.find((face) => face.avgNormal[0] < -0.99)!;
    const loadFace = occtFaces.find((face) => face.avgNormal[2] > 0.99)!;
    const model = coreModelOnMesh(artifact, studyOn(supportFace.faceId, loadFace.faceId));
    expect(areaOf(artifact, model, "support")).toBeCloseTo(supportFace.area, 6);
    // The bore's rim is faceted differently by the two meshers.
    expect(Math.abs(areaOf(artifact, model, "load") / loadFace.area - 1)).toBeLessThan(0.01);
  });

  it("reaches both halves of a face another body splits, and refuses the covered one", { timeout: 240_000 }, async () => {
    const step = await generateStripOnPlateStep();
    const stripTessellation = await tessellate(new TextEncoder().encode(step));
    const meshed = await meshStepToMshV2(step, { elementOrder: 1, meshSizeMm: 10 });
    const fused = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    attributeFacetsToStepFaces(fused, stripTessellation);
    const stripFaces = faceInfos(stripTessellation);
    const faceAt = (normal: [number, number, number], z: number) => stripFaces.find((face) =>
      face.avgNormal[0] * normal[0] + face.avgNormal[1] * normal[1] + face.avgNormal[2] * normal[2] > 0.99 && Math.abs(face.centroid[2] - z) < 1e-6)!;
    const plateTop = faceAt([0, 0, 1], 10);
    const plateBottom = faceAt([0, 0, -1], 0);
    const stripBottom = faceAt([0, 0, -1], 10);

    const model = coreModelOnMesh(fused, studyOn(plateBottom.faceId, plateTop.faceId));
    // Two 45 x 40 mm halves either side of the strip.
    expect(new Set(fused.surfaceFacets.filter((facet) => facet.sourceFaceId === plateTop.faceId).map((facet) => facet.center![0] < 0.05)).size).toBe(2);
    expect(areaOf(fused, model, "load")).toBeCloseTo(2 * 45 * 40, 6);
    expect(() => coreModelOnMesh(fused, studyOn(plateBottom.faceId, stripBottom.faceId)))
      .toThrow(`Load L1: the mesh has no surface for "${stripBottom.faceId}"`);
  });
});

/** Display tessellation via occt-import-js (same wasm the app ships). */
describe("faces of two bodies at the same place", () => {
  const corners = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
  const up = [0, 1, 2, 0, 2, 3];
  const down = [0, 2, 1, 0, 3, 2];
  const whole = [{ first: 0, last: 1 }];
  const facetsOf = (triangles: number[], normal: [number, number, number], firstId: number) => [0, 1].map((index) => ({
    id: firstId + index, element: 0, elementFace: 0, nodes: triangles.slice(index * 3, index * 3 + 3), normal, area: 0.5
  }));

  it.each([["top first", [up, down], ["top", "bottom"]], ["bottom first", [down, up], ["bottom", "top"]]] as const)("tells them apart by the way they face, %s", (_, windings, faceIds) => {
    const flush = {
      nodes: { coordinates: corners },
      surfaceFacets: [...facetsOf(up, [0, 0, 1], 0), ...facetsOf(down, [0, 0, -1], 2)],
      surfaceSets: [{ name: "surface_1", facets: [0, 1] }, { name: "surface_2", facets: [2, 3] }]
    } as unknown as CoreVolumeMeshArtifact;
    const touching = buildStepAttributionTessellation(windings.map((indices) => ({ positions: corners, indices, brepFaces: whole })), { faceIds: [...faceIds], unitScale: 1 });

    expect(attributeFacetsToStepFaces(flush, touching).sets.map((set) => [set.faceId, set.agreement])).toEqual([["top", 1], ["bottom", 1]]);
  });
});

async function tessellate(stepBytes: Uint8Array): Promise<StepAttributionTessellation> {
  const { default: occtimportjs } = await import("occt-import-js");
  const occt = await occtimportjs();
  const imported = occt.ReadStepFile(stepBytes, null);
  expect(imported.success).toBe(true);
  const meshes = (imported.meshes ?? []).map((mesh: {
    attributes?: { position?: { array: ArrayLike<number> } };
    index?: { array: ArrayLike<number> };
    brep_faces?: Array<{ first: number; last: number }>;
  }) => ({
    positions: mesh.attributes?.position?.array ?? [],
    indices: mesh.index?.array ?? [],
    brepFaces: mesh.brep_faces ?? []
  }));
  return buildStepAttributionTessellation(meshes, { unitScale: 0.001 });
}

function faceInfos(input: StepAttributionTessellation): OcctFaceInfo[] {
  const faces: OcctFaceInfo[] = input.faceIds.map((faceId) => ({
    faceId,
    area: 0,
    centroid: [0, 0, 0],
    avgNormal: [0, 0, 0],
    normalCoherence: 0
  }));
  const triangleCount = input.indices.length / 3;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const face = faces[input.triangleFaceIndex[triangle]!]!;
    const a = vertexAt(input, input.indices[triangle * 3]!);
    const b = vertexAt(input, input.indices[triangle * 3 + 1]!);
    const c = vertexAt(input, input.indices[triangle * 3 + 2]!);
    const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const area = Math.hypot(nx, ny, nz) / 2;
    face.area += area;
    face.centroid[0] += ((a[0] + b[0] + c[0]) / 3) * area;
    face.centroid[1] += ((a[1] + b[1] + c[1]) / 3) * area;
    face.centroid[2] += ((a[2] + b[2] + c[2]) / 3) * area;
    face.avgNormal[0] += nx / 2;
    face.avgNormal[1] += ny / 2;
    face.avgNormal[2] += nz / 2;
  }
  for (const face of faces) {
    if (face.area > 0) {
      face.centroid = face.centroid.map((value) => value / face.area) as [number, number, number];
    }
    const length = Math.hypot(...face.avgNormal);
    face.normalCoherence = face.area > 0 ? length / face.area : 0;
    face.avgNormal = (length > 0 ? face.avgNormal.map((value) => value / length) : [0, 0, 1]) as [number, number, number];
  }
  return faces;
}

function vertexAt(input: StepAttributionTessellation, index: number): [number, number, number] {
  return [input.positions[index * 3]!, input.positions[index * 3 + 1]!, input.positions[index * 3 + 2]!];
}
