import { describe, expect, test } from "vitest";
import { convexOutline, isRunOver, layoutLabels, placeBox, widestLabelIn, type LabelRoom, type LabelToPlace, type PlacedLabel, type ScreenBox } from "./calloutLabelLayout";

const part = [{ x: 300, y: 200 }, { x: 600, y: 150 }, { x: 650, y: 400 }, { x: 350, y: 480 }];
const room: LabelRoom = { width: 960, height: 640, outline: part, obstacles: [] };
const label = (id: string, x: number, y: number, width = 120): LabelToPlace => ({ id, width, height: 24, place: { x, y } });

function apart(a: ScreenBox, b: ScreenBox) {
  return a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height;
}

/** Whether a box stands outside a convex outline that runs clockwise on screen. */
function outside(box: ScreenBox, outline: readonly { x: number; y: number }[]) {
  const corners = [0, 1].flatMap((right) => [0, 1].map((low) => ({ x: box.x + right * box.width, y: box.y + low * box.height })));
  return outline.some((a, index) => {
    const b = outline[(index + 1) % outline.length]!;
    return corners.every((corner) => (b.x - a.x) * (corner.y - a.y) - (b.y - a.y) * (corner.x - a.x) <= 0);
  });
}

function expectApart(boxes: readonly ScreenBox[]) {
  boxes.forEach((box, index) => boxes.slice(index + 1).forEach((other) => expect(apart(box, other)).toBe(true)));
}

const many = Array.from({ length: 10 }, (_, index) => label(`L${index + 1}`, 400 + 12 * (index % 4), 230 + 9 * index));

