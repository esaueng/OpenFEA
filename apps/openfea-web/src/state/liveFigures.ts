import type { JudgedFromMm, StudyGoal } from "@openfea/schema";
import type { LivePart, OpenRegionId, UnitField } from "../workers/liveProtocol";
import { NO_STRESS_FROM } from "./answer";
import { isAtLeast, isAtMost } from "./goals";

/*
 * The figures of a static answer while one load changes size. In every load
 * case each stress and movement is then a straight line in that size, so the
 * square of the von Mises stress at an element corner, and of the movement of a
 * node, is a parabola. The parabolas are made once for each load that is
 * pulled; every size after that only reads them. Stress is judged by the rule
 * of `answerFor`, as in a run whose mesh has not been checked.
 */

const CORNER_VALUES = 5;
/** Values per surface node in a surface line: six of stress, three of movement. */
const SURFACE_VALUES = 9;

/** One load case: how many times each unit load acts in it. */
export interface LiveColumn {
  id: string;
  name?: string;
  /** The loads that act in it. */
  loadIds: readonly string[];
  /** Everything that does not change with the pulled load, the prescribed displacements included. */
  rest: ReadonlyArray<{ field: UnitField; factor: number }>;
  /** What the pulled load does at the size 1. Empty where the case does not have it. */
  slope: ReadonlyArray<{ field: UnitField; factor: number }>;
}

export interface LiveSetup {
  part: LivePart;
  columns: readonly LiveColumn[];
  goal: StudyGoal;
  /** From a safety factor against yield to the one the study asks for. */
  basisFactor: number;
  judgedFromMm?: JudgedFromMm;
  /** Past this movement no linear solve answers anything. */
  largestMovementMm: number;
}

/** A value of some load case, and the name of the case where there are several. */
interface OfCase {
  value: number;
  caseName?: string;
}

/** `open` where the figures say nothing for or against the goal. */
export type LiveState = "holds" | "misses" | "open";

export interface LiveFigures {
  state: LiveState;
  /** On the basis of the study; infinite without any stress. Absent where nothing is left to judge or no strength is known. */
  safetyFactor?: OfCase;
  movementMm: OfCase;
  missed: { safetyFactor: boolean; movement: boolean };
  /** The places whose stress is not in the safety factor. */
  leftOut: OpenRegionId[];
  isBeyondYield: boolean;
}

/** The size at which the goal is only just met. */
export interface LiveLimit {
  size: number;
  /** The places whose stress is not judged there. A held edge can be judged at a smaller size. */
  leftOut: OpenRegionId[];
}

/** a + 2bt + ct² for each item, one after the other. */
type Parabolas = Float64Array;

interface Curves {
  name?: string;
  /** Of the stress as a share of yield, squared, at the element corners. */
  stress: Parabolas;
  /** In mm², at the nodes. */
  movement: Parabolas;
}

/** Which of these an element belongs to, as bits. The last two are as far from a corner or held edge as the study chose, or farther. */
const REST = 1;
const PLACE = { corner: 2, held_edge: 4 } as const;
const BEYOND = { corner: 8, held_edge: 16 } as const;
const SETS = 32;
const SETS_TO_READ = [REST, PLACE.corner, PLACE.held_edge, BEYOND.corner, BEYOND.held_edge];
const PLACES = ["corner", "held_edge"] as const;
/** Where a parabola is less than this share of its parts, it is what rounding leaves of loads that cancel. */
const ROUNDING = 1e-14;

