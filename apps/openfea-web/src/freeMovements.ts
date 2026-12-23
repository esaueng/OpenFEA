import type { RigidPart } from "@openfea/core";
import type { SupportComponent } from "@openfea/schema";
import { cross, dot, minus, unit, type Vec3 } from "./partShape";

/** One way in which a body can move without bending. */
export interface FreeMovement {
  kind: "slide" | "turn";
  /** Along the slide, or along the axis of the turn. */
  direction: Vec3;
  /** On the axis of a turn. */
  point?: Vec3;
  /** The global axis or hole that has this direction. Null when it has to be shown. */
  along: SupportComponent | "hole" | null;
}

export interface HoleAxis {
  axis: Vec3;
  center: Vec3;
}

/** Displacement of the middle of a body, then its rotation times its radius. */
type Motion = { shift: Vec3; turn: Vec3 };

const GLOBAL_AXES: ReadonlyArray<{ along: SupportComponent; direction: Vec3 }> = [
  { along: "x", direction: [1, 0, 0] },
  { along: "y", direction: [0, 1, 0] },
  { along: "z", direction: [0, 0, 1] }
];
/** Part of a motion of length 1 that is taken for rounding. */
const SMALL = 0.01;

/**
 * The slides and turns that make up the free motions of a body, along global
 * axes where they can be. Null for a screw, which is neither.
 */
export function freeMovementsOf(motions: ReadonlyArray<ArrayLike<number>>, { center, radius }: RigidPart, holes: readonly HoleAxis[]): FreeMovement[] | null {
  let left = motions.map((motion): Motion => ({ shift: [motion[0]!, motion[1]!, motion[2]!], turn: [motion[3]!, motion[4]!, motion[5]!] }));
  const turns: Motion[] = [];
  for (;;) {
    const most = left.reduce<Motion | undefined>((best, motion) => (Math.hypot(...motion.turn) > (best ? Math.hypot(...best.turn) : SMALL) ? motion : best), undefined);
    if (!most) break;
    const size = Math.hypot(...most.turn);
    const pure: Motion = { shift: scaled(most.shift, 1 / size), turn: scaled(most.turn, 1 / size) };
    turns.push(pure);
    left = left.filter((motion) => motion !== most).map(({ shift, turn }) => {
      const share = dot(turn, pure.turn);
      return { shift: minus(shift, pure.shift, share), turn: minus(turn, pure.turn, share) };
    });
  }
  const slides = squareTo([], left.map(({ shift }) => shift));

  const movements: FreeMovement[] = axesIn(slides).map(({ direction, along }) => ({
    kind: "slide", direction, along: along ?? (holes.some(({ axis }) => isParallel(axis, direction)) ? "hole" : null)
  }));
  for (const { direction, along } of axesIn(turns.map(({ turn }) => turn))) {
    let shift = turns.reduce<Vec3>((sum, motion) => minus(sum, motion.shift, -dot(motion.turn, direction)), [0, 0, 0]);
    for (const slide of slides) shift = minus(shift, slide, dot(shift, slide));
    if (Math.abs(dot(shift, direction)) > 2 * SMALL) return null;
    const point = minus([center[0]!, center[1]!, center[2]!], cross(direction, shift), -radius);
    // With a slide across it, the axis may lie anywhere.
    const isPlaced = slides.every((slide) => isParallel(slide, direction));
    const inHole = isPlaced && holes.some((hole) => isParallel(hole.axis, direction) && Math.hypot(...cross(minus(point, hole.center), direction)) < SMALL * radius);
    movements.push({ kind: "turn", direction, point, along: inHole ? "hole" : along });
  }
  return movements;
}

/** Directions at right angles that span the same as these: first the global axes among them. */
function axesIn(span: readonly Vec3[]): Array<{ direction: Vec3; along: SupportComponent | null }> {
  const global = GLOBAL_AXES.filter(({ direction }) => span.reduce((share, one) => share + dot(one, direction) ** 2, 0) > 1 - SMALL ** 2);
  return [...global, ...squareTo(global.map(({ direction }) => direction), span).map((direction) => ({ direction, along: null }))];
}

/** What these vectors span beyond the given directions, as unit vectors at right angles. */
function squareTo(given: readonly Vec3[], vectors: readonly Vec3[]): Vec3[] {
  const found: Vec3[] = [];
  for (const vector of vectors) {
    const rest = [...given, ...found].reduce((left, direction) => minus(left, direction, dot(left, direction)), vector);
    if (Math.hypot(...rest) > SMALL) found.push(unit(rest));
  }
  return found;
}

function isParallel(left: Vec3, right: Vec3): boolean {
  return Math.hypot(...cross(left, right)) < SMALL;
}

function scaled(vector: Vec3, factor: number): Vec3 {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}
