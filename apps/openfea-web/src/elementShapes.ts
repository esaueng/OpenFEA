import { tet10JacobianQuality, tetShapeQuality } from "@openfea/core";
import type { MeshQualityMetrics } from "@openfea/schema";
import type { MeshQualityMetricRow } from "./meshQualityDisplay";

type Measure = MeshQualityMetricRow["key"];

interface ElementMesh {
  nodes: { coordinates: ArrayLike<number> };
  elementBlocks: ReadonlyArray<{ type: string; connectivity: ArrayLike<number> }>;
}

/** One measure of every element in mesh order. NaN for an element without volume where the measure has no value there. */
export function elementMeasures({ nodes: { coordinates }, elementBlocks }: ElementMesh, measure: Measure): number[] {
  return elementBlocks.flatMap(({ type, connectivity }) => {
    const nodesPerElement = type === "Tet10" ? 10 : 4;
    return Array.from({ length: Math.floor(connectivity.length / nodesPerElement) }, (_, element) => {
      const nodeIds = Array.prototype.slice.call(connectivity, element * nodesPerElement, (element + 1) * nodesPerElement) as number[];
      if (measure === "tet10DetJRatio") return type === "Tet10" ? tet10JacobianQuality(coordinates, nodeIds).detJRatio : Number.NaN;
      const shape = tetShapeQuality(coordinates, nodeIds);
      return measure === "aspectRatio" && shape.degenerate ? Number.NaN : shape[measure];
    });
  });
}

/** The elements a bar of the histogram counts. The end bars hold everything beyond the scale too, as in the counts. */
export function elementsOfBar(measures: readonly number[], { min, max, counts }: MeshQualityMetrics["metrics"]["scaledJacobian"]["histogram"], bar: number): number[] {
  const width = (max - min) / counts.length;
  return measures.flatMap((value, element) => (Math.min(counts.length - 1, Math.max(0, Math.floor((value - min) / width))) === bar ? [element] : []));
}
