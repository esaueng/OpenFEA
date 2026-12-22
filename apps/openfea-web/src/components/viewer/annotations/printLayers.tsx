import type { DisplayModel } from "@openfea/schema";
import { globalBuildAxisToModelAxis } from "@openfea/study-core";
import { Line } from "@react-three/drei";
import { useMemo } from "react";
import * as THREE from "three";
import type { PrintLayerOrientation } from "../../../workspaceViewTypes";

interface PrintLayerVisualization {
  axis: THREE.Vector3;
  planes: Array<Array<[number, number, number]>>;
}

export function printLayerVisualizationForBounds(
  bounds: THREE.Box3 | null,
  orientation: PrintLayerOrientation,
  displayModel?: DisplayModel
): PrintLayerVisualization | null {
  if (!bounds || bounds.isEmpty()) return null;
  const modelAxis = globalBuildAxisToModelAxis(orientation, displayModel);
  const axisIndex = modelAxis === "x" ? 0 : modelAxis === "y" ? 1 : 2;
  const axis = new THREE.Vector3(axisIndex === 0 ? 1 : 0, axisIndex === 1 ? 1 : 0, axisIndex === 2 ? 1 : 0);
  const min = bounds.min.toArray() as [number, number, number];
  const max = bounds.max.toArray() as [number, number, number];
  const size = bounds.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z, 0.001);
  const layerCount = 7;
  const planes = Array.from({ length: layerCount }, (_, index) => {
    const t = index / (layerCount - 1);
    const value = min[axisIndex] + (max[axisIndex] - min[axisIndex]) * t;
    return layerPlanePoints(min, max, axisIndex, value);
  });
  return {
    axis,
    planes
  };
}

function layerPlanePoints(min: [number, number, number], max: [number, number, number], axisIndex: number, value: number): Array<[number, number, number]> {
  const first = (axisIndex + 1) % 3;
  const second = (axisIndex + 2) % 3;
  const corners = [
    [min[first], min[second]],
    [max[first], min[second]],
    [max[first], max[second]],
    [min[first], max[second]],
    [min[first], min[second]]
  ];
  return corners.map(([firstValue, secondValue]) => {
    const point = [0, 0, 0] as [number, number, number];
    point[axisIndex] = value;
    point[first] = firstValue ?? 0;
    point[second] = secondValue ?? 0;
    return point;
  });
}

export function PrintLayerOverlay({ bounds, orientation, displayModel }: { bounds: THREE.Box3 | null; orientation: PrintLayerOrientation; displayModel: DisplayModel }) {
  const visualization = useMemo(
    () => printLayerVisualizationForBounds(bounds, orientation, displayModel),
    [bounds, displayModel, orientation]
  );
  if (!visualization) return null;
  return (
    <group renderOrder={18}>
      {visualization.planes.map((plane, index) => (
        <Line key={`${orientation}-layer-${index}`} points={plane} color="#63e6be" transparent opacity={0.34} lineWidth={1.15} />
      ))}
    </group>
  );
}
