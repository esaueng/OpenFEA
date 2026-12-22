import { fixedSupportComponents, SUPPORT_COMPONENTS } from "@openfea/schema/supports";
import type { Constraint, DisplayModel, SupportComponent } from "@openfea/schema";
import { topologySpanIsUsable } from "./topology-policy";

export type Vec3 = [number, number, number];

/** Maps solver coordinates to the display model's own frame: `display = solver * scale + offset`. */
export type DisplayFrameTransform = { scale: number; offset: Vec3 };

/**
 * Built-in sample geometry is authored in display-model space (Y axis = height) and the
 * viewer stands it upright with the legacy +90 deg X base rotation, while every OpenFEA
 * Core solver mesh for that geometry (structured block and procedural bracket) lives in
 * the upright solver frame that rotation produces (Z axis = height). Uploaded CAD/mesh
 * geometry is meshed in its own file coordinates, which the viewer renders without the
 * base rotation, so its directions pass through unchanged.
 */
export function displayDirectionToSolverFrame(direction: Vec3, displayModel: DisplayModel | undefined): Vec3 {
  if (!displayModel || !displayModelUsesUprightSolverFrame(displayModel)) {
    return [direction[0], direction[1], direction[2]];
  }
  return [direction[0], negated(direction[2]), direction[1]];
}

/**
 * Where a point on a sample lies in the solver's frame, in metres. The samples
 * are drawn to one scale, read from their two ends: along X for a part that
 * lies down, along Y for one that stands. Null when the model has no
 * dimensions or neither pair of ends.
 */
export function displayPointToSolverFrame(point: Vec3, displayModel: DisplayModel): Vec3 | null {
  if (!displayModel.dimensions) return null;
  const facing = (axis: number, sign: 1 | -1) => displayModel.faces
    .filter(({ normal }) => normal[axis]! * sign > AXIS_ALIGNED)
    .sort((left, right) => (right.center[axis]! - left.center[axis]!) * sign)[0]?.center;
  const [length, height, depth] = dimensionMeters(displayModel.dimensions);
  const [left, right] = [facing(0, -1), facing(0, 1)];
  const [bottom, top] = [facing(1, -1), facing(1, 1)];
  // A block without a face at its far end is centred on the viewer's origin.
  const [size, from, to] = left ? [length, left[0], right?.[0] ?? -left[0]] : [height, bottom?.[1] ?? Number.NaN, top?.[1] ?? Number.NaN];
  if (!topologySpanIsUsable(to - from, from)) return null;
  const metres = size / (to - from);
  const end = left ?? bottom!;
  const lowX = left?.[0] ?? (right ? right[0] - length / metres : end[0] - length / metres / 2);
  const lowY = bottom?.[1] ?? end[1] - height / metres / 2;
  return [
    (point[0] - lowX) * metres,
    // The end faces are in the middle of the depth.
    depth / 2 - (point[2] - end[2]) * metres,
    (point[1] - lowY) * metres
  ];
}

const AXIS_ALIGNED = 0.999;

/**
 * Support components are chosen in the display-model frame, like load
 * directions. Legacy sample models solve in an upright frame, so their display
 * Y and Z swap; uploaded geometry keeps its axes.
 */
export function displayComponentToSolverFrame(component: SupportComponent, displayModel: DisplayModel | undefined): SupportComponent {
  const unit: Vec3 = component === "x" ? [1, 0, 0] : component === "y" ? [0, 1, 0] : [0, 0, 1];
  const mapped = displayDirectionToSolverFrame(unit, displayModel);
  return mapped[0] !== 0 ? "x" : mapped[1] !== 0 ? "y" : "z";
}

/** A fixed support's solver-frame components, in x, y, z order (all three when the study names none). */
export function solverFixedSupportComponents(constraint: Pick<Constraint, "type" | "parameters">, displayModel: DisplayModel | undefined): SupportComponent[] {
  const mapped = new Set(fixedSupportComponents(constraint).map((component) => displayComponentToSolverFrame(component, displayModel)));
  return SUPPORT_COMPONENTS.filter((component) => mapped.has(component));
}

export function displayModelUsesUprightSolverFrame(displayModel: DisplayModel): boolean {
  // Mirrors the viewer rule for the legacy sample base rotation (modelOrientation.ts):
  // uploaded geometry and empty models render without it.
  return displayModel.bodyCount !== 0 &&
    !displayModel.nativeCad &&
    !displayModel.visualMesh &&
    !displayModel.id.includes("uploaded");
}

export function dimensionMeters(dimensions: NonNullable<DisplayModel["dimensions"]>): Vec3 {
  const scale = dimensions.units === "mm" ? 0.001 : 1;
  return [dimensions.x * scale, dimensions.y * scale, dimensions.z * scale];
}

export function vector3(value: unknown): Vec3 | null {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item))
    ? [value[0]!, value[1]!, value[2]!]
    : null;
}

export function normalize(vector: Vec3 | null): Vec3 | null {
  if (!vector) return null;
  const length = Math.hypot(...vector);
  return length > 1e-12 ? [vector[0] / length, vector[1] / length, vector[2] / length] : null;
}

export function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function negated(value: number): number {
  return value === 0 ? 0 : -value;
}
