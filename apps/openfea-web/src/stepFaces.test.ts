// Unit tests for the STEP B-rep face registry (plan A-M3 stage 1) against the
// checked-in box-with-bore fixture. occt-import-js runs fine in Node, so this
// exercises the REAL tessellation + brep_faces ranges, not synthetic data.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OcctMesh } from "occt-import-js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildStepFaceRegistry,
  resolvePickedStepFace,
  stepAttributionForRegistry,
  stepFaceFingerprint,
  stepFaceIdForMeshTriangle,
  stepFaceRecordForId,
  stepSupportFaceIdForPickedFace,
  type StepFaceRegistry
} from "./stepFaces";
import { holeOpenings } from "./components/viewer/picking/holeOpenings";

const FIXTURE_DIMENSIONS_MM = { x: 60, y: 40, z: 20, boreDiameter: 12 };

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step"
);

async function importFixtureMeshes(): Promise<OcctMesh[]> {
  const { default: occtimportjs } = await import("occt-import-js");
  const occt = await occtimportjs();
  const result = occt.ReadStepFile(new Uint8Array(readFileSync(fixturePath)), null);
  expect(result.success).toBe(true);
  return result.meshes ?? [];
}

describe("STEP face registry (box-with-bore fixture)", () => {
  let registry: StepFaceRegistry;
  let meshes: OcctMesh[];

  beforeAll(async () => {
    meshes = await importFixtureMeshes();
    registry = buildStepFaceRegistry(meshes);
  }, 60_000);

  it("finds one face record per brep face with global step-face ids", () => {
    const totalBrepFaces = meshes.reduce((total, mesh) => total + (mesh.brep_faces?.length ?? 0), 0);
    // Box with a through-bore: 6 box faces (two carry the bore hole) + 1 cylinder.
    expect(totalBrepFaces).toBe(7);
    expect(registry.faces).toHaveLength(7);
    expect(registry.faces.map((face) => face.faceId)).toEqual(
      Array.from({ length: 7 }, (_value, index) => `step-face-${index}`)
    );
    expect(registry.displayFaces).toHaveLength(7);
  });

  it("computes real areas, centroids, and normals in STEP model units (mm)", () => {
    const { x, y, z, boreDiameter } = FIXTURE_DIMENSIONS_MM;
    const boreRadius = boreDiameter / 2;

    // The four un-bored box sides have exact rectangular areas.
    const sideAreas = registry.faces.map((face) => Math.round(face.area));
    expect(sideAreas).toContain(x * z); // front/back (60x20)
    expect(sideAreas).toContain(y * z); // left/right (40x20)

    // Top/bottom carry the bore hole: x*y - pi*r^2 (tessellated circle is
    // slightly smaller, allow 2%).
    const boredArea = x * y - Math.PI * boreRadius ** 2;
    const boredFaces = registry.faces.filter((face) => Math.abs(face.area - boredArea) / boredArea < 0.02);
    expect(boredFaces.length).toBe(2);

    // The bore cylinder: lateral area 2*pi*r*z (tessellated, allow 2%).
    const boreArea = 2 * Math.PI * boreRadius * z;
    const boreFace = registry.faces.find((face) => Math.abs(face.area - boreArea) / boreArea < 0.02);
    expect(boreFace).toBeDefined();
    // Curved face: area-weighted normals cancel around the cylinder. Never
    // normalize that floating-point residue into a fake planar direction.
    expect(Math.hypot(...boreFace!.avgNormal)).toBeLessThan(1e-12);
    expect(boreFace).toMatchObject({ surfaceType: "cylindrical", cylinder: { interior: true } });
    expect(boreFace!.cylinder!.radius).toBeCloseTo(boreRadius, 3);
    expect(boreFace!.cylinder!.length).toBeCloseTo(z, 3);
    expect(Math.abs(boreFace!.cylinder!.axis[2])).toBeCloseTo(1, 6);
    expect(registry.displayFaces.find((face) => face.id === boreFace!.faceId)?.label).toContain("Cylindrical hole wall");
    const boreDisplayFace = registry.displayFaces.find((face) => face.id === boreFace!.faceId)!;
    expect(boreDisplayFace).toMatchObject({ surfaceType: "cylindrical", interiorSurface: true });
    expect(boreDisplayFace.surfaceRadius).toBeCloseTo(boreRadius * registry.normalization.scale, 3);
    expect(boreDisplayFace.surfaceLength).toBeCloseTo(z * registry.normalization.scale, 3);
    expect(boreFace!.centroid[0]).toBeCloseTo(x / 2, 0);
    expect(boreFace!.centroid[1]).toBeCloseTo(y / 2, 0);

    // A planar side face has an axis-aligned unit average normal.
    const planarSide = registry.faces.find((face) => Math.round(face.area) === y * z)!;
    const dominant = Math.max(...planarSide.avgNormal.map(Math.abs));
    expect(dominant).toBeGreaterThan(0.999);
  });

  it("maps every tessellation triangle back to exactly its owning face", () => {
    for (const face of registry.faces) {
      const [first, last] = face.triangleRange;
      expect(stepFaceIdForMeshTriangle(registry, face.meshIndex, first)).toBe(face.faceId);
      expect(stepFaceIdForMeshTriangle(registry, face.meshIndex, last)).toBe(face.faceId);
      expect(stepFaceIdForMeshTriangle(registry, face.meshIndex, Math.floor((first + last) / 2))).toBe(face.faceId);
    }
    const meshTriangleCount = registry.meshes[0]!.indices.length / 3;
    expect(stepFaceIdForMeshTriangle(registry, 0, meshTriangleCount)).toBeNull();
    expect(stepFaceIdForMeshTriangle(registry, 4, 0)).toBeNull();
  });

  it("issues quantized fingerprints that survive re-tessellation of the same file", async () => {
    const secondImport = buildStepFaceRegistry(await importFixtureMeshes());
    expect(secondImport.faces.map((face) => face.fingerprint)).toEqual(registry.faces.map((face) => face.fingerprint));
    // Distinct faces get distinct fingerprints on this fixture.
    expect(new Set(registry.faces.map((face) => face.fingerprint)).size).toBe(registry.faces.length);
    // Small numeric jitter within quantization does not change the digest.
    const face = registry.faces[0]!;
    expect(stepFaceFingerprint(face.area * 1.0005, face.centroid, face.avgNormal)).toBe(face.fingerprint);
  }, 60_000);

  it("produces viewer-space display faces matching the normalized STEP preview transform", () => {
    // normalizedStepPreviewFromMeshes scales the model to max dimension 2.4
    // and centers it on the origin; display faces must land inside that box.
    for (const displayFace of registry.displayFaces) {
      for (const component of displayFace.center) {
        expect(Math.abs(component)).toBeLessThanOrEqual(1.21);
      }
      expect(displayFace.area).toBeGreaterThan(0);
      expect(displayFace.label).toMatch(/F\d+/);
    }
    const scale = registry.normalization.scale;
    expect(scale).toBeCloseTo(2.4 / FIXTURE_DIMENSIONS_MM.x, 6);
    const record = registry.faces[0]!;
    const displayFace = registry.displayFaces[0]!;
    expect(displayFace.center[0]).toBeCloseTo(record.centroid[0] * scale + registry.normalization.offset[0], 6);
  });

  it("creates support-only pick disks across both cylindrical hole openings", () => {
    const boreArea = 2 * Math.PI * (FIXTURE_DIMENSIONS_MM.boreDiameter / 2) * FIXTURE_DIMENSIONS_MM.z;
    const boreFace = registry.faces.find((face) => Math.abs(face.area - boreArea) / boreArea < 0.02)!;
    const disks = holeOpenings(registry);

    expect(disks).toHaveLength(2);
    expect(disks.every((disk) => disk.faceId === boreFace.faceId)).toBe(true);
    expect(disks[0]!.radius).toBeCloseTo((FIXTURE_DIMENSIONS_MM.boreDiameter / 2) * registry.normalization.scale * 0.82, 6);
    const axialSeparation = Math.hypot(
      disks[1]!.center[0] - disks[0]!.center[0],
      disks[1]!.center[1] - disks[0]!.center[1],
      disks[1]!.center[2] - disks[0]!.center[2]
    );
    expect(axialSeparation).toBeCloseTo(FIXTURE_DIMENSIONS_MM.z * registry.normalization.scale, 6);
  });

  it("redirects a matching blind-hole bottom support to its cylindrical wall", () => {
    const boreArea = 2 * Math.PI * (FIXTURE_DIMENSIONS_MM.boreDiameter / 2) * FIXTURE_DIMENSIONS_MM.z;
    const boreFace = registry.faces.find((face) => Math.abs(face.area - boreArea) / boreArea < 0.02)!;
    const cylinder = boreFace.cylinder!;
    const capFaceId = "step-face-blind-cap";
    const halfLength = cylinder.length / 2;
    const blindHoleRegistry: StepFaceRegistry = {
      ...registry,
      faces: [
        ...registry.faces,
        {
          faceId: capFaceId,
          meshIndex: boreFace.meshIndex,
          triangleRange: [0, 0],
          triangleCount: 1,
          area: Math.PI * cylinder.radius ** 2,
          centroid: [
            boreFace.centroid[0] + cylinder.axis[0] * halfLength,
            boreFace.centroid[1] + cylinder.axis[1] * halfLength,
            boreFace.centroid[2] + cylinder.axis[2] * halfLength
          ],
          avgNormal: [...cylinder.axis],
          surfaceType: "planar",
          fingerprint: "blind-hole-cap"
        }
      ]
    };

    expect(stepSupportFaceIdForPickedFace(blindHoleRegistry, capFaceId)).toBe(boreFace.faceId);
    expect(stepSupportFaceIdForPickedFace(blindHoleRegistry, boreFace.faceId)).toBe(boreFace.faceId);
  });

  it("keeps unrelated planar support faces unchanged", () => {
    const largePlanarFace = registry.faces.find((face) => face.surfaceType === "planar" && face.area > 700)!;
    expect(stepSupportFaceIdForPickedFace(registry, largePlanarFace.faceId)).toBe(largePlanarFace.faceId);
    expect(stepSupportFaceIdForPickedFace(registry, "step-face-missing")).toBe("step-face-missing");
  });

  it("flattens to a transferable attribution tessellation with per-triangle faceIds", () => {
    const attribution = stepAttributionForRegistry(registry);
    expect(attribution.unitScale).toBe(0.001);
    expect(attribution.faceIds).toEqual(registry.faces.map((face) => face.faceId));
    expect(attribution.triangleFaceIndex.length * 3).toBe(attribution.indices.length);
    // Triangle ownership must agree with the registry's binary search.
    for (let triangle = 0; triangle < attribution.triangleFaceIndex.length; triangle += 1) {
      const expected = stepFaceIdForMeshTriangle(registry, 0, triangle);
      expect(attribution.faceIds[attribution.triangleFaceIndex[triangle]!]).toBe(expected);
    }
  });

  it("looks up records by faceId", () => {
    expect(stepFaceRecordForId(registry, "step-face-3")?.faceId).toBe("step-face-3");
    expect(stepFaceRecordForId(registry, "step-face-99")).toBeNull();
    expect(stepFaceRecordForId(registry, "face-upload-top")).toBeNull();
  });

  describe("resolvePickedStepFace", () => {
    const { x, y, z, boreDiameter } = FIXTURE_DIMENSIONS_MM;
    const toViewer = (model: [number, number, number]): [number, number, number] => [
      model[0] * registry.normalization.scale + registry.normalization.offset[0],
      model[1] * registry.normalization.scale + registry.normalization.offset[1],
      model[2] * registry.normalization.scale + registry.normalization.offset[2]
    ];
    const topFaceId = () => {
      const boredArea = x * y - Math.PI * (boreDiameter / 2) ** 2;
      return registry.faces.find((face) => Math.abs(face.area - boredArea) / boredArea < 0.02 && face.centroid[2] > z / 2)!.faceId;
    };
    const boreFaceId = () => {
      const boreArea = 2 * Math.PI * (boreDiameter / 2) * z;
      return registry.faces.find((face) => Math.abs(face.area - boreArea) / boreArea < 0.02)!.faceId;
    };

    it("resolves a pick on a planar face by point-to-triangle distance", () => {
      const resolved = resolvePickedStepFace(registry, toViewer([10, 10, z]), [0, 0, 1]);
      expect(resolved?.faceId).toBe(topFaceId());
    });

    it("resolves a pick on the bore cylinder via the nearest triangle's own normal", () => {
      // The bore is a hole, so its wall normals point toward the axis: -X at
      // the +X side of the bore — the same normal a viewport raycast reports.
      const resolved = resolvePickedStepFace(registry, toViewer([x / 2 + boreDiameter / 2, y / 2, z / 2]), [-1, 0, 0]);
      expect(resolved?.faceId).toBe(boreFaceId());
    });

    it("tolerates the picked id's 0.01 viewer-unit quantization", () => {
      const quantized = toViewer([10, 10, z]).map((value) => Math.round(value * 100) / 100) as [number, number, number];
      const resolved = resolvePickedStepFace(registry, quantized, [0, 0, 1]);
      expect(resolved?.faceId).toBe(topFaceId());
    });

    it("returns null for points off every surface and for disagreeing normals", () => {
      // Bore axis midpoint: 6 mm from the nearest surface, far beyond tolerance.
      expect(resolvePickedStepFace(registry, toViewer([x / 2, y / 2, z / 2]), [0, 0, 1])).toBeNull();
      // On the top face but with an inverted normal: the gate rejects it and
      // no other face is within tolerance.
      expect(resolvePickedStepFace(registry, toViewer([10, 10, z]), [0, 0, -1])).toBeNull();
    });
  });
});

