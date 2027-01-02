import { describe, expect, it } from "vitest";
import { acceptedStepRepair, assertBoundedStepInput, stepGeometryInspection, type StepRepairMeasures } from "./stepGeometry";

const HEALTHY = { volumeCount: 1, surfaceCount: 6, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, hasBodyWithoutVolume: false };

describe("what a check of a STEP part says", () => {
  it.each([
    ["nothing could be read", "unreadable" as const, { status: "invalid", issue: "import_failed", message: "This STEP file could not be read. It may be damaged; export it again." }],
    ["there is nothing in it", { ...HEALTHY, volumeCount: 0, surfaceCount: 0 }, { status: "invalid", issue: "import_failed", message: "The STEP file has no solid body and no faces." }],
    ["a face is bad, whatever else is wrong", { ...HEALTHY, volumeCount: 0, orphanSurfaceCount: 6, surfaceFault: "face 2" }, { status: "open_shell", issue: "invalid_surface_loop", surfaceMeshValid: false, message: "The part has an open or damaged face: face 2" }],
    ["there is no solid", { ...HEALTHY, volumeCount: 0, orphanSurfaceCount: 6, openBoundaryCurveCount: 4 }, { status: "open_shell", issue: "no_solid_volume", surfaceMeshValid: true, orphanSurfaceCount: 6, openBoundaryCurveCount: 4 }],
    ["a solid is flat, before its loose faces", { ...HEALTHY, orphanSurfaceCount: 1, hasBodyWithoutVolume: true }, { status: "invalid", issue: "degenerate_volume" }],
    ["one face is loose", { ...HEALTHY, orphanSurfaceCount: 1 }, { status: "open_shell", issue: "orphan_surfaces", message: "The STEP file has 1 open surface that belongs to no solid body." }],
    ["1,200 faces are loose", { ...HEALTHY, orphanSurfaceCount: 1200 }, { message: "The STEP file has 1,200 open surfaces that belong to no solid body." }],
    ["a face beside a solid is not complete in the file", { ...HEALTHY, unreadSurfaceCount: 1 }, { status: "open_shell", issue: "orphan_surfaces", message: "1 face is not complete in the file. It may be damaged; export it again if you can." }],
    ["the faces that are left are open", { ...HEALTHY, volumeCount: 0, unreadSurfaceCount: 2 }, { issue: "no_solid_volume", message: "The part has gaps between its faces, so it is not a closed solid yet. 2 faces are not complete in the file. It may be damaged; export it again if you can." }]
  ])("when %s", (_, findings, expected) => {
    expect(stepGeometryInspection(findings)).toMatchObject({ repairable: false, ...expected });
  });

  it.each([
    ["all of it is inside out", { ...HEALTHY, insideOutVolumeCount: 1 }, { repairable: true, issue: "inside_out", message: "The faces of this part point inwards, as if turned inside out. Close the gaps turns them round." }],
    ["one of its bodies is", { ...HEALTHY, volumeCount: 3, insideOutVolumeCount: 1 }, { repairable: true, issue: "inside_out", message: "The faces of 1 of the 3 bodies point inwards, as if turned inside out. Close the gaps turns them round." }],
    ["it is, and a face is loose, which no repair can place", { ...HEALTHY, insideOutVolumeCount: 1, orphanSurfaceCount: 1 }, { repairable: false, issue: "orphan_surfaces" }],
    ["only some of its faces are", { ...HEALTHY, mixedVolumeCount: 1, insideOutVolumeCount: 1 }, { repairable: false, issue: "mixed_sides", message: "Some faces of this part point inwards and others outwards, so nobody knows on which side it is solid. Export it again from your CAD program as a solid body." }]
  ])("when %s, and does not speak of gaps", (_, findings, expected) => {
    expect(stepGeometryInspection(findings)).toMatchObject(expected);
  });

  it("only reports open edges of a healthy solid", () => {
    const inspection = stepGeometryInspection({ ...HEALTHY, openBoundaryCurveCount: 8 });
    expect(inspection).toEqual({ status: "solid", volumeCount: 1, surfaceCount: 6, orphanSurfaceCount: 0, openBoundaryCurveCount: 8, surfaceMeshValid: true, repairable: false });
  });

  it("wants between one byte and 32 MiB", () => {
    expect(() => assertBoundedStepInput(new Uint8Array(0))).toThrow("between 1 byte and 32 MiB");
    expect(() => assertBoundedStepInput(new Uint8Array(32 * 1024 * 1024))).not.toThrow();
    expect(() => assertBoundedStepInput(new Uint8Array(32 * 1024 * 1024 + 1))).toThrow("between 1 byte and 32 MiB");
  });
});

