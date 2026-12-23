import { describe, expect, test } from "vitest";
import { convexOutline, isRunOver, layoutLabels, type LabelRoom, type LabelToPlace, type PlacedLabel, type ScreenBox } from "./calloutLabelLayout";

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
