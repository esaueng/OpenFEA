import * as THREE from "three";
import type { ScreenBox } from "../../../calloutLabelLayout";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { SCENE_COLORS } from "../sceneColors";
import { type GizmoViewTarget, type ViewCubeCornerDirection, type ViewCubeFaceLabel } from "../camera/cameraPoses";

export const VIEWER_GIZMO_ALIGNMENT = "bottom-right";
/** From the right edge, which app.css repeats for the button under the cube, and from the lower one. */
export const VIEWER_GIZMO_MARGIN: [number, number] = [112, 124];
export const VIEWER_GIZMO_SCALE = 40;
/** Lower than this, as over an open table, the view is laid out as on a phone, with a cube of
 *  two-thirds the size. A phone itself has no room for one. */
export const VIEWER_COMPACT_HEIGHT = 405;
/** Below this width the scale beside the part would cover most of it. */
export const VIEWER_COMPACT_WIDTH = 480;
/** Below this height the scale, a notice and the cube do not fit over each other. */
export const VIEWER_CUBE_HEIGHT = 240;
export const VIEWER_GIZMO_COMPACT_SCALE = 26;
export const VIEWER_GIZMO_COMPACT_MARGIN: [number, number] = [74, 96];
/** In a wide window the cube is at the top right, under the bar. */
export const VIEWER_CUBE_AT_TOP = { scale: 30, margin: [78, 142] as [number, number] };
/** The corner of the view the cube and its axis letters take at any turn. */
export function viewCubeBox(view: { width: number; height: number }, compact: boolean, atTop = false): ScreenBox {
  if (atTop) {
    const { scale, margin: [fromRight, fromTop] } = VIEWER_CUBE_AT_TOP;
    return { x: view.width - fromRight - 2 * scale, y: fromTop - 2 * scale, width: 4 * scale, height: 4 * scale };
  }
  const [right, bottom] = compact ? VIEWER_GIZMO_COMPACT_MARGIN : VIEWER_GIZMO_MARGIN;
  const half = 2 * (compact ? VIEWER_GIZMO_COMPACT_SCALE : VIEWER_GIZMO_SCALE);
  return { x: view.width - right - half, y: view.height - bottom - half, width: 2 * half, height: 2 * half };
}

export const VIEWER_AXIS_HEAD_RADIUS = 0.26;
export const VIEWER_AXIS_LABEL_BADGE_RADIUS = 0.18;
export const VIEWER_AXIS_LABEL_FONT_SIZE = 0.24;
export const VIEWER_AXIS_LABEL_FONT_WEIGHT = 800;
export const VIEWER_AXIS_LABEL_OUTLINE_WIDTH = 0.028;
// Positive-octant view cube layout:
// axis origin is one cube corner.
// cube bounds are [0, cubeSize] on X/Y/Z.
// X/Y/Z axis labels sit beyond the cube in positive directions.
export const VIEWER_GIZMO_AXIS_LENGTH = 1.75;
export const VIEWER_GIZMO_LABEL_DISTANCE = 1.9;
export const VIEWER_VIEW_CUBE_SIZE = 1.2;
export const VIEWER_VIEW_CUBE_BODY_OPACITY = 1;
export const VIEWER_VIEW_CUBE_FACE_OPACITY = 0.62;
export const VIEWER_VIEW_CUBE_FACE_HOVER_OPACITY = 0.78;

/** Greys only: the letters and the names on the faces tell the axes and the sides apart. */
export function viewCubePalette(themeMode: ThemeMode = "dark") {
  const { ground, text } = SCENE_COLORS[themeMode];
  // The label outline is a halo in the ground colour: an outline as dark as the light
  // theme's lettering merged the two into blobs.
  return themeMode === "light"
    ? { body: "#e9ecef", face: "#ffffff", faceHover: "#c5ccd3", edge: "#737c87", axis: "#5d6570", label: text, labelOutline: ground }
    : { body: "#1f242b", face: "#333a44", faceHover: "#4c5460", edge: "#8d96a1", axis: "#9fa7b2", label: text, labelOutline: ground };
}

export const VIEWER_VIEW_CUBE_FACE_LABEL_FONT_SIZE = 0.32;
export const VIEWER_VIEW_CUBE_CORNER_RADIUS = 0.082;
export const VIEWER_VIEW_CUBE_CORNER_HIT_RADIUS = 0.19;
const VIEWER_VIEW_CUBE_FACE_VISIBILITY_THRESHOLD = 0;

