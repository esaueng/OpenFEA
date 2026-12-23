import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { VIEWER_ISOMETRIC_GIZMO_VIEW, gizmoViewTargetToRequest } from "../camera/cameraPoses";
import { SCENE_COLORS } from "../sceneColors";
import { VIEWER_AXIS_HEAD_RADIUS, VIEWER_AXIS_LABEL_BADGE_RADIUS, VIEWER_AXIS_LABEL_FONT_SIZE, VIEWER_AXIS_LABEL_FONT_WEIGHT, VIEWER_AXIS_LABEL_OUTLINE_WIDTH, VIEWER_COMPACT_HEIGHT, VIEWER_COMPACT_QUERY, VIEWER_GIZMO_ALIGNMENT, VIEWER_GIZMO_AXIS_LENGTH, VIEWER_GIZMO_COMPACT_MARGIN, VIEWER_GIZMO_COMPACT_SCALE, VIEWER_GIZMO_LABEL_DISTANCE, VIEWER_GIZMO_MARGIN, VIEWER_GIZMO_SCALE, VIEWER_VIEW_CUBE_BODY_OPACITY, VIEWER_VIEW_CUBE_CORNER_HIT_RADIUS, VIEWER_VIEW_CUBE_CORNER_RADIUS, VIEWER_VIEW_CUBE_FACE_HOVER_OPACITY, VIEWER_VIEW_CUBE_FACE_LABEL_FONT_SIZE, VIEWER_VIEW_CUBE_FACE_OPACITY, VIEWER_VIEW_CUBE_SIZE, getViewCubeCornerDescriptors, getViewCubeFaceDescriptors, shouldShowViewCubeFaceLabel, viewCubeFaceToGizmoTarget, viewCubePalette, viewerGizmoLayout } from "./viewCubeLayout";

function expectVectorCloseTo(actual: THREE.Vector3, expected: number[]) {
  expect(actual.x).toBeCloseTo(expected[0] ?? 0);
  expect(actual.y).toBeCloseTo(expected[1] ?? 0);
  expect(actual.z).toBeCloseTo(expected[2] ?? 0);
}

describe("view gizmo layout", () => {
  test("positions the viewer XYZ axes in the bottom-right corner", () => {
    expect(VIEWER_GIZMO_ALIGNMENT).toBe("bottom-right");
  });

  test("places the bottom-right gizmo away from the viewport corner", () => {
    expect(VIEWER_GIZMO_MARGIN).toEqual([112, 112]);
    expect(VIEWER_GIZMO_MARGIN[0]).toBe(VIEWER_GIZMO_MARGIN[1]);
    expect(VIEWER_GIZMO_MARGIN[0]).toBeGreaterThan(83);
  });

  test("shrinks the gizmo on phone-width viewers in the same proportions", () => {
    expect(VIEWER_COMPACT_QUERY).toBe("(max-width: 640px)");
    // Over an open table on a window 900 px high the view is 403 px: the full scale card would lie on the part.
    expect(VIEWER_COMPACT_HEIGHT).toBeGreaterThan(403);
    expect(VIEWER_GIZMO_COMPACT_SCALE).toBeLessThan(VIEWER_GIZMO_SCALE);
    // The margin keeps clear of the corner by the same ratio as the full-size gizmo.
    expect(VIEWER_GIZMO_COMPACT_MARGIN[0] / VIEWER_GIZMO_COMPACT_SCALE).toBeGreaterThanOrEqual(83 / VIEWER_GIZMO_SCALE);
  });

  test("renders compact positive viewer XYZ axis labels", () => {
    expect(VIEWER_GIZMO_SCALE).toBe(40);
    expect(VIEWER_AXIS_HEAD_RADIUS).toBe(0.26);
    expect(VIEWER_AXIS_LABEL_BADGE_RADIUS).toBe(0.18);
    expect(VIEWER_AXIS_LABEL_FONT_SIZE).toBe(0.24);
    expect(VIEWER_AXIS_LABEL_FONT_WEIGHT).toBe(800);
    expect(VIEWER_AXIS_LABEL_OUTLINE_WIDTH).toBe(0.028);
  });
});

