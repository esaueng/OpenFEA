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

export function displayPointToSolverFrame(point: Vec3, displayModel: DisplayModel | undefined): Vec3 {
  if (!displayModel?.dimensions || !displayModelUsesUprightSolverFrame(displayModel)) {
    return [point[0], point[1], point[2]];
  }
  const bounds = renderBoundsForDisplayModel(displayModel);
  const dimensions = dimensionMeters(displayModel.dimensions);
  const boundsLength = Math.hypot(...bounds.max.map((value, axis) => value - bounds.min[axis]!));
  const physical: Vec3 = [0, 0, 0];
  for (let axis = 0; axis < 3; axis += 1) {
    const span = bounds.max[axis]! - bounds.min[axis]!;
    physical[axis] = topologySpanIsUsable(span, boundsLength)
      ? ((point[axis]! - bounds.min[axis]!) / span) * dimensions[axis]!
      : dimensions[axis]! / 2;
  }
  return [physical[0], dimensions[2] - physical[2], physical[1]];
}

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

export function renderBoundsForDisplayModel(displayModel: DisplayModel): { min: Vec3; max: Vec3 } {
  const centers = displayModel.faces.map((face) => face.center).filter((point) => point.every(Number.isFinite));
  const min: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max: Vec3 = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const center of centers.length ? centers : [[0, 0, 0] as Vec3]) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, center[axis]!);
      max[axis] = Math.max(max[axis]!, center[axis]!);
    }
  }
  const dimensions = displayModel.dimensions ? dimensionMeters(displayModel.dimensions) : [1, 1, 1] as Vec3;
  const maxPhysical = Math.max(...dimensions, 1e-9);
  const currentSpan = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1);
  for (let axis = 0; axis < 3; axis += 1) {
    const span = max[axis]! - min[axis]!;
    const target = Math.max(currentSpan * (dimensions[axis]! / maxPhysical), currentSpan * 0.12, 0.2);
    if (span < target) {
      const center = (min[axis]! + max[axis]!) / 2;
      min[axis] = center - target / 2;
      max[axis] = center + target / 2;
    }
    const pad = Math.max((max[axis]! - min[axis]!) * 0.08, 0.02);
    min[axis] = min[axis]! - pad;
    max[axis] = max[axis]! + pad;
  }
  return { min, max };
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
