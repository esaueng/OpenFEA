import { describe, expect, test } from "vitest";
import { loadGlyphLabelPosition, loadGlyphSurfacePoint } from "./loadGlyphs";

describe("load glyphs", () => {
  test("does not stack-offset explicit point load anchors", () => {
    const face = {
      id: "face-load-top",
      label: "Free end load face",
      color: "#4da3ff",
      center: [0, 0, 0] as [number, number, number],
      normal: [0, 1, 0] as [number, number, number],
      stressValue: 72
    };
    const marker = {
      id: "load-1",
      faceId: "face-load-top",
      point: [0.5, 0.5, 0] as [number, number, number],
      type: "force" as const,
      value: 500,
      units: "N",
      direction: [0, 0, -1] as [number, number, number],
      directionLabel: "-Z",
      labelIndex: 0,
      stackIndex: 3
    };

    expect(loadGlyphSurfacePoint(marker, face).toArray()).toEqual([0.5, 0.5, 0]);
  });

  test("keeps adjacent point load labels in distinct local lanes", () => {
    const face = {
      id: "face-load-top",
      label: "Free end load face",
      color: "#4da3ff",
      center: [0, 0, 0] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
      stressValue: 72
    };
    const markers = [0, 1, 2].map((labelIndex) => ({
      id: `load-${labelIndex + 1}`,
      faceId: "face-load-top",
      point: [0, labelIndex * 0.05, 0] as [number, number, number],
      type: "force" as const,
      value: 500,
      units: "N",
      direction: [0, 0, -1] as [number, number, number],
      directionLabel: "-Z",
      labelIndex,
      stackIndex: 0
    }));

    const labelPositions = markers.map((marker) => loadGlyphLabelPosition(marker, face).toArray());

    expect(new Set(labelPositions.map((position) => position.map((value) => value.toFixed(3)).join(","))).size).toBe(3);
    expect(labelPositions.every((position) => position.every(Number.isFinite))).toBe(true);
  });
});
