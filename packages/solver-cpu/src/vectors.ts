export type Vec3 = [number, number, number];

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: ArrayLike<number>, b: ArrayLike<number>): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function subtract(a: ArrayLike<number>, b: ArrayLike<number>): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scaled(a: ArrayLike<number>, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

/** `start` moved by `length` times `direction`. */
export function along(start: ArrayLike<number>, direction: ArrayLike<number>, length: number): Vec3 {
  return [start[0] + length * direction[0], start[1] + length * direction[1], start[2] + length * direction[2]];
}

export function mix(a: ArrayLike<number>, b: ArrayLike<number>, share: number): Vec3 {
  return [a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1]), a[2] + share * (b[2] - a[2])];
}

export function distance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function unit(a: ArrayLike<number>): Vec3 {
  return scaled(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
}

export function axisDistance(point: ArrayLike<number>, { center, axis }: { center: ArrayLike<number>; axis: ArrayLike<number> }): number {
  const arm = subtract(point, center);
  return Math.hypot(...along(arm, axis, -dot(arm, axis)));
}

export type Cylinder = { center: ArrayLike<number>; axis: ArrayLike<number>; radius: number };

/** The nearest point of a cylinder. */
export function ontoCylinder(point: ArrayLike<number>, cylinder: Cylinder): Vec3 {
  const { center, axis, radius } = cylinder;
  return along(along(center, axis, dot(subtract(point, center), axis)), radialAt(point, cylinder), radius);
}

/** Direction from the axis of a cylinder to a point. */
export function radialAt(point: ArrayLike<number>, { center, axis }: Pick<Cylinder, "center" | "axis">): Vec3 {
  const arm = subtract(point, center);
  return unit(along(arm, axis, -dot(arm, axis)));
}