export function viewerGizmoLayout() {
  const cubeSize = VIEWER_VIEW_CUBE_SIZE;
  const origin: [number, number, number] = [0, 0, 0];
  const contentCenter: [number, number, number] = [
    VIEWER_GIZMO_LABEL_DISTANCE / 2,
    VIEWER_GIZMO_LABEL_DISTANCE / 2,
    VIEWER_GIZMO_LABEL_DISTANCE / 2
  ];
  return {
    origin,
    cubeMin: [0, 0, 0] as [number, number, number],
    cubeMax: [cubeSize, cubeSize, cubeSize] as [number, number, number],
    cubeCenter: [cubeSize / 2, cubeSize / 2, cubeSize / 2] as [number, number, number],
    contentCenter,
    contentOffset: contentCenter.map((value) => -value) as [number, number, number],
    axisCapPositions: {
      x: [VIEWER_GIZMO_LABEL_DISTANCE, 0, 0] as [number, number, number],
      y: [0, VIEWER_GIZMO_LABEL_DISTANCE, 0] as [number, number, number],
      z: [0, 0, VIEWER_GIZMO_LABEL_DISTANCE] as [number, number, number]
    }
  };
}

export const GIZMO_AXES: Array<{ label: "X" | "Y" | "Z"; target: GizmoViewTarget; direction: [number, number, number] }> = [
  { label: "X", target: "+x", direction: [1, 0, 0] },
  { label: "Y", target: "+y", direction: [0, 1, 0] },
  { label: "Z", target: "+z", direction: [0, 0, 1] }
];

export interface ViewCubeFaceDescriptor {
  label: ViewCubeFaceLabel;
  position: [number, number, number];
  rotation: [number, number, number];
  normal: [number, number, number];
}

export function getViewCubeFaceDescriptors(): ViewCubeFaceDescriptor[] {
  const cubeSize = VIEWER_VIEW_CUBE_SIZE;
  const faceOffset = 0.006;
  const half = VIEWER_VIEW_CUBE_SIZE / 2;
  return [
    { label: "Front", position: [half, cubeSize + faceOffset, half], rotation: [-Math.PI / 2, 0, -Math.PI], normal: [0, 1, 0] },
    { label: "Back", position: [half, -faceOffset, half], rotation: [Math.PI / 2, 0, 0], normal: [0, -1, 0] },
    { label: "Left", position: [cubeSize + faceOffset, half, half], rotation: [Math.PI / 2, Math.PI / 2, 0], normal: [1, 0, 0] },
    { label: "Right", position: [-faceOffset, half, half], rotation: [Math.PI / 2, -Math.PI / 2, 0], normal: [-1, 0, 0] },
    { label: "Top", position: [half, half, cubeSize + faceOffset], rotation: [0, 0, Math.PI / 2], normal: [0, 0, 1] },
    { label: "Bottom", position: [half, half, -faceOffset], rotation: [-Math.PI, 0, -Math.PI / 2], normal: [0, 0, -1] }
  ];
}

export interface ViewCubeCornerDescriptor {
  title: string;
  position: [number, number, number];
  direction: ViewCubeCornerDirection;
}

export function getViewCubeCornerDescriptors(): ViewCubeCornerDescriptor[] {
  const cubeSize = VIEWER_VIEW_CUBE_SIZE;
  const signs = [-1, 1] as const;
  const axisTitle = (axis: "X" | "Y" | "Z", sign: -1 | 1) => `${sign > 0 ? "+" : "-"}${axis}`;
  return signs.flatMap((x) =>
    signs.flatMap((y) =>
      signs.map((z) => ({
        title: `View ${axisTitle("X", x)} ${axisTitle("Y", y)} ${axisTitle("Z", z)}`,
        position: [x > 0 ? cubeSize : 0, y > 0 ? cubeSize : 0, z > 0 ? cubeSize : 0] as [number, number, number],
        direction: [x, y, z] as ViewCubeCornerDirection
      }))
    )
  );
}

export function viewCubeFaceToGizmoTarget(label: ViewCubeFaceLabel): GizmoViewTarget {
  if (label === "Front" || label === "Back") return "front";
  if (label === "Right" || label === "Left") return "right";
  return "top";
}

export function shouldShowViewCubeFaceLabel(
  faceNormalWorld: THREE.Vector3,
  toCameraWorld: THREE.Vector3,
  threshold = VIEWER_VIEW_CUBE_FACE_VISIBILITY_THRESHOLD
) {
  return faceNormalWorld.clone().normalize().dot(toCameraWorld.clone().normalize()) > threshold;
}