describe("a part of a cylinder", () => {
  /** A strip of the surface at `radius(angle)` about an axis along Y through (3, 0, 4), 10 long. */
  function strip(from: number, to: number, inward: boolean, radius: (angle: number) => number = () => 5): OcctMesh {
    const steps = 16;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const angle = (from + (to - from) * step / steps) * Math.PI / 180;
      for (const y of [0, 10]) positions.push(3 + radius(angle) * Math.cos(angle), y, 4 + radius(angle) * Math.sin(angle));
      if (step === steps) break;
      const [a, b, c, d] = [2 * step, 2 * step + 1, 2 * step + 2, 2 * step + 3];
      indices.push(...(inward ? [a, c, b, b, c, d] : [a, b, c, b, d, c]));
    }
    return { name: "strip", attributes: { position: { array: positions } }, index: { array: indices }, brep_faces: [{ first: 0, last: 2 * steps - 1, color: null }] } as unknown as OcctMesh;
  }
  const only = (mesh: OcctMesh) => { const { faces, displayFaces } = buildStepFaceRegistry([mesh]); return { record: faces[0]!, display: displayFaces[0]! }; };

  it("keeps the axis, radius and side of half a hole and of a rounded edge", () => {
    for (const [from, to, inward] of [[0, 180, true], [90, 180, false]] as const) {
      const { record, display } = only(strip(from, to, inward));
      expect(record.surfaceType).toBe("curved");
      expect(record.cylinder).toBeUndefined();
      expect(record.partialCylinder!.axis.map(Math.abs)).toEqual([0, 1, 0]);
      expect(record.partialCylinder!.radius).toBeCloseTo(5, 5);
      expect(record.partialCylinder!.length).toBeCloseTo(10, 5);
      expect(record.partialCylinder!.interior).toBe(inward);
      expect(display.interiorSurface).toBe(inward);
      expect(display.surfaceAxis).toEqual(record.partialCylinder!.axis);
      expect(display.label).toMatch(/^Curved surface/);
    }
  });

  it("does not take an ellipse or a wave for one", () => {
    expect(only(strip(0, 180, true, (angle) => 5 / Math.hypot(Math.cos(angle), 1.3 * Math.sin(angle)))).record).toMatchObject({ surfaceType: "curved" });
    expect(only(strip(0, 180, true, (angle) => 5 / Math.hypot(Math.cos(angle), 1.3 * Math.sin(angle)))).record.partialCylinder).toBeUndefined();
    expect(only(strip(0, 180, true, (angle) => 5 + 0.5 * Math.sin(6 * angle))).record.partialCylinder).toBeUndefined();
  });
});

describe("stepRegistryDimensions (2026-09 review D27)", () => {
  it("measures the bounding size from the registry meshes without the viewer", async () => {
    const { stepRegistryDimensions } = await import("./stepFaces");
    const registry = {
      meshes: [
        { positions: Float32Array.from([0, 0, 0, 10, 0, 0, 10, 5, 0]) },
        { positions: Float32Array.from([0, 0, 2, 4, 5, 2]) }
      ]
    } as unknown as Parameters<typeof stepRegistryDimensions>[0];
    expect(stepRegistryDimensions(registry)).toEqual({ x: 10, y: 5, z: 2, units: "mm" });
    expect(stepRegistryDimensions({ meshes: [] } as unknown as Parameters<typeof stepRegistryDimensions>[0])).toBeUndefined();
  });
});
