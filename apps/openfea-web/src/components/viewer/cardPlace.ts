import type { ScreenBox, ScreenPoint } from "../../calloutLabelLayout";

export interface CardRoom {
  width: number;
  height: number;
  /** What the card must not cover. */
  obstacles: readonly ScreenBox[];
}

/** Which of the places around the point the card has. */
export interface CardPlace extends ScreenPoint {
  spot: number;
}

const GAP = 14;
const MARGIN = 8;
/** Beside the point first: a card below or above it covers more of the part. */
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
/** The share of the card that lies before the point, along the edge that faces it. */
const SHARES = [0.5, 0, 1];

/** Puts a card beside a point, inside the view and never over the point. It keeps the place it had while that is free. */
export function placeCard(point: ScreenPoint, card: { width: number; height: number }, room: CardRoom, before?: number): CardPlace {
  const at = { x: within(point.x, 0, room.width), y: within(point.y, 0, room.height) };
  const spots = SIDES.flatMap(([right, down]) => SHARES.map((share) => ({
    x: right ? at.x + right * GAP - (right < 0 ? card.width : 0) : within(at.x - share * card.width, MARGIN, room.width - card.width - MARGIN),
    y: down ? at.y + down * GAP - (down < 0 ? card.height : 0) : within(at.y - share * card.height, MARGIN, room.height - card.height - MARGIN)
  }))).map((corner, spot) => {
    const inside = { x: within(corner.x, MARGIN, room.width - card.width - MARGIN), y: within(corner.y, MARGIN, room.height - card.height - MARGIN) };
    const outside = Math.abs(inside.x - corner.x) * card.height + Math.abs(inside.y - corner.y) * card.width;
    return { ...inside, spot, covered: outside + room.obstacles.reduce((sum, obstacle) => sum + overlap({ ...corner, ...card }, obstacle), 0) };
  });
  const { x, y, spot } = before !== undefined && spots[before]!.covered < 1 ? spots[before]! : spots.reduce((best, next) => (next.covered < best.covered ? next : best));
  return { x, y, spot };
}

function overlap(card: ScreenBox, other: ScreenBox): number {
  const wide = Math.min(card.x + card.width, other.x + other.width) - Math.max(card.x, other.x);
  const high = Math.min(card.y + card.height, other.y + other.height) - Math.max(card.y, other.y);
  return Math.max(0, wide) * Math.max(0, high);
}

/** Where both ends cannot be kept, as for a card wider than the view, the start is. */
function within(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}
