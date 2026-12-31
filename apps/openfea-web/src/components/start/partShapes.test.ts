import { expect, test } from "vitest";
import { AT_REST, cornersOf, drawPart, FINE, partShape, viewOn } from "./partShapes";

const shape = partShape("cantilever");
const view = viewOn(cornersOf(shape), 700, 440);
/** Behind it are what holds it and its outline at rest. */
const bar = (...args: Parameters<typeof drawPart>) => drawPart(...args).at(-1)!;

test("X goes to the lower left, Y to the lower right and Z up, as in the workspace", () => {
  const [x0, y0] = view.project([0, 0, 0]);
  /** To the right and down, of the longer of the two. What is near looks larger, so nothing is exact. */
  const from = (point: readonly [number, number, number]) => {
    const [x, y] = view.project(point);
    const longer = Math.max(Math.abs(x - x0), Math.abs(y - y0));
    return [x - x0, y - y0].map((way) => Math.round(way / longer * 5) / 5);
  };
  expect(from([50, 0, 0])).toEqual([-1, 0.6]);
  expect(from([0, 50, 0])).toEqual([1, 0.6]);
  expect(from([0, 0, 50]).map(Math.round)).toEqual([-0, -1]);
});

test("a bent bar is no longer than a straight one", () => {
  const tip = (aside: (at: number) => number) => {
    const [x, y] = bar(shape, viewOn([[-90, 0, -90], [90, 0, 90]], 1000, 1000), { aside, tint: () => 0 }, FINE).faces.at(-1)!.points[0]!;
    return { x, y };
  };
  const [straight, down] = [tip(() => 0), tip((at) => -0.3 * at)];
  // It ends lower, and nearer to where it is held, which is at the right.
  expect(down.y).toBeGreaterThan(straight.y);
  expect(down.x).toBeGreaterThan(straight.x);
});

test("has the colors of the results, and at rest only the lowest one", () => {
  const fills = (tint: (at: number, off: number) => number) => new Set(bar(shape, view, { ...AT_REST, tint }, FINE).faces.map(({ fill }) => fill));
  // One color in the light of three sides.
  expect(fills(() => 0).size).toBe(3);
  expect(fills((at) => 1 - at).size).toBeGreaterThan(30);
  // Beyond the scale it keeps the last color.
  expect(fills(() => 7)).toEqual(fills(() => 1));
});
