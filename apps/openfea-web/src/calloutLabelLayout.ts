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
  /** Can be pressed, so it keeps clear of the targets of the view where it can. */
  isButton?: boolean;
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
  /** What else stands in the view: the color scale, the view cube, the button under it. */
  obstacles: readonly ScreenBox[];
  /** What takes a press without being seen there. A label may stand on it, but one that is a button had better not. */
  targets?: readonly ScreenBox[];
  /** The box of the open entry where it stands for a label: no other line runs across it. */
  box?: PlacedLabel;
}

const EDGE = 4;
const GAP_TO_PART = 18;
const GAP_TO_PLACE = 14;
const GAP_BETWEEN = 6;
/** From one shift to the next. */
const SHIFT = 12;
const SHIFTS = Array.from({ length: 25 }, (_, step) => (step % 2 ? 1 : -1) * Math.ceil(step / 2) * SHIFT);
const CROSSING_COST = 300;
/** A label that finds no room beside the part belongs above its place. */
const UNDER_THE_PLACE_COST = 500;
/** A button that a target covers in part is still better than none. */
const ON_A_TARGET_COST = 1000;
/** Labels are drawn on whole pixels. */
const GAP_TO_TARGET = 1;
/** What a move costs, per pixel: a label that has to leave its spot goes to one nearby. */
const MOVE_COST = 0.5;
/** How much better another spot has to be before a label leaves the one it has. */
const LEAVE_COST = { turning: 300, resting: 60 };
/** Room another side needs beyond the gaps while the view turns, or a label would change sides with every pixel. */
const TURNING_SLACK = 8;
const WIDEST_LABEL = 250;
/** Enough for a value and what it is. */
const NARROW_LABEL = 180;

/**
 * The most a label can take of a view of this width. In half of a phone that is all but the room to change
 * sides while the view turns: without it the label would be gone until the view rests.
 */
export const widestLabelIn = (width: number) => Math.min(WIDEST_LABEL, Math.max(width * 0.6, Math.min(NARROW_LABEL, width - 2 * (EDGE + TURNING_SLACK) - SHIFT)));

/**
 * Places all labels of the view together: beside the part and near what they are about, clear
 * of each other and of the obstacles, or above their place where there is no room. A label
 * stays where it was until that spot is taken or much worse than another, above all while the
 * view turns. One that fits nowhere is left out.
 *
 * Where a target covers a button, the labels are placed once more to keep clear of it. That
 * counts only if no label goes missing and no other button gets under a target for it.
 */
export function layoutLabels<Label extends LabelToPlace>(labels: readonly Label[], room: LabelRoom, previous: readonly PlacedLabel[] = [], motion: "turning" | "resting" = "resting"): Array<Label & Spot> {
  const usual = placeLabels(labels, { ...room, targets: [] }, previous, motion);
  const isCovered = (label: Label & Spot) => isOnTarget(label, label, room);
  if (!usual.some(isCovered)) return usual;
  const clear = placeLabels(labels, room, previous, motion);
  const isWorse = usual.some((label) => {
    const moved = clear.find(({ id }) => id === label.id);
    return !moved || (isCovered(moved) && !isCovered(label));
  });
  return isWorse ? usual : clear;
}

function placeLabels<Label extends LabelToPlace>(labels: readonly Label[], room: LabelRoom, previous: readonly PlacedLabel[], motion: "turning" | "resting"): Array<Label & Spot> {
  const before = new Map(previous.map((label, turn) => [label.id, { ...label, turn }]));
  const turnOf = ({ id }: Label) => before.get(id)?.turn ?? previous.length;
  const order = [...labels].sort((a, b) => Number(b.first ?? false) - Number(a.first ?? false) || turnOf(a) - turnOf(b) || a.place.y - b.place.y || a.place.x - b.place.x);
  // Whoever can stay does, so that one label on the move does not push the next one away.
  const staying = new Map<string, Label & Spot>();
  for (const label of order) {
    const old = before.get(label.id);
    const spot = old && spotAt(label, old.side, old.shift, room);
    if (spot && isFree(spot, room, [...staying.values()], 0)) staying.set(label.id, { ...label, ...spot });
  }
  const placed: Array<Label & Spot> = [];
  const box = room.box ? [room.box] : [];
  for (const label of order) {
    staying.delete(label.id);
    const old = before.get(label.id);
    const spot = bestSpot(label, room, [...box, ...placed, ...staying.values()], old, motion)
      // Those whose turn is still to come make way for a label that finds no room otherwise. While the view turns only the first may ask for it.
      ?? (label.first || motion === "resting" ? bestSpot(label, room, [...box, ...placed], old, motion) : null);
    if (spot) placed.push({ ...label, ...spot });
  }
  return placed;
}

const BOX_STEP = 16;
const BOX_COST = { panel: 100_000, mark: 1000, crossing: 300, partPerPixel: 0.05 };
/** How near a line may pass a mark. */
const MARK_RADIUS = 10;

/**
 * Places the box of the open entry, which is larger than a label, before all labels: near its
 * place but clear of the panels and the marks, and beside the part where the view has the
 * room. It takes the least bad spot where none is free, and stays where it is until another
 * is much better, so that it does not move under the hand that types in it.
 */
