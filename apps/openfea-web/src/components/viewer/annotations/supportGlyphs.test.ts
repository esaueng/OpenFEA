import { describe, expect, test } from "vitest";
import { holeSupportRings, supportGlyphAnchor, supportMarkerAnchor } from "./supportGlyphs";

describe("support glyphs", () => {
  test("rings a held hole at both of its ends and leaves the hole open", () => {
    const face = {
      id: "step-face-hole",
      label: "Cylindrical hole wall F7",
      color: "#8b949e",
      center: [0.2, -0.1, 0.3] as [number, number, number],
      normal: [0, 0, 0] as [number, number, number],
      stressValue: 0,
      surfaceType: "cylindrical" as const,
      surfaceAxis: [0, 0, 2] as [number, number, number],
      surfaceRadius: 0.12,
      surfaceLength: 0.4,
      interiorSurface: true
    };

    const rings = holeSupportRings(face, 0.5)!;

    expect(rings.axis).toEqual([0, 0, 1]);
    expect(rings.innerRadius).toBeGreaterThan(face.surfaceRadius);
    // Clear of the part at each end, or the face around the hole would hide them.
    expect(rings.ends[0].slice(0, 2)).toEqual([0.2, -0.1]);
    expect(rings.ends[0][2]).toBeLessThan(0.1);
    expect(rings.ends[1][2]).toBeGreaterThan(0.5);
    expect(holeSupportRings({ ...face, interiorSurface: false }, 0.5)).toBeNull();
    expect(holeSupportRings({ ...face, surfaceRadius: undefined }, 0.5)).toBeNull();
  });

  test("uses the real cantilever fixed face as the support callout anchor", () => {
    const face = {
      id: "face-base-left",
      label: "Fixed end face",
      color: "#4da3ff",
      center: [-1.8, 0.18, 0] as [number, number, number],
      normal: [-1, 0, 0] as [number, number, number],
      stressValue: 132
    };
    const marker = { id: "support-1", faceId: "face-base-left", type: "fixed", displayLabel: "FS 1", label: "Fixed end face", stackIndex: 0 };

    expect(supportMarkerAnchor("cantilever", marker, face)).toEqual(face.center);
    expect(supportMarkerAnchor("bracket", marker, face)).not.toEqual(face.center);
  });

  test("centers beam and cantilever support glyphs on the fixed end face", () => {
    const face = {
      id: "face-base-left",
      label: "Fixed end face",
      color: "#4da3ff",
      center: [-1.9, 0.14, 0] as [number, number, number],
      normal: [-1, 0, 0] as [number, number, number],
      stressValue: 82
    };
    const marker = { id: "support-1", faceId: "face-base-left", type: "fixed", displayLabel: "FS 1", label: "Fixed end face", stackIndex: 0 };

    const beamAnchor = supportGlyphAnchor("plate", marker, face);
    const cantileverAnchor = supportGlyphAnchor("cantilever", marker, face);

    expect(beamAnchor.x).toBeCloseTo(-1.94);
    expect(beamAnchor.y).toBeCloseTo(0.14);
    expect(beamAnchor.z).toBeCloseTo(0);
    expect(cantileverAnchor.x).toBeCloseTo(-1.94);
    expect(cantileverAnchor.y).toBeCloseTo(0.14);
    expect(cantileverAnchor.z).toBeCloseTo(0);
  });
});
