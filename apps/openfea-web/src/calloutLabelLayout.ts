export interface ScreenPoint { x: number; y: number }
export interface ScreenBox extends ScreenPoint { width: number; height: number }
export interface LabelToPlace {
  id: string;
  width: number;
  height: number;
  /** What the label is about. */
  place: ScreenPoint;
  /** Is placed before all others. */
  first?: boolean;
}

/** Four sides beside the part, and "over" for a label that found no room there. */
type LabelSide = "left" | "right" | "above" | "below" | "over";

interface Spot extends ScreenBox {
  side: LabelSide;
  /** How far the label stands from the height, or the width, of its place. */
  shift: number;
  /** Where the line to its place leaves the label. */
  lineStart: ScreenPoint;
}
export type PlacedLabel = LabelToPlace & Spot;

export interface LabelRoom {
  width: number;
  height: number;
  /** The part on screen, as a convex outline. */
  outline: readonly ScreenPoint[];
  /** What else stands in the view: the color scale, the toolbar, the view cube. */
  obstacles: readonly ScreenBox[];
}

const EDGE = 4;
const GAP_TO_PART = 18;
const GAP_TO_PLACE = 14;
const GAP_BETWEEN = 6;
const SHIFTS = Array.from({ length: 25 }, (_, step) => (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 12);
const CROSSING_COST = 300;
/** How many pixels nearer another spot has to be before a label leaves the one it has. */
const STAY_BONUS = 60;
/** Room a new spot needs beyond the gaps, so that a label does not change sides with every pixel. */
const NEW_SPOT_SLACK = 8;

/**
 * Places all labels of the view together: beside the part and near what they are about, clear
 * of each other and of the obstacles, or above their place where there is no room. A label
 * stays where it was until that spot is taken or much worse than another. One that fits
 * nowhere is left out.
 */
export function layoutLabels<Label extends LabelToPlace>(labels: readonly Label[], room: LabelRoom, previous: readonly PlacedLabel[] = []): Array<Label & Spot> {
  const before = new Map(previous.map((label) => [label.id, label]));
  const placed: Array<Label & Spot> = [];
  const order = [...labels].sort((a, b) => Number(b.first ?? false) - Number(a.first ?? false) || Number(before.has(b.id)) - Number(before.has(a.id)) || a.place.y - b.place.y || a.place.x - b.place.x);
  for (const label of order) {
    const spot = besideThePart(label, room, placed, before.get(label.id)) ?? overThePlace(label, room, placed);
    if (spot) placed.push({ ...label, ...spot });
  }
  return placed;
}

function besideThePart(label: LabelToPlace, room: LabelRoom, placed: readonly PlacedLabel[], before: PlacedLabel | undefined): Spot | null {
  let best: Spot | null = null;
  let bestCost = Infinity;
  for (const side of ["left", "right", "above", "below"] as const) {
    for (const shift of SHIFTS) {
      const spot = spotBeside(label, side, shift, room.outline);
      const stays = before?.side === side && before.shift === shift;
      if (!isFree(spot, room, placed, before && !stays ? NEW_SPOT_SLACK : 0)) continue;
      const cost = distance(spot.lineStart, label.place) + Math.abs(shift) / 2
        + CROSSING_COST * placed.filter((other) => crosses({ ...spot, place: label.place }, other)).length
        - (stays ? STAY_BONUS : 0);
      if (cost < bestCost) [best, bestCost] = [spot, cost];
    }
  }
  return best;
}

function spotBeside(label: LabelToPlace, side: Exclude<LabelSide, "over">, shift: number, outline: readonly ScreenPoint[]): Spot {
  const { place, width, height } = label;
  if (side === "left" || side === "right") {
    const y = place.y + shift - height / 2;
    const [from, to] = reach(outline, "x", y - GAP_BETWEEN, y + height + GAP_BETWEEN) ?? [place.x, place.x];
    const x = side === "left" ? Math.min(from - GAP_TO_PART, place.x - GAP_TO_PLACE) - width : Math.max(to + GAP_TO_PART, place.x + GAP_TO_PLACE);
    return { width, height, x, y, side, shift, lineStart: { x: side === "left" ? x + width : x, y: y + height / 2 } };
  }
  const x = place.x + shift - width / 2;
  const [from, to] = reach(outline, "y", x - GAP_BETWEEN, x + width + GAP_BETWEEN) ?? [place.y, place.y];
  const y = side === "above" ? Math.min(from - GAP_TO_PART, place.y - GAP_TO_PLACE) - height : Math.max(to + GAP_TO_PART, place.y + GAP_TO_PLACE);
  return { width, height, x, y, side, shift, lineStart: { x: clamp(place.x, x + 6, x + width - 6), y: side === "above" ? y + height : y } };
}

/** Above the place, stacked upwards over what is there already; below it when that runs out of the view. */
function overThePlace(label: LabelToPlace, room: LabelRoom, placed: readonly PlacedLabel[]): Spot | null {
  const { place, width, height } = label;
  const x = clamp(place.x - width / 2, EDGE, room.width - EDGE - width);
  for (const up of [true, false]) {
    let y = up ? place.y - GAP_TO_PART - height : place.y + GAP_TO_PART;
    for (;;) {
      const spot: Spot = { width, height, x, y, side: "over", shift: 0, lineStart: { x: clamp(place.x, x + 6, x + width - 6), y: up ? y + height : y } };
      if (!isInside(spot, room, 0)) break;
      const blocking = [...placed, ...room.obstacles].find((other) => overlaps(spot, other, GAP_BETWEEN));
      if (!blocking) return spot;
      y = up ? blocking.y - GAP_BETWEEN - height : blocking.y + blocking.height + GAP_BETWEEN;
    }
  }
  return null;
}

/** From where to where the outline reaches along one axis, inside a band across the other. */
function reach(outline: readonly ScreenPoint[], along: "x" | "y", bandStart: number, bandEnd: number): [number, number] | null {
  const across = along === "x" ? "y" : "x";
  let from = Infinity;
  let to = -Infinity;
  outline.forEach((start, index) => {
    const end = outline[(index + 1) % outline.length]!;
    const [low, high] = start[across] <= end[across] ? [start, end] : [end, start];
    if (high[across] < bandStart || low[across] > bandEnd) return;
    for (const edge of [Math.max(low[across], bandStart), Math.min(high[across], bandEnd)]) {
      const fraction = high[across] > low[across] ? (edge - low[across]) / (high[across] - low[across]) : 0;
      const value = low[along] + (high[along] - low[along]) * fraction;
      from = Math.min(from, value);
      to = Math.max(to, value);
    }
  });
  return from <= to ? [from, to] : null;
}

/** Whether the part has moved over a label that stood beside it. */
export function isRunOver({ side, x, y, width, height }: PlacedLabel, outline: readonly ScreenPoint[]): boolean {
  const part = side === "over" ? null : reach(outline, "x", y, y + height);
  return part !== null && part[0] < x + width && part[1] > x;
}

/** The convex outline around points, in order. */
export function convexOutline(points: readonly ScreenPoint[]): ScreenPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ordered: readonly ScreenPoint[]) => {
    const chain: ScreenPoint[] = [];
    for (const point of ordered) {
      while (chain.length > 1 && turn(chain.at(-2)!, chain.at(-1)!, point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return sorted.length > 2 ? [...half(sorted), ...half(sorted.reverse())] : sorted;
}

function isFree(spot: ScreenBox, room: LabelRoom, placed: readonly PlacedLabel[], slack: number): boolean {
  return isInside(spot, room, slack) && ![...placed, ...room.obstacles].some((other) => overlaps(spot, other, GAP_BETWEEN + slack));
}

function isInside(box: ScreenBox, room: LabelRoom, slack: number): boolean {
  const edge = EDGE + slack;
  return box.x >= edge && box.y >= edge && box.x + box.width <= room.width - edge && box.y + box.height <= room.height - edge;
}

function overlaps(a: ScreenBox, b: ScreenBox, gap = 0): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

/** Whether the line of one label runs across the line or the text of the other. */
function crosses(a: Spot & Pick<LabelToPlace, "place">, b: Spot & Pick<LabelToPlace, "place">): boolean {
  const lineOf = ({ lineStart, place }: typeof a) => [lineStart, place] as const;
  const middleOf = ({ x, y, width, height }: ScreenBox) => [{ x, y: y + height / 2 }, { x: x + width, y: y + height / 2 }] as const;
  return segmentsCross(lineOf(a), lineOf(b)) || segmentsCross(lineOf(a), middleOf(b)) || segmentsCross(middleOf(a), lineOf(b));
}

function segmentsCross([a, b]: readonly [ScreenPoint, ScreenPoint], [c, d]: readonly [ScreenPoint, ScreenPoint]): boolean {
  return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
}

function turn(a: ScreenPoint, b: ScreenPoint, c: ScreenPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function distance(a: ScreenPoint, b: ScreenPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
