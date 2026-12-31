import type { SampleModelId } from "../../lib/api";
import { resultColorForValue } from "../../resultColorScale";

/** In mm, with X to the left, Y to the right and Z up, as the workspace opens a part. */
export type Point = readonly [number, number, number];
export type ScreenPoint = readonly [number, number];

/** A straight piece of a part. It can bend in one direction, from where it is held. */
interface Piece {
  start: Point;
  along: Point;
  /** Half its height, in the direction it bends. */
  bends: Point;
  /** Half its width. */
  across: Point;
}

interface Box { least: Point; most: Point }

export interface PartShape {
  /** The one that moves and has the colors of a result. */
  piece: Piece;
  /** What belongs to the part and stays as it is. */
  still?: Piece;
  /** What stands on it, at a share of its length. */
  load?: Piece & { at: number };
  holder: Box;
  /** How far it goes in a picture, of its length. */
  room: number;
  /** How far the arrows on it reach from its free end. */
  arrows: readonly Point[];
}

const PARTS: Record<SampleModelId, PartShape> = {
  cantilever: {
    piece: { start: [-90, 0, 0], along: [180, 0, 0], bends: [0, 0, 12], across: [0, 12, 0] },
    holder: { least: [-124, -32, -74], most: [-90, 32, 34] },
    room: -0.2,
    arrows: [[0, 0, 82]]
  },
  plate: {
    piece: { start: [-80, 0, 0], along: [160, 0, 0], bends: [0, 0, 5.9], across: [0, 7.6, 0] },
    load: { at: 0.89, start: [50, 0, 14.8], along: [24.4, 0, 0], bends: [0, 0, 8.9], across: [0, 10.5, 0] },
    holder: { least: [-110, -28, -66], most: [-80, 28, 28] },
    room: -0.2,
    arrows: []
  },
  column: {
    piece: { start: [0, 0, 0], along: [0, 0, 360], bends: [7.5, 0, 0], across: [0, 15, 0] },
    holder: { least: [-46, -46, -16], most: [46, 46, 0] },
    room: 0.24,
    arrows: [[0, 0, 118], [-90, 0, 0]]
  },
  bracket: {
    piece: { start: [-50, 0, 14], along: [0, 0, 92], bends: [10, 0, 0], across: [0, 20, 0] },
    still: { start: [-60, 0, 7], along: [120, 0, 0], bends: [0, 0, 7], across: [0, 20, 0] },
    holder: { least: [-84, -40, -10], most: [84, 40, 0] },
    room: 0.2,
    arrows: [[-62, 0, 0]]
  }
};

export const partShape = (sample: SampleModelId): PartShape => PARTS[sample];

/** How the part stands at one moment. `at` is a share of the length, from the held end. */
export interface Pose {
  /** How far it is aside there, of its length. */
  aside: (at: number) => number;
  /** From 0 to 1 on the colors of a result; `off` is from -1 to 1 between its two sides. */
  tint: (at: number, off: number) => number;
}
export const AT_REST: Pose = { aside: () => 0, tint: () => 0 };

const plus = (...points: readonly Point[]): Point => points.reduce<Point>(([x, y, z], [a, b, c]) => [x + a, y + b, z + c], [0, 0, 0]);
const times = ([x, y, z]: Point, by: number): Point => [x * by, y * by, z * by];
const lengthOf = (point: Point) => Math.hypot(...point);
/** Positive on the sides that are seen. */
const facing = ([x, y, z]: Point) => Math.sign(x + y + z) || 1;

const [ROOT_2, ROOT_3, ROOT_6] = [Math.SQRT2, Math.sqrt(3), Math.sqrt(6)];

export interface View { project: (point: Point) => ScreenPoint; box: { width: number; height: number } }

