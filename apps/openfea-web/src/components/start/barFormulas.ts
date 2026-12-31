/**
 * What the start screen works out by itself: closed formulas for the bars among the samples, in SI units.
 * They stand in for a run, which needs the solver, and are never stored or shown in a project.
 * barFormulas.test.ts keeps the sizes and materials the same as those of the samples.
 */
export interface Bar {
  length: number;
  /** In the direction it bends. */
  height: number;
  width: number;
}
export interface BarMaterial { stiffness: number; poisson: number; density: number; yieldsAt: number; conducts: number }

export const CANTILEVER: Bar = { length: 0.18, height: 0.024, width: 0.024 };
export const COLUMN: Bar = { length: 0.36, height: 0.015, width: 0.03 };
export const ALUMINUM: BarMaterial = { stiffness: 68.9e9, poisson: 0.33, density: 2700, yieldsAt: 276e6, conducts: 167 };
export const ACRYLIC: BarMaterial = { stiffness: 3.2e9, poisson: 0.35, density: 1180, yieldsAt: 65e6, conducts: 0.19 };
/** What the samples start with. */
export const DAMPING = 0.02;
export const HELD_AT_CELSIUS = 20;

const inertia = ({ height, width }: Bar) => width * height ** 3 / 12;

/** Held at one end, with a force across the free one. */
export function bending(bar: Bar, { stiffness, yieldsAt }: BarMaterial, force: number): { stress: number; safetyFactor: number; sag: number } {
  const stress = 6 * force * bar.length / (bar.width * bar.height ** 2);
  return { stress, safetyFactor: yieldsAt / stress, sag: force * bar.length ** 3 / (3 * stiffness * inertia(bar)) };
}

/** The force along a bar with one free end at which it folds sideways (Euler). */
export const foldsAt = (bar: Bar, { stiffness }: BarMaterial): number => Math.PI ** 2 * stiffness * inertia(bar) / (4 * bar.length ** 2);
/** The force along it that its material holds. */
export const crushesAt = (bar: Bar, { yieldsAt }: BarMaterial): number => yieldsAt * bar.height * bar.width;

/** The first roots of cos(x) cosh(x) = -1, and the share of sinh and sin in each shape. */
const SHAPES = [[1.8751041, 0.7340955], [4.6940911, 1.0184673], [7.8547574, 0.9992245]] as const;
export const SHAPE_COUNT = SHAPES.length;

/** How far a vibrating bar is aside at a share of its length, 1 at the free end. */
export function vibrationShape(shape: number, at: number): number {
  const [root, share] = SHAPES[shape]!;
  const x = root * at;
  const free = (Math.cosh(root) - Math.cos(root)) - share * (Math.sinh(root) - Math.sin(root));
  return ((Math.cosh(x) - Math.cos(x)) - share * (Math.sinh(x) - Math.sin(x))) / free;
}

/** In Hz. Rayleigh's and Timoshenko's terms count for bars as short as these: they take 6% off the second. */
export function vibratesAt(bar: Bar, { stiffness, poisson, density }: BarMaterial, shape: number): number {
  const [root] = SHAPES[shape]!;
  const gyration = bar.height / Math.sqrt(12) / bar.length;
  const slender = root ** 2 * gyration / bar.length * Math.sqrt(stiffness / density) / (2 * Math.PI);
  const shear = 2 * (1 + poisson) / 0.85;
  return slender / Math.sqrt(1 + (root * gyration) ** 2 * (1 + shear));
}

/** The movement of each shape under a shaking force at the free end, of the movement under a steady one. `late` is by how much of a round it follows the force. */
export function shaking(bar: Bar, material: BarMaterial, frequency: number): { share: number; late: number }[] {
  const weights = SHAPES.map((_, shape) => vibratesAt(bar, material, shape) ** -2);
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight, shape) => {
    const ratio = frequency / vibratesAt(bar, material, shape);
    const [inStep, behind] = [1 - ratio ** 2, 2 * DAMPING * ratio];
    // The shapes alternate at the free end only in sign, which `vibrationShape` has taken out.
    return { share: weight / all / Math.hypot(inStep, behind), late: Math.atan2(behind, inStep) };
  });
}

/** How far the free end goes, of its movement under a steady force. */
export function shakesFree(parts: readonly { share: number; late: number }[]): number {
  return Math.hypot(...[Math.cos, Math.sin].map((turn) => parts.reduce((sum, { share, late }) => sum + share * turn(late), 0)));
}

/** Where a bar is after a push that builds up over `rise` and stays, of where it comes to rest. Times are in its own periods. */
export function afterPush(time: number, rise: number): number {
  if (time <= 0) return 0;
  const [turns, faded] = [2 * Math.PI, 2 * DAMPING / (2 * Math.PI)];
  const swing = turns * Math.sqrt(1 - DAMPING ** 2);
  const ramp = (since: number) => (since <= 0 ? 0 : since - faded + Math.exp(-DAMPING * turns * since) * (faded * Math.cos(swing * since) + (2 * DAMPING ** 2 - 1) / swing * Math.sin(swing * since)));
  const least = Math.max(rise, 1e-3);
  return (ramp(time) - ramp(time - least)) / least;
}

/** The farthest it goes after such a push. */
export function farthestAfterPush(rise: number): number {
  let most = 0;
  for (let time = 0; time <= rise + 1.5; time += 0.01) most = Math.max(most, afterPush(time, rise));
  return most;
}

/** By how many degrees the end that takes in this heat, in W/m², is warmer than the held one. */
export const warmerBy = ({ length }: Bar, { conducts }: BarMaterial, flux: number): number => flux * length / conducts;