export function createLiveFigures({ part, columns, goal, basisFactor, judgedFromMm, largestMovementMm }: LiveSetup) {
  const asked = goal.safetyFactor;
  const limitMm = goal.maxDisplacementMm;
  const judgesStress = asked !== undefined || limitMm === undefined;
  const chosen = (judgesStress && judgedFromMm) || {};
  const hasStrength = part.strengths.every((strength) => strength > 0);
  const curves = columns.map((column) => curvesOf(column, part, hasStrength));
  const setOfCorner = setsOf(part, chosen);
  const chosenPlaces = PLACES.filter((place) => (chosen[place] ?? 0) > 0 && part.distances[place]);
  const isNearer = (place: OpenRegionId) => chosen[place]! < part.distances[place]!.usualMm;
  const worst = new Float64Array(SETS);

  const factorOf = (demand: number) => basisFactor / demand;
  const misses = (demand: number | undefined) => asked !== undefined && demand !== undefined && !isAtLeast(factorOf(demand), asked);

  /** The highest stress of one load case in each set, as a share of yield. */
  function demandsAt({ stress }: Curves, size: number): (bit: number) => number | undefined {
    worst.fill(-1);
    let parts = 0;
    for (let corner = 0, at = 0; corner < setOfCorner.length; corner += 1, at += 3) {
      const [a, c] = [stress[at]!, size * size * stress[at + 2]!];
      const value = a + 2 * size * stress[at + 1]! + c;
      if (a + c > parts) parts = a + c;
      const set = setOfCorner[corner]!;
      if (value > worst[set]!) worst[set] = value;
    }
    const found = new Map<number, number | undefined>();
    for (const bit of SETS_TO_READ) {
      let highest = -1;
      for (let set = bit; set < SETS; set += 1) if (set & bit) highest = Math.max(highest, worst[set]!);
      if (worst.some((value, set) => (set & bit) !== 0 && value !== -1)) found.set(bit, highest > ROUNDING * parts ? Math.sqrt(highest) : 0);
    }
    return (bit) => found.get(bit);
  }

  /** The rest of the part with the chosen distances from these places, as `regionsBeyond` has it. */
  function restBeyond(demand: (bit: number) => number | undefined, places: readonly OpenRegionId[]): number | undefined {
    const rest = demand(REST);
    const moved = places.filter((place) => chosenPlaces.includes(place) && demand(PLACE[place]) !== undefined);
    const read = (among: readonly OpenRegionId[]) => among.map((place) => demand(BEYOND[place])).filter((value) => value !== undefined);
    const nearer = read(moved.filter(isNearer));
    if (nearer.length) return Math.max(...nearer);
    const farther = read(moved);
    return !farther.length || rest === undefined ? rest : Math.min(...farther);
  }

  function at(size: number): LiveFigures {
    const demands = curves.map((curve) => demandsAt(curve, size));
    const most = (values: ReadonlyArray<number | undefined>) => values.reduce<number | undefined>((highest, value) => (value !== undefined && (highest === undefined || value > highest) ? value : highest), undefined);
    const ofPlace = (place: OpenRegionId) => most(demands.map((demand) => demand(PLACE[place])));
    const leavesCorner = judgesStress && chosen.corner !== 0 && ofPlace("corner") !== undefined;
    const beyondCorner = demands.map((demand) => restBeyond(demand, leavesCorner ? ["corner"] : []));
    const heldEdge = chosen.held_edge === 0 ? undefined : ofPlace("held_edge");
    const others = most([...beyondCorner, ...(leavesCorner ? [] : [ofPlace("corner")])]) ?? -1;
    const leavesHeldEdge = judgesStress && misses(heldEdge) && heldEdge! > others;
    const leftOut = PLACES.filter((place) => (place === "corner" ? leavesCorner : leavesHeldEdge));
    const judged = demands.map((demand) => most([restBeyond(demand, leftOut), ...PLACES.filter((place) => !leftOut.includes(place)).map((place) => demand(PLACE[place]))]));
    const movements = curves.map(({ movement }) => Math.sqrt(highestAt(movement, size)));
    const stress = worstCase(judged);
    const movementMm = worstCase(movements)!;
    // Where nothing is stressed or moves, the loads cancel each other or go straight into a support.
    const rests = movements.map((moved, index) => (!hasStrength || SETS_TO_READ.every((bit) => (demands[index]!(bit) ?? 0) < 1 / NO_STRESS_FROM)) && moved < 1e-12);
    const reaching = new Set(columns.flatMap(({ loadIds }, index) => (rests[index] ? [] : loadIds)));
    // A load that reaches the part in another case may do nothing in this one.
    const isAtRest = rests.some((isResting, index) => isResting && !columns[index]!.loadIds.some((id) => reaching.has(id)));
    const isBeyondYield = hasStrength && (most(demands.map((demand) => demand(REST))) ?? 0) > 1;
    const missed = {
      safetyFactor: hasStrength && misses(stress?.value),
      movement: limitMm !== undefined && !isAtMost(movementMm.value, limitMm)
    };
    // What a run would not judge either: `answerFor` asks for a run with yielding, a strength or another analysis.
    const isOpen = (asked === undefined && limitMm === undefined)
      || goal.maxPlasticStrain !== undefined
      || isAtRest
      || (asked !== undefined && (!hasStrength || judged.some((value) => value === undefined)))
      || (limitMm !== undefined && isBeyondYield)
      || movementMm.value > largestMovementMm;
    return {
      state: missed.safetyFactor || missed.movement ? "misses" : isOpen ? "open" : "holds",
      ...(stress && hasStrength ? { safetyFactor: { ...stress, value: factorOf(stress.value) } } : {}),
      movementMm,
      missed,
      leftOut,
      isBeyondYield
    };
  }

  const worstCase = (values: ReadonlyArray<number | undefined>): OfCase | undefined => {
    let found: OfCase | undefined;
    values.forEach((value, index) => {
      if (value !== undefined && (!found || value > found.value)) found = { value, ...(columns.length > 1 ? { caseName: columns[index]!.name } : {}) };
    });
    return found;
  };

  /** The largest size at which the elements of a set hold what is asked, and no node moves too far. */
  function largestSize(isIn: (set: number) => boolean, largestDemand: number): number {
    let size = Number.POSITIVE_INFINITY;
    for (const { stress, movement } of curves) {
      if (asked !== undefined) for (let corner = 0, at = 0; corner < setOfCorner.length; corner += 1, at += 3) if (isIn(setOfCorner[corner]!)) size = sizeWithin(stress, at, largestDemand ** 2, size);
      if (limitMm !== undefined) for (let at = 0; at < movement.length; at += 3) size = sizeWithin(movement, at, limitMm ** 2, size);
    }
    return size;
  }

  let held: { limit: LiveLimit | undefined } | null = null;

  /**
   * The size at which the goal is only just met, seen from a size where it is.
   * Undefined where the goal does not end there by the pulled load alone, or
   * something else ends the answer before.
   */
  function holdsTo(): LiveLimit | undefined {
    if (held) return held.limit;
    const largestDemand = asked === undefined ? Number.POSITIVE_INFINITY : basisFactor / asked;
    const own = PLACES.reduce((bits, place) => (!judgesStress || chosen[place] === 0 ? bits | PLACE[place] : bits), 0);
    // With chosen distances the rest begins elsewhere for each place, and `at` says which of these sets decides.
    const beyond = chosenPlaces.map((place) => BEYOND[place]);
    const candidates = [REST, ...beyond, ...(beyond.length > 1 ? [BEYOND.corner | BEYOND.held_edge] : [])]
      .map((bits) => largestSize((set) => (set & (bits | own)) !== 0, largestDemand))
      .filter((size) => Number.isFinite(size) && size > 0)
      .sort((left, right) => left - right);
    const isLast = (size: number) => at(size * (1 - 1e-6)).state === "holds" && at(size * (1 + 1e-6)).state === "misses";
    const size = hasStrength || asked === undefined ? candidates.find(isLast) : undefined;
    const last = size === undefined ? undefined : at(size * (1 - 1e-6));
    // Past yield nothing grows in proportion to the load any more.
    held = { limit: last && !last.isBeyondYield ? { size: size!, leftOut: last.leftOut } : undefined };
    return held.limit;
  }

  return { at, holdsTo, surfaceOf: (columnId: string) => surfaceOf(columns.find(({ id }) => id === columnId), part) };
}