describe("labels of the view", () => {
  test("stand beside the part, not over it or each other, and start their line at their edge", () => {
    const placed = layoutLabels(many, room);
    expect(placed).toHaveLength(many.length);
    expectApart(placed);
    for (const spot of placed) {
      expect(spot.side).not.toBe("over");
      expect(outside(spot, part)).toBe(true);
      expect(spot.lineStart.x === spot.x || spot.lineStart.x === spot.x + spot.width || spot.lineStart.y === spot.y || spot.lineStart.y === spot.y + spot.height).toBe(true);
    }
  });

  test("keep clear of the scale, the toolbar and the view cube", () => {
    const obstacles = [{ x: 0, y: 0, width: 290, height: 420 }, { x: 300, y: 560, width: 360, height: 60 }, { x: 760, y: 440, width: 200, height: 200 }];
    const placed = layoutLabels([...many, label("S1", 360, 470, 40)], { ...room, obstacles });
    expect(placed).toHaveLength(many.length + 1);
    expectApart([...placed, ...obstacles]);
  });

  test("stand above their place where the part leaves no room", () => {
    const outline = [{ x: -200, y: -100 }, { x: 900, y: -100 }, { x: 900, y: 900 }, { x: -200, y: 900 }];
    const placed = layoutLabels([label("peak", 200, 300, 160), label("L1", 210, 305)], { width: 390, height: 640, outline, obstacles: [] });
    expect(placed.map(({ side }) => side)).toEqual(["over", "over"]);
    expect(placed.every((spot) => spot.y + spot.height < 300)).toBe(true);
    expectApart(placed);
  });

  test("are left out when the view has no room for them at all", () => {
    expect(layoutLabels([label("wide", 100, 100, 500)], { ...room, width: 390 })).toEqual([]);
  });

  test("keep a button off a target that reaches into the view, and never go away for one", () => {
    const targets = [{ x: 260, y: -20, width: 60, height: 29 }];
    const low = (from: number, to: number): LabelRoom => ({ width: 360, height: 101, obstacles: [], targets, outline: [{ x: from, y: 8 }, { x: to, y: 8 }, { x: to, y: 93 }, { x: from, y: 93 }] });
    // Beside the part there is room under the target.
    const load = { id: "load", width: 80, height: 28, place: { x: 245, y: 20 } };
    expect(layoutLabels([load], low(100, 250))).toMatchObject([{ side: "right", x: 268, y: 6 }]);
    expect(layoutLabels([{ ...load, isButton: true }], low(100, 250))).toMatchObject([{ side: "right", x: 268, y: 18 }]);
    // Near the target is not on it, and the whole label takes the press there.
    const narrow = { ...low(12, 250), obstacles: [{ x: 300, y: 48, width: 60, height: 53 }] };
    expect(layoutLabels([{ ...load, place: { x: 245, y: 52 }, isButton: true }], narrow)).toMatchObject([{ side: "right", x: 268, y: 14 }]);
    // Over the part this is the only spot in a view as low as that.
    const peak = { id: "peak", width: 90, height: 28 };
    for (const [place, y] of [[60, 14], [52, 6]] as const) for (const isButton of [false, true]) for (const motion of ["resting", "turning"] as const) {
      expect(layoutLabels([{ ...peak, isButton, place: { x: 290, y: place } }], low(12, 348), [], motion)).toMatchObject([{ side: "over", x: 245, y }]);
    }
  });

  test("make way for a target only where no other label pays for it", () => {
    const targets = [{ x: 260, y: -20, width: 60, height: 29 }];
    // Off the target the upper label would take the only spot of the lower one.
    const view = { width: 360, height: 120, outline: [{ x: 12, y: 8 }, { x: 250, y: 8 }, { x: 250, y: 112 }, { x: 12, y: 112 }], obstacles: [{ x: 300, y: 48, width: 60, height: 72 }] };
    const loads = [56, 87].map((y) => ({ id: `L${y}`, width: 80, height: 28, place: { x: 245, y }, isButton: true }));
    for (const motion of ["resting", "turning"] as const) expect(layoutLabels(loads, { ...view, targets }, [], motion)).toEqual(layoutLabels(loads, view, [], motion));

    // The same holds in any small view.
    let seed = 7;
    const between = (from: number, to: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor(from + (seed / 2147483648) * (to - from + 1));
    };
    const covered = (placed: readonly PlacedLabel[]) => placed.filter((spot) => spot.isButton && !apart(spot, targets[0]!)).map(({ id }) => id);
    const total = { before: 0, now: 0 };
    for (let turn = 0; turn < 400; turn += 1) {
      const [left, top, right, bottom] = [between(5, 150), between(0, 60), between(200, 355), between(95, 200)] as const;
      const small = { width: 360, height: between(100, 260), obstacles: [], outline: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }] };
      const labels = Array.from({ length: between(1, 5) }, (_, index) => ({ id: `L${index}`, width: between(50, 130), height: 28, place: { x: between(left, right), y: between(top, bottom) }, isButton: between(0, 2) > 0 }));
      const before = layoutLabels(labels, small);
      const now = layoutLabels(labels, { ...small, targets });
      expect(now.map(({ id }) => id)).toEqual(expect.arrayContaining(before.map(({ id }) => id)));
      expect(covered(before)).toEqual(expect.arrayContaining(covered(now)));
      total.before += covered(before).length;
      total.now += covered(now).length;
    }
    expect(total.now).toBeLessThan(total.before / 2);
  });

  test("know when a moving part runs over them, which is no news to one that stands over it", () => {
    const [beside] = layoutLabels([label("L1", 310, 300)], room);
    expect(beside!.side).toBe("left");
    const swung = (by: number) => part.map(({ x, y }) => ({ x: x - by, y }));
    expect([0, 12, 60].map((by) => isRunOver(beside!, swung(by)))).toEqual([false, false, true]);
    expect(isRunOver({ ...beside!, side: "over" }, swung(60))).toBe(false);
  });

  test("hold their spot while the view turns a little", () => {
    let before: PlacedLabel[] = [];
    let changes = 0;
    for (let step = 0; step < 60; step += 1) {
      const angle = step / 60;
      const turned = ({ x, y }: { x: number; y: number }) => ({ x: 475 + (x - 475) * Math.cos(angle) - (y - 320) * 0.3 * Math.sin(angle), y: 320 + (y - 320) * Math.cos(angle * 0.4) + (x - 475) * 0.2 * Math.sin(angle) });
      const now = layoutLabels(many.slice(0, 5).map((entry) => ({ ...entry, place: turned(entry.place) })), { ...room, outline: part.map(turned) }, before, "turning");
      for (const spot of now) {
        const old = before.find(({ id }) => id === spot.id);
        if (!old) continue;
        if (old.side !== spot.side || old.shift !== spot.shift) changes += 1;
        else expect(Math.hypot(spot.x - old.x, spot.y - old.y)).toBeLessThan(8);
      }
      before = now;
    }
    // Five labels over a turn of a radian.
    expect(changes).toBeLessThan(6);
  });

  test("move seldom and never there and back while a phone turns the view", () => {
    // A bar seen from above at a slant, turned by a third of a circle in small steps.
    const seen = ([x, y, z]: readonly [number, number, number], turn: number) => {
      const [across, away] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
      return { x: 170 + 75 * across, y: 130 - 75 * (0.8 * z + 0.5 * away) };
    };
    const corners = [-1.2, 1.2].flatMap((x) => [-0.3, 0.3].flatMap((y) => [-0.4, 0.4].map((z) => [x, y, z] as const)));
    const places = [[-1.2, 0, 0.4], [1.2, 0, 0], [0.9, 0.3, 0.4], [0.3, -0.3, 0], [0.6, 0, 0.4]] as const;
    const obstacles = [{ x: 103, y: 202, width: 184, height: 44 }, { x: 274, y: 90, width: 90, height: 90 }];
    const history = new Map<string, Array<{ x: number; y: number; step: number }>>();
    let before: PlacedLabel[] = [];
    let jumps = 0;
    for (let step = 0; step < 240; step += 1) {
      const turn = 0.5 + step / 240 * 2.1;
      const now = layoutLabels(places.map((at, index) => ({ ...label(`L${index}`, 0, 0, index ? 82 : 140), place: seen(at, turn) })), { width: 390, height: 262, outline: convexOutline(corners.map((corner) => seen(corner, turn))), obstacles }, before, "turning");
      expectApart([...now, ...obstacles]);
      for (const { id, x, y } of now) {
        const spots = history.get(id) ?? [];
        history.set(id, spots);
        const last = spots.at(-1);
        if (last && Math.hypot(x - last.x, y - last.y) <= 25) Object.assign(last, { x, y, step });
        else {
          if (last) jumps += 1;
          expect(spots.slice(-3, -1).some((spot) => step - spot.step < 20 && Math.hypot(x - spot.x, y - spot.y) < 25)).toBe(false);
          spots.push({ x, y, step });
        }
      }
      before = now;
    }
    expect(jumps).toBeLessThan(15);
  });

  test("stay in sight while half of a phone turns the view, also as wide as they get there", () => {
    const half = { width: 184, height: 220, obstacles: [] };
    // It turns about the middle, from side to side and in depth.
    const seen = (turn: number, x: number, y: number) => ({ x: 92 + x * Math.cos(turn), y: 120 + y + 0.3 * x * Math.sin(turn) });
    const corners = [-60, 60].flatMap((x) => [-28, 28].map((y) => [x, y] as const));
    for (const [x, y] of [[-60, -28], [0, -28], [40, 10], [60, 28]] as const) {
      let before: PlacedLabel[] = [];
      for (let step = 0; step <= 240; step += 1) {
        const turn = step / 240 * Math.PI;
        before = layoutLabels([{ ...label("peak", 0, 0, widestLabelIn(half.width)), place: seen(turn, x, y) }], { ...half, outline: convexOutline(corners.map(([a, b]) => seen(turn, a, b))) }, before, "turning");
        expect(before, `${x}, ${y} at step ${step}`).toHaveLength(1);
      }
    }
    // Room for a value and what it is, and what a wide window has always given.
    expect([184, 390, 960].map(widestLabelIn)).toEqual([148, 234, 250]);
  });

  test("leave a spot that something else has taken", () => {
    const [first] = layoutLabels([label("L1", 640, 300)], room);
    const [moved] = layoutLabels([label("L1", 640, 300)], { ...room, obstacles: [{ x: first!.x, y: first!.y, width: first!.width, height: first!.height }] }, [first!]);
    expect(apart(moved!, first!)).toBe(true);
  });
});