describe("view cube", () => {
  test("renders a positive-octant triad view cube without negative label clutter", () => {
    expect(VIEWER_VIEW_CUBE_SIZE).toBe(1.2);
    expect(VIEWER_VIEW_CUBE_BODY_OPACITY).toBe(1);
    expect(VIEWER_VIEW_CUBE_FACE_OPACITY).toBe(0.62);
    expect(VIEWER_VIEW_CUBE_FACE_HOVER_OPACITY).toBe(0.78);
    expect(VIEWER_GIZMO_AXIS_LENGTH).toBe(1.75);
    expect(VIEWER_GIZMO_LABEL_DISTANCE).toBe(1.9);
    expect(viewerGizmoLayout().origin).toEqual([0, 0, 0]);
    expect(viewerGizmoLayout().cubeMin).toEqual([0, 0, 0]);
    expect(viewerGizmoLayout().cubeMax).toEqual([1.2, 1.2, 1.2]);
    expect(viewerGizmoLayout().cubeCenter).toEqual([0.6, 0.6, 0.6]);
    expect(viewerGizmoLayout().contentCenter).toEqual([0.95, 0.95, 0.95]);
    expect(viewerGizmoLayout().contentOffset).toEqual([-0.95, -0.95, -0.95]);
    expect(viewerGizmoLayout().axisCapPositions).toEqual({
      x: [1.9, 0, 0],
      y: [0, 1.9, 0],
      z: [0, 0, 1.9]
    });
    expect(VIEWER_GIZMO_LABEL_DISTANCE).toBeGreaterThan(VIEWER_VIEW_CUBE_SIZE);
    expect(VIEWER_VIEW_CUBE_FACE_LABEL_FONT_SIZE).toBe(0.32);
  });

  test("defines all view cube face labels with outward normals and readable text-up directions", () => {
    const descriptors = getViewCubeFaceDescriptors();

    expect(descriptors.map((face) => face.label).sort()).toEqual(["Back", "Bottom", "Front", "Left", "Right", "Top"]);
    expect(new Set(descriptors.map((face) => face.label)).size).toBe(6);

    const expected = new Map([
      ["Front", { normal: [0, 1, 0], textUp: [0, 0, 1] }],
      ["Back", { normal: [0, -1, 0], textUp: [0, 0, 1] }],
      ["Left", { normal: [1, 0, 0], textUp: [0, 0, 1] }],
      ["Right", { normal: [-1, 0, 0], textUp: [0, 0, 1] }],
      ["Top", { normal: [0, 0, 1], textUp: [-1, 0, 0] }],
      ["Bottom", { normal: [0, 0, -1], textUp: [1, 0, 0] }]
    ]);

    for (const descriptor of descriptors) {
      const rotation = new THREE.Euler(...descriptor.rotation);
      const actualNormal = new THREE.Vector3(0, 0, 1).applyEuler(rotation);
      const actualTextUp = new THREE.Vector3(0, 1, 0).applyEuler(rotation);
      const faceExpected = expected.get(descriptor.label);

      expectVectorCloseTo(actualNormal, faceExpected?.normal ?? []);
      expectVectorCloseTo(actualTextUp, faceExpected?.textUp ?? []);
    }
  });

  test("defines clickable view cube corners for every signed diagonal", () => {
    const descriptors = getViewCubeCornerDescriptors();
    const cubeSize = VIEWER_VIEW_CUBE_SIZE;

    expect(descriptors).toHaveLength(8);
    expect(new Set(descriptors.map((corner) => corner.title)).size).toBe(8);
    expect(new Set(descriptors.map((corner) => corner.position.join(","))).size).toBe(8);
    expect(descriptors.map((corner) => corner.position.join(",")).sort()).toEqual([
      `0,0,0`,
      `0,0,${cubeSize}`,
      `0,${cubeSize},0`,
      `0,${cubeSize},${cubeSize}`,
      `${cubeSize},0,0`,
      `${cubeSize},0,${cubeSize}`,
      `${cubeSize},${cubeSize},0`,
      `${cubeSize},${cubeSize},${cubeSize}`
    ]);
    expect(descriptors.map((corner) => corner.direction.join(",")).sort()).toEqual([
      "-1,-1,-1",
      "-1,-1,1",
      "-1,1,-1",
      "-1,1,1",
      "1,-1,-1",
      "1,-1,1",
      "1,1,-1",
      "1,1,1"
    ]);
    expect(descriptors.find((corner) => corner.direction.join(",") === "1,1,1")?.title).toBe("View +X +Y +Z");
  });

  test("uses a larger invisible hit target without enlarging visible view cube corner balls", () => {
    expect(VIEWER_VIEW_CUBE_CORNER_RADIUS).toBe(0.082);
    expect(VIEWER_VIEW_CUBE_CORNER_HIT_RADIUS).toBeGreaterThan(VIEWER_VIEW_CUBE_CORNER_RADIUS * 2);
  });

  test("rotates the top face label 90 degrees counterclockwise while keeping it flat", () => {
    const top = getViewCubeFaceDescriptors().find((face) => face.label === "Top");

    expect(top?.rotation).toEqual([0, 0, Math.PI / 2]);
    expect(new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(...top!.rotation)).toArray()).toEqual([0, 0, 1]);
  });

  test("shows view cube face labels for any camera-facing normal half-space", () => {
    expect(shouldShowViewCubeFaceLabel(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1))).toBe(true);
    expect(shouldShowViewCubeFaceLabel(new THREE.Vector3(0, 0, 1), new THREE.Vector3(10, 0, 0.1))).toBe(true);
    expect(shouldShowViewCubeFaceLabel(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1))).toBe(false);
    expect(shouldShowViewCubeFaceLabel(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))).toBe(false);
  });

  test("maps view cube faces and center button to camera reset requests", () => {
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Front"))).toBe("y");
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Back"))).toBe("y");
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Right"))).toBe("x");
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Left"))).toBe("x");
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Top"))).toBe("z");
    expect(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget("Bottom"))).toBe("z");
    expect(gizmoViewTargetToRequest("+x")).toBe("x");
    expect(gizmoViewTargetToRequest("+y")).toBe("y");
    expect(gizmoViewTargetToRequest("+z")).toBe("z");
    expect(gizmoViewTargetToRequest("front")).toBe("y");
    expect(gizmoViewTargetToRequest("right")).toBe("x");
    expect(gizmoViewTargetToRequest("top")).toBe("z");
    expect(gizmoViewTargetToRequest("iso")).toBe("iso");
    expect(VIEWER_ISOMETRIC_GIZMO_VIEW).toBe("iso");
  });
});

describe("view cube palette", () => {
  test("haloes the lettering in the ground colour of each theme", () => {
    // A near-black outline around the dark light-theme lettering merged the two.
    expect(viewCubePalette("light").labelOutline).toBe(SCENE_COLORS.light.ground);
    expect(viewCubePalette("dark").labelOutline).toBe(SCENE_COLORS.dark.ground);
  });

  test("is grey, so that a colour in the view means a load or a result", () => {
    for (const themeMode of ["dark", "light"] as const) {
      for (const [part, color] of Object.entries(viewCubePalette(themeMode))) {
        const channels = [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));
        expect(Math.max(...channels) - Math.min(...channels), `${themeMode} ${part}`).toBeLessThanOrEqual(20);
      }
    }
  });
});
