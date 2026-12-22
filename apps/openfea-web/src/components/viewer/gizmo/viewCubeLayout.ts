import * as THREE from "three";
import type { RotationAxis } from "../../../modelOrientation";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { type GizmoViewTarget, gizmoViewTargetToRequest, type ViewCubeCornerDirection, type ViewCubeFaceLabel } from "../camera/cameraPoses";

export const VIEWER_GIZMO_ALIGNMENT = "bottom-right";
export const VIEWER_GIZMO_MARGIN: [number, number] = [112, 112];
export const VIEWER_GIZMO_SCALE = 40;
/* On a phone the full-size cube and axes took ~200px of a ~390px-wide viewer. The compact
   gizmo keeps the same proportions (margin/scale) at about two-thirds the size. */
export const VIEWER_COMPACT_QUERY = "(max-width: 640px)";
export const VIEWER_GIZMO_COMPACT_SCALE = 26;
export const VIEWER_GIZMO_COMPACT_MARGIN: [number, number] = [74, 74];
export const VIEWER_AXIS_HEAD_RADIUS = 0.26;
export const VIEWER_AXIS_LABEL_BADGE_RADIUS = 0.18;
export const VIEWER_AXIS_LABEL_BADGE_COLOR = "#07111d";
export const VIEWER_AXIS_LABEL_FONT_SIZE = 0.24;
export const VIEWER_AXIS_LABEL_FONT_WEIGHT = 800;
export const VIEWER_AXIS_LABEL_COLOR = "#ffffff";
export const VIEWER_AXIS_LABEL_OUTLINE_COLOR = "#07111d";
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
export const VIEWER_VIEW_CUBE_EDGE_COLOR = "#8fb4d8";

/**
 * The view cube was the one viewer element that ignored the theme: a dark navy block
 * on the light viewport. Dark values are the ones it always rendered.
 */
export function viewCubePalette(themeMode: ThemeMode = "dark") {
  return themeMode === "light"
    // The label outline is a halo in the ground colour: a near-black outline around
    // the dark light-theme lettering merged the two into blobs.
    ? { body: "#dfe8f2", face: "#c5d5e6", faceHover: "#8fb4d6", label: "#1f3347", labelHover: "#0b1a2a", labelOutline: "#eef3f8", edge: "#6f8dab", edgeActive: "#0b63b6" }
    : { body: "#1d2b3d", face: "#31516b", faceHover: "#6da4c9", label: "#e4eef8", labelHover: "#ffffff", labelOutline: "#07111d", edge: VIEWER_VIEW_CUBE_EDGE_COLOR, edgeActive: "#d9ecff" };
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

export const GIZMO_AXES: Array<{ label: "X" | "Y" | "Z"; color: string; target: GizmoViewTarget; direction: [number, number, number] }> = [
  { label: "X", color: "#ff4b7d", target: "+x", direction: [1, 0, 0] },
  { label: "Y", color: "#2ddc94", target: "+y", direction: [0, 1, 0] },
  { label: "Z", color: "#4da3ff", target: "+z", direction: [0, 0, 1] }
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
