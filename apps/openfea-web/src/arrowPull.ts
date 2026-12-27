/* The size of a load while its arrow is pulled, or stepped with the arrow keys. All sizes are in the unit the project shows. */

/** Steps in the length of an arrow. Fine enough to land near any size, and each step is a round number. */
const STEPS_PER_ARROW = 40;
const FINE_STEPS = 10;

/** The round step, 1, 2 or 5 times a power of ten, by which a size changes. */
export function pullStep(size: number, fine: boolean): number {
  const wanted = size / STEPS_PER_ARROW;
  const power = 10 ** Math.floor(Math.log10(wanted));
  const digit = wanted / power;
  const round = digit < 1.5 ? 1 : digit < 3.5 ? 2 : digit < 7.5 ? 5 : 10;
  return exact(round * power / (fine ? FINE_STEPS : 1));
}

/** An arrow pulled to twice its length has twice the size. It never gets to zero or past it: its direction is chosen elsewhere. */
export function pulledSize(size: number, stretch: number, fine: boolean): number {
  const step = pullStep(size, fine);
  const pulled = size * stretch;
  // A size that is not round itself stays as it is until the pull has reached the next one.
  if (Math.abs(pulled - size) < step / 2) return size;
  return exact(Math.max(1, Math.round(pulled / step)) * step);
}

/** Up or down from `current` to the next round sizes, in the steps that fit the size the load has. */
export function steppedSize(size: number, current: number, steps: number, fine: boolean): number {
  const step = pullStep(size, fine);
  const at = current / step;
  const next = steps > 0 ? Math.floor(at + 1e-6) + steps : Math.ceil(at - 1e-6) + steps;
  // Below one step there is still the smaller size it had.
  return next < 1 ? Math.min(current, step) : exact(next * step);
}

/** Without the last digits of a product such as 3 * 0.1. */
function exact(value: number): number {
  return Number(value.toPrecision(12));
}

export interface ScreenPull { along: { x: number; y: number }; perLength: number }

/** Seen nearly end on, an arrow has no length on screen to pull at: then up is more. */
const SHORTEST_ON_SCREEN = 24;
const SHORTEST_PULL = 60;

/** How a move of the pointer stretches an arrow that is seen from `fixed` to `free`. */
export function screenPull(fixed: { x: number; y: number }, free: { x: number; y: number }): ScreenPull {
  const [x, y] = [free.x - fixed.x, free.y - fixed.y];
  const length = Math.hypot(x, y);
  return length < SHORTEST_ON_SCREEN
    ? { along: { x: 0, y: -1 }, perLength: 2 * SHORTEST_PULL }
    : { along: { x: x / length, y: y / length }, perLength: Math.max(length, SHORTEST_PULL) };
}

export function stretchOf({ along, perLength }: ScreenPull, moved: { x: number; y: number }): number {
  return Math.max(0, 1 + (moved.x * along.x + moved.y * along.y) / perLength);
}
