import { describe, expect, test } from "vitest";
import { sectionAverage } from "./surfaceSection";

/** A 2 × 1 plate in z = 0 (4 triangles) under one in z = 1 that must be ignored. */
const surface = {
  nodes: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0], [0, 0, 1], [2, 0, 1], [0, 1, 1]] as [number, number, number][],
  triangles: [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [6, 7, 8]] as [number, number, number][]
};
const onBottom = ([, , z]: readonly [number, number, number]) => z === 0;

describe("section average on a solved surface", () => {
  test("integrates a linear field exactly between nodes", () => {
    // f = 10x + 4y averages 10·station + 2 over y from 0 to 1.
    const value = (node: number) => 10 * surface.nodes[node]![0] + 4 * surface.nodes[node]![1];
    const section = sectionAverage(surface, value, 0.25, onBottom);
    expect(section.length).toBeCloseTo(1, 12);
    expect(section.average).toBeCloseTo(4.5, 12);
  });

  test("counts an edge lying in the section once", () => {
    const value = (node: number) => 10 * surface.nodes[node]![0] + 4 * surface.nodes[node]![1];
    const section = sectionAverage(surface, value, 1, onBottom);
    expect(section.length).toBeCloseTo(1, 12);
    expect(section.average).toBeCloseTo(12, 12);
  });

  test("reports no length where the section misses the face", () => {
    expect(sectionAverage(surface, () => 1, 5, onBottom).length).toBe(0);
  });
});