export function placeBox({ place, width, height }: Omit<LabelToPlace, "id">, room: LabelRoom & {
  /** Points that have to stay in sight: along the arrows, and what the labels are about. */
  marks: readonly ScreenPoint[];
  /** What other lines lead to, which its own line must not run through. */
  places: readonly ScreenPoint[];
}, before: ScreenPoint | undefined, motion: "turning" | "resting"): ScreenBox & { lineStart: ScreenPoint } {
  const last = { x: Math.max(EDGE, room.width - EDGE - width), y: Math.max(EDGE, room.height - EDGE - height) };
  const boxAt = ({ x, y }: ScreenPoint) => ({ x, y, width, height, lineStart: { x: clamp(place.x, x, x + width), y: clamp(place.y, y, y + height) } });
  const costOf = (box: ReturnType<typeof boxAt>, limit: number) => {
    let cost = distance(box.lineStart, place);
    if (cost >= limit) return cost;
    cost += BOX_COST.panel * room.obstacles.filter((panel) => overlaps(box, panel, GAP_BETWEEN)).length
      + BOX_COST.mark * room.marks.filter((mark) => overlaps(box, { ...mark, width: 0, height: 0 }, MARK_RADIUS)).length
      + BOX_COST.crossing * room.places.filter((point) => distanceToLine(point, box.lineStart, place) < MARK_RADIUS).length;
    return cost < limit ? cost + BOX_COST.partPerPixel * coveredPart(box, room.outline) : cost;
  };
  const stay = before && boxAt({ x: clamp(before.x, EDGE, last.x), y: clamp(before.y, EDGE, last.y) });
  let best = stay ?? boxAt(last);
  let bestCost = stay ? costOf(stay, Infinity) - LEAVE_COST[motion] : Infinity;
  for (const y of steps(last.y)) {
    for (const x of steps(last.x)) {
      const box = boxAt({ x, y });
      const cost = costOf(box, bestCost);
      if (cost < bestCost) [best, bestCost] = [box, cost];
    }
  }
  return best;
}

function steps(last: number): number[] {
  return [...Array.from({ length: Math.ceil((last - EDGE) / BOX_STEP) }, (_, step) => EDGE + step * BOX_STEP), last];
}

/** How much of the part lies under a box, in square pixels. */
function coveredPart({ x, y, width, height }: ScreenBox, outline: readonly ScreenPoint[]): number {
  const band = height / 4;
  return [0, 1, 2, 3].reduce((covered, index) => {
    const [from, to] = reach(outline, "x", y + index * band, y + (index + 1) * band) ?? [0, 0];
    return covered + Math.max(0, Math.min(to, x + width) - Math.max(from, x)) * band;
  }, 0);
}

function distanceToLine(point: ScreenPoint, start: ScreenPoint, end: ScreenPoint): number {
  const [dx, dy] = [end.x - start.x, end.y - start.y];
  const along = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return distance(point, { x: start.x + along * dx, y: start.y + along * dy });
}

function bestSpot(label: LabelToPlace, room: LabelRoom, others: readonly PlacedLabel[], before: PlacedLabel | undefined, motion: "turning" | "resting"): Spot | null {
  let best: Spot | null = null;
  let bestCost = Infinity;
  for (const side of ["left", "right", "above", "below", "over"] as const) {
    if (side === "over" && best && !isOnTarget(label, best, room)) break;
    for (const shift of SHIFTS) {
      const spot = spotAt(label, side, shift, room);
      if (!isFree(spot, room, others, motion === "turning" && before && before.side !== side ? TURNING_SLACK : 0)) continue;
      const cost = distance(spot.lineStart, label.place) + Math.abs(shift) / 2
        + (side === "over" && shift > 0 ? UNDER_THE_PLACE_COST : 0)
        + (isOnTarget(label, spot, room) ? ON_A_TARGET_COST : 0)
        + CROSSING_COST * others.filter((other) => crosses({ ...spot, place: label.place }, other)).length
        + (before && (before.side !== side || before.shift !== shift) ? LEAVE_COST[motion] + MOVE_COST * distance(spot, before) : 0);
      if (cost < bestCost) [best, bestCost] = [spot, cost];
    }
  }
  return best;
}

function spotAt(label: LabelToPlace, side: LabelSide, shift: number, room: LabelRoom): Spot {
  return side === "over" ? spotOver(label, shift, room) : spotBeside(label, side, shift, room.outline);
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

/** Above the place, the further the more it is shifted up, or below it when it is shifted down. */
function spotOver({ place, width, height }: LabelToPlace, shift: number, room: LabelRoom): Spot {
  const x = clamp(place.x - width / 2, EDGE, room.width - EDGE - width);
  const y = shift > 0 ? place.y + GAP_TO_PART + shift : place.y - GAP_TO_PART - height + shift;
  return { width, height, x, y, side: "over", shift, lineStart: { x: clamp(place.x, x + 6, x + width - 6), y: shift > 0 ? y : y + height } };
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

function isOnTarget({ isButton }: LabelToPlace, spot: ScreenBox, { targets = [] }: LabelRoom): boolean {
  return isButton === true && targets.some((target) => overlaps(spot, target, GAP_TO_TARGET));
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
