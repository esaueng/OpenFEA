import { computeTetMeshQuality } from "@openfea/core";
import { expect, test } from "vitest";
import { elementMeasures, elementsOfBar } from "./elementShapes";
import { meshQualityMetricRows } from "./meshQualityDisplay";

// One regular tetrahedron, one sliver, one inverted, one without volume.
const COORDINATES = [1, 1, 1, -1, 1, -1, 1, -1, -1, -1, -1, 1, 0, 0, 0, 1, 0, 1e-4, 1, 1, 0, 0, 1, 1e-4, 2, 2, 0];
const CONNECTIVITY = [0, 1, 2, 3, 4, 5, 6, 7, 1, 0, 2, 3, 4, 6, 8, 4];

test("a bar holds as many elements as the mesh summary counts in it, for every measure", () => {
  const quality = computeTetMeshQuality({ coordinates: COORDINATES, connectivity: CONNECTIVITY, elementType: "Tet4" })!;
  const model = { nodes: { coordinates: COORDINATES }, elementBlocks: [{ type: "Tet4", connectivity: CONNECTIVITY.slice(0, 4) }, { type: "Tet4", connectivity: CONNECTIVITY.slice(4) }] };
  for (const { key, stats: { histogram } } of meshQualityMetricRows(quality)) {
    const measures = elementMeasures(model, key);
    expect(histogram.counts.map((_, bar) => elementsOfBar(measures, histogram, bar).length)).toEqual(histogram.counts);
  }
});

test("a bar names the elements by their place in the mesh", () => {
  const histogram = { min: 0, max: 1, counts: [2, 1] };
  expect(elementsOfBar([0.9, -3, 0.2, Number.NaN], histogram, 0)).toEqual([1, 2]);
  expect(elementsOfBar([0.9, -3, 0.2, 1], histogram, 1)).toEqual([0, 3]);
});