/** Looks from the left, the front and above at once, as the workspace does, and shows all of these points in a picture of this size. */
export function viewOn(points: readonly Point[], width: number, height: number): View {
  const middle = times(plus(...points), 1 / points.length);
  const reach = Math.max(...points.map((point) => lengthOf(plus(point, times(middle, -1)))));
  const distance = reach * 6;
  const seen = (point: Point): ScreenPoint => {
    const [x, y, z] = [point[0] - middle[0], point[1] - middle[1], point[2] - middle[2]];
    const nearer = distance / (distance - (x + y + z) / ROOT_3);
    return [(y - x) / ROOT_2 * nearer, (x + y - 2 * z) / ROOT_6 * nearer];
  };
  const [across, down] = [0, 1].map((axis) => {
    const all = points.map((point) => seen(point)[axis]!);
    return { least: Math.min(...all), most: Math.max(...all) };
  }) as [{ least: number; most: number }, { least: number; most: number }];
  const scale = Math.min(width / (across.most - across.least), height / (down.most - down.least));
  return {
    box: { width, height },
    project: (point) => {
      const [x, y] = seen(point);
      return [width / 2 + (x - (across.least + across.most) / 2) * scale, height / 2 + (y - (down.least + down.most) / 2) * scale];
    }
  };
}

/** The outer corners of a part with what holds it, bent as far as a picture shows it, and of the arrows on it. */
export function cornersOf({ piece, still, holder, room, arrows }: PartShape): Point[] {
  const end = plus(piece.start, piece.along);
  const aside = times(piece.bends, room * lengthOf(piece.along) / lengthOf(piece.bends));
  const boxes = [still ? boxOf(still) : holder, holder];
  return [
    ...boxes.flatMap(({ least, most }) => [least, most, [most[0], least[1], least[2]], [least[0], most[1], least[2]], [most[0], most[1], least[2]], [least[0], least[1], most[2]], [most[0], least[1], most[2]], [least[0], most[1], most[2]]] as Point[]),
    ...[-1, 1].flatMap((off) => [-1, 1].flatMap((side) => [plus(end, times(piece.bends, off), times(piece.across, side)), plus(end, aside, times(piece.bends, off), times(piece.across, side))])),
    ...arrows.map((arrow) => plus(end, piece.bends, arrow))
  ];
}

function boxOf({ start, along, bends, across }: Piece): Box {
  const corners = [-1, 1].flatMap((off) => [-1, 1].flatMap((side) => [0, 1].map((at) => plus(start, times(along, at), times(bends, off), times(across, side)))));
  const outer = (pick: (...values: number[]) => number) => [0, 1, 2].map((axis) => pick(...corners.map((corner) => corner[axis]!))) as unknown as Point;
  return { least: outer(Math.min), most: outer(Math.max) };
}

export interface Detail { stations: number; layers: number }
export const FINE: Detail = { stations: 36, layers: 10 };
export const COARSE: Detail = { stations: 10, layers: 4 };

/** Of the light that comes from above and from the front. */
const LIGHT = [0.7, 0.86, 1] as const;
const lightOn = (normal: Point) => LIGHT[normal.findIndex((share) => Math.abs(share) > lengthOf(normal) / 2)] ?? 1;

const SHADES = 48;
const colors = new Map<number, string[]>();
/** A color of the results, on a side in this light. */
function colorOf(tint: number, light: number): string {
  let shades = colors.get(light);
  if (!shades) {
    shades = Array.from({ length: SHADES + 1 }, (_, index) => {
      const color = resultColorForValue(index / SHADES, { type: "stress", min: 0, max: 1, bands: "continuous" });
      return `rgb(${[1, 3, 5].map((from) => Math.round(Number.parseInt(color.slice(from, from + 2), 16) * light)).join(" ")})`;
    });
    colors.set(light, shades);
  }
  return shades[Math.round(Math.min(1, Math.max(0, tint)) * SHADES)]!;
}

