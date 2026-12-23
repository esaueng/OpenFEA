import { describe, expect, test } from "vitest";
import { placeCard } from "./cardPlace";

const card = { width: 300, height: 100 };
const room = { width: 1000, height: 700, obstacles: [] };
type Place = { x: number; y: number };
const covers = ({ x, y }: Place, point: Place) => point.x >= x && point.x <= x + card.width && point.y >= y && point.y <= y + card.height;

describe("the place of a card", () => {
  test("is beside the point", () => {
    expect(placeCard({ x: 400, y: 300 }, card, room)).toMatchObject({ x: 414, y: 250 });
  });

  test("is inside the view and never over the point, wherever the point is", () => {
    for (let x = 0; x <= room.width; x += 50) for (let y = 0; y <= room.height; y += 50) {
      const place = placeCard({ x, y }, card, room);
      expect(covers(place, { x, y }), `${x}, ${y}`).toBe(false);
      expect(place.x >= 0 && place.y >= 0 && place.x + card.width <= room.width && place.y + card.height <= room.height, `${x}, ${y}`).toBe(true);
    }
  });

  test("leaves the scale and the view cube free", () => {
    const right = { x: 420, y: 0, width: 580, height: 700 };
    expect(placeCard({ x: 400, y: 300 }, card, { ...room, obstacles: [right] })).toMatchObject({ x: 86, y: 250 });
  });

  test("stays where it is while the view moves, until something is in its way", () => {
    const point = { x: 400, y: 300 };
    const left = placeCard(point, card, { ...room, obstacles: [{ x: 420, y: 0, width: 580, height: 700 }] });
    const next = { x: 410, y: 305 };
    expect(placeCard(next, card, room, left.spot)).toMatchObject({ x: 96, y: 255, spot: left.spot });
    expect(placeCard(next, card, { ...room, obstacles: [{ x: 0, y: 0, width: 200, height: 700 }] }, left.spot).spot).not.toBe(left.spot);
  });

  test("goes to the edge the point has left by", () => {
    expect(placeCard({ x: -400, y: 300 }, card, room)).toMatchObject({ x: 14, y: 250 });
  });

  test("starts at the edge of a view it is too wide for", () => {
    expect(placeCard({ x: 100, y: 300 }, { width: 420, height: 100 }, { ...room, width: 390 }).x).toBe(8);
  });
});
