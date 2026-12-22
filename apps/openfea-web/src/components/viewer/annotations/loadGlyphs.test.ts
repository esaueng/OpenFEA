import { Vector3 } from "three";
import { describe, expect, test } from "vitest";
import type { DisplayFace } from "@openfea/schema";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import { BRACKET_DISPLAY_FACES } from "../../../bracketDisplayGeometry";
import { arrowPointsOutsideSurface, bearingLoadArrow, holeMouth, loadArrowDirection, loadGlyphLabelPosition, loadGlyphSurfacePoint } from "./loadGlyphs";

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

  describe("a bearing load", () => {
    // A bore of radius 0.2 and length 1 along Y, all the way round.
    const bore: DisplayFace = { id: "bore", label: "Bore", color: "#fff", center: [1, 0, 0], normal: [0, 0, 0], stressValue: 0, surfaceType: "cylindrical", surfaceAxis: [0, 1, 0], surfaceRadius: 0.2, surfaceLength: 1, interiorSurface: true };
    const marker = (point?: [number, number, number]): ViewerLoadMarker => ({ id: "load-1", faceId: "bore", type: "bearing_load", value: 500, units: "N", direction: [1, 0, 0], directionLabel: "+X", labelIndex: 0, stackIndex: 0, ...(point ? { point } : {}) });
    const rounded = (arrow: ReturnType<typeof bearingLoadArrow>) => arrow && [arrow.start, arrow.end, arrow.outward].map((vector) => vector.toArray().map((value) => Number(value.toFixed(6)) || 0));

    test("starts on the axis of a hole, at the mouth it was picked from", () => {
      expect(rounded(bearingLoadArrow(marker(), bore))).toEqual([[1, 0.58, 0], [1.54, 0.58, 0], [0, 1, 0]]);
      expect(rounded(bearingLoadArrow(marker([1.2, -0.3, 0]), bore))).toEqual([[1, -0.58, 0], [1.54, -0.58, 0], [0, -1, 0]]);
      // A hole wider than the arrow: its tip touches the wall.
      expect(rounded(bearingLoadArrow(marker(), { ...bore, surfaceRadius: 2 }))).toEqual([[2.46, 0.58, 0], [3, 0.58, 0], [0, 1, 0]]);
    });

    test("finds the axis of half a hole", () => {
      // The mean normal of a half bore is 2/π long, and its centroid as far from the axis in radii.
      const half = { ...bore, surfaceType: "curved" as const, center: [1 + 0.4 / Math.PI, 0, 0] as [number, number, number], normal: [-2 / Math.PI, 0, 0] as [number, number, number] };
      expect(rounded(bearingLoadArrow(marker(), half))![0]).toEqual([1, 0.58, 0]);
    });

    test("ends on the side of a pin that is pressed", () => {
      expect(rounded(bearingLoadArrow(marker([1, 0.4, 0.2]), { ...bore, interiorSurface: false }))).toEqual([[0.23, 0.4, 0], [0.77, 0.4, 0], [-1, 0, 0]]);
    });

    test("falls back to the usual arrow on an older face without an axis", () => {
      const { surfaceAxis: _axis, ...older } = bore;
      expect(bearingLoadArrow(marker(), older)).toBeNull();
      expect(bearingLoadArrow({ ...marker(), type: "force" }, bore)).toBeNull();
    });
  });

  describe("another load on a hole", () => {
    const hole = BRACKET_DISPLAY_FACES.find(({ id }) => id === "face-upright-hole")!;
    const force = (patch: Partial<ViewerLoadMarker> = {}): ViewerLoadMarker => ({ id: "load-1", faceId: hole.id, type: "force", value: 500, units: "N", direction: [0, 0, -1], directionLabel: "-Z", labelIndex: 0, stackIndex: 0, ...patch });
    const halfWidth = hole.surfaceLength! / 2;

    test("is drawn outside the part when it sits at the centre of the wall", () => {
      // A load that moves to the hole stores the centre; one placed from the face list has no point.
      for (const point of [hole.center, undefined]) for (const direction of [[0, 0, -1], [1, 0, 0], [0, -1, 0], [0, 0, 1]] as [number, number, number][]) {
        const marker = force({ point, direction });
        const arrow = arrowPointsOutsideSurface(loadGlyphSurfacePoint(marker, hole), holeMouth(marker, hole)!.outward, new Vector3(...direction), 0.54);
        expect(Math.min(arrow.start.z, arrow.end.z), `${direction}`).toBeGreaterThan(halfWidth);
      }
      // The mean normal of a hole in an imported part is zero.
      expect(holeMouth(force({ point: hole.center }), { ...hole, normal: [0, 0, 0] })!.outward.toArray()).toEqual([0, 0, 1]);
    });

    test("has no arrow when it is a pressure on the whole wall, which pushes to all sides", () => {
      // The holes of the samples store their axis as the normal; those of an imported part store next to nothing, older ones without a kind.
      const { surfaceType: _type, ...older } = hole;
      for (const wall of [hole, { ...hole, normal: [0, 0, 1e-17] as [number, number, number] }, { ...older, normal: [0, 0, 1e-17] as [number, number, number] }]) {
        for (const directionLabel of ["Normal", "Opposite normal"]) expect(loadArrowDirection(force({ type: "pressure", units: "kPa", directionLabel }), wall).length()).toBe(0);
        expect(loadArrowDirection(force(), wall).toArray()).toEqual([0, 0, -1]);
      }
      const half = { ...hole, surfaceType: "curved" as const, normal: [0, 2 / Math.PI, 0] as [number, number, number] };
      expect(loadArrowDirection(force({ type: "pressure", units: "kPa", directionLabel: "Normal" }), half).toArray()).toEqual([0, 1, 0]);
    });

    test("stays where it was picked, and a remote force where it acts", () => {
      const onWall: [number, number, number] = [hole.center[0] + hole.surfaceRadius!, hole.center[1], 0.2];
      expect(loadGlyphSurfacePoint(force({ point: onWall }), hole).toArray()).toEqual(onWall);
      expect(holeMouth(force({ point: onWall }), hole)).toBeNull();
      expect(loadGlyphSurfacePoint(force({ type: "remote_force", point: hole.center }), hole).toArray()).toEqual(hole.center);
      expect(holeMouth(force(), { ...hole, interiorSurface: false })).toBeNull();
    });
  });
});