const text = (points: readonly ScreenPoint[]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const pathOf = (points: readonly ScreenPoint[]) => `M${text(points)}`;
/** Back to where it began. */
const ringOf = (points: readonly ScreenPoint[]) => [...points, points[0]!];

/** The places of a piece while it bends: `off` between its two sides and `side` across it, both from -1 to 1. */
function placesOf({ start, along, bends, across }: Piece, aside: Pose["aside"], stations: number) {
  const [length, height] = [lengthOf(along), lengthOf(bends)];
  const [forward, sideways] = [times(along, 1 / length), times(bends, 1 / height)];
  const step = length / stations;
  const offsets = Array.from({ length: stations + 1 }, (_, index) => aside(index / stations) * length);
  const lean = (from: number, to: number) => Math.min(0.98, Math.max(-0.98, (offsets[to]! - offsets[from]!) / ((to - from) * step)));
  let reached = 0;
  const spots = offsets.map((offset, index) => {
    // It gets no longer as it bends.
    if (index > 0) reached += step * Math.sqrt(1 - lean(index - 1, index) ** 2);
    const slope = index === 0 ? 0 : lean(index - 1, Math.min(stations, index + 1));
    return { middle: plus(start, times(forward, reached), times(sideways, offset)), up: plus(times(sideways, height * Math.sqrt(1 - slope ** 2)), times(forward, -height * slope)) };
  });
  return (index: number, off: number, side: number): Point => {
    const { middle: [x, y, z], up } = spots[index]!;
    return [x + up[0] * off + across[0] * side, y + up[1] * off + across[1] * side, z + up[2] * off + across[2] * side];
  };
}

interface Face { points: readonly ScreenPoint[]; fill: string }
interface Drawing { faces: Face[]; edges: (readonly ScreenPoint[])[]; isOutline?: boolean }

/** What holds the part and what it carries, in the light from above. */
const METAL = { top: "#a3abb6", front: "#7f8a99", left: "#636b77" };
/** Both read on the ground of either theme. */
const LINES = { edge: { color: "rgb(255 255 255 / 50%)", dash: [] }, outline: { color: "#76808f", dash: [3, 5] } };

/** The three sides that are seen. */
function drawPiece(piece: Piece, view: View, pose: Pose, { stations, layers }: Detail): Drawing {
  const place = placesOf(piece, pose.aside, stations);
  const at = (index: number, off: number, side: number) => view.project(place(index, off, side));
  const [off, side] = [facing(piece.bends), facing(piece.across)];
  const faces: Face[] = [];
  const add = (points: ScreenPoint[], tint: number, normal: Point) => faces.push({ points, fill: colorOf(tint, lightOn(normal)) });
  const layer = (index: number) => index / layers * 2 - 1;
  /** Faces in rows between places that they share. */
  const cover = (rows: number, columns: number, place: (row: number, column: number) => ScreenPoint, tint: (row: number, column: number) => number, normal: Point) => {
    const places = Array.from({ length: rows + 1 }, (_, row) => Array.from({ length: columns + 1 }, (_, column) => place(row, column)));
    for (let row = 0; row < rows; row += 1) {
      const [near, far] = [places[row]!, places[row + 1]!];
      for (let column = 0; column < columns; column += 1) add([near[column]!, far[column]!, far[column + 1]!, near[column + 1]!], tint(row, column), normal);
    }
  };
  const [middle, between] = [(index: number) => (index + 0.5) / stations, (part: number) => layer(part + 0.5)];
  cover(stations, layers, (index, part) => at(index, layer(part), side), (index, part) => pose.tint(middle(index), between(part)), piece.across);
  cover(stations, 1, (index, edge) => at(index, off, edge * 2 - 1), (index) => pose.tint(middle(index), off), piece.bends);
  cover(layers, 1, (part, edge) => at(stations, layer(part), edge * 2 - 1), (part) => pose.tint(1, between(part)), piece.along);
  const line = (off: number, side: number) => Array.from({ length: stations + 1 }, (_, index) => at(index, off, side));
  const end = ringOf([at(stations, -1, -1), at(stations, 1, -1), at(stations, 1, 1), at(stations, -1, 1)]);
  return { faces, edges: [line(off, side), line(off, -side), line(-off, side), end] };
}

/** The outline of a piece as it was. */
function outlineOf(piece: Piece, view: View): Drawing {
  const place = placesOf(piece, AT_REST.aside, 1);
  const ring = (index: number) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([off, side]) => view.project(place(index, off!, side!)));
  const [first, last] = [ring(0), ring(1)];
  return { faces: [], edges: [ringOf(first), ringOf(last), ...first.map((point, index) => [point, last[index]!])], isOutline: true };
}

/** The three sides of a box that are seen: its top, the one to the front and the one to the left. */
function drawBox({ least: [x0, y0, z0], most: [x1, y1, z1] }: Box, { project }: View): Drawing {
  const side = (fill: string, ...corners: Point[]): Face => ({ fill, points: corners.map(project) });
  const faces = [
    side(METAL.front, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]),
    side(METAL.left, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
    side(METAL.top, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1])
  ];
  return { faces, edges: faces.map(({ points }) => ringOf(points)) };
}