export type LiveFigureReader = ReturnType<typeof createLiveFigures>;

function highestAt(parabolas: Parabolas, size: number): number {
  let [highest, parts] = [0, 0];
  for (let at = 0; at < parabolas.length; at += 3) {
    const [a, c] = [parabolas[at]!, size * size * parabolas[at + 2]!];
    const value = a + 2 * size * parabolas[at + 1]! + c;
    if (value > highest) highest = value;
    if (a + c > parts) parts = a + c;
  }
  return highest > ROUNDING * parts ? highest : 0;
}

/** The smaller of `size` and the largest size up to which one parabola stays within a limit; -Infinity where it never does. */
function sizeWithin(parabolas: Parabolas, at: number, limit: number, size: number): number {
  const [a, b, c] = [parabolas[at]!, parabolas[at + 1]!, parabolas[at + 2]!];
  if (size < Number.POSITIVE_INFINITY ? a + size * (2 * b + size * c) <= limit : c === 0 && a <= limit) return size;
  const room = limit - a;
  const root = b * b + c * room;
  if (!(root >= 0) || c === 0) return Number.NEGATIVE_INFINITY;
  // The form that does not subtract two nearly equal numbers.
  const largest = b > 0 ? room / (b + Math.sqrt(root)) : (Math.sqrt(root) - b) / c;
  return Math.min(size, largest);
}

