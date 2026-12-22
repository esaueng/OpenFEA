import { describe, expect, test } from "vitest";
import { facetIndex, trianglesNear, type Triangle } from "../src/facet-index";

describe("facet index", () => {
  test("misses no triangle that an exhaustive search finds", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const point = (spread: number, [x, y, z] = [0, 0, 0]): [number, number, number] => [x + spread * random(), y + spread * random(), z + spread * random()];
    const triangles = Array.from({ length: 300 }, (): Triangle => {
      const corner = point(10);
      return { a: corner, b: point(1.5, corner), c: point(1.5, corner) };
    });
    const index = facetIndex(triangles);
    for (let query = 0; query < 40; query += 1) {
      const min = point(9);
      const box = { min, max: point(1, min) };
      const reach = 0.3 * random();
      const touches = ({ a, b, c }: Triangle) => [0, 1, 2].every((axis) =>
        Math.min(a[axis], b[axis], c[axis]) <= box.max[axis] + reach && Math.max(a[axis], b[axis], c[axis]) >= box.min[axis] - reach);
      const near = trianglesNear(index, box, reach);
      // Leaves are not filtered one by one, so near-misses may come along.
      triangles.forEach((triangle, id) => { if (touches(triangle)) expect(near).toContain(id); });
      expect(new Set(near).size).toBe(near.length);
    }
    expect(trianglesNear(facetIndex([]), { min: [0, 0, 0], max: [1, 1, 1] }, 1)).toEqual([]);
  });
});