test("the outline of points is their convex hull", () => {
  const hull = convexOutline([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 2, y: 1 }, { x: 4, y: 4 }, { x: 0, y: 4 }, { x: 2, y: 2 }]);
  expect(hull).toHaveLength(4);
  expect(hull).toEqual(expect.arrayContaining([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]));
});

describe("the box of the open entry", () => {
  const size = { width: 365, height: 42 };
  const place = { x: 440, y: 180 };
  const bare = { ...room, marks: [place, { x: 440, y: 120 }], places: [] };
  const hits = (box: ScreenBox, other: ScreenBox) => box.x < other.x + other.width && other.x < box.x + box.width && box.y < other.y + other.height && other.y < box.y + box.height;
  const at = ({ x, y }: { x: number; y: number }) => ({ x, y, width: 0, height: 0 });

  test("stands near its place, in the view and clear of the panels and of every mark", () => {
    const panels = [{ x: 12, y: 12, width: 360, height: 205 }, { x: 0, y: 580, width: 960, height: 60 }];
    const marks = [...bare.marks, { x: 500, y: 60 }, { x: 460, y: 260 }];
    const box = placeBox({ place, ...size }, { ...bare, obstacles: panels, marks }, undefined, "resting");
    for (const other of [...panels, ...marks.map(at)]) expect(hits(box, other)).toBe(false);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(room.width);
    expect(Math.hypot(box.lineStart.x - place.x, box.lineStart.y - place.y)).toBeLessThan(250);
  });

  test("is not crossed by the line of a label", () => {
    const support = { id: "FS 1", place: { x: 480, y: 420 }, width: 40, height: 22 };
    const [free] = layoutLabels([support], bare);
    // Where the line ran, a box now stands.
    const middle = { x: (free!.lineStart.x + support.place.x) / 2, y: (free!.lineStart.y + support.place.y) / 2 };
    const spot = { x: middle.x - 20, y: middle.y - 4, width: 365, height: 8, lineStart: middle, side: "over" as const, shift: 0 };
    const [label] = layoutLabels([support], { ...bare, obstacles: [spot], box: { id: "L1", place, ...spot } });
    expect(label!.side === free!.side && label!.shift === free!.shift).toBe(false);
  });

  test("covers a mark before it covers a panel, where the view is too full for both", () => {
    const panel = { x: 0, y: 60, width: 400, height: 100 };
    const small = { ...bare, width: 400, height: 160, outline: [], obstacles: [panel], marks: [{ x: 200, y: 25 }] };
    expect(hits(placeBox({ place: { x: 200, y: 25 }, ...size }, small, undefined, "resting"), panel)).toBe(false);
  });

  test("stays where it is while that is as good as any other place, and leaves a panel that opens over it", () => {
    const first = placeBox({ place, ...size }, bare, undefined, "resting");
    const moved = { x: first.x - 20, y: first.y };
    expect(placeBox({ place, ...size }, bare, moved, "resting")).toMatchObject(moved);
    const panel = { x: first.x, y: first.y, width: 100, height: 40 };
    expect(hits(placeBox({ place, ...size }, { ...bare, obstacles: [panel] }, first, "resting"), panel)).toBe(false);
  });
});