function curvesOf({ name, rest, slope }: LiveColumn, { elementOfCorner, strengths }: LivePart, hasStrength: boolean): Curves {
  const [fixed, growing] = [rest, slope].map((terms) => ({ stress: sumOf(terms, "cornerStress"), movement: sumOf(terms, "displacement") }));
  const corners = elementOfCorner.length;
  const stress = new Float64Array(3 * corners);
  for (let corner = 0; corner < corners; corner += 1) {
    const at = corner * CORNER_VALUES;
    const scale = hasStrength ? strengths[elementOfCorner[corner]!]! ** -2 : 1;
    if (fixed!.stress) stress[3 * corner] = scale * vonMisesProduct(fixed!.stress, fixed!.stress, at);
    if (!growing!.stress) continue;
    if (fixed!.stress) stress[3 * corner + 1] = scale * vonMisesProduct(fixed!.stress, growing!.stress, at);
    stress[3 * corner + 2] = scale * vonMisesProduct(growing!.stress, growing!.stress, at);
  }
  const [still, moving] = [fixed!.movement, growing!.movement];
  const nodes = (still ?? moving)?.length ?? 0;
  const movement = new Float64Array(nodes);
  for (let at = 0; at < nodes; at += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const [u, v] = [still?.[at + axis] ?? 0, moving?.[at + axis] ?? 0];
      movement[at]! += u * u;
      movement[at + 1]! += u * v;
      movement[at + 2]! += v * v;
    }
  }
  return { name, stress, movement };
}

/** The von Mises stress of one state squared, or what two states share of it. */
function vonMisesProduct(left: Float64Array, right: Float64Array, at: number): number {
  const [xy, yz, otherXy, otherYz] = [left[at]!, left[at + 1]!, right[at]!, right[at + 1]!];
  return (xy * otherXy + yz * otherYz + (xy + yz) * (otherXy + otherYz)) / 2
    + 3 * (left[at + 2]! * right[at + 2]! + left[at + 3]! * right[at + 3]! + left[at + 4]! * right[at + 4]!);
}

function sumOf(terms: LiveColumn["rest"], key: keyof UnitField): Float64Array | undefined {
  if (!terms.length) return undefined;
  const sum = new Float64Array(terms[0]!.field[key].length);
  for (const { field, factor } of terms) {
    const values = field[key];
    for (let index = 0; index < sum.length; index += 1) sum[index] = sum[index]! + factor * values[index]!;
  }
  return sum;
}

function setsOf({ elementOfCorner, regions, distances }: LivePart, chosen: JudgedFromMm): Uint8Array {
  const own = [REST, PLACE.corner, PLACE.held_edge];
  const beyond = PLACES.flatMap((place) => {
    const [found, mm] = [distances[place], chosen[place]];
    if (!found || !mm) return [];
    // As `stressBeyond` reads the curve: a distance typed as 4.8 is the step stored as 4.8, and past the end of the curve its last step counts.
    const last = found.judgedSteps.reduce((most, step) => Math.max(most, step), 0) - 1;
    const step = Math.min(last, found.fromMm.findLastIndex((from) => from <= mm * (1 + 1e-9)));
    return [{ bit: BEYOND[place], isIn: (element: number) => found.judgedSteps[element]! > step }];
  });
  const ofElement = Uint8Array.from(regions, (region, element) => beyond.reduce((bits, { bit, isIn }) => (isIn(element) ? bits | bit : bits), own[region]!));
  return Uint8Array.from(elementOfCorner, (element) => ofElement[element]!);
}

/** Writes what the surface of the part shows of one load case: von Mises stress in MPa and movement in mm at each node. */
export type LiveSurface = (size: number, vonMises: Float32Array, movement: Float32Array, scales: { stress: number; length: number }) => void;

function surfaceOf(column: LiveColumn | undefined, { surfaceMesh: { nodeMap } }: LivePart): LiveSurface | undefined {
  if (!column) return undefined;
  const [fixed, growing] = [column.rest, column.slope].map((terms) => {
    const values = new Float64Array(nodeMap.length * SURFACE_VALUES);
    for (const { field: { surfaceStress, displacement }, factor } of terms) {
      nodeMap.forEach((node, index) => {
        const at = index * SURFACE_VALUES;
        for (let component = 0; component < 6; component += 1) values[at + component]! += factor * surfaceStress[index * 6 + component]!;
        for (let axis = 0; axis < 3; axis += 1) values[at + 6 + axis]! += factor * displacement[node * 3 + axis]!;
      });
    }
    return values;
  }) as [Float64Array, Float64Array];
  return (size, vonMises, movement, scales) => {
    for (let node = 0, at = 0; node < nodeMap.length; node += 1, at += SURFACE_VALUES) {
      const value = (offset: number) => fixed[at + offset]! + size * growing[at + offset]!;
      const [xx, yy, zz, xy, yz, xz] = [value(0), value(1), value(2), value(3), value(4), value(5)];
      vonMises[node] = scales.stress * Math.sqrt(((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) / 2 + 3 * (xy * xy + yz * yz + xz * xz));
      for (let axis = 0; axis < 3; axis += 1) movement[3 * node + axis] = scales.length * value(6 + axis);
    }
  };
}