describe("which repairs are accepted", () => {
  const closed = (change: { before?: Partial<StepRepairMeasures["before"]>; after?: Partial<StepRepairMeasures["after"]>; caps?: number; profile?: StepRepairMeasures["profile"] } = {}) => acceptedStepRepair({
    profile: change.profile ?? "explicit", toleranceMm: 0.05, cappedSurfaceCount: change.caps ?? 0,
    before: { volumeCount: 1, openBoundaryCurveCount: 4, orphanSurfaceCount: 0, volumeMm3: 1000, diagonalMm: 100, ...change.before },
    after: { volumeCount: 1, openBoundaryCurveCount: 0, orphanSurfaceCount: 0, volumeMm3: 1000, diagonalMm: 100, hasBodyWithoutVolume: false, ...change.after }
  });

  it("reports what changed", () => {
    expect(closed({ caps: 2, after: { volumeMm3: 1040, diagonalMm: 101 } })).toEqual({
      method: "heal_and_cap", profile: "explicit", toleranceMm: 0.05, cappedSurfaceCount: 2, originalVolumeCount: 1, repairedVolumeCount: 1,
      originalOpenBoundaryCurveCount: 4, repairedOpenBoundaryCurveCount: 0, originalOrphanSurfaceCount: 0, repairedOrphanSurfaceCount: 0,
      originalVolumeMm3: 1000, repairedVolumeMm3: 1040, relativeVolumeChange: 0.04, relativeBoundsChange: 0.01
    });
    const fromFaces = closed({ before: { volumeCount: 0, volumeMm3: undefined } });
    expect(fromFaces.method).toBe("heal");
    expect(fromFaces).not.toHaveProperty("originalVolumeMm3");
    expect(fromFaces).not.toHaveProperty("relativeVolumeChange");
  });

  it.each([
    ["no solid from loose faces", { before: { volumeCount: 0, volumeMm3: undefined }, after: { volumeCount: 0, volumeMm3: undefined } }, "still has open faces"],
    ["a solid that was lost", { after: { volumeCount: 0, volumeMm3: undefined } }, "could not be joined within 0.05 mm"],
    ["a face outside the solid", { after: { orphanSurfaceCount: 2 } }, "left 2 open surfaces outside"],
    ["a flat solid beside others", { after: { hasBodyWithoutVolume: true } }, "a solid body without volume"],
    ["no volume at all", { after: { volumeMm3: 1e-7 } }, "cannot be used"],
    ["another size", { after: { diagonalMm: 102.1 } }, "changed the part too much (size 2.10%, volume 0.00%)"],
    ["another volume", { after: { volumeMm3: 940 } }, "changed the part too much (size 0.00%, volume 6.00%)"]
  ])("refuses %s", (_, change, message) => {
    expect(() => closed(change)).toThrow(message);
  });

  it("allows less when nobody asked for the repair", () => {
    expect(() => closed({ after: { diagonalMm: 101.9, volumeMm3: 1049 } })).not.toThrow();
    expect(() => closed({ profile: "automatic", after: { diagonalMm: 100.6 } })).toThrow("changed the part too much");
    expect(() => closed({ profile: "quality", after: { volumeMm3: 1011 } })).toThrow("changed the part too much");
  });
});