/** The part and what holds it, from the back to the front, with the outline of where it was at rest. */
export function drawPart({ piece, still, load, holder }: PartShape, view: View, pose: Pose, detail: Detail): Drawing[] {
  const base = still ? [drawPiece(still, view, AT_REST, { stations: 1, layers: 1 })] : [];
  const drawings = [drawBox(holder, view), ...base, outlineOf(piece, view), drawPiece(piece, view, pose, detail)];
  if (!load) return drawings;
  const offset = times(piece.bends, pose.aside(load.at) * lengthOf(piece.along) / lengthOf(piece.bends));
  return [...drawings, drawBox(boxOf({ ...load, start: plus(load.start, offset) }), view)];
}

/** Puts them on a canvas with so many pixels for one of the picture. */
export function paint(context: CanvasRenderingContext2D, drawings: readonly Drawing[], { width, height }: View["box"], sharpness: number): void {
  const trace = ([first, ...others]: readonly ScreenPoint[]) => {
    context.moveTo(...first!);
    for (const [x, y] of others) context.lineTo(x, y);
  };
  context.setTransform(sharpness, 0, 0, sharpness, 0, 0);
  context.clearRect(0, 0, width, height);
  context.lineJoin = "round";
  for (const { faces, edges, isOutline } of drawings) {
    // A graphics chip takes its time for each path, so faces of one color are one. None lies over another.
    const alike = new Map<string, (readonly ScreenPoint[])[]>();
    for (const { points, fill } of faces) alike.set(fill, [...alike.get(fill) ?? [], points]);
    for (const [fill, places] of alike) {
      context.beginPath();
      for (const points of places) {
        trace(points);
        context.closePath();
      }
      context.fillStyle = fill;
      context.fill();
      // Or the ground shows between two of them.
      context.strokeStyle = fill;
      context.lineWidth = 0.7;
      context.stroke();
    }
    const { color, dash } = LINES[isOutline ? "outline" : "edge"];
    context.strokeStyle = color;
    context.lineWidth = 1.2;
    context.setLineDash(dash);
    context.beginPath();
    edges.forEach(trace);
    context.stroke();
    context.setLineDash([]);
  }
}

/** An arrow in the scene that ends at the free end of the part. */
export interface ArrowPlace { head: ScreenPoint; tail: ScreenPoint }

export function arrowTo({ piece }: PartShape, view: View, pose: Pose, { from, length }: { /** Where it comes from, as a direction. */ from: Point; length: number }): ArrowPlace {
  const place = placesOf(piece, pose.aside, FINE.stations);
  // At the side it comes from, or at the end for one along the part.
  const across = piece.bends.reduce((sum, share, axis) => sum + share * from[axis]!, 0);
  const head = place(FINE.stations, across === 0 ? 0 : Math.sign(across), 0);
  return { head: view.project(head), tail: view.project(plus(head, times(from, length / lengthOf(from)))) };
}

/** The floor under a part: lines that run to the horizon, and where the shadow falls. */
export function floorOf({ piece, still, holder }: PartShape, { project }: View): { lines: string; shadow: string } {
  const floor = holder.least[2];
  const size = Math.max(...[piece, still ?? piece].map(({ along }) => lengthOf(along)), 120);
  const [lines, step, reach] = [[] as string[], size / 4, 9];
  for (let index = -reach; index <= reach; index += 1) {
    const [aside, far] = [index * step, reach * step];
    lines.push(pathOf([project([aside, -far, floor]), project([aside, far, floor])]), pathOf([project([-far, aside, floor]), project([far, aside, floor])]));
  }
  const boxes = [boxOf(piece), holder, ...(still ? [boxOf(still)] : [])];
  const [x0, y0] = [0, 1].map((axis) => Math.min(...boxes.map(({ least }) => least[axis]!))) as [number, number];
  const [x1, y1] = [0, 1].map((axis) => Math.max(...boxes.map(({ most }) => most[axis]!))) as [number, number];
  return { lines: lines.join(""), shadow: text([[x0, y0, floor], [x1, y0, floor], [x1, y1, floor], [x0, y1, floor]].map((corner) => project(corner as unknown as Point))) };
}
